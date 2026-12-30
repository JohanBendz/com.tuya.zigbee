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
const profiles = [
  ['siren', '_TZE204_q76rtoa9', 1],
  ['wall_switch_4_gang_tuya', '_TZE284_shkxsgis', 4],
  ['wall_switch_6_gang_tuya', '_TZE284_r731zlxk', 6],
];

function setup(id, subDeviceId) {
  const Driver = require('../drivers/' + id + '/device');
  const unit = Object.create(Driver.prototype);
  const sent = [], received = [], settings = [], events = [];
  const tuya = new EventEmitter();
  tuya.datapoint = async frame => sent.push([frame.dp, frame.datatype, frame.data.toString('hex')]);
  const zclNode = { endpoints: { 1: { clusters: { tuya } } } };
  const handlers = {};
  const values = {};
  Object.defineProperties(unit, {
    zclNode: { value: zclNode },
    homey: { value: { flow: { getDeviceTriggerCard: id => ({ trigger: async () => events.push(id) }) } } },
  });
  unit.getData = () => ({ subDeviceId });
  unit.isSubDevice = () => Boolean(subDeviceId);
  unit.hasCapability = () => true;
  unit.log = () => {};
  unit.error = err => { throw err; };
  unit.getCapabilityValue = key => values[key];
  unit.setCapabilityValue = async (key, value) => { values[key] = value; received.push([key, value]); };
  unit.setSettings = async patch => settings.push(patch);
  unit.registerCapabilityListener = (key, fn) => { handlers[key] = fn; };
  return { unit, sent, received, zclNode, handlers, settings, events };
}

for (const [id, manufacturer, channels] of profiles) {
  test(manufacturer + ' resolves only to the intended TS0601 profile', () => {
    const matches = app.drivers.filter(d => [].concat(d.zigbee?.manufacturerName).includes(manufacturer));
    assert.deepEqual(matches.map(d => d.id), [id]);
    assert.deepEqual(matches[0].zigbee.productId, ['TS0601']);
    assert.deepEqual(matches[0].zigbee.endpoints[1].clusters, [0,4,5,61184]);
  });
  if (channels === 1) continue;
  test(manufacturer + ' isolates all local reports and outgoing switch commands', async () => {
    const manifest = app.drivers.find(d => d.id === id);
    const tiles = [undefined, ...Object.keys(manifest.zigbee.devices)];
    assert.equal(tiles.length, channels);
    for (const [index, subId] of tiles.entries()) {
      const { unit, zclNode, sent, received, handlers } = setup(id, subId);
      await unit.onNodeInit({ zclNode });
      assert.deepEqual(sent, []);
      await handlers.onoff(true);
      await handlers.onoff(false);
      assert.deepEqual(sent, [[index+1, 1, '01'], [index+1, 1, '00']]);
      for (let dp = 1; dp <= channels; dp++) {
        await unit.processDatapoint({ dp, datatype: 1, length: 1, data: Buffer.from([1]) });
      }
      assert.deepEqual(received, [['onoff', true]]);
    }
  });
}

test('#1046 siren writes and feedback preserve the existing Flow edge', async () => {
  const { unit, zclNode, sent, received, handlers, events } = setup('siren');
  await unit.onNodeInit({ zclNode });
  await unit.sendAlarmVolume('2');
  await unit.sendAlarmDuration(60);
  await unit.sendAlarmTune('17');
  await handlers.onoff(true);
  await handlers.onoff(false);
  assert.deepEqual(sent, [[5,4,'02'], [7,2,'0000003c'], [21,4,'11'], [13,1,'01'], [13,1,'00']]);
  for (const value of [1,1,0]) await unit.processReporting({ dp: 13, datatype: 1, data: Buffer.from([value]) });
  await unit.processReporting({ dp: 15, datatype: 2, data: Buffer.from([0,0,0,83]) });
  assert.deepEqual(events, ['siren_alarm']);
  assert.deepEqual(received.at(-1), ['measure_battery', 83]);
});
