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
const Frame = ZCLStruct('soil.direct.tuya', require('../lib/TuyaSpecificCluster').COMMANDS.reporting.args);
const Device = require('../drivers/soilsensor_tze284_direct/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));
function owners(m) { return app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(m) && [].concat(d.zigbee?.productId || []).includes('TS0601')); }

test('direct soil #1223 matches only the two exact TZE284 identities, preserving legacy profiles', () => {
  const manufacturers = ["_TZE284_oitavov2","_TZE284_myd45weu"];
  for(const m of manufacturers)assert.deepEqual(owners(m).map(d=>d.id),['soilsensor_tze284_direct']);
  const d=owners(manufacturers[0])[0];
  assert.deepEqual(d.zigbee.manufacturerName,manufacturers);
  assert.deepEqual(d.zigbee.productId,['TS0601']);
  assert.deepEqual(d.zigbee.endpoints,{1:{clusters:[0,4,5,61184,60672],bindings:[]}});
  assert.deepEqual(d.capabilities,['measure_temperature','measure_humidity','measure_battery','alarm_battery']);
  assert.equal(d.capabilitiesOptions.measure_humidity.title.en,'Soil moisture');
  assert.equal(d.settings,undefined);
  assert.deepEqual(d.energy.batteries,['OTHER']);
  for(const m of ['_TZE200_myd45weu','_TZE204_myd45weu'])assert.deepEqual(owners(m).map(d=>d.id),['soilsensor']);
  assert.deepEqual(owners('_TZE284_aao3yzhs').map(d=>d.id),['soilsensor_2']);
  for(const m of ['_TZE284_2nhqasjh','_TZE284_2se8efxh'])assert.ok(!owners(m).some(d=>d.id==='soilsensor_tze284_direct'));
});
async function start() {
  const device=Object.create(Device.prototype),tuya=new EventEmitter(),values=new Map(),writes=[];
  device.getCapabilityValue=key=>values.get(key);
  device.setCapabilityValue=async(key,value)=>{writes.push([key,value]);values.set(key,value);};
  device.error=assert.fail;
  await device.onNodeInit({zclNode:{endpoints:{1:{clusters:{tuya}}}}});
  return {writes,tuya,emit(hex,event='reporting'){tuya.emit(event,Frame.fromBuffer(Buffer.from('0001'+hex,'hex')));}};
}
test('direct soil bundles preserve signed whole-degree temperature, moisture, battery and alarm edges',async()=>{
  const u=await start();
  u.emit('030200040000002805020004000000120f020004000000640e04000102');
  u.emit('0502000400000012','response');
  u.emit('030200040000000005020004fffffffb0f020004000000000e04000100');
  u.emit('0e04000100','response');
  u.emit('0e04000101');
  await flush();
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_temperature'),[['measure_temperature',18],['measure_temperature',-5]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_humidity'),[['measure_humidity',40],['measure_humidity',0]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='measure_battery'),[['measure_battery',100],['measure_battery',0]]);
  assert.deepEqual(u.writes.filter(([k])=>k==='alarm_battery'),[['alarm_battery',false],['alarm_battery',true],['alarm_battery',false]]);
});
test('direct soil ignores wrong types, malformed frames, invalid percentages, temperature and unrelated DPs',async()=>{
  const u=await start();
  for(const hex of ['0904000101','0302000400000065','03020004ffffffff','0f02000400000065','0f020004ffffffff','05020004fffffeee','0502000400000065','0504000101','0e04000103','0e01000100','030200020001','05020004000000120302000400'])u.emit(hex);
  u.tuya.emit('reporting',{dp:5,datatype:2,length:4,data:null});
  await flush();assert.deepEqual(u.writes,[]);
});
