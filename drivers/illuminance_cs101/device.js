'use strict';

const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');

// #567: CS101 / _TZE284_aaeasoll reports direct lux and battery percentage.
// No logarithmic ZCL lux conversion, interval writes or time requests.
class CS101Illuminance extends TuyaReadOnlySensor {
  onEnumReport() {}

  onValueReport(dp, raw) {
    if (!Number.isInteger(raw) || raw < 0) return;
    if (dp === 2) this.updateReading('measure_luminance', raw);
    if (dp === 4 && raw <= 100) this.updateReading('measure_battery', raw);
  }
}

module.exports = CS101Illuminance;
