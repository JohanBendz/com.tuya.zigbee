'use strict';

const TuyaSharedEndpointDevice = require('../../lib/TuyaSharedEndpointDevice');
const reportedDatapoints = require('../../lib/tuyaReportedDatapoints');
const TankConfiguration = require('./configuration');
const states = ['normal', 'low', 'high'];

class EpttechTankMonitor extends TuyaSharedEndpointDevice {
  async onNodeInit(args) {
    this.configSession?.close();
    this.configSession = new TankConfiguration(args.zclNode.endpoints[1].clusters.tuya);
    this.pending = new Map();
    const session = this.configSession;
    this.listenForReports(args.zclNode.endpoints[1].clusters.tuya, frame => {
      if (session.closed || (frame.status != null && frame.status !== 0)) return;
      for (const { dp, datatype, data } of reportedDatapoints(frame)) {
        if (datatype === 4 && data.length === 1) this.onEnumReport(dp, data[0]);
        if (datatype === 2 && data.length === 4) this.onValueReport(dp, data.readInt32BE());
      }
    });
  }

  onSettings(changes) {
    if (!this.configSession) throw new Error('Wait for the tank monitor to connect');
    return this.configSession.save(changes);
  }

  onDeleted() {
    this.configSession?.close();
    return super.onDeleted();
  }

  onEnumReport(dp, raw) {
    if (dp === 1 && raw < states.length) this.updateReading('tank_state', states[raw]);
  }

  onValueReport(dp, raw) {
    this.configSession.report(dp, raw);
    if (dp === 2 && raw >= 0 && raw <= 400) this.updateReading('liquid_level', raw);
    if (dp === 22 && raw >= 0 && raw <= 100) this.updateReading('liquid_level_fill', raw);
  }

  // The unit reports continuously. Keep only the newest reading while a
  // Homey update is pending, independent for each of the three capabilities.
  async updateReading(id, value) {
    if (this.pending.has(id)) {
      this.pending.set(id, value);
      return;
    }
    if (this.getCapabilityValue(id) === value) return;
    this.pending.set(id, value);
    try {
      do {
        value = this.pending.get(id);
        try {
          await this.setCapabilityValue(id, value);
        } catch (error) {
          this.error('Tank capability update failed', id, error);
        }
      } while (this.pending.get(id) !== value);
    } finally {
      this.pending.delete(id);
    }
  }
}

module.exports = EpttechTankMonitor;
