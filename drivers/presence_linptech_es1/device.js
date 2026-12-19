'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const { CLUSTER } = require('zigbee-clusters');
const updateReportedValue = require('../../lib/updateReportedValue');

// #775: read only standard ZCL attribute reports from EP1 / E002.
// Parse the entire payload before applying a distance. Skip unknown layouts.
function distanceCentimetres(frame) {
  if (!Buffer.isBuffer(frame) || frame.length < 8) return;
  if (frame[0] !== 0x18 && frame[0] !== 0x08) return;
  if (frame[2] !== 0x0a) return;
  let distance;
  for (let offset = 3; offset < frame.length;) {
    if (frame.length - offset < 3) return;
    const id = frame.readUInt16LE(offset);
    const type = frame[offset + 2];
    const size = type === 0x21 ? 2 : [0x10, 0x20, 0x30].includes(type) ? 1 : 0;
    offset += 3;
    if (!size || offset + size > frame.length) return;
    if (id === 0xe00a) {
      if (type !== 0x21 || distance !== undefined) return;
      distance = frame.readUInt16LE(offset);
      if (distance === 0xffff) return;
    }
    offset += size;
  }
  return distance;
}

class LinptechPresence extends ZigBeeDevice {
  async onNodeInit({ zclNode, node }) {
    this._detach?.();
    const zone = zclNode.endpoints[1].clusters[CLUSTER.IAS_ZONE.NAME];
    const status = value => {
      if (typeof value?.alarm1 === 'boolean') updateReportedValue(this, 'alarm_generic', value.alarm1);
    };
    const previousEnroll = zone.onZoneEnrollRequest;
    const previousNotify = zone.onZoneStatusChangeNotification;
    const enroll = () => zone.zoneEnrollResponse({ enrollResponseCode: 0, zoneId: 0 }).catch(this.error);
    const notify = ({ zoneStatus } = {}) => status(zoneStatus);
    zone.onZoneEnrollRequest = enroll;
    zone.onZoneStatusChangeNotification = notify;
    zone.on('attr.zoneStatus', status);

    // Keep the new attribute local to these two identities. All frames,
    // including E002, retain the SDK's original dispatcher and metadata.
    const original = node.handleFrame;
    const observe = (ep, cluster, frame, meta) => {
      if (ep === 1 && cluster === 0xe002) {
        const cm = distanceCentimetres(frame);
        if (cm !== undefined) updateReportedValue(this, 'target_distance', cm / 100);
      }
      return original.call(node, ep, cluster, frame, meta);
    };
    node.handleFrame = observe;
    this._detach = () => {
      if (node.handleFrame === observe) node.handleFrame = original;
      if (zone.onZoneEnrollRequest === enroll) zone.onZoneEnrollRequest = previousEnroll;
      if (zone.onZoneStatusChangeNotification === notify) zone.onZoneStatusChangeNotification = previousNotify;
      zone.removeListener('attr.zoneStatus', status);
    };
  }

  onDeleted() {
    this._detach?.();
    return super.onDeleted();
  }
}

module.exports = LinptechPresence;
