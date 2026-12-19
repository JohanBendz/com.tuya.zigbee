'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function resolveHomey(request, ...args) {
  return request === 'homey' ? 'homey' : resolve.call(this, request, ...args);
};
require.cache.homey = { id: 'homey', loaded: true, exports: { Device: class {}, Driver: class {} } };
const app = require('../app.json');
const { ZCLNode } = require('zigbee-clusters');
const Motion = require('../drivers/motion_hysyiot_hs208z/device');
const Rain = require('../drivers/rain_sensor_u9mio4qb/device');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup(Type, values = {}, store = {}) {
  const node = new EventEmitter();
  const inputClusters = Type === Motion ? [0,3,1,1280,1026,1029,1024,57346,61184] : [0,1,3,1280];
  node.endpointDescriptors = [{ endpointId: 1, inputClusters }];
  const sent = [], writes = [], timers = new Map();
  node.sendFrame = async (...args) => { sent.push(args); };
  const zclNode = new ZCLNode(node);
  const device = Object.create(Type.prototype);
  device.debug = () => {};
  device.error = err => { throw err; };
  device.getCapabilityValue = id => values[id] ?? null;
  device.setCapabilityValue = async (id, value) => { writes.push([id, value]); values[id] = value; };
  device.getStoreValue = id => store[id];
  device.setStoreValue = async (id, value) => { store[id] = value; };
  device.unsetStoreValue = async id => { delete store[id]; };
  Object.defineProperty(device, 'homey', { value: {
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  } });
  const send = async (cluster, hex) => {
    await node.handleFrame(1, cluster, Buffer.from(hex, 'hex'), {});
    await flush();
  };
  await device.onNodeInit({ zclNode });
  return { device, values, store, writes, timers, send, sent, zclNode, clusters: zclNode.endpoints[1].clusters };
}

test('two exact sensor pairs keep independent profiles and the existing Homey floor', () => {
  for (const [manufacturer, model, id, capabilities] of [
    ['_TZD200_sjjp9bti', 'TS0202', 'motion_hysyiot_hs208z',
      ['alarm_motion','measure_temperature','measure_humidity','measure_luminance','measure_battery']],
    ['_TZ3000_u9mio4qb', 'TS0207', 'rain_sensor_u9mio4qb', ['alarm_water','measure_battery']],
  ]) {
    const matches = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(manufacturer));
    assert.deepEqual(matches.map(d => d.id), [id]);
    const [profile] = matches;
    assert.deepEqual(profile.zigbee.manufacturerName, [manufacturer]);
    assert.deepEqual(profile.zigbee.productId, [model]);
    assert.deepEqual(profile.capabilities, capabilities);
    assert.deepEqual(profile.zigbee.endpoints, require('../drivers/' + id + '/driver.compose.json').zigbee.endpoints);
  }
  assert.equal(app.compatibility, '>=5.0.0');
});

test('HS208Z replays standard EP1 samples, motion and clear without startup requests', async () => {
  const { send, values, sent, writes } = await setup(Motion);
  assert.deepEqual(sent, []);
  await send(1280, '190100010000000000');
  assert.equal(values.alarm_motion, true);
  await send(1280, '190200080000000000');
  await send(1, '18030a2100208e');
  await send(1026, '18040a000029aa0a');
  await send(1029, '18050a0000211c0c');
  await send(1024, '18060a0000211127');
  assert.deepEqual(values, { alarm_motion: false, measure_battery: 71, measure_temperature: 27.3,
    measure_humidity: 31, measure_luminance: 10 });
  await send(1, '18070a210020ff');
  await send(1026, '18080a0000290080');
  await send(1029, '18090a000021ffff');
  await send(1024, '180a0a000021ffff');
  assert.equal(writes.length, 6);
});

test('HS208Z decodes bundled EF00 reports and responses, ignores DP1 and bad frames', async () => {
  const { send, values, writes } = await setup(Motion);
  await send(61184, '19010200010b020004000001c76e020004ffffffc96f0200040000002a');
  assert.deepEqual(values, { measure_luminance: 455, measure_temperature: -5.5, measure_humidity: 42 });
  await send(1024, '18020a000021c701');
  await send(61184, '19030100020101000101');
  await send(61184, '19040200036f02000400000033ff');
  await send(61184, '19050200046f02000400000065');
  await send(61184, '19060200056e01000100');
  await send(61184, '19070201060b02000400000000');
  assert.equal(writes.length, 3);
  await send(61184, '19080100070b02000400000000');
  assert.equal(values.measure_luminance, 0);
});

test('sensor reinitialization and removal release only owned handlers', async () => {
  const { device, zclNode, clusters } = await setup(Motion);
  await device.onNodeInit({ zclNode });
  const observed = [[clusters.tuya, 'reporting'], [clusters.tuya, 'response'],
    [clusters.iasZone, 'attr.zoneStatus'], [clusters.powerConfiguration, 'attr.batteryPercentageRemaining'],
    [clusters.temperatureMeasurement, 'attr.measuredValue']];
  for (const [cluster, event] of observed) assert.equal(cluster.listenerCount(event), 1);
  const replacement = () => {};
  clusters.iasZone.onZoneEnrollRequest = replacement;
  device.onDeleted();
  assert.equal(clusters.iasZone.onZoneEnrollRequest, replacement);
  for (const [cluster, event] of observed) assert.equal(cluster.listenerCount(event), 0);
});

test('TS0207 wet is immediate, another drop cancels dry, repeated dry does not extend it', async () => {
  const { device, zclNode, send, values, store, timers, writes } = await setup(Rain);
  await send(1, '18010a21002090');
  await send(1280, '190200010000000000');
  await send(1280, '190300000000000000');
  assert.deepEqual(values, { measure_battery: 72, alarm_water: true });
  assert.equal([...timers.values()][0], 15000);
  assert.ok(store.dryDue);
  await send(1280, '190400010000000000');
  assert.equal(timers.size, 0);
  assert.equal(store.dryDue, undefined);
  await send(1280, '190500000000000000');
  const [timer] = timers.keys();
  await device.onNodeInit({ zclNode });
  await send(1280, '190600000000000000');
  assert.deepEqual([...timers.keys()], [timer]);
  timer();
  await flush();
  assert.equal(values.alarm_water, false);
  assert.equal(store.dryDue, undefined);
  assert.equal(writes.length, 3);
});

test('TS0207 restores a pending dry edge after restart and cancels timers on deletion', async () => {
  const values = { alarm_water: true }, store = { dryDue: Date.now() - 10 };
  const { device, timers } = await setup(Rain, values, store);
  assert.deepEqual([...timers.values()], [0]);
  device.onDeleted();
  assert.equal(timers.size, 0);
  const restored = await setup(Rain, values, store);
  [...restored.timers.keys()][0]();
  await flush();
  assert.equal(values.alarm_water, false);
  assert.equal(store.dryDue, undefined);
});
