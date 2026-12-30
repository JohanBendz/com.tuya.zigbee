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
const Dimmer = require('../drivers/dimmer_moes_3_channel/device');
const Radar = require('../drivers/presence_linptech_es1/device');
const flush = () => new Promise(resolve => setImmediate(resolve));

function stub(Type) {
  const values = {}, handlers = {};
  const device = Object.create(Type.prototype);
  device.debug = () => {};
  device.error = err => { throw err; };
  device.registerCapabilityListener = (id, listener) => { handlers[id] = listener; };
  device.getCapabilityValue = id => values[id] ?? null;
  device.setCapabilityValue = async (id, value) => { values[id] = value; };
  return { device, values, handlers };
}

test('new dimmer and both radar IDs are unique, with no inherited lux binding', () => {
  for (const [id, model, names] of [
    ['dimmer_moes_3_channel', 'TS0601', ['_TZE204_1v1dxkck']],
    ['presence_linptech_es1', 'TS0225', ['_TZ3218_awarhusb', '_TZ3218_t9ynfz4x']],
  ]) {
    const driver = app.drivers.find(d => d.id === id);
    assert.deepEqual(driver.zigbee.productId, [model]);
    assert.deepEqual(driver.zigbee.manufacturerName, names);
    for (const name of names) {
      assert.deepEqual(app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName).includes(name)).map(d => d.id), [id]);
    }
    if (model === 'TS0225') {
      assert.deepEqual(driver.zigbee.endpoints[1].bindings, [1280,57346]);
      assert.equal(driver.zigbee.endpoints[1].clusters.includes(1024), false);
      assert.equal(app.capabilities.target_distance.units.en, 'm');
    } else {
      assert.deepEqual(Object.keys(driver.zigbee.devices), ['secondGang','thirdGang']);
    }
  }
});

async function dimmers() {
  const tuya = new EventEmitter();
  const sent = [];
  tuya.datapoint = async ({ transid, dp, data }) => sent.push([transid, dp, data.toString('hex')]);
  const zclNode = { endpoints: { 1: { clusters: { tuya } } } };
  const tiles = [];
  for (const subDeviceId of [undefined, 'secondGang', 'thirdGang']) {
    const t = stub(Dimmer);
    t.device.getData = () => ({ subDeviceId });
    Object.defineProperty(t.device, 'zclNode', { value: zclNode });
    await t.device.onNodeInit({ zclNode });
    tiles.push(t);
  }
  return { tiles, sent, tuya, zclNode };
}

test('#1055 channel writes use shared sequence, min level and independent power DPs', async () => {
  const { tiles, sent } = await dimmers();
  assert.equal(sent.length, 0);
  await tiles[0].handlers.dim(0.001);
  await tiles[1].handlers.dim(0.5);
  await Promise.all([tiles[2].handlers.dim(1), tiles[2].handlers.dim(0)]);
  assert.deepEqual(sent, [[0,1,'01'], [1,2,'0000000a'], [2,7,'01'], [3,8,'000001f4'],
    [4,15,'01'], [5,16,'000003e8'], [6,15,'00']]);
  for (const v of [NaN, -1, 1.01, '0.5']) await assert.rejects(tiles[0].handlers.dim(v));
  await assert.rejects(tiles[0].handlers.onoff(1));
  assert.equal(sent.length, 7);
});

test('#1055 bundled reports, validation, reinitialization and sibling isolation', async () => {
  const { tiles, tuya, zclNode } = await dimmers();
  await tiles[0].device.onNodeInit({ zclNode });
  assert.equal(tuya.listenerCount('response'), 3);
  const emit = hex => tuya.emit('response', { dp: 1, datatype: 1, length: 1, data: Buffer.from(hex, 'hex') });
  emit('0108020004000001f40f01000100');
  await flush();
  assert.deepEqual(tiles.map(t => t.values), [{ onoff: true }, { dim: .5 }, { onoff: false }]);
  tiles[0].device.onDeleted();
  assert.equal(tuya.listenerCount('reporting'), 2);
  emit('0008020004000003e90f01000103');
  emit('0008020004000000010f010001');
  await flush();
  assert.deepEqual(tiles.map(t => t.values), [{ onoff: true }, { dim: .5 }, { onoff: false }]);
  emit('00070100010110020004000003e8');
  await flush();
  assert.equal(tiles[1].values.onoff, true);
  assert.equal(tiles[2].values.dim, 1);
});

test('#1055 reject failed and stale writes, then allow next command', async () => {
  const { tiles, tuya } = await dimmers();
  const { device, handlers } = tiles[0];
  tuya.datapoint = async () => { throw new Error('device offline'); };
  await assert.rejects(handlers.dim(.5), /offline/);
  const sent = [];
  tuya.datapoint = async frame => { sent.push(frame.dp); device.onDeleted(); };
  await assert.rejects(handlers.dim(.5), /disconnected/);
  assert.deepEqual(sent, [1]);
});

test('#775 real ZCL dispatch preserves IAS notifications and converts E002 cm to m once', async () => {
  const node = new EventEmitter();
  node.endpointDescriptors = [{ endpointId: 1, inputClusters: [1280,57346] }];
  const sent = [];
  node.sendFrame = async (...args) => sent.push(args);
  const zclNode = new ZCLNode(node);
  const original = node.handleFrame;
  const { device, values } = stub(Radar);
  await device.onNodeInit({ zclNode, node });
  await device.onNodeInit({ zclNode, node });
  const send = async (cluster, hex) => {
    await node.handleFrame(1, cluster, Buffer.from(hex, 'hex'), {});
    await flush();
  };
  await send(1280, '190100010000000000');
  assert.equal(values.alarm_generic, true);
  await send(57346, '18020a04e020030ae021fa00');
  assert.equal(values.target_distance, 2.5);
  await send(1280, '18030a0200190000');
  assert.equal(values.alarm_generic, false);
  assert.deepEqual(sent, []);
  device.onDeleted();
  assert.equal(node.handleFrame, original);
});

test('#775 ignores malformed distance and unrelated frames, preserving metadata and newer handlers', async () => {
  const { device, values } = stub(Radar);
  const zone = new EventEmitter();
  const meta = { linkQuality: 25 };
  const node = { handleFrame(ep, cluster, frame, context) {
    assert.equal(this, node);
    assert.equal(context, meta);
    return 17;
  } };
  await device.onNodeInit({ node, zclNode: { endpoints: { 1: { clusters: { iasZone: zone } } } } });
  for (const [ep, cl, hex] of [[2,57346,'18010a0ae0216400'], [1,6,'18010a0ae0216400'],
    ...['18010a0ae021ff','18010a0ae021ffff','18010a0ae0216400ff','18010a0ae02064','19010a0ae0216400',
      '18010a0ae02164000ae0216400','18010a0be0216400'].map(hex => [1,57346,hex])]) {
    assert.equal(node.handleFrame(ep, cl, Buffer.from(hex,'hex'), meta), 17);
  }
  await flush();
  assert.deepEqual(values, {});
  const replacement = () => {};
  node.handleFrame = replacement;
  device.onDeleted();
  assert.equal(node.handleFrame, replacement);
  assert.equal(zone.listenerCount('attr.zoneStatus'), 0);
});
