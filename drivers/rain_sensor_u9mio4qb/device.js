'use strict';

const IasBatterySensor = require('../../lib/IasBatterySensor');
const update = require('../../lib/updateReportedValue');

// #1621: nine wet/dry transitions in 13 seconds. Only delay a dry edge.
const DRY_MS = 15000;

class RainSensor extends IasBatterySensor {
  async onNodeInit({ zclNode }) {
    this.initSensor(zclNode.endpoints[1].clusters, wet => this._rain(wet));
    if (this._wet !== undefined) return;
    this._wet = this.getCapabilityValue('alarm_water');
    const due = this.getStoreValue('dryDue');
    if (Number.isFinite(due)) this._scheduleDry(Math.min(DRY_MS, Math.max(0, due - Date.now())));
  }

  _rain(wet) {
    if (wet) {
      if (this._timer) {
        this.homey.clearTimeout(this._timer);
        this._timer = null;
        this._saveDeadline(null);
      }
      this._wet = true;
      update(this, 'alarm_water', true);
    } else if (this._wet !== true) {
      this._wet = false;
      update(this, 'alarm_water', false);
    } else if (!this._timer) {
      this._saveDeadline(Date.now() + DRY_MS);
      this._scheduleDry(DRY_MS);
    }
  }

  _saveDeadline(due) {
    // Preserve ordering when another drop arrives during a store write.
    this._saving = (this._saving || Promise.resolve())
      .then(() => due === null ? this.unsetStoreValue('dryDue') : this.setStoreValue('dryDue', due))
      .catch(error => this.error(error));
  }

  _scheduleDry(ms) {
    this._timer = this.homey.setTimeout(() => {
      this._timer = null;
      this._wet = false;
      update(this, 'alarm_water', false);
      this._saveDeadline(null);
    }, ms);
  }

  onDeleted() {
    if (this._timer) this.homey.clearTimeout(this._timer);
    return super.onDeleted();
  }
}

module.exports = RainSensor;
