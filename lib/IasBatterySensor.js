'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const update = require('./updateReportedValue');

// Only the single-tile, EP1 sensors in #1617 and #1621 use this contract.
class IasBatterySensor extends ZigBeeDevice {
  listen(cluster, event, callback) {
    cluster.on(event, callback);
    this._cleanup.push(() => cluster.removeListener(event, callback));
  }

  initSensor({ iasZone: zone, powerConfiguration }, alarm) {
    this._cleanup?.forEach(remove => remove());
    this._cleanup = [];
    const status = value => {
      if (typeof value?.alarm1 === 'boolean') alarm(value.alarm1);
    };
    const previousEnroll = zone.onZoneEnrollRequest;
    const previousNotify = zone.onZoneStatusChangeNotification;
    const enroll = () => zone.zoneEnrollResponse({ enrollResponseCode: 0, zoneId: 0 }).catch(this.error);
    const notify = ({ zoneStatus } = {}) => status(zoneStatus);
    zone.onZoneEnrollRequest = enroll;
    zone.onZoneStatusChangeNotification = notify;
    this._cleanup.push(() => {
      if (zone.onZoneEnrollRequest === enroll) zone.onZoneEnrollRequest = previousEnroll;
      if (zone.onZoneStatusChangeNotification === notify) zone.onZoneStatusChangeNotification = previousNotify;
    });
    this.listen(zone, 'attr.zoneStatus', status);
    this.listen(powerConfiguration, 'attr.batteryPercentageRemaining', raw => {
      if (Number.isInteger(raw) && raw >= 0 && raw <= 200) update(this, 'measure_battery', raw / 2);
    });
  }

  onDeleted() {
    this._cleanup?.forEach(remove => remove());
    return super.onDeleted();
  }
}

module.exports = IasBatterySensor;
