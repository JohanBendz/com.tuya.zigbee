'use strict';

const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');

// #1528 exact _TZE204_yvx5lh6k profile. Physical EF00 reports and
// upstream definition support these mappings. VOC scaling is unresolved;
// this is not the PM2.5 air-box profile. No startup queries or writes.
class DellxAirMonitor extends TuyaReadOnlySensor {
  onEnumReport() {}

  onValueReport(dp, raw) {
    if (!Number.isInteger(raw)) return;
    switch (dp) {
      case 2:
        if (raw >= 0 && raw <= 1000000) this.updateReading('measure_co2', raw);
        break;
      case 18:
        if (raw >= -2731 && raw <= 1000) this.updateReading('measure_temperature', raw / 10);
        break;
      case 19:
        if (raw >= 0 && raw <= 1000) this.updateReading('measure_humidity', raw / 10);
        break;
      case 22:
        if (raw >= 0) this.updateReading('measure_formaldehyde', raw / 1000);
        break;
    }
  }
}

module.exports = DellxAirMonitor;
