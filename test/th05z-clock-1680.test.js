'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { ZCLNode } = require('zigbee-clusters');
const base = require.resolve('../lib/TuyaSpecificClusterDevice');
require.cache[base] = { id: base, filename: base, loaded: true, exports: class {} };
const Dedicated = require('../drivers/temphumidsensor_vvmbj46n/device');
const Legacy = require('../drivers/temphumidsensor4/device');
delete require.cache[base];

const manufacturerName = '_TZE200_vvmbj46n';
const identity = { manufacturerName, productId: 'TS0601' };

async function setup(Device, nodeInfo, settings = {}) {
  const node = new EventEmitter();
  node.endpointDescriptors = [{ endpointId: 1, inputClusters: [61184], outputClusters: [] }];
  const sent = [];
  node.sendFrame = async (...args) => { sent.push(args); };
  const zclNode = new ZCLNode(node);
  const clusters = zclNode.endpoints[1].clusters;
  clusters.basic = { readAttributes: async () => ({ manufacturerName: settings.basic }) };
  const device = new Device();
  const errors = [];
  device.error = (...args) => errors.push(args);
  device.log = () => {};
  device.homey = { clock: { getTimezone: () => 'Europe/Stockholm' } };
  device.hasCapability = () => true;
  device.getSetting = key => settings[key];
  const init = () => device.onNodeInit({ node: nodeInfo, zclNode });
  await init();
  const request = async () => {
    await node.handleFrame(1, 61184, Buffer.from('1901240000', 'hex'), {});
    await new Promise(resolve => setImmediate(resolve));
  };
  return { device, init, request, sent, errors, tuya: clusters.tuya };
}

test('#1680 EP1 request returns UTC and Homey wall time across midnight and DST', async () => {
  const { device, sent, request, errors } = await setup(Dedicated, identity);
  assert.equal(sent.length, 0);
  const RealDate = Date;
  try {
    for (const [iso, offset] of [
      ['2026-12-31T23:00:00Z', 3600],
      ['2026-03-29T00:59:59Z', 3600],
      ['2026-03-29T01:00:00Z', 7200],
      ['2026-10-25T01:00:00Z', 3600],
    ]) {
      const ms = RealDate.parse(iso);
      global.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [ms])); }
        static now() { return ms; }
      };
      await request();
      assert.deepEqual(errors, []);
      assert.equal(sent.length, 1);
      const [ep, cluster, frame] = sent.shift();
      assert.equal(ep, 1);
      assert.equal(cluster, 61184);
      assert.equal(frame.length, 13);
      assert.equal(frame[2], 0x24);
      assert.equal(frame.readUInt16LE(3), 8);
      assert.equal(frame.readUInt32BE(5), ms / 1000);
      assert.equal(frame.readUInt32BE(9), ms / 1000 + offset);
    }
  } finally {
    global.Date = RealDate;
    device.onDeleted();
  }
});

test('#1680 legacy interview and Basic fallback, no duplicated or stale clock listener', async () => {
  for (const settings of [{ zb_manufacturer_name: manufacturerName }, { basic: manufacturerName }]) {
    const { device, init, tuya, sent, request } = await setup(Legacy, {}, settings);
    await init();
    assert.equal(tuya.listenerCount('timeSync'), 1);
    await request();
    assert.equal(sent.length, 1);
    device.onDeleted();
    assert.equal(tuya.listenerCount('timeSync'), 0);
  }
});

test('#1680 no clock writes on other profiles, unknown identities or ordinary reports', async () => {
  for (const info of [{}, { ...identity, manufacturerName: '_TZE284_vvmbj46n' },
    { ...identity, productId: 'TY0201' }]) {
    const { request, sent, tuya } = await setup(Legacy, info);
    assert.equal(tuya.listenerCount('timeSync'), 0);
    await request();
    assert.deepEqual(sent, []);
  }
  const { tuya, sent } = await setup(Dedicated, identity);
  tuya.emit('reporting', { dp: 99, datatype: 2, data: [0, 0, 0, 1] });
  assert.deepEqual(sent, []);
});

test('#1680 overlapping requests share one send and a failed send allows the next request', async () => {
  const { device, errors } = await setup(Dedicated, identity);
  let attempts = 0;
  const fake = { async timeSync() {
    if (++attempts === 1) throw new Error('device asleep');
  } };
  const reply = () => device.replyToTh05zClock(fake);
  await Promise.all([reply(), reply()]);
  assert.equal(attempts, 1);
  assert.equal(errors.length, 1);
  await reply();
  assert.equal(attempts, 2);
});
