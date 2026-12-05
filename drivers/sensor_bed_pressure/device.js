'use strict';

const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');
const reportedDatapoints = require('../../lib/tuyaReportedDatapoints');

// #1403: compact, temporary, per-device diagnostics. Keep the existing
// capability decoder separate and unchanged. Never enable global ZCL debug.
const LOG_WINDOW_MS = 60_000;
const MAX_LOGS = 20;
const MAX_RECORDS = 12;
const MAX_HEX_BYTES = 32;
const hex = data => Buffer.isBuffer(data) ? data.subarray(0, MAX_HEX_BYTES).toString('hex') : null;
const integer = value => Number.isInteger(value) ? value : null;

function describeRecord({ dp, datatype, data }) {
  const record = { dp: integer(dp), type: integer(datatype), length: data.length, hex: hex(data) };
  if (data.length > MAX_HEX_BYTES) record.truncated = true;
  if (dp === 1 && datatype === 4 && data.length === 1 && data[0] <= 1) {
    record.occupied = data[0] === 0;
  } else if (dp === 4 && datatype === 2 && data.length === 4 && data.readInt32BE() >= 0 && data.readInt32BE() <= 100) {
    record.battery = data.readInt32BE();
  } else {
    record.ignored = dp === 1 || dp === 4 ? 'unexpected type, width or value' : 'unmapped DP';
  }
  return record;
}

class BedOccupancySensor extends TuyaReadOnlySensor {
  async onNodeInit({ zclNode }) {
    // Remove only our diagnostic listeners if initialization repeats.
    if (this._bedDiagnosticCluster) {
      for (const [event, listener] of this._bedDiagnosticListeners) {
        this._bedDiagnosticCluster.removeListener(event, listener);
      }
    }
    this.log('[#1403 bed] init: EP1 EF00 present=' + Boolean(zclNode.endpoints?.[1]?.clusters?.tuya));
    await super.onNodeInit({ zclNode });
    const tuya = zclNode.endpoints[1].clusters.tuya;
    this._bedDiagnosticCluster = tuya;
    this._bedDiagnosticWindow = { start: Date.now(), count: 0, suppressed: 0 };
    this._bedDiagnosticListeners = ['reporting', 'response'].map(event => {
      const listener = frame => this._logBedReport(event, frame);
      tuya.on(event, listener);
      return [event, listener];
    });
    this.log('[#1403 bed] ready: passive DP1/DP4 decoder');
  }

  _logBedReport(event, frame) {
    const now = Date.now();
    const window = this._bedDiagnosticWindow;
    if (now - window.start >= LOG_WINDOW_MS || now < window.start) {
      window.start = now;
      window.count = 0;
    }
    if (window.count >= MAX_LOGS) {
      window.suppressed += 1;
      return;
    }
    window.count += 1;
    const records = reportedDatapoints(frame);
    const summary = {
      event,
      transaction: integer(frame?.transid),
      records: records.slice(0, MAX_RECORDS).map(describeRecord),
    };
    if (records.length > MAX_RECORDS) summary.omittedRecords = records.length - MAX_RECORDS;
    if (!records.length) {
      summary.rejected = 'malformed frame';
      summary.first = { dp: integer(frame?.dp), type: integer(frame?.datatype), length: integer(frame?.length), hex: hex(frame?.data), payloadLength: Buffer.isBuffer(frame?.data) ? frame.data.length : null };
    }
    if (window.suppressed) {
      summary.suppressedFrames = window.suppressed;
      window.suppressed = 0;
    }
    this.log('[#1403 bed] ' + JSON.stringify(summary));
  }

  onEnumReport(dp, raw) {
    if (dp === 1 && raw <= 1) this.updateReading('alarm_generic', raw === 0);
  }

  onValueReport(dp, raw) {
    if (dp === 4 && raw >= 0 && raw <= 100) this.updateReading('measure_battery', raw);
  }
}

module.exports = BedOccupancySensor;
