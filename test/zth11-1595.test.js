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
const Frame = ZCLStruct('zth11.tuya', require('../lib/TuyaSpecificCluster').COMMANDS.reporting.args);
const Device = require('../drivers/temphumidsensor_zth11/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));
function owners(m) { return app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(m) && [].concat(d.zigbee?.productId || []).includes('TS0601')); }

test('ZTH11 exact pairing and truthful battery alarm only; no legacy migration or settings', () => {
  const d = owners('_TZE284_1wnh8bqp')[0];
  assert.deepEqual(owners('_TZE284_1wnh8bqp').map(d => d.id), ['temphumidsensor_zth11']);
  assert.deepEqual(d.zigbee.manufacturerName, ['_TZE284_1wnh8bqp']);
  assert.deepEqual(d.zigbee.productId, ['TS0601']);
  assert.deepEqual(d.zigbee.endpoints, {1:{clusters:[0,4,5,61184,60672],bindings:[]}});
  assert.deepEqual(d.capabilities, ['measure_temperature','measure_humidity','alarm_battery']);
  assert.deepEqual(d.energy.batteries, ['OTHER']);
  assert.equal(d.settings, undefined);
  assert.deepEqual(owners('_TZE200_yjjdcqsq').map(d => d.id), ['temphumidsensor4']);
  assert.ok(!owners('_TZE204_1wnh8bqp').some(d => d.id === 'temphumidsensor_zth11'));
});
async function start() {
  const device = Object.create(Device.prototype), tuya = new EventEmitter(), values = new Map(), writes = [];
  device.getCapabilityValue = key => values.get(key);
  device.setCapabilityValue = async (key,value) => { writes.push([key,value]); values.set(key,value); };
  device.error = assert.fail;
  await device.onNodeInit({ zclNode:{endpoints:{1:{clusters:{tuya}}}} });
  assert.equal(tuya.listenerCount('reporting'), 1);
  assert.equal(tuya.listenerCount('response'), 1);
  return { writes,tuya,emit(hex,event='reporting') { tuya.emit(event,Frame.fromBuffer(Buffer.from('0001'+hex,'hex'))); } };
}
test('ZTH11 bundled signed temperature, direct humidity and battery alarm; duplicates suppressed', async () => {
  const u = await start();
  u.emit('01020004000000d702020004000000290304000102');
  u.emit('01020004000000d7','response');
  u.emit('01020004ffffffce02020004000000000304000100');
  u.emit('0304000100','response');
  u.emit('0304000101');
  u.emit('0202000400000064');
  await flush();
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_temperature'), [['measure_temperature',21.5],['measure_temperature',-5]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_humidity'), [['measure_humidity',41],['measure_humidity',0],['measure_humidity',100]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='alarm_battery'), [['alarm_battery',false],['alarm_battery',true],['alarm_battery',false]]);
  assert.ok(!u.writes.some(([k])=>k==='measure_battery'));
});
test('ZTH11 rejects malformed bundles, wrong DP types/widths, invalid ranges and optional settings', async () => {
  const u = await start();
  for (const hex of ['0904000101','0302000400000000','0304000103','0301000100','0104000101','010200020001','0202000400000065','02020004ffffffff','01020004fffff554','01020004000003e9','01020004000000d70202000400']) u.emit(hex);
  u.tuya.emit('reporting',{dp:1,datatype:2,length:4,data:null});
  await flush();
  assert.deepEqual(u.writes, []);
});
