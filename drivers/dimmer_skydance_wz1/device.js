'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const { CLUSTER } = require('zigbee-clusters');

// #1590: physical WZ1 DIM-mode evidence supports standard OnOff and Level
// Control only. Do not initialize Color Control or try Tuya 0xF0 on timeout.
class SkydanceWZ1 extends ZigBeeDevice {
  async onNodeInit() {
    this.registerCapability('onoff', CLUSTER.ON_OFF, {
      endpoint: 1,
      reportParser: value => typeof value === 'boolean' ? value : null,
    });
    this.registerCapability('dim', CLUSTER.LEVEL_CONTROL, {
      endpoint: 1,
      reportParser: value => Number.isInteger(value) && value >= 0 && value <= 254 ? value / 254 : null,
    });
  }
}

module.exports = SkydanceWZ1;
