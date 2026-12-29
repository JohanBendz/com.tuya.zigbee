'use strict';

const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');

// #1223: only the two exact TZE284 identities with direct DP5 temperature.
// DP3 measures soil moisture, not ambient RH. DP14 is battery state.
// No startup writes, unit changes, reads or settings.
class DirectSoilSensor extends TuyaReadOnlySensor {
  onEnumReport(dp, raw) {
    if (dp === 14 && raw >= 0 && raw <= 2) this.updateReading('alarm_battery', raw === 0);
  }

  onValueReport(dp, raw) {
    if (!Number.isInteger(raw)) return;
    if (dp === 5 && raw >= -273 && raw <= 100) this.updateReading('measure_temperature', raw);
    if (raw < 0 || raw > 100) return;
    if (dp === 3) this.updateReading('measure_humidity', raw);
    if (dp === 15) this.updateReading('measure_battery', raw);
  }
}

module.exports = DirectSoilSensor;
