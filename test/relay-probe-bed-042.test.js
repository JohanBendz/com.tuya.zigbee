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
const { ZCLNode, ZCLStruct } = require('zigbee-clusters');
const cluster = require('../lib/TuyaSpecificCluster');
const Frame = ZCLStruct('test.tuya.report', cluster.COMMANDS.reporting.args);
const Switch = require('../drivers/wall_switch_moes_star_3/device');
const StarFour = require('../drivers/wall_switch_moes_star_4/device');
const StarTwo = require('../drivers/wall_switch_moes_star_2/device');
const Probe = require('../drivers/sensor_zt01_probe/device');
const Bed = require('../drivers/sensor_bed_pressure/device');

async function pair(Device, tuya = new EventEmitter(), subDeviceId, sharedNode) {
  const device = Object.create(Device.prototype);
  const values = new Map();
  const updates = [];
  const commands = {};
  const logs = [];
  device.log = (...args) => logs.push(args.join(' '));
  device.zclNode = sharedNode || { endpoints: { 1: { clusters: { tuya } } } };
  device.getData = () => ({ subDeviceId });
  device.getCapabilityValue = id => values.get(id);
  device.setCapabilityValue = async (id, value) => { values.set(id, value); updates.push([id, value]); };
  device.registerCapabilityListener = (id, fn) => { commands[id] = fn; };
  device.error = assert.fail;
  await device.onNodeInit({ zclNode: device.zclNode });
  return { device, values, updates, commands, tuya, logs };
}

function emit(tuya, records, event = 'reporting') {
  tuya.emit(event, Frame.fromBuffer(Buffer.from('0001' + records, 'hex')));
}

test('four uniquely matched TS0601 interviews have the expected tile and capability contracts', () => {
  const expected = [
    ['_TZE200_dq8bu0pt', 'wall_switch_moes_star_4', ['onoff'], 4],
    ['_TZE200_zo0cfekv', 'wall_switch_moes_star_3', ['onoff'], 3],
    ['_TZE284_8se38w3c', 'sensor_zt01_probe',
      ['measure_temperature', 'measure_temperature.probe', 'measure_humidity', 'battery_level_state'], 1],
    ['_TZE200_seq9cm6u', 'sensor_bed_pressure', ['alarm_generic', 'measure_battery'], 1],
  ];
  for (const [manufacturer, id, capabilities, tiles] of expected) {
    const matches = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(manufacturer)
      && [].concat(d.zigbee?.productId || []).includes('TS0601'));
    assert.deepEqual(matches.map(d => d.id), [id]);
    const [driver] = matches;
    assert.deepEqual(driver.zigbee.manufacturerName, [manufacturer]);
    assert.deepEqual(driver.zigbee.productId, ['TS0601']);
    assert.deepEqual(driver.capabilities, capabilities);
    assert.equal(Object.keys(driver.zigbee.devices || {}).length + 1, tiles);
    assert.equal(driver.settings, undefined);
  }
});

test('MOES routes three Flow writes and local reports independently on a shared EP1 cluster', async () => {
  const tuya = new EventEmitter();
  const sharedNode = { endpoints: { 1: { clusters: { tuya } } } };
  const parent = await pair(Switch, tuya, undefined, sharedNode);
  const second = await pair(Switch, tuya, 'secondGang', sharedNode);
  const third = await pair(Switch, tuya, 'thirdGang', sharedNode);
  const writes = [];
  tuya.datapoint = async frame => writes.push(new Frame(frame).toBuffer().toString('hex'));
  await Promise.all([third.commands.onoff(false), parent.commands.onoff(true), second.commands.onoff(true)]);
  assert.deepEqual(writes, ['00001a01000100', '00011801000101', '00021901000101']);
  await Promise.all([parent.commands.onoff(false), second.commands.onoff(false), third.commands.onoff(true)]);
  assert.deepEqual(writes.slice(3), ['00031801000100', '00041901000100', '00051a01000101']);
  emit(tuya, '19010001011a01000100');
  assert.deepEqual(parent.updates, []);
  assert.deepEqual(second.updates, [['onoff', true]]);
  assert.deepEqual(third.updates, [['onoff', false]]);
  emit(tuya, '1801000101', 'response');
  assert.deepEqual(parent.updates, [['onoff', true]]);
  second.device.onDeleted();
  emit(tuya, '19010001001a01000101');
  emit(tuya, '1a01000102');
  emit(tuya, '1a04000100');
  assert.equal(second.updates.length, 1);
  assert.deepEqual(third.updates, [['onoff', false], ['onoff', true]]);
  assert.equal(writes.length, 6);
  await assert.rejects(pair(Switch, tuya, 'unknown', sharedNode));
  await assert.rejects(parent.commands.onoff(1));
  tuya.datapoint = async () => { throw new Error('radio offline'); };
  await assert.rejects(third.commands.onoff(true), /radio offline/);
});

test('MOES EU #1457 ignores scenes and routes Boolean relay changes through the EF00 dispatcher', async () => {
  const node = new EventEmitter();
  node.endpointDescriptors = [{ endpointId: 1, inputClusters: [4, 5, 61184, 0], outputClusters: [25, 10] }];
  const sent = [];
  node.sendFrame = async (...args) => { sent.push(args); };
  const shared = new ZCLNode(node);
  const tuya = shared.endpoints[1].clusters.tuya;
  const tiles = await Promise.all([undefined, 'secondGang', 'thirdGang'].map(id => pair(Switch, tuya, id, shared)));
  const report = async hex => {
    await node.handleFrame(1, 61184, Buffer.from(hex, 'hex'), {});
  };
  assert.deepEqual(sent, []);
  // Synthetic frames deliberately include scene IDs with Boolean payloads.
  await report('1901020001010100010102010001000301000101');
  await report('1902020002180100010119010001'); // truncated second record
  assert.deepEqual(tiles.map(tile => tile.updates), [[], [], []]);
  await report('19030100031801000101020100010119010001001a01000101');
  await report('190402000403010001001a01000100');
  assert.deepEqual(tiles.map(tile => tile.updates), [
    [['onoff', true]], [['onoff', false]], [['onoff', true], ['onoff', false]],
  ]);
});

test('MOES #1441 pairs exactly two on/off tiles with no settings or metering', () => {
  const matches = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes('_TZE200_uenof8jd'));
  assert.deepEqual(matches.map(d => d.id), ['wall_switch_moes_star_2']);
  const [profile] = matches;
  assert.deepEqual(profile.zigbee.manufacturerName, ['_TZE200_uenof8jd']);
  assert.deepEqual(profile.zigbee.productId, ['TS0601']);
  assert.deepEqual(profile.zigbee.endpoints, { 1: { clusters: [4, 5, 61184, 0], bindings: [] } });
  assert.deepEqual(Object.keys(profile.zigbee.devices), ['secondGang']);
  for (const tile of [profile, profile.zigbee.devices.secondGang]) {
    assert.deepEqual(tile.capabilities, ['onoff']);
    assert.equal(tile.settings, undefined);
  }
});

test('MOES two-gang uses only DP24/25 and preserves the sibling on reinit and deletion', async () => {
  const tuya = new EventEmitter();
  const shared = { endpoints: { 1: { clusters: { tuya } } } };
  const writes = [];
  tuya.datapoint = async frame => writes.push(new Frame(frame).toBuffer().toString('hex'));
  const first = await pair(StarTwo, tuya, undefined, shared);
  const second = await pair(StarTwo, tuya, 'secondGang', shared);
  await second.device.onNodeInit({ zclNode: shared });
  assert.equal(tuya.listenerCount('reporting'), 2);
  assert.deepEqual(writes, []);
  await assert.rejects(pair(StarTwo, tuya, 'thirdGang', shared), /channel/);
  await assert.rejects(first.commands.onoff(1), TypeError);
  await Promise.all([first.commands.onoff(true), second.commands.onoff(false)]);
  await Promise.all([second.commands.onoff(true), first.commands.onoff(false)]);
  assert.deepEqual(writes, ['00001801000101', '00011901000100', '00021901000101', '00031801000100']);
  emit(tuya, '010100010102010001011a01000101');
  emit(tuya, '180100010119010001');
  emit(tuya, '18040001011901000102');
  assert.deepEqual([first.updates, second.updates], [[], []]);
  emit(tuya, '18010001011901000100');
  emit(tuya, '1901000101', 'response');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(first.updates, [['onoff', true]]);
  assert.deepEqual(second.updates, [['onoff', false], ['onoff', true]]);
  second.device.onDeleted();
  emit(tuya, '19010001001801000100');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(first.updates, [['onoff', true], ['onoff', false]]);
  assert.equal(second.updates.length, 2);
  assert.equal(tuya.listenerCount('response'), 1);
  tuya.datapoint = async () => { throw new Error('radio offline'); };
  await assert.rejects(first.commands.onoff(true), /radio offline/);
});

test('ZT01 reports ambient and probe independently, including sub-zero and out-of-range samples', async () => {
  const { tuya, values, updates, commands } = await pair(Probe);
  emit(tuya, '01020004000000e726020004ffffffc80202000400000032');
  assert.deepEqual([...values], [['measure_temperature', 23.1], ['measure_temperature.probe', -5.6], ['measure_humidity', 50]]);
  emit(tuya, '2602000400007fff');
  emit(tuya, '26020004ffff8000');
  emit(tuya, '0202000400000065');
  emit(tuya, '2604000100');
  assert.equal(updates.length, 3);
  emit(tuya, '2602000400000000', 'response');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(values.get('measure_temperature.probe'), 0);
  for (const [raw, state] of [['00', 'low'], ['01', 'medium'], ['02', 'high']]) {
    emit(tuya, '03040001' + raw);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(values.get('battery_level_state'), state);
  }
  emit(tuya, '03040001ff');
  assert.equal(values.get('battery_level_state'), 'high');
  assert.deepEqual(commands, {});
});

test('bed sensor reports occupied and vacant once per change and accepts zero battery', async () => {
  const { tuya, updates, commands } = await pair(Bed);
  emit(tuya, '01040001000402000400000000');
  emit(tuya, '0104000100', 'response');
  emit(tuya, '0104000101');
  emit(tuya, '0104000102');
  emit(tuya, '0101000100');
  emit(tuya, '0402000400000065');
  emit(tuya, '0c02000400000064');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates, [['alarm_generic', true], ['measure_battery', 0], ['alarm_generic', false]]);
  assert.deepEqual(commands, {});
});

test('AVATTO dual dimmer matches only the three verified model pairs and creates two dimmable lights', () => {
  const [driver] = app.drivers.filter(d => d.id === 'dimmer_avatto_zdms16_2');
  const names = ['_TZE204_jtbgusdc', '_TZE204_o9gyszw2', '_TZE28C1000000_jtbgusdc'];
  assert.deepEqual(driver.zigbee.manufacturerName, names);
  assert.deepEqual(driver.zigbee.productId, ['TS0601']);
  for (const name of names) {
    const owners = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes(name)
      && [].concat(d.zigbee?.productId || []).includes('TS0601'));
    assert.deepEqual(owners.map(d => d.id), [driver.id]);
  }
  assert.deepEqual(Object.keys(driver.zigbee.devices), ['secondGang']);
  assert.deepEqual(driver.capabilities, ['onoff', 'dim']);
  assert.deepEqual(driver.zigbee.devices.secondGang.capabilities, driver.capabilities);
  assert.equal(driver.settings, undefined);
});

test('AVATTO local and Flow changes route only to their channel and propagate radio failures', async () => {
  const Dimmer = require('../drivers/dimmer_avatto_zdms16_2/device');
  const tuya = new EventEmitter();
  const sharedNode = { endpoints: { 1: { clusters: { tuya } } } };
  const first = await pair(Dimmer, tuya, undefined, sharedNode);
  const second = await pair(Dimmer, tuya, 'secondGang', sharedNode);
  const sent = [];
  tuya.datapoint = async frame => { sent.push(new Frame(frame).toBuffer().toString('hex')); };
  await first.commands.onoff(true);
  await second.commands.onoff(false);
  await first.commands.dim(0);
  await second.commands.dim(0.5);
  await first.commands.dim(1);
  assert.deepEqual(sent, ['00000101000101', '00010701000100', '00020202000400000000',
    '000308020004000001f4', '000402020004000003e8']);
  emit(tuya, '0101000101070100010002020004000003e808020004000001f4', 'response');
  assert.deepEqual(first.updates, [['onoff', true], ['dim', 1]]);
  assert.deepEqual(second.updates, [['onoff', false], ['dim', 0.5]]);
  emit(tuya, '08020004000003e9');
  emit(tuya, '0201000101');
  emit(tuya, '0302000400000003');
  assert.equal(first.updates.length + second.updates.length, 4);
  second.device.onDeleted();
  emit(tuya, '08020004000000000202000400000000');
  assert.equal(second.updates.length, 2);
  assert.equal(first.values.get('dim'), 0);
  assert.equal(sent.length, 5);
  await assert.rejects(first.commands.dim(-0.1));
  await assert.rejects(second.commands.onoff(1));
  tuya.datapoint = async () => { throw new Error('radio offline'); };
  await assert.rejects(first.commands.dim(0.5), /radio offline/);
});

test('#1403 diagnostics observe accepted, ignored and malformed frames without changing DP decoding', async () => {
  const { tuya, updates, commands, logs } = await pair(Bed);
  assert.match(logs[0], /init: EP1 EF00 present=true/);
  assert.match(logs[1], /ready: passive DP1\/DP4 decoder/);
  emit(tuya, '01040001000402000400000064');
  emit(tuya, '0101000100', 'response');
  emit(tuya, '0102000400000001');
  emit(tuya, '0104000102');
  emit(tuya, '0c02000400000064');
  emit(tuya, '01040001010402000400');
  emit(tuya, '0104000101', 'response');
  await new Promise(resolve => setImmediate(resolve));
  const rows = logs.slice(2).map(line => JSON.parse(line.slice('[#1403 bed] '.length)));
  assert.equal(rows[0].event, 'reporting');
  assert.deepEqual(rows[0].records, [
    { dp: 1, type: 4, length: 1, hex: '00', occupied: true },
    { dp: 4, type: 2, length: 4, hex: '00000064', battery: 100 },
  ]);
  assert.equal(rows[1].event, 'response');
  for (const row of rows.slice(1, 4)) assert.equal(row.records[0].ignored, 'unexpected type, width or value');
  assert.equal(rows[4].records[0].ignored, 'unmapped DP');
  assert.equal(rows[5].rejected, 'malformed frame');
  assert.equal(rows[5].first.hex, '010402000400');
  assert.equal(rows[6].records[0].occupied, false);
  assert.deepEqual(updates, [['alarm_generic', true], ['measure_battery', 100], ['alarm_generic', false]]);
  assert.deepEqual(commands, {});
});

test('#1403 diagnostic output is bounded without dropping actual capability transitions', async () => {
  const { device, tuya, updates, logs } = await pair(Bed);
  const bytes = 'aa'.repeat(48);
  emit(tuya, '63000030' + bytes);
  let rows = logs.slice(2).map(line => JSON.parse(line.slice('[#1403 bed] '.length)));
  assert.equal(rows[0].records[0].hex.length, 64);
  assert.equal(rows[0].records[0].truncated, true);
  emit(tuya, '6304000100'.repeat(15));
  rows = logs.slice(2).map(line => JSON.parse(line.slice('[#1403 bed] '.length)));
  assert.equal(rows[1].records.length, 12);
  assert.equal(rows[1].omittedRecords, 3);
  for (let i = 0; i < 25; i++) emit(tuya, '01040001' + (i % 2 ? '01' : '00'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(logs.length, 22);
  assert.equal(updates.length, 25);
  device._bedDiagnosticWindow.start -= 60_001;
  emit(tuya, '0104000101', 'response');
  await new Promise(resolve => setImmediate(resolve));
  const resumed = JSON.parse(logs.at(-1).slice('[#1403 bed] '.length));
  assert.equal(resumed.suppressedFrames, 7);
  assert.equal(resumed.records[0].occupied, false);
  assert.equal(updates.length, 26);
});

test('#1403 diagnostic listeners do not stack on repeated initialization', async () => {
  const { device, tuya, logs } = await pair(Bed);
  await device.onNodeInit({ zclNode: device.zclNode });
  const start = logs.length;
  emit(tuya, '0104000100');
  assert.equal(logs.length, start + 1);
});

test('MOES four-gang sends only DP24–27 on EP1 and keeps each report on its own tile', async () => {
  const profile = app.drivers.find(d => d.id === 'wall_switch_moes_star_4');
  const { devices, endpoints } = profile.zigbee;
  assert.deepEqual(endpoints, { 1: { clusters: [4, 5, 61184, 0], bindings: [] } });
  assert.deepEqual(Object.keys(devices), ['secondGang', 'thirdGang', 'fourthGang']);
  for (const tile of Object.values(devices)) assert.deepEqual(tile.capabilities, ['onoff']);
  const tuya = new EventEmitter();
  const shared = { endpoints: { 1: { clusters: { tuya } } } };
  const writes = [];
  tuya.datapoint = async frame => writes.push(new Frame(frame).toBuffer().toString('hex'));
  const tiles = await Promise.all([undefined, ...Object.keys(devices)].map(id => pair(StarFour, tuya, id, shared)));
  await tiles[3].device.onNodeInit({ zclNode: shared });
  assert.equal(tuya.listenerCount('reporting'), 4);
  await assert.rejects(pair(StarFour, tuya, 'fifthGang', shared), /channel/);
  await assert.rejects(tiles[2].commands.onoff(1), TypeError);
  assert.deepEqual(writes, []);
  for (const value of [true, false]) await Promise.all(tiles.map(t => t.commands.onoff(value)));
  assert.deepEqual(writes, [
    '00001801000101', '00011901000101', '00021a01000101', '00031b01000101',
    '00041801000100', '00051901000100', '00061a01000100', '00071b01000100',
  ]);

  emit(tuya, '0101000101020100010103010001010401000101');
  emit(tuya, '1204000101130400010114040001011504000101');
  emit(tuya, '180100010119010001');
  emit(tuya, '180400010119010001021a01000200011b010001021c01000101');
  const failed = Frame.fromBuffer(Buffer.from('01001b01000101', 'hex'));
  assert.equal(failed.status, 1);
  tuya.emit('response', failed);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tiles.map(t => t.updates), [[], [], [], []]);
  for (const [i, record] of ['1801000101', '1901000101', '1a01000101', '1b01000101'].entries()) {
    emit(tuya, record, i % 2 ? 'response' : 'reporting');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(tiles.map(t => t.updates.length), tiles.map((_, j) => Number(j <= i)));
  }
  tiles[1].device.onDeleted();
  assert.equal(tuya.listenerCount('response'), 3);
  emit(tuya, '1b0100010019010001001a010001001801000100');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tiles.map(t => t.values.get('onoff')), [false, true, false, false]);
  assert.equal(writes.length, 8);
});
