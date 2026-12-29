'use strict';

const reportedDatapoints = require('../../lib/tuyaReportedDatapoints');

// #1479 / #1587: V9BZ appVersion 74 echoed DP16 values 205 and 210.
const manufacturer = '_TZE204_wc2w9t1s';
function matches(device, node) {
  const identity = node?.manufacturerName || device.node?.manufacturerName;
  if (identity) return identity === manufacturer;
  try {
    return device.getSetting?.('zb_manufacturer_name') === manufacturer;
  } catch {
    return false;
  }
}

// #1587: DP18/19 = 50/350 and the physical control advances by half a degree.
const targetOptions = { min: 5, max: 35, step: 0.5 };
function validTarget(value) {
  return Number.isFinite(value) && value >= targetOptions.min && value <= targetOptions.max
    && Number.isInteger(value / targetOptions.step);
}

function encodeTarget(value) {
  if (!validTarget(value)) throw new RangeError('Invalid V9BZ target temperature');
  return value * 10;
}

function valid({ dp, datatype, data }) {
  if (dp === 1 || dp === 40) return datatype === 1 && data.length === 1 && data[0] <= 1;
  if (dp === 2) return datatype === 4 && data.length === 1 && data[0] <= 1;
  if (dp === 16 || dp === 24) {
    if (datatype !== 2 || data.length !== 4) return false;
    const raw = data.readInt32BE();
    if (dp === 16) return validTarget(raw / 10);
    return raw >= -2731 && raw < 0x7fff;
  }
  return true; // No capability mapping. Preserve the existing log limiter.
}

function records(frame) {
  // V9BZ uses both prefix bytes as a sequence number. The shared cluster
  // calls the high byte "status" (68, 79 and 82 observed on real devices).
  const all = reportedDatapoints(frame);
  return all.every(valid) ? all : [];
}

module.exports = { matches, targetOptions, encodeTarget, records };
