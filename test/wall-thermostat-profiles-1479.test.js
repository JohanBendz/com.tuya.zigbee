'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveFilename(request, parent, isMain, options) {
  if (request === 'homey') return 'homey';
  return originalResolve.call(this, request, parent, isMain, options);
};
require.cache.homey = {
  id: 'homey',
  filename: 'homey',
  loaded: true,
  exports: {
    Device: class Device {},
    Driver: class Driver {},
  },
};

const Device = require('../drivers/wall_thermostat/device');
const driverCompose = require('../drivers/wall_thermostat/driver.compose.json');

const LEGACY_MANUFACTURERS = ['_TZE200_aoclfnxz', '_TZE204_aoclfnxz', '_TZE200_2ekuz3dz'];
const WC2W9T1S = '_TZE204_wc2w9t1s';
const DATA_QUERY_INTERVAL = 5 * 60 * 1000;

function valueDp(dp, raw) {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(raw >>> 0, 0);
  return { status: 0, transid: 1, dp, datatype: 2, length: 4, data };
}

function makeDevice({ manufacturerName, node } = {}) {
  const device = Object.create(Device.prototype);
  device.values = new Map();
  device.listeners = {};
  device.handlers = {};
  device.writes = [];
  device.queries = 0;
  device.intervals = [];
  device.cleared = [];
  device.logs = [];
  device._transactionID = 0;
  device.log = (...args) => device.logs.push(args);
  device.error = (...args) => device.logs.push(['error', ...args]);
  device.getSetting = key => (key === 'zb_manufacturer_name' ? manufacturerName : undefined);
  device.hasCapability = () => true;
  device.addCapability = async () => {};
  device.registerCapabilityListener = (id, listener) => {
    device.listeners[id] = listener;
  };
  device.setCapabilityValue = async (id, value) => {
    device.values.set(id, value);
  };
  device.homey = {
    setInterval(fn, ms) {
      const handle = { fn, ms };
      device.intervals.push(handle);
      return handle;
    },
    clearInterval(handle) {
      device.cleared.push(handle);
    },
  };
  const tuya = {
    async datapoint(frame) {
      device.writes.push(frame);
    },
    async dataQuery() {
      device.queries += 1;
    },
    on(event, handler) {
      device.handlers[event] = handler;
    },
    removeAllListeners() {},
  };
  const zclNode = {
    endpoints: { 1: { clusters: { tuya }, removeAllListeners() {} } },
    removeAllListeners() {},
  };
  device.zclNode = zclNode;
  return { device, init: () => device.onNodeInit({ zclNode, node }) };
}

async function setTargetTemperature(device, value) {
  device.writes.length = 0;
  await device.listeners.target_temperature(value);
  assert.equal(device.writes.length, 1);
  assert.equal(device.writes[0].dp, 16);
  return device.writes[0].data.readUInt32BE(0);
}

test('wall_thermostat keeps one driver and adds _TZE204_wc2w9t1s / TS0601', () => {
  assert.deepEqual(driverCompose.zigbee.manufacturerName, [...LEGACY_MANUFACTURERS, WC2W9T1S]);
  assert.deepEqual(driverCompose.zigbee.productId, ['TS0601']);
});

test('profiles: only _TZE204_wc2w9t1s scales DP16, unknown identities keep the legacy profile', () => {
  for (const manufacturer of [...LEGACY_MANUFACTURERS, undefined, '', '_TZE204_unknown']) {
    const profile = Device.resolveProfile(manufacturer);
    assert.equal(profile.id, 'bht002', String(manufacturer));
    assert.equal(profile.targetTemperatureScale, 1);
    assert.equal(profile.multiDatapointFrames, false);
    assert.equal(profile.dataQueryInterval, 0);
  }
  const profile = Device.resolveProfile(WC2W9T1S);
  assert.equal(profile.id, 'wc2w9t1s');
  assert.equal(profile.targetTemperatureScale, 10);
  assert.equal(profile.multiDatapointFrames, true);
  assert.equal(profile.dataQueryInterval, DATA_QUERY_INTERVAL);
});

for (const manufacturer of LEGACY_MANUFACTURERS) {
  test(`${manufacturer}: DP16 stays raw, DP24 is divided by 10, no polling`, async () => {
    const { device, init } = makeDevice({ manufacturerName: manufacturer });
    await init();

    assert.equal(await setTargetTemperature(device, 21), 21);
    assert.equal(await setTargetTemperature(device, 35), 35);

    await device.handlers.reporting(valueDp(16, 21));
    assert.equal(device.values.get('target_temperature'), 21);
    await device.handlers.response(valueDp(16, 5));
    assert.equal(device.values.get('target_temperature'), 5);

    await device.handlers.reporting(valueDp(24, 235));
    assert.equal(device.values.get('measure_temperature'), 23.5);

    assert.equal(device.intervals.length, 0);
    assert.equal(device.queries, 0);
  });
}

test('legacy profile does not split Tuya frames', async () => {
  const { device, init } = makeDevice({ manufacturerName: '_TZE204_aoclfnxz' });
  await init();
  const seen = [];
  device.processDataPoint = async data => seen.push(data);

  const frame = valueDp(16, 21);
  frame.data = Buffer.concat([frame.data, Buffer.from([24, 2, 0, 4, 0, 0, 0, 235])]);
  await device.handlers.reporting(frame);

  assert.deepEqual(seen, [frame]);
});

test(`${WC2W9T1S}: DP16 is written x10 and read /10, DP24 is divided by 10`, async () => {
  const { device, init } = makeDevice({ manufacturerName: WC2W9T1S });
  await init();

  assert.equal(await setTargetTemperature(device, 21), 210);
  assert.equal(await setTargetTemperature(device, 21.5), 215);
  assert.equal(await setTargetTemperature(device, 5), 50);

  await device.handlers.reporting(valueDp(16, 215));
  assert.equal(device.values.get('target_temperature'), 21.5);
  await device.handlers.response(valueDp(16, 350));
  assert.equal(device.values.get('target_temperature'), 35);

  await device.handlers.reporting(valueDp(24, 198));
  assert.equal(device.values.get('measure_temperature'), 19.8);
});

test(`${WC2W9T1S}: profile falls back to the Zigbee node identity`, async () => {
  const { device, init } = makeDevice({ node: { manufacturerName: WC2W9T1S } });
  await init();
  assert.equal(device.profile.id, 'wc2w9t1s');
  assert.equal(await setTargetTemperature(device, 22), 220);
});

test(`${WC2W9T1S}: a frame with several datapoints updates every capability`, async () => {
  const { device, init } = makeDevice({ manufacturerName: WC2W9T1S });
  await init();

  const frame = valueDp(16, 225);
  frame.data = Buffer.concat([
    frame.data,
    Buffer.from([24, 2, 0, 4, 0, 0, 0, 212]), // DP24 value 212
    Buffer.from([1, 1, 0, 1, 1]), // DP1 bool true
    Buffer.from([40, 1, 0, 1, 0]), // DP40 bool false
    Buffer.from([2, 4, 0, 5, 1]), // truncated: ignored
  ]);
  await device.handlers.reporting(frame);

  assert.equal(device.values.get('target_temperature'), 22.5);
  assert.equal(device.values.get('measure_temperature'), 21.2);
  assert.equal(device.values.get('onoff'), true);
  assert.equal(device.values.get('child_lock'), false);
  assert.equal(device.values.has('thermostat_programming'), false);
  assert.ok(device.logs.some(([message]) => message === 'Truncated Tuya datapoint ignored'));
});

test(`${WC2W9T1S}: datapoints are queried at init and every 5 minutes, interval is cleared`, async () => {
  for (const teardown of ['onUninit', 'onDeleted']) {
    const { device, init } = makeDevice({ manufacturerName: WC2W9T1S });
    await init();

    assert.equal(device.queries, 1);
    assert.equal(device.intervals.length, 1);
    assert.equal(device.intervals[0].ms, DATA_QUERY_INTERVAL);
    await device.intervals[0].fn();
    assert.equal(device.queries, 2);

    await device[teardown]();
    assert.deepEqual(device.cleared, [device.intervals[0]], teardown);
    await device[teardown]();
    assert.equal(device.cleared.length, 1, teardown + ' clears only once');
  }
});

test(`${WC2W9T1S}: a failing dataQuery is logged and does not throw`, async () => {
  const { device, init } = makeDevice({ manufacturerName: WC2W9T1S });
  device.zclNode.endpoints[1].clusters.tuya.dataQuery = async () => {
    throw new Error('timeout');
  };
  await init();
  await device.intervals[0].fn();
  assert.ok(device.logs.some(([message]) => message === 'Failed to send Tuya dataQuery'));
});
