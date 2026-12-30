'use strict';

const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');

// #1595: exact _TZE284_1wnh8bqp / TS0601, DP1 tenths of a degree,
// DP2 whole percent RH, DP3 low/medium/high battery enum (not percentage).
// Passive reports only; no speculative query, unit change or startup writes.
class ZTH11TemperatureHumidity extends TuyaReadOnlySensor {
  onEnumReport(dp, raw) {
    if (dp === 3 && raw >= 0 && raw <= 2) this.updateReading('alarm_battery', raw === 0);
  }

  onValueReport(dp, raw) {
    if (!Number.isInteger(raw)) return;
    if (dp === 1 && raw >= -2731 && raw <= 1000) this.updateReading('measure_temperature', raw / 10);
    if (dp === 2 && raw >= 0 && raw <= 100) this.updateReading('measure_humidity', raw);
  }
}

module.exports = ZTH11TemperatureHumidity;
