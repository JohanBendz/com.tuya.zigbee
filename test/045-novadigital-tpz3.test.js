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
const app = require('../app.json');
const { ZCLStruct } = require('zigbee-clusters');
const cluster = require('../lib/TuyaSpecificCluster');
const Frame = ZCLStruct('test.tpz3', cluster.COMMANDS.reporting.args);
const Switch = require('../drivers/wall_switch_novadigital_tpz3/device');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup() {
  const tuya = new EventEmitter();
  const shared = { endpoints: { 1: { clusters: { tuya } } } };
  const writes = [];
  tuya.datapoint = async data => writes.push(new Frame(data).toBuffer().toString('hex'));
  async function pair(subDeviceId) {
    const device = Object.create(Switch.prototype);
    const events = [];
    device.log = () => {};
    device.error = assert.fail;
    device.zclNode = shared;
    device.getData = () => ({ subDeviceId });
    device.registerCapabilityListener = (name, fn) => { device[name] = fn; };
    device.getCapabilityValue = () => events.at(-1);
    device.setCapabilityValue = async (id, value) => { assert.equal(id, 'onoff'); events.push(value); };
    await device.onNodeInit({ zclNode: shared });
    return { events, device };
  }
  const tiles = await Promise.all([undefined, 'secondGang', 'thirdGang'].map(pair));
  const emit = (hex, type = 'reporting') => tuya.emit(type, Frame.fromBuffer(Buffer.from(hex, 'hex')));
  return { pair, tiles, writes, tuya, shared, emit };
}

test('TPZ-3 pairs only the exact TS0601 and keeps the existing MOES profile separate', () => {
  const found = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes('_TZE200_rd8cdssd'));
  assert.deepEqual(found.map(d => d.id), ['wall_switch_novadigital_tpz3']);
  const [profile] = found;
  assert.deepEqual(profile.zigbee.manufacturerName, ['_TZE200_rd8cdssd']);
  assert.deepEqual(profile.zigbee.productId, ['TS0601']);
  assert.deepEqual(Object.keys(profile.zigbee.devices), ['secondGang', 'thirdGang']);
  for (const tile of [profile, ...Object.values(profile.zigbee.devices)]) {
    assert.deepEqual(tile.capabilities, ['onoff']);
    assert.equal(tile.settings, undefined);
  }
  assert.deepEqual(app.drivers.find(d => d.id === 'wall_switch_moes_star_3').zigbee.manufacturerName,
    ['_TZE200_zo0cfekv']);
});

test('TPZ-3 routes both states on each tile to Boolean DP24–26 with one shared sequence', async () => {
  const { pair, tiles, writes, tuya } = await setup();
  assert.deepEqual(writes, []);
  for (const state of [true, false]) await Promise.all(tiles.map(t => t.device.onoff(state)));
  assert.deepEqual(writes, ['00001801000101','00011901000101','00021a01000101',
    '00031801000100','00041901000100','00051a01000100']);
  await assert.rejects(pair('fourthGang'), /channel/);
  await assert.rejects(tiles[0].device.onoff(1), TypeError);
  tuya.datapoint = async () => { throw new Error('radio offline'); };
  await assert.rejects(tiles[2].device.onoff(true), /radio offline/);
});

test('TPZ-3 separates bundled reports and rejects scenes, bad types, errors and partial bundles', async () => {
  const { tiles, emit, tuya, shared } = await setup();
  await tiles[0].device.onNodeInit({ zclNode: shared });
  assert.equal(tuya.listenerCount('reporting'), 3);
  emit('0001180100010119010001001a01000101');
  emit('0002010100010002010001010301000100');
  emit('00031a01000100ff');
  emit('00041804000100');
  emit('00051901000102');
  emit('01061a01000100');
  await flush();
  assert.deepEqual(tiles.map(t => t.events), [[true], [false], [true]]);
  tiles[1].device.onDeleted();
  emit('000719010001011a01000100', 'response');
  await flush();
  assert.deepEqual(tiles.map(t => t.events), [[true], [false], [true, false]]);
  assert.equal(tuya.listenerCount('response'), 2);
});
