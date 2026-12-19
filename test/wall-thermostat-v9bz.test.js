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
const Thermostat = require('../drivers/wall_thermostat/device');
const { ZCLNode, ZCLStruct } = require('zigbee-clusters');
const tuyaCluster = require('../lib/TuyaSpecificCluster');
const Frame = ZCLStruct('test.v9bz', tuyaCluster.COMMANDS.reporting.args);
const v9 = '_TZE204_wc2w9t1s';
const legacy = ['_TZE200_aoclfnxz', '_TZE204_aoclfnxz', '_TZE200_2ekuz3dz'];
const flush = () => new Promise(resolve => setImmediate(resolve));
const frame = hex => Frame.fromBuffer(Buffer.from('0001' + hex, 'hex'));

async function setup({ identity, setting, query, real } = {}) {
  const handlers = {}, values = {}, writes = [], errors = [], queries = [];
  const node = new EventEmitter();
  node.manufacturerName = identity;
  node.endpointDescriptors = [{ endpointId: 1, inputClusters: [0,4,5,61184], outputClusters: [10,25] }];
  node.sendFrame = async () => {};
  const zclNode = new ZCLNode(node);
  const endpoint = zclNode.endpoints[1];
  const tuya = new EventEmitter();
  if (real) {
    for (const event of ['reporting', 'response']) {
      endpoint.clusters.tuya.on(event, data => tuya.emit(event, data));
    }
  }
  const stubNode = Object.assign(new EventEmitter(), {
    endpoints: { 1: Object.assign(new EventEmitter(), { clusters: { tuya } }) },
  });
  tuya.datapoint = async data => writes.push(new Frame(data).toBuffer().toString('hex'));
  tuya.dataQuery = async () => { queries.push(1); await query?.(); };
  const device = Object.create(Thermostat.prototype);
  device.transactionID = 0; // Object.create skips the SDK constructor and field initializers.
  device.zclNode = stubNode;
  device.hasCapability = () => true;
  device.getSetting = key => key === 'zb_manufacturer_name' ? setting : undefined;
  device.getCapabilityValue = id => values[id];
  device.setCapabilityValue = async (id, value) => { values[id] = value; };
  device.registerCapabilityListener = (name, fn) => { handlers[name] = fn; };
  device.log = device.debug = () => {};
  device.error = (...args) => errors.push(args);
  const init = () => device.onNodeInit({ node, zclNode: stubNode });
  await init();
  await flush();
  return { device, node, init, tuya, handlers, values, writes, queries, errors };
}

test('V9BZ has one exact pairing and no other installed thermostat profile gains a scale', async () => {
  const matches = require('../app.json').drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(v9));
  assert.deepEqual(matches.map(d => d.id), ['wall_thermostat']);
  assert.deepEqual(matches[0].zigbee.manufacturerName, [...legacy, v9]);
  assert.deepEqual(matches[0].zigbee.productId, ['TS0601']);
  for (const identity of [...legacy, 'unknown', undefined]) {
    const { queries, handlers, writes, tuya, values } = await setup({ identity, setting: identity ? v9 : undefined });
    await handlers.target_temperature(21);
    assert.deepEqual(writes, ['00001002000400000015']);
    tuya.emit('response', frame('1002000400000015'));
    tuya.emit('reporting', frame('18020004000000d0'));
    tuya.emit('reporting', frame('01010001002801000101'));
    await flush();
    assert.deepEqual(values, { target_temperature: 21, measure_temperature: 20.8, onoff: false });
    assert.equal(queries.length, 0);
  }
});

test('V9BZ reproduces #1587 startup bundle, direct DP16 changes and signed DP24 via EP1', async () => {
  const { node, values, handlers, writes, queries } = await setup({ identity: v9, real: true });
  assert.equal(queries.length, 1);
  assert.deepEqual(writes, []);
  const send = async hex => {
    await node.handleFrame(1, 61184, Buffer.from(hex, 'hex'), {});
    await flush();
  };
  await send('19010200010101000101020400010110020004000000cd18020004000000d02801000100690300045639425a');
  assert.deepEqual(values, { onoff: true, thermostat_programming: '1', target_temperature: 20.5,
    measure_temperature: 20.8, child_lock: false });
  await handlers.target_temperature(21);
  await handlers.target_temperature(20.5);
  assert.deepEqual(writes, ['000010020004000000d2','000110020004000000cd']);
  await send('190201000210020004000000d2');
  assert.equal(values.target_temperature, 21);
  await send('190302000310020004000000cd18020004ffffffc9');
  assert.equal(values.target_temperature, 20.5);
  assert.equal(values.measure_temperature, -5.5);
  for (const bad of [NaN, Infinity, '21', 0, 100, 20.55]) await assert.rejects(handlers.target_temperature(bad), RangeError);
  assert.equal(writes.length, 2);
});

test('V9BZ rejects malformed bundles before any mapped update', async () => {
  const { tuya, values } = await setup({ setting: v9 });
  for (const bad of [
    '10020005000000cd', '10020000', '01010001011002', '0101000101100200040000',
    '010100010110020000', '01010001011804000101', '01010001010201000100',
    '01010001012801000102', '0101000101280100020001', '01010001011002000400000000',
    '01010001011001000101', '01010001011802000200d0', '010100010102040001ff',
    '0101000102', '0104000101', '02040000', '2801000103',
  ]) tuya.emit('reporting', frame(bad));
  tuya.emit('response', { ...frame('0101000101'), status: 1 });
  await flush();
  assert.deepEqual(values, {});
  tuya.emit('response', frame('10020004000000cd'));
  await flush();
  assert.equal(values.target_temperature, 20.5);
});

test('V9BZ startup does not wait or overlap, teardown removes both listeners and suppresses stale work', async () => {
  let finish;
  const query = () => new Promise(resolve => { finish = resolve; });
  const { init, device, tuya, queries, values } = await setup({ identity: v9, query });
  const old = tuya.listeners('reporting')[0];
  await init();
  assert.equal(queries.length, 1);
  assert.equal(tuya.listenerCount('reporting'), 1);
  assert.equal(tuya.listenerCount('response'), 1);
  old(frame('0101000101'));
  tuya.emit('response', frame('2801000101'));
  await device.onUninit();
  finish();
  await flush();
  assert.deepEqual(values, {});
  assert.equal(tuya.listenerCount('reporting'), 0);
  assert.equal(tuya.listenerCount('response'), 0);
  await init();
  await flush();
  assert.equal(queries.length, 2);
  finish();
  device.onDeleted();
  assert.equal(tuya.listenerCount('reporting'), 0);
  assert.equal(tuya.listenerCount('response'), 0);
});

test('failed V9BZ startup query does not disable passive updates', async () => {
  const { errors, tuya, values } = await setup({ setting: v9, query: async () => { throw new Error('asleep'); } });
  assert.equal(errors.length, 1);
  tuya.emit('reporting', frame('0101000101'));
  await flush();
  assert.deepEqual(values, { onoff: true });
});
