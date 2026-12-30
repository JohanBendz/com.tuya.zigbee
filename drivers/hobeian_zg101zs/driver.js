'use strict';

const Homey = require('homey');

class HobeianZG101ZSDriver extends Homey.Driver {
  async onInit() {
    this.buttonTrigger = this.homey.flow.getDeviceTriggerCard('hobeian_zg101zs_button')
      .registerRunListener(async (args, state) => args.button === state.button && args.action === state.action);
  }
}

module.exports = HobeianZG101ZSDriver;
