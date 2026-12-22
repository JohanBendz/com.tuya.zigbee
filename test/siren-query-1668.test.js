'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function resolveHomey(request, ...args) {
  return request === 'homey' ? 'homey' : resolve.call(this, request, ...args);
};
require.cache.homey = { id: 'homey', loaded: true, exports: { Device: class {}, Driver: class {} } };
const { EventEmitter } = require('node:events');
const Siren = require('../drivers/sirentemphumidsensor/device');

test('#1668: incoming Tuya events cannot schedule more data queries', async () => {
  const timers = [];
  const queries = [];
  const replies = [];
  const writes = [];
  const values = {};
  const errors = [];
  const tuya = new EventEmitter();
  tuya.dataQuery = async args => {
    queries.push(args);
    tuya.emit('response', { dp: 105, datatype: 2, data: Buffer.from([0, 0, 0, 189]) });
  };
  tuya.timeSync = async ({ payload }) => replies.push(payload);
  const zclNode = { endpoints: { 1: { clusters: { tuya } } } };
  const device = Object.create(Siren.prototype);
  let onoff;
  Object.defineProperties(device, {
    homey: { value: {
      flow: { getDeviceTriggerCard: () => ({}) },
      setTimeout: (fn, delay) => timers.push({ fn, delay }),
    } },
    zclNode: { value: zclNode },
  });
  device.log = () => {};
  device.error = (...args) => errors.push(args);
  device.hasCapability = () => true;
  device.getSetting = () => 0;
  device.setCapabilityValue = async (id, value) => { values[id] = value; };
  device.writeBool = async (id, value) => writes.push([id, value]);
  device.registerCapabilityListener = (id, fn) => { if (id === 'onoff') onoff = fn; };
  const flush = () => new Promise(resolve => setImmediate(resolve));

  await device.onNodeInit({ zclNode });
  assert.deepEqual(timers.map(t => t.delay), [5000]);
  timers.shift().fn();
  await flush();
  assert.equal(queries.length, 1);
  assert.equal(values.measure_temperature, 18.9);

  for (let i = 0; i < 10; i++) {
    tuya.emit('timeSync', {});
    tuya.emit('mcuVersionResponse', { payload: Buffer.from([1]) });
    tuya.emit('reporting', { dp: 105, datatype: 2, data: Buffer.from([0, 0, 0, 190]) });
  }
  await flush();
  assert.equal(replies.length, 10);
  assert.ok(replies.every(payload => payload.length === 8));
  assert.equal(values.measure_temperature, 19);
  assert.equal(timers.length, 0);
  assert.equal(queries.length, 1);

  await onoff(true);
  assert.deepEqual(writes.at(-1), [104, true]);
  assert.deepEqual(timers.map(t => t.delay), [1200]);
  timers.shift().fn();
  await flush();
  assert.equal(queries.length, 2);
  assert.equal(timers.length, 0);
  assert.deepEqual(errors, []);
});
