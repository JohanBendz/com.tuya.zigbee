'use strict';

const TuyaSharedEndpointDevice = require('../../lib/TuyaSharedEndpointDevice');
const datapoints = require('../../lib/tuyaReportedDatapoints');
const update = require('../../lib/updateReportedValue');

// #1621 TPZ-3. DP1–3 are scene events, not relay state.
const relays = new Map([[undefined, 24], ['secondGang', 25], ['thirdGang', 26]]);

class NovaDigitalTPZ3 extends TuyaSharedEndpointDevice {
  async onNodeInit({ zclNode }) {
    const relay = relays.get(this.getData().subDeviceId);
    if (!relay) throw new Error('Unrecognized TPZ-3 channel');
    this.listenForReports(zclNode.endpoints[1].clusters.tuya, frame => {
      if (frame?.status != null && frame.status !== 0) return;
      for (const { dp, datatype, data } of datapoints(frame)) {
        if (dp === relay && datatype === 1 && data.length === 1 && data[0] <= 1) {
          update(this, 'onoff', data[0] === 1);
        }
      }
    });
    this.registerCapabilityListener('onoff', async value => {
      if (typeof value !== 'boolean') throw new TypeError('Expected boolean on/off');
      return this.writeBool(relay, value);
    });
  }
}

module.exports = NovaDigitalTPZ3;
