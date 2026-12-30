'use strict';

const IasBatterySensor = require('../../lib/IasBatterySensor');
const update = require('../../lib/updateReportedValue');
const datapoints = require('../../lib/tuyaReportedDatapoints');
require('../../lib/TuyaSpecificCluster');

class HS208Z extends IasBatterySensor {
  async onNodeInit({ zclNode }) {
    const clusters = zclNode.endpoints[1].clusters;
    this.initSensor(clusters, motion => update(this, 'alarm_motion', motion));

    const temperature = degrees => {
      if (degrees >= -40 && degrees <= 100) update(this, 'measure_temperature', degrees);
    };
    const humidity = percent => {
      if (percent >= 0 && percent <= 100) update(this, 'measure_humidity', percent);
    };
    this.listen(clusters.temperatureMeasurement, 'attr.measuredValue', raw => {
      if (Number.isInteger(raw)) temperature(raw / 100);
    });
    this.listen(clusters.relativeHumidity, 'attr.measuredValue', raw => {
      if (Number.isInteger(raw)) humidity(raw / 100);
    });

    // #1617 advertises ZCL 0x0400 up to 35442. DP11 is already in lux.
    // Prefer direct lux when both are reported in the same sampling burst.
    let lastDirectLux;
    this.listen(clusters.illuminanceMeasurement, 'attr.measuredValue', raw => {
      if (!Number.isInteger(raw) || raw < 0 || raw > 35442) return;
      if (lastDirectLux !== undefined && Date.now() - lastDirectLux < 5000) return;
      update(this, 'measure_luminance', raw === 0 ? 0 : Math.round(10 ** ((raw - 1) / 10000)));
    });

    const report = frame => {
      if (frame?.status != null && frame.status !== 0) return;
      for (const { dp, datatype, data } of datapoints(frame)) {
        if (datatype !== 2 || data.length !== 4) continue;
        const raw = data.readInt32BE();
        if (dp === 11 && raw >= 0 && raw < 0xffff) {
          lastDirectLux = Date.now();
          update(this, 'measure_luminance', raw);
        }
        if (dp === 110) temperature(raw / 10);
        if (dp === 111) humidity(raw);
      }
    };
    this.listen(clusters.tuya, 'reporting', report);
    this.listen(clusters.tuya, 'response', report);
  }
}

module.exports = HS208Z;
