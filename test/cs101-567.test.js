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
const Frame = ZCLStruct('cs101.tuya', require('../lib/TuyaSpecificCluster').COMMANDS.reporting.args);
const Device = require('../drivers/illuminance_cs101/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));
function owners(m) { return app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(m) && [].concat(d.zigbee?.productId || []).includes('TS0601')); }

test('CS101 #567 matches only its exact manufacturer and EF00/ED00 descriptor', () => {
  const matches = owners('_TZE284_aaeasoll');
  assert.deepEqual(matches.map(d => d.id), ['illuminance_cs101']);
  const d = matches[0];
  assert.deepEqual(d.zigbee.manufacturerName, ['_TZE284_aaeasoll']);
  assert.deepEqual(d.zigbee.productId, ['TS0601']);
  assert.deepEqual(d.zigbee.endpoints, {1:{clusters:[0,4,5,61184,60672],bindings:[]}});
  assert.deepEqual(d.capabilities, ['measure_luminance','measure_battery']);
  assert.deepEqual(d.energy.batteries, ['OTHER']);
  assert.equal(d.settings, undefined);
  assert.ok(!owners('_TZE200_khx7nnka').some(d => d.id === 'illuminance_cs101'));
});
async function start() {
  const device = Object.create(Device.prototype), tuya = new EventEmitter(), values = new Map(), writes = [];
  device.getCapabilityValue = key => values.get(key);
  device.setCapabilityValue = async (key,value) => { writes.push([key,value]); values.set(key,value); };
  device.error = assert.fail;
  await device.onNodeInit({zclNode:{endpoints:{1:{clusters:{tuya}}}}});
  return {writes,tuya,emit(hex,event='reporting'){tuya.emit(event,Frame.fromBuffer(Buffer.from('0001'+hex,'hex')));}};
}
test('CS101 reports direct lux and percentage in bundled frames, preserving zeros and deduplicating', async () => {
  const u = await start();
  u.emit('02020004000003e80402000400000064');
  u.emit('02020004000003e80402000400000064','response');
  u.emit('02020004000000000402000400000000');
  await flush();
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_luminance'),[['measure_luminance',1000],['measure_luminance',0]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_battery'),[['measure_battery',100],['measure_battery',0]]);
});
test('CS101 ignores interval, invalid values/types/widths and truncated bundles', async () => {
  const u=await start();
  for(const hex of ['6504000102','02020004ffffffff','0402000400000065','04020004ffffffff','0204000101','0401000101','020200020001','020200040000000a0402000400'])u.emit(hex);
  u.tuya.emit('reporting',{dp:2,datatype:2,length:4,data:null});
  await flush();assert.deepEqual(u.writes,[]);
});
