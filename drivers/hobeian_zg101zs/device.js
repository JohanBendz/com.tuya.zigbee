'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const updateReportedValue = require('../../lib/updateReportedValue');
const actions = ['single', 'double', 'long'];

function getAction(frame) {
  const data = Buffer.isBuffer(frame) ? frame
    : frame?.type === 'Buffer' && Array.isArray(frame.data) ? frame.data : null;
  if (!data || data.length !== 4) return null;
  for (let i = 0; i < data.length; i++) {
    if (!Number.isInteger(data[i]) || data[i] < 0 || data[i] > 255) return null;
  }
  // Existing Tuya 0xFD action convention: cluster-specific, no manufacturer header.
  if ((data[0] & 0x07) !== 1 || data[2] !== 0xfd) return null;
  return actions[data[3]] || null;
}

class HobeianZG101ZS extends ZigBeeDevice {
  async onNodeInit({ zclNode, node }) {
    this._cleanupRemote();
    const original = node.handleFrame;
    this._remoteNode = node;
    this._originalFrame = original;
    const handler = (ep, cluster, frame, meta) => {
      if (this._frameHandler === handler && Number.isInteger(ep) && ep >= 1 && ep <= 4 && cluster === 6) {
        const action = getAction(frame);
        if (action) return this._triggerButton(ep, action);
      }
      if (typeof original === 'function') return original.call(node, ep, cluster, frame, meta);
    };
    this._frameHandler = handler;
    node.handleFrame = handler;

    // Passive standard half-percent reports only. Do not configure reporting
    // or poll this sleepy remote (known TS0044 family network/battery issues).
    const power = zclNode.endpoints?.[1]?.clusters?.powerConfiguration;
    if (power) {
      const listener = raw => {
        if (this._batteryListener === listener && Number.isInteger(raw) && raw >= 0 && raw <= 200) {
          updateReportedValue(this, 'measure_battery', Math.round(raw / 2));
        }
      };
      this._batteryCluster = power;
      this._batteryListener = listener;
      power.on('attr.batteryPercentageRemaining', listener);
    }
  }

  async _triggerButton(ep, action) {
    try {
      await this.driver.buttonTrigger.trigger(this, {}, { button: 'button' + ep, action });
    } catch (error) {
      this.error('ZG-101ZS Flow trigger failed', error);
    }
  }

  _cleanupRemote() {
    if (this._remoteNode && this._remoteNode.handleFrame === this._frameHandler) {
      this._remoteNode.handleFrame = this._originalFrame;
    }
    this._remoteNode = null;
    this._originalFrame = null;
    this._frameHandler = null;
    if (this._batteryCluster && this._batteryListener) {
      this._batteryCluster.removeListener('attr.batteryPercentageRemaining', this._batteryListener);
    }
    this._batteryCluster = null;
    this._batteryListener = null;
  }

  async onUninit() {
    this._cleanupRemote();
    if (typeof super.onUninit === 'function') await super.onUninit();
  }

  onDeleted() {
    this._cleanupRemote();
    return super.onDeleted();
  }
}

module.exports = HobeianZG101ZS;
