'use strict';

const TuyaReadOnlySensor = require('../../lib/TuyaReadOnlySensor');

// #1586: exact ZY-M100-24GV3 / _TZE200_gkfbdvyx profile.
// DP1 is an enum (0 = clear, 1 = still presence, 2 = movement).
// DP103 is a four-byte value containing lux directly. No startup writes,
// distance scaling or settings from the older radar family are assumed.
class HaozeePresence extends TuyaReadOnlySensor {
  onEnumReport(dp, raw) {
    if (dp === 1 && (raw === 0 || raw === 1 || raw === 2)) {
      this.updateReading('alarm_generic', raw !== 0);
    }
  }

  onValueReport(dp, raw) {
    if (dp === 103 && Number.isInteger(raw) && raw >= 0) {
      this.updateReading('measure_luminance', raw);
    }
  }
}

module.exports = HaozeePresence;
