'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const updateReportedValue = require('../lib/updateReportedValue');
const app = require('../app.json');
const id = 'hobeian_zg101zs';
const load = (file, required, globals = {}) => {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../drivers', id, file), 'utf8'), {
    module, Buffer, ...globals,
    require(name) { assert.ok(Object.hasOwn(required, name), name); return required[name]; },
  });
  return module.exports;
};

async function setup({ reject = false } = {}) {
  const events = [], forwarded = [], battery = [], errors = [];
  let deleted = 0, uninitialized = 0;
  const power = new EventEmitter();
  const original = function(...args) { forwarded.push({ receiver: this, args }); return 'sdk'; };
  const node = { handleFrame: original };
  const zclNode = { endpoints: { 1: { clusters: { powerConfiguration: power } } } };
  class Stub {
    getCapabilityValue() { return battery.at(-1) ?? null; }
    async setCapabilityValue(key, value) { assert.equal(key, 'measure_battery'); battery.push(value); }
    error(...args) { errors.push(args); }
    async onUninit() { uninitialized++; }
    onDeleted() { deleted++; }
  }
  const Device = load('device.js', { 'homey-zigbeedriver': { ZigBeeDevice: Stub }, '../../lib/updateReportedValue': updateReportedValue });
  const device = new Device();
  device.driver = { buttonTrigger: { trigger: async (target, tokens, state) => {
    assert.equal(target, device);
    events.push([state.button, state.action]);
    if (reject) throw Error('rejected');
  } } };
  await device.onNodeInit({ node, zclNode });
  return { device, node, zclNode, original, power, events, forwarded, battery, errors, deleted:()=>deleted, uninitialized:()=>uninitialized };
}
const frame = (seq, action) => Buffer.from([0x11, seq, 0xfd, action]);
test('ZG-101ZS exact identity and isolated device Flow contract', async () => {
  const owners = app.drivers.filter(d => d.zigbee?.manufacturerName?.includes('_TZ3000_bgtzm4ny') && d.zigbee?.productId?.includes('TS0044'));
  assert.deepEqual(owners.map(d=>d.id), [id]);
  const d = owners[0];
  assert.deepEqual(d.capabilities, ['measure_battery']);
  assert.deepEqual(d.zigbee.manufacturerName, ['_TZ3000_bgtzm4ny']);
  assert.deepEqual(d.zigbee.productId, ['TS0044']);
  assert.deepEqual(d.energy.batteries, ['OTHER']);
  assert.deepEqual(d.zigbee.endpoints, {1:{clusters:[0,1,6],bindings:[6]},2:{clusters:[1,6],bindings:[6]},3:{clusters:[1,6],bindings:[6]},4:{clusters:[1,6],bindings:[6]}});
  const flow = app.flow.triggers.find(f => f.id === 'hobeian_zg101zs_button');
  assert.equal(flow.args[0].filter, 'driver_id='+id);
  assert.deepEqual(flow.args[1].values.map(v=>v.id), ['button1','button2','button3','button4']);
  assert.deepEqual(flow.args[2].values.map(v=>v.id), ['single','double','long']);
  let listener;
  const card = {registerRunListener(fn) { listener=fn; return this; }};
  const Driver = load('driver.js', {homey:{Driver:class {}}});
  const driver = new Driver();
  driver.homey = {flow:{getDeviceTriggerCard(name) {assert.equal(name, flow.id); return card;}}};
  await driver.onInit();
  assert.equal(await listener({button:'button3',action:'long'}, {button:'button3',action:'long'}), true);
  assert.equal(await listener({button:'button2',action:'long'}, {button:'button3',action:'long'}), false);
  assert.equal(await listener({button:'button3',action:'single'}, {button:'button3',action:'long'}), false);
});
test('all endpoints and supported action bytes dispatch once without alternating debounce', async () => {
  const u = await setup();
  const expected = [];
  for (let ep=1; ep<=4; ep++) for (let action=0; action<3; action++) {
    const data=frame(255,action);
    await u.node.handleFrame(ep,6, data);
    await u.node.handleFrame(ep,6, frame(0,action).toJSON());
    expected.push(['button'+ep,['single','double','long'][action]],['button'+ep,['single','double','long'][action]]);
  }
  assert.deepEqual(u.events,expected);
  assert.deepEqual(u.forwarded,[]);
});
test('invalid actions, malformed frames, standard OnOff and other traffic preserve SDK dispatch', async () => {
  const u = await setup(), meta={linkQuality:41};
  const items = [[0,6,frame(1,0)],[5,6,frame(1,0)],['1',6,frame(1,0)],[1,1,frame(1,0)]];
  for (const f of [null,{},Buffer.from([0x11,1,0xfd]),frame(1,3),frame(1,255),Buffer.from([0x11,1,2]),Buffer.from([0x18,1,0xfd,2]),Buffer.from([0x15,1,0xfd,2]),Buffer.from([0x11,1,0xfd,0,0]),{type:'Buffer',data:[0x11,1,0xfd,'2']},{type:'Buffer',data:[0x11,,0xfd,2]}]) items.push([1,6,f]);
  for (const item of items) assert.equal(await u.node.handleFrame(...item,meta),'sdk');
  assert.deepEqual(u.events,[]);
  assert.equal(u.forwarded.length,items.length);
  for (let i=0;i<items.length;i++) {
    assert.equal(u.forwarded[i].receiver,u.node);
    assert.equal(u.forwarded[i].args[2],items[i][2]);
    assert.equal(u.forwarded[i].args[3],meta);
  }
});
test('passive battery reports validate half-percent units; lifecycle restores listeners and handler', async () => {
  const u=await setup();
  for (const n of [200,200,151,0,255,201,-1,null,1.5,'100']) u.power.emit('attr.batteryPercentageRemaining',n);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(u.battery,[100,76,0]);
  const old=u.node.handleFrame;
  await u.device.onNodeInit({node:u.node,zclNode:u.zclNode});
  assert.equal(u.power.listenerCount('attr.batteryPercentageRemaining'),1);
  await old(1,6,frame(1,0));
  assert.deepEqual(u.events,[]);
  await u.device.onUninit();
  assert.equal(u.node.handleFrame,u.original);
  assert.equal(u.power.listenerCount('attr.batteryPercentageRemaining'),0);
  assert.equal(u.uninitialized(),1);
  await u.device.onNodeInit({node:u.node,zclNode:u.zclNode});
  const replacement=()=>42;
  u.node.handleFrame=replacement;
  u.device.onDeleted();
  assert.equal(u.node.handleFrame,replacement);
  assert.equal(u.deleted(),1);
  assert.equal(u.power.listenerCount('attr.batteryPercentageRemaining'),0);
});
test('Flow failure caught without forwarding consumed gesture', async()=>{
  const u=await setup({reject:true});
  await u.node.handleFrame(4,6,frame(1,2));
  assert.deepEqual(u.events,[['button4','long']]);
  assert.equal(u.errors.length,1);
  assert.deepEqual(u.forwarded,[]);
});
