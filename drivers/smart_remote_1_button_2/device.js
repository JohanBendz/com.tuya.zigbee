'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const updateReportedValue = require('../../lib/updateReportedValue');

const actions = ['oneClick', 'twoClicks', 'longPress'];

function getButtonAction(frame) {
  const data = Buffer.isBuffer(frame)
    ? frame
    : frame?.type === 'Buffer' && Array.isArray(frame.data) ? frame.data : null;

  // #1026 captures contain a standard three-byte ZCL header and one action
  // byte. The following OnOff command is a separate frame, not another gesture.
  if (!data || data.length !== 4) return null;
  for (let i = 0; i < data.length; i++) {
    if (!Number.isInteger(data[i]) || data[i] < 0 || data[i] > 255) return null;
  }
  // Cluster-specific, no manufacturer header, Tuya action command 0xFD.
  if ((data[0] & 0x07) !== 0x01 || data[2] !== 0xfd) return null;
  return actions[data[3]] || null;
}

class smart_remote_1b_2 extends ZigBeeDevice {
  async onNodeInit({ zclNode }) {
    const node = await this.homey.zigbee.getNode(this);
    this._restoreFrameHandler();
    const originalHandleFrame = node.handleFrame;

    this._frameNode = node;
    this._originalHandleFrame = originalHandleFrame;
    this._frameHandler = (endpointId, clusterId, frame, meta) => {
      if (endpointId === 1 && clusterId === 6) {
        const handled = this.buttonCommandParser(frame);
        if (handled !== null) return handled;
      }
      // Keep normal ZCL dispatch for reports, standard follow-ups and all
      // unrelated traffic. Never replace the SDK's handler for those frames.
      if (typeof originalHandleFrame === 'function') {
        return originalHandleFrame.call(node, endpointId, clusterId, frame, meta);
      }
    };
    node.handleFrame = this._frameHandler;
    await this._initBattery(zclNode);
  }

  // #1026: standard Power Configuration reports are independent of gestures.
  // Already-paired remotes need an explicit capability migration; no re-pair,
  // startup read, reporting reconfiguration or polling of a sleeping device.
  async _initBattery(zclNode) {
    this._removeBatteryListener();
    const generation = this._batteryGeneration;
    try {
      if (!this.hasCapability('measure_battery')) {
        await this.addCapability('measure_battery');
      }
      if (generation !== this._batteryGeneration) return;
      const power = zclNode.endpoints?.[1]?.clusters?.powerConfiguration;
      if (!power) return;
      const onBattery = raw => {
        if (generation !== this._batteryGeneration) return;
        if (Number.isInteger(raw) && raw >= 0 && raw <= 200) {
          updateReportedValue(this, 'measure_battery', Math.round(raw / 2));
        }
      };
      this._batteryCluster = power;
      this._batteryListener = onBattery;
      power.on('attr.batteryPercentageRemaining', onBattery);
    } catch (error) {
      // A failed optional migration must not disable the existing button Flow.
      this.error('Unable to initialize remote battery reporting', error);
    }
  }

  _removeBatteryListener() {
    this._batteryGeneration = (this._batteryGeneration || 0) + 1;
    if (this._batteryCluster && this._batteryListener) {
      this._batteryCluster.removeListener('attr.batteryPercentageRemaining', this._batteryListener);
    }
    this._batteryCluster = null;
    this._batteryListener = null;
  }

  buttonCommandParser(frame) {
    const action = getButtonAction(frame);
    if (action === null) return null;
    return this.driver.buttonTrigger.trigger(this, {}, { action })
      .then(() => this.log(`Triggered 1 button Smart Remote, action=${action}`))
      .catch(err => this.error('Error triggering 1 button Smart Remote', err));
  }

  _restoreFrameHandler() {
    if (this._frameNode && this._frameNode.handleFrame === this._frameHandler) {
      this._frameNode.handleFrame = this._originalHandleFrame;
    }
    this._frameNode = null;
    this._originalHandleFrame = null;
    this._frameHandler = null;
  }

  onDeleted() {
    this._removeBatteryListener();
    this._restoreFrameHandler();
    this.log('1 button Smart Remote Controller has been removed');
    return super.onDeleted();
  }
}

module.exports = smart_remote_1b_2;
