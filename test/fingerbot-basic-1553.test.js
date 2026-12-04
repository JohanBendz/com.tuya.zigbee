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
const { CLUSTER, ZCLStruct } = require('zigbee-clusters');
const Frame = ZCLStruct('fingerbot.basic.tuya', require('../lib/TuyaSpecificCluster').COMMANDS.reporting.args);
const Device = require('../drivers/fingerbot_a04acm9s/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));

function owners(manufacturer, product) {
  return app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(manufacturer)
    && [].concat(d.zigbee?.productId || []).includes(product));
}

test('FingerBot #1553 has one exact pairing; existing FingerBot contracts remain separate', () => {
  const matches = owners('_TZ3210_a04acm9s', 'TS0001');
  assert.deepEqual(matches.map(d => d.id), ['fingerbot_a04acm9s']);
  const d = matches[0];
  assert.deepEqual(d.zigbee.manufacturerName, ['_TZ3210_a04acm9s']);
  assert.deepEqual(d.zigbee.productId, ['TS0001']);
  assert.deepEqual(d.zigbee.endpoints, {1: {clusters: [0, 6, 61184], bindings: [6]}});
  assert.deepEqual(d.capabilities, ['onoff', 'measure_battery']);
  assert.deepEqual(d.energy.batteries, ['OTHER']);
  assert.equal(d.settings, undefined);
  for (const m of ['_TZ3210_j4pdtz9v', '_TZ3210_dse8ogfy', '_TZ3210_232nryqh', '_TZ3210_okbss9dy']) {
    assert.deepEqual(owners(m, 'TS0001').map(d => d.id), ['fingerbot']);
  }
});

async function start() {
  const device = Object.create(Device.prototype);
  const tuya = new EventEmitter(), values = new Map(), writes = [], registrations = [];
  device.getCapabilityValue = key => values.get(key);
  device.setCapabilityValue = async (key, value) => { writes.push([key, value]); values.set(key, value); };
  device.error = assert.fail;
  device.registerCapability = (...args) => registrations.push(args);
  // No command, settings, polling, timers or Tuya write APIs: no startup writes.
  await device.onNodeInit({ zclNode: { endpoints: { 1: { clusters: { tuya } } } } });
  return { writes, registrations, tuya, emit(hex, event = 'reporting') {
    tuya.emit(event, Frame.fromBuffer(Buffer.from('0001' + hex, 'hex')));
  } };
}

test('FingerBot uses SDK standard OnOff mapping with real reports and no startup reads/polling', async () => {
  const unit = await start();
  assert.equal(unit.registrations.length, 1);
  const [capability, cluster, options] = unit.registrations[0];
  assert.equal(capability, 'onoff');
  assert.equal(cluster, CLUSTER.ON_OFF);
  assert.equal(options.endpoint, 1);
  assert.deepEqual(options.getOpts, {getOnStart: false, getOnOnline: false});
  assert.equal(options.set, undefined, 'use SDK default setOn/setOff mapping');
  assert.equal(options.reportParser(true), true);
  assert.equal(options.reportParser(false), false);
  assert.equal(options.reportParser(1), null);
  assert.deepEqual(unit.writes, []);
});

test('FingerBot DP105 reports battery only, including 0 and 100; rejects malformed and unrelated values', async () => {
  const unit = await start();
  for (const hex of ['6902000400000064','6902000400000064','65040001016902000400000032','6902000400000000','6902000400000065','69020004ffffffff','6904000101','690200020001','690200040000000a65040002ff','0101000101','6602000400000064']) unit.emit(hex);
  unit.emit('6902000400000000','response');
  await flush();
  assert.deepEqual(unit.writes, [['measure_battery',100],['measure_battery',50],['measure_battery',0]]);
});
