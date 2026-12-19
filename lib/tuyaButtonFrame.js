'use strict';

// Only for the verified four-byte cluster-6 Tuya gesture format. A standard
// OnOff command following the gesture must continue to the ZCL dispatcher.
function gestureBytes(frame) {
  const data = Buffer.isBuffer(frame)
    ? frame
    : frame?.type === 'Buffer' && Array.isArray(frame.data) ? frame.data : null;
  if (!data || data.length !== 4) return null;
  for (let i = 0; i < data.length; i++) {
    if (!Number.isInteger(data[i]) || data[i] < 0 || data[i] > 255) return null;
  }
  if ((data[0] & 0x07) !== 0x01 || data[2] !== 0xfd || data[3] > 2) return null;
  return data;
}

// One entry per endpoint, per initialization. The #1026 trigger series span
// ~1400 ms. Only an identical command including the transaction number can
// match. Never extend the interval on a retry or silence other gestures.
function createReplayCheck(now = Date.now) {
  const last = new Map();
  return (endpoint, data) => {
    const time = now();
    const previous = last.get(endpoint);
    const signature = data[0] * 65536 + data[1] * 256 + data[3];
    if (previous && previous.signature === signature
        && time >= previous.time && time - previous.time <= 1500) return true;
    last.set(endpoint, { time, signature });
    return false;
  };
}

function installWallButtons(node, count, onGesture) {
  const original = node.handleFrame;
  const repeated = createReplayCheck();
  const handler = (ep, cluster, frame, meta) => {
    const data = cluster === 6 && Number.isInteger(ep) && ep >= 1 && ep <= count
      ? gestureBytes(frame) : null;
    if (!data) return original?.call(node, ep, cluster, frame, meta);
    if (!repeated(ep, data)) return onGesture(ep, { type: 'Buffer', data });
  };
  node.handleFrame = handler;
  return () => {
    if (node.handleFrame === handler) node.handleFrame = original;
  };
}

module.exports = { gestureBytes, createReplayCheck, installWallButtons };
