'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function resolveHomey(request, ...args) {
  return request === 'homey' ? 'homey' : resolve.call(this, request, ...args);
};
require.cache.homey = { id: 'homey', loaded: true, exports: { Device: class {}, Driver: class {} } };
const { CLUSTER } = require('zigbee-clusters');
const Device = require('../drivers/dimmer_skydance_wz1/device');
const { ZigBeeDevice } = require('homey-zigbeedriver');
const dimMapping = require('homey-zigbeedriver/lib/system/capabilities/dim/levelControl');
const onoffMapping = require('homey-zigbeedriver/lib/system/capabilities/onoff/onOff');
const app = require('../app.json');

test('Skydance #1590 uniquely matches WZ1 DIM identity and only standard light capabilities', () => {
  const matches = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes('_TZB210_rkgngb5o') && [].concat(d.zigbee?.productId || []).includes('TS0501B'));
  assert.deepEqual(matches.map(d=>d.id),['dimmer_skydance_wz1']);
  const d=matches[0];
  assert.deepEqual(d.zigbee.manufacturerName,['_TZB210_rkgngb5o']);
  assert.deepEqual(d.zigbee.productId,['TS0501B']);
  assert.deepEqual(d.zigbee.endpoints,{1:{clusters:[0,3,4,5,6,8],bindings:[6,8]}});
  assert.deepEqual(d.capabilities,['onoff','dim']);
  assert.equal(d.capabilitiesOptions.onoff.setOnDim,true);
  assert.equal(d.settings,undefined);
});
test('Skydance registers only standard SDK OnOff and Level Control, never Color Control',async()=>{
  const d=Object.create(Device.prototype),calls=[];
  d.registerCapability=(...args)=>calls.push(args);
  await d.onNodeInit({zclNode:{endpoints:{1:{clusters:{}}}}});
  assert.ok(d instanceof ZigBeeDevice);
  assert.deepEqual(calls.map(x=>[x[0],x[1],x[2].endpoint]),[['onoff',CLUSTER.ON_OFF,1],['dim',CLUSTER.LEVEL_CONTROL,1]]);
  assert.ok(calls.every(x=>x[2].set===undefined&&x[2].setParser===undefined));
  const on=calls[0][2].reportParser,dim=calls[1][2].reportParser;
  assert.equal(on(true),true);assert.equal(on(false),false);assert.equal(on(1),null);
  assert.equal(dim(0),0);assert.equal(dim(124),124/254);assert.equal(dim(254),1);
  for(const x of [-1,255,1.5,null,NaN])assert.equal(dim(x),null);
});
test('pinned Homey SDK maps WZ1 commands to standard setOn/setOff and moveToLevelWithOnOff',async()=>{
  const state=[];const d={setCapabilityValue:async(k,v)=>state.push([k,v])};
  assert.equal(onoffMapping.set(true),'setOn');assert.equal(onoffMapping.set(false),'setOff');
  assert.equal(dimMapping.set,'moveToLevelWithOnOff');
  for(const [value,level] of [[0,0],[0.49,124],[1,254]]){
    const args=await dimMapping.setParser.call(d,value,{});
    assert.equal(args.level,level);
  }
  assert.deepEqual(state,[['onoff',false],['onoff',true],['onoff',true]]);
});
