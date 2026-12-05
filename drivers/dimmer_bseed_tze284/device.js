'use strict';

const TuyaSpecificClusterDevice = require('../../lib/TuyaSpecificClusterDevice');
require('../../lib/TuyaSpecificCluster');
const reportedDatapoints = require('../../lib/tuyaReportedDatapoints');
const updateReportedValue = require('../../lib/updateReportedValue');

// #1600: exact BSEED EF00/ED00 dimmer, DP1 bool and DP2 0–1000.
class BseedDimmer extends TuyaSpecificClusterDevice {
  async onNodeInit({ zclNode }) {
    this._detachReports();
    const tuya = zclNode.endpoints[1].clusters.tuya;
    const onReport = frame => {
      for (const { dp, datatype, data } of reportedDatapoints(frame)) {
        if (dp === 1 && datatype === 1 && data.length === 1 && data[0] <= 1) {
          updateReportedValue(this, 'onoff', data[0] === 1);
        }
        if (dp === 2 && datatype === 2 && data.length === 4) {
          const raw = data.readUInt32BE();
          if (raw <= 1000) updateReportedValue(this, 'dim', raw / 1000);
        }
      }
    };
    this._reportCluster = tuya;
    this._reportHandler = onReport;
    tuya.on('reporting', onReport);
    tuya.on('response', onReport);
    this.registerCapabilityListener('onoff', async value => {
      if (typeof value !== 'boolean') throw new TypeError('Expected boolean on/off');
      return this._enqueueCommand(() => this.writeBool(1, value));
    });
    this.registerCapabilityListener('dim', async value => {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('Expected dim from 0 to 1');
      return this._enqueueCommand(async () => {
        // Off is a separate datapoint; do not overwrite the retained level.
        if (value === 0) return this.writeBool(1, false);
        // A report may lag behind the preceding Off command. Explicit On
        // makes positive dim independent of stale cached power state.
        await this.writeBool(1, true);
        return this.writeData32(2, Math.max(1, Math.round(value * 1000)));
      });
    });
  }

  _enqueueCommand(command) {
    const result = (this._commandTail || Promise.resolve()).then(command);
    // Propagate this failure to its caller, but let later commands proceed.
    this._commandTail = result.catch(() => {});
    return result;
  }

  _detachReports() {
    if (this._reportCluster && this._reportHandler) {
      this._reportCluster.removeListener('reporting', this._reportHandler);
      this._reportCluster.removeListener('response', this._reportHandler);
    }
    this._reportCluster = null;
    this._reportHandler = null;
  }

  onDeleted() {
    this._detachReports();
    return super.onDeleted();
  }
}

module.exports = BseedDimmer;
