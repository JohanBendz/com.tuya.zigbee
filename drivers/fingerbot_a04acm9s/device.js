'use strict';

const { CLUSTER } = require('zigbee-clusters');
const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');

// #1553: standard OnOff has been observed on this exact TS0001 variant.
// DP105 battery percentage is supported by exact upstream definitions.
// Preserve the device's configured mode; do not write Tuya settings, force
// click mode, synthesize Off, alternate commands or poll a sleepy device.
class FingerBotBasic extends TuyaReadOnlySensor {
  async onNodeInit({ zclNode }) {
    await super.onNodeInit({ zclNode });
    this.registerCapability('onoff', CLUSTER.ON_OFF, {
      endpoint: 1,
      getOpts: { getOnStart: false, getOnOnline: false },
      reportParser: value => typeof value === 'boolean' ? value : null,
    });
  }

  onEnumReport() {}

  onValueReport(dp, raw) {
    if (dp === 105 && Number.isInteger(raw) && raw >= 0 && raw <= 100) {
      this.updateReading('measure_battery', raw);
    }
  }
}

module.exports = FingerBotBasic;
