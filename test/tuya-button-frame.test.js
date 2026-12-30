'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const buttons = require('../lib/tuyaButtonFrame');

test('replay check is per endpoint, bounded from first receipt and resets on clock rollback', () => {
  let time = 0;
  const repeated = buttons.createReplayCheck(() => time);
  const bytes = [0x11, 42, 0xfd, 0];
  assert.equal(repeated(1, bytes), false);
  time = 700;
  assert.equal(repeated(1, bytes), true);
  assert.equal(repeated(2, bytes), false);
  time = 1400;
  assert.equal(repeated(1, bytes), true);
  time = 1501;
  assert.equal(repeated(1, bytes), false);
  time = 10;
  assert.equal(repeated(1, bytes), false);
  assert.equal(repeated(1, [0x19, 42, 0xfd, 0]), false);
});

async function setup(id, manufacturerName) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'drivers', id, 'device.js'), 'utf8');
  const events = [];
  const forwarded = [];
  const node = { manufacturerName, handleFrame(...args) {
    assert.equal(this, node);
    forwarded.push(args);
    return 'original';
  } };
  const original = node.handleFrame;
  class Stub {
    constructor() {
      this.homey = { zigbee: { getNode: async () => node } };
      this.driver = { buttonTrigger: { trigger: async (device, tokens, state) => {
        events.push(state.action);
      } } };
    }
    log() {}
    onDeleted() {}
  }
  const mod = {};
  vm.runInNewContext(src, { module: mod, require(name) {
    if (name === 'homey-zigbeedriver') return { ZigBeeDevice: Stub };
    if (name === '../../lib/tuyaButtonFrame') return buttons;
    throw new Error(name);
  } });
  const device = new mod.exports();
  const init = () => device.onNodeInit({ zclNode: { endpoints: { 1: { clusters: {} } } } });
  await init();
  return { node, original, forwarded, events, device, init };
}

for (const [id, exact, last, firstLabel, lastLabel] of [
  ['wall_remote_2_gang', '_TZ3000_tzvbimpq', 2, 'left', 'right'],
  ['wall_remote_4_gang_3', '_TZ3000_wkai4ga5', 4, 'leftUp', 'rightDown'],
]) {
  test(exact + ' accepts single frames, suppresses replays and preserves routing', async () => {
    const { node, events, forwarded, original, device, init } = await setup(id, exact);
    for (const tsn of [254, 255, 0, 1]) {
      const frame = Buffer.from([17, tsn, 253, 0]);
      await node.handleFrame(1, 6, frame);
      await node.handleFrame(1, 6, frame.toJSON());
    }
    assert.deepEqual(events, Array(4).fill(firstLabel + '-oneClick'));
    await node.handleFrame(last, 6, Buffer.from([17, 1, 253, 0]));
    await node.handleFrame(last, 6, Buffer.from([17, 1, 253, 1]));
    await node.handleFrame(last, 6, Buffer.from([17, 1, 253, 2]));
    assert.deepEqual(events.slice(4), ['oneClick','twoClicks','longPress'].map(a => lastLabel + '-' + a));
    const meta = { linkQuality: 40 };
    for (const [ep, cl, bytes] of [[1,6,[17,2,2]], [1,6,[17,3,253,9]], [last+1,6,[17,4,253,1]], [1,1,[17,5,253,0]]]) {
      const frame = Buffer.from(bytes);
      assert.equal(await node.handleFrame(ep, cl, frame, meta), 'original');
      assert.equal(forwarded.at(-1)[2], frame);
      assert.equal(forwarded.at(-1)[3], meta);
    }
    assert.equal(events.length, 7);
    assert.equal(forwarded.length, 4);
    await init();
    await node.handleFrame(last, 6, Buffer.from([17, 1, 253, 2]));
    assert.equal(events.length, 8);
    device.onDeleted();
    assert.equal(node.handleFrame, original);
  });

  test(id + ' other manufacturer IDs keep alternating behaviour', async () => {
    const manifest = require('../drivers/' + id + '/driver.compose.json');
    for (const other of manifest.zigbee.manufacturerName.filter(m => m !== exact)) {
      const { node, events } = await setup(id, other);
      for (const tsn of [1,2,3,4]) await node.handleFrame(1, 6, Buffer.from([17,tsn,253,0]));
      assert.equal(events.length, 2, other);
    }
  });
}
