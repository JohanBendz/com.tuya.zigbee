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

// Constrain the candidate to Homey's existing target_temperature bounds.
// The V9BZ's own configurable min/max and actual step still need field checks.
function encodeTarget(value) {
  if (!Number.isFinite(value) || value < 4 || value > 35 || !Number.isInteger(value * 10)) {
    throw new RangeError('Invalid V9BZ target temperature');
  }
  return value * 10;
}

function valid({ dp, datatype, data }) {
  if (dp === 1 || dp === 40) return datatype === 1 && data.length === 1 && data[0] <= 1;
  if (dp === 2) return datatype === 4 && data.length === 1 && data[0] <= 1;
  if (dp === 16 || dp === 24) {
    if (datatype !== 2 || data.length !== 4) return false;
    const raw = data.readInt32BE();
    if (dp === 16) return raw >= 40 && raw <= 350;
    return raw >= -2731 && raw < 0x7fff;
  }
  return true; // No capability mapping. Preserve the existing log limiter.
}

function records(frame) {
  if (frame?.status != null && frame.status !== 0) return [];
  const all = reportedDatapoints(frame);
  return all.every(valid) ? all : [];
}

module.exports = { matches, encodeTarget, records };
