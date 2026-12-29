'use strict';

const { CLUSTER } = require('zigbee-clusters');
const TemperatureBatteryDevice = require('../temperature_probe_owon_ths317/device');

// #1676: _TZ3000_yupc0pb7 reports tenths of a percent on EP1.
// Keep this scale separate from TS0201 devices using hundredths.
class Th09zSensor extends TemperatureBatteryDevice {
  async onNodeInit() {
    await super.onNodeInit();
    this.registerCapability('measure_humidity', CLUSTER.RELATIVE_HUMIDITY_MEASUREMENT, {
      endpoint: 1,
      reportParser(raw) {
        return Number.isInteger(raw) && raw >= 0 && raw <= 1000 ? raw / 10 : null;
      },
      reportOpts: { configureAttributeReporting: { minInterval: 30, maxInterval: 3600, minChange: 10 } },
    });
  }
}

module.exports = Th09zSensor;
