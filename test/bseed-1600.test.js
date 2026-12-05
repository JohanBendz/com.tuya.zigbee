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
const Cluster = require('../lib/TuyaSpecificCluster');
const Frame = ZCLStruct('bseed.report', Cluster.COMMANDS.reporting.args);
const Command = ZCLStruct('bseed.command', Cluster.COMMANDS.datapoint.args);
const Device = require('../drivers/dimmer_bseed_tze284/device');
const app = require('../app.json');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('BSEED #1600 has one exact EF00/ED00 dimmer owner with no optional settings',()=>{
  const matches=app.drivers.filter(d=>[].concat(d.zigbee?.manufacturerName||[]).includes('_TZE284_m1cvyneb')&&[].concat(d.zigbee?.productId||[]).includes('TS0601'));
  assert.deepEqual(matches.map(d=>d.id),['dimmer_bseed_tze284']);
  const d=matches[0];
  assert.deepEqual(d.zigbee.manufacturerName,['_TZE284_m1cvyneb']);
  assert.deepEqual(d.zigbee.productId,['TS0601']);
  assert.deepEqual(d.zigbee.endpoints,{1:{clusters:[0,4,5,61184,60672],bindings:[]}});
  assert.deepEqual(d.capabilities,['onoff','dim']);
  assert.equal(d.settings,undefined);
});
async function start() {
  const device=Object.create(Device.prototype),tuya=new EventEmitter(),values=new Map(),updates=[],commands=[],handlers={};
  device.getCapabilityValue=key=>values.get(key);
  device.setCapabilityValue=async(key,value)=>{updates.push([key,value]);values.set(key,value);};
  device.error=assert.fail;
  device.registerCapabilityListener=(key,fn)=>{handlers[key]=fn;};
  device.zclNode={endpoints:{1:{clusters:{tuya}}}};
  device._transactionID=0;
  tuya.datapoint=async frame=>{commands.push(new Command(frame).toBuffer().toString('hex'));};
  await device.onNodeInit({zclNode:device.zclNode});
  return {device,tuya,values,updates,commands,handlers,emit(hex,event='reporting'){tuya.emit(event,Frame.fromBuffer(Buffer.from('0001'+hex,'hex')));}};
}
test('BSEED serializes DP1/2 commands, zero preserves level, failure aborts sequence and later command works',async()=>{
  const u=await start();
  assert.deepEqual(u.commands,[]);
  await u.handlers.dim(0.5);
  u.values.set('onoff',true);
  await Promise.all([u.handlers.dim(1),u.handlers.dim(0)]);
  await u.handlers.onoff(false);
  assert.equal(u.values.get('onoff'), true, 'cached report has not caught up to Off');
  await u.handlers.dim(0.0001);
  assert.deepEqual(u.commands,['00000101000101','000102020004000001f4','00020101000101','000302020004000003e8','00040101000100','00050101000100','00060101000101','00070202000400000001']);
  await assert.rejects(u.handlers.dim(NaN));await assert.rejects(u.handlers.dim(1.1));await assert.rejects(u.handlers.onoff('false'));
  assert.equal(u.commands.length,8);
  u.values.set('onoff',false);
  let attempts=0;
  u.tuya.datapoint=async()=>{attempts++;throw new Error('offline');};
  await assert.rejects(u.handlers.dim(0.5),/offline/);
  assert.equal(attempts,1);
  u.tuya.datapoint=async frame=>u.commands.push(new Command(frame).toBuffer().toString('hex'));
  await u.handlers.onoff(false);
  assert.equal(u.commands.length,9);
});
test('BSEED physical report edges use exact DP types, reject malformed bundles and avoid duplicate listeners',async()=>{
  const u=await start();
  u.emit('010100010102020004000001f4');
  u.emit('010100010102020004000001f4','response');
  u.emit('02020004000003e80101000100');
  for(const hex of ['0101000102','02020004000003e9','02020004ffffffff','0204000101','020200020001','01010001010202000400','060200040000000a'])u.emit(hex);
  await flush();
  assert.deepEqual(u.updates.filter(([k])=>k==='onoff'),[['onoff',true],['onoff',false]]);
  assert.deepEqual(u.updates.filter(([k])=>k==='dim'),[['dim',0.5],['dim',1]]);
  assert.deepEqual(u.commands,[]);
  await u.device.onNodeInit({zclNode:u.device.zclNode});
  assert.equal(u.tuya.listenerCount('reporting'),1);
  assert.equal(u.tuya.listenerCount('response'),1);
  u.device._detachReports();
  assert.equal(u.tuya.listenerCount('reporting'),0);
});
