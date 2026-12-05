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
const Frame = ZCLStruct('dellx.tuya', require('../lib/TuyaSpecificCluster').COMMANDS.reporting.args);
const Device = require('../drivers/air_monitor_dellx_5in1/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));
function owners(m) { return app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(m) && [].concat(d.zigbee?.productId || []).includes('TS0601')); }

test('Dellx #1528 exact match leaves legacy air-box profile and capabilities unchanged',()=>{
  const d=owners('_TZE204_yvx5lh6k')[0];
  assert.deepEqual(owners('_TZE204_yvx5lh6k').map(d=>d.id),['air_monitor_dellx_5in1']);
  assert.deepEqual(d.zigbee.manufacturerName,['_TZE204_yvx5lh6k']);
  assert.deepEqual(d.zigbee.productId,['TS0601']);
  assert.deepEqual(d.zigbee.endpoints,{1:{clusters:[0,4,5,61184],bindings:[]}});
  assert.deepEqual(d.capabilities,['measure_co2','measure_temperature','measure_humidity','measure_formaldehyde']);
  assert.equal(d.settings,undefined);
  assert.deepEqual(owners('_TZE200_yvx5lh6k').map(d=>d.id),['smart_air_detection_box']);
});
async function start() {
  const device=Object.create(Device.prototype),tuya=new EventEmitter(),values=new Map(),writes=[];
  device.getCapabilityValue=key=>values.get(key);
  device.setCapabilityValue=async(key,value)=>{writes.push([key,value]);values.set(key,value);};
  device.error=assert.fail;
  await device.onNodeInit({zclNode:{endpoints:{1:{clusters:{tuya}}}}});
  return {writes,tuya,emit(hex,event='reporting'){tuya.emit(event,Frame.fromBuffer(Buffer.from('0001'+hex,'hex')));}};
}
test('Dellx replays observed indoor, breath and outdoor values with correct units and no VOC',async()=>{
  const u=await start();
  u.emit('160200040000002c15020004000000390202000400000a3c12020004000000e21302000400000196');
  u.emit('160200040000002c15020004000000390202000400000a3f12020004000000e513020004000001fc','response');
  u.emit('160200040000002a150200040000003702020004000009d0120200040000002613020004000001a7');
  await flush();
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_co2'),[['measure_co2',2620],['measure_co2',2623],['measure_co2',2512]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_temperature'),[['measure_temperature',22.6],['measure_temperature',22.9],['measure_temperature',3.8]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_humidity'),[['measure_humidity',40.6],['measure_humidity',50.8],['measure_humidity',42.3]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_formaldehyde'),[['measure_formaldehyde',0.044],['measure_formaldehyde',0.042]]);
  assert.equal(u.writes.length,11);
});
test('Dellx validates type, width, values and full bundle; accepts signed temperature and zero',async()=>{
  const u=await start();
  for(const hex of ['02020004ffffffff','02020004000f4241','13020004000003e9','13020004ffffffff','12020004000003e9','12020004fffff554','16020004ffffffff','1502000400000039','140200040000000a','1204000101','130200020001','020200040000000a1302000400'])u.emit(hex);
  u.tuya.emit('reporting',{dp:2,datatype:2,length:4,data:null});
  await flush();assert.deepEqual(u.writes,[]);
  u.emit('12020004ffffffc8130200040000000016020004000000000202000400000000');
  await flush();assert.deepEqual(u.writes,[['measure_temperature',-5.6],['measure_humidity',0],['measure_formaldehyde',0],['measure_co2',0]]);
});
