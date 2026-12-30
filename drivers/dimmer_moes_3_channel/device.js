'use strict';

const TuyaSharedEndpointDevice = require('../../lib/TuyaSharedEndpointDevice');
const reportedDatapoints = require('../../lib/tuyaReportedDatapoints');
const updateReportedValue = require('../../lib/updateReportedValue');

// #1055. Three tiles on a single EF00 endpoint. No writes to global settings.
const channels = new Map([
  [undefined, [1, 2]],
  ['secondGang', [7, 8]],
  ['thirdGang', [15, 16]],
]);

class MoesThreeChannelDimmer extends TuyaSharedEndpointDevice {
  async onNodeInit({ zclNode }) {
    const channel = channels.get(this.getData().subDeviceId);
    if (!channel) throw new Error('Unrecognized MOES dimmer channel');
    const [power, level] = channel;
    const generation = Symbol();
    this._activeChannel = generation;
    this.listenForReports(zclNode.endpoints[1].clusters.tuya, frame => {
      if (frame?.status != null && frame.status !== 0) return;
      for (const { dp, datatype, data } of reportedDatapoints(frame)) {
        if (dp === power && datatype === 1 && data.length === 1 && data[0] <= 1) {
          updateReportedValue(this, 'onoff', data[0] === 1);
        }
        if (dp === level && datatype === 2 && data.length === 4) {
          const raw = data.readUInt32BE();
          if (raw >= 10 && raw <= 1000) updateReportedValue(this, 'dim', raw / 1000);
        }
      }
    });

    // Keep an Off command ordered behind any earlier On + level pair.
    const check = () => {
      if (this._activeChannel !== generation) throw new Error('Dimmer channel disconnected');
    };
    const enqueue = command => {
      const result = (this._tail || Promise.resolve()).then(() => {
        check();
        return command();
      });
      this._tail = result.catch(() => {});
      return result;
    };
    this.registerCapabilityListener('onoff', async value => {
      if (typeof value !== 'boolean') throw new TypeError('Expected boolean on/off');
      return enqueue(() => this.writeBool(power, value));
    });
    this.registerCapabilityListener('dim', async value => {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('Expected dim from 0 to 1');
      return enqueue(async () => {
        if (value === 0) return this.writeBool(power, false);
        await this.writeBool(power, true);
        check();
        return this.writeData32(level, Math.max(10, Math.round(value * 1000)));
      });
    });
  }

  onDeleted() {
    this._activeChannel = null;
    super.onDeleted();
  }
}

module.exports = MoesThreeChannelDimmer;
