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
const { ZCLStruct } = require('zigbee-clusters');
const Frame = ZCLStruct('haozee.tuya', require('../lib/TuyaSpecificCluster').COMMANDS.reporting.args);
const Device = require('../drivers/presence_haozee_zy_m100_24gv3/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));

function owners(manufacturer, product) {
  return app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(manufacturer)
    && [].concat(d.zigbee?.productId || []).includes(product));
}

test('Haozee #1586 matches one exact fingerprint, leaving the TZE204 radar profile untouched', () => {
  const matches = owners('_TZE200_gkfbdvyx', 'TS0601');
  assert.deepEqual(matches.map(d => d.id), ['presence_haozee_zy_m100_24gv3']);
  const d = matches[0];
  assert.deepEqual(d.zigbee.manufacturerName, ['_TZE200_gkfbdvyx']);
  assert.deepEqual(d.zigbee.productId, ['TS0601']);
  assert.deepEqual(d.zigbee.endpoints, {1: {clusters: [0, 4, 5, 61184], bindings: []}});
  assert.deepEqual(d.capabilities, ['alarm_generic', 'measure_luminance']);
  assert.equal(d.settings, undefined);
  assert.deepEqual(owners('_TZE204_gkfbdvyx', 'TS0601').map(d => d.id), ['radar_sensor']);
});

async function start() {
  const device = Object.create(Device.prototype);
  const tuya = new EventEmitter(), values = new Map(), writes = [];
  device.getCapabilityValue = key => values.get(key);
  device.setCapabilityValue = async (key, value) => { writes.push([key, value]); values.set(key, value); };
  device.error = assert.fail;
  // No command, settings, polling or binding APIs are supplied: initialization must be passive.
  await device.onNodeInit({ zclNode: { endpoints: { 1: { clusters: { tuya } } } } });
  return { values, writes, tuya, emit(hex, event = 'reporting') {
    tuya.emit(event, Frame.fromBuffer(Buffer.from('0001' + hex, 'hex')));
  } };
}

test('Haozee bundled DP1/103 reports, duplicates, still/move and physical clear preserve edges', async () => {
  const unit = await start();
  unit.emit('0104000100670200040000012c');
  unit.emit('0104000101', 'response');
  unit.emit('0104000102');
  unit.emit('0104000101');
  unit.emit('6702000400000000');
  unit.emit('0104000100');
  unit.emit('0104000100', 'response');
  await flush();
  assert.deepEqual(unit.writes.filter(([key]) => key === 'alarm_generic'), [['alarm_generic', false], ['alarm_generic', true], ['alarm_generic', false]]);
  assert.deepEqual(unit.writes.filter(([key]) => key === 'measure_luminance'), [['measure_luminance', 300], ['measure_luminance', 0]]);
});

test('Haozee ignores invalid enum/type/width, negative lux, unrelated DPs and structurally malformed bundles', async () => {
  const unit = await start();
  for (const hex of ['0104000103', '0101000101', '0102000400000001', '010400020100', '6704000101', '670200020001', '67020004ffffffff', '0902000400000064', '6804000101', '0104000101670200040000']) unit.emit(hex);
  unit.tuya.emit('reporting', { dp: 1, datatype: 4, length: 3, data: Buffer.from([1]) });
  unit.tuya.emit('response', { dp: 103, datatype: 2, length: 4, data: null });
  await flush();
  assert.deepEqual(unit.writes, []);
});
