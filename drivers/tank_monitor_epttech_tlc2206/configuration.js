'use strict';

// #1477. Raw DP2 measurements are cm. Only the two writable distances are mm.
const fields = new Map([
  ['low_limit', [8, 0, 100]],
  ['high_limit', [7, 0, 100]],
  ['height_mm', [19, 100, 3000]],
  ['full_mm', [21, 100, 2000]],
]);
const pairs = [[8, 7], [21, 19]];

function parseChanges(newSettings, changedKeys) {
  const values = new Map();
  for (const key of changedKeys) {
    if (!fields.has(key) || newSettings[key] === '') continue;
    const [dp, min, max] = fields.get(key);
    const input = newSettings[key];
    if (typeof input !== 'string' || !/^\d+$/.test(input)
        || Number(input) < min || Number(input) > max) {
      throw new RangeError(key + ' must be a whole number from ' + min + ' to ' + max);
    }
    values.set(dp, Number(input));
  }
  return values;
}

function planWrites(current, changes) {
  const writes = [];
  for (const [low, high] of pairs) {
    if (!changes.has(low) && !changes.has(high)) continue;
    const nextLow = changes.get(low) ?? current.get(low);
    const nextHigh = changes.get(high) ?? current.get(high);
    if (!(nextLow < nextHigh)) {
      throw new RangeError(low === 8 ? 'Low alarm must be below high alarm'
        : 'Full distance must be less than the installation height');
    }
    // Move the upper bound first only when the old bound blocks the new lower one.
    const order = nextLow >= current.get(high) ? [high, low] : [low, high];
    for (const dp of order) {
      if (changes.has(dp) && current.get(dp) !== changes.get(dp)) writes.push([dp, changes.get(dp)]);
    }
  }
  return writes;
}

class TankConfiguration {
  constructor(tuya) {
    this.tuya = tuya;
    this.sequence = 0;
  }

  close() {
    this.closed = true;
    this.cancel?.(new Error('Tank device disconnected'));
  }

  report(dp, raw) {
    if (!this.pending?.has(dp)) return;
    this.pending.delete(dp);
    this.values.set(dp, raw);
    if (this.pending.size === 0) this.finish();
  }

  // No startup polling. Collect only requested settings from fresh value reports.
  async query(dps) {
    if (this.closed) throw new Error('Tank device disconnected');
    this.pending = new Set(dps);
    this.values = new Map();
    let timer;
    try {
      const reports = new Promise((resolve, reject) => {
        this.finish = resolve;
        this.cancel = reject;
        timer = setTimeout(() => reject(new Error('Tank settings readback timed out')), 4000);
      });
      const request = Promise.resolve().then(() => {
        if (this.closed) throw new Error('Tank device disconnected');
        return this.tuya.dataQuery({}, { waitForResponse: false });
      });
      // Sending the request is not confirmation. A send failure rejects immediately.
      await Promise.race([reports, request.then(() => reports)]);
      return this.values;
    } finally {
      clearTimeout(timer);
      this.pending = this.cancel = this.finish = null;
    }
  }

  async save({ newSettings, changedKeys }) {
    if (this.busy) throw new Error('Another tank update is still running');
    const changes = parseChanges(newSettings, changedKeys);
    if (!changes.size) return;
    this.busy = true;
    let attempted = false;
    try {
      const required = pairs.filter(pair => pair.some(dp => changes.has(dp))).flat();
      const before = await this.query(required);
      for (const [dp, min, max] of fields.values()) {
        if (before.has(dp) && (!Number.isInteger(before.get(dp)) || before.get(dp) < min || before.get(dp) > max)) {
          throw new Error('Unexpected tank configuration value for DP' + dp);
        }
      }
      const writes = planWrites(before, changes);
      if (!writes.length) return;
      for (const [dp, value] of writes) {
        if (this.closed) throw new Error('Tank device disconnected');
        const data = Buffer.alloc(4);
        data.writeUInt32BE(value);
        attempted = true;
        await this.tuya.datapoint({
          status: 0, transid: this.sequence++ % 256, dp, datatype: 2, length: 4, data,
        }, { waitForResponse: false });
      }
      const after = await this.query(required);
      for (const dp of required) {
        if (after.get(dp) !== (changes.get(dp) ?? before.get(dp))) {
          throw new Error('Unexpected tank readback for DP' + dp);
        }
      }
    } catch (error) {
      if (attempted) throw new Error('Tank settings may be partially applied. ' + error.message);
      throw error;
    } finally {
      this.busy = false;
    }
  }
}

module.exports = TankConfiguration;
