'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const { installWallButtons } = require('../../lib/tuyaButtonFrame');

class wall_remote_2_gang extends ZigBeeDevice {

    async onNodeInit({zclNode}) {

        var debounce = 0;
        // debug(true);
        const node = await this.homey.zigbee.getNode(this);
        this._removeButtons?.();
        if (node.manufacturerName === '_TZ3000_tzvbimpq') {
          this._removeButtons = installWallButtons(node, 2, (ep, parsed) =>
            this.buttonCommandParser(ep, parsed));
          return;
        }
        // Keep the other eight identities on their original event policy.
        node.handleFrame = (endpointId, clusterId, frame, meta) => {
          if (clusterId === 6) {
            frame = frame.toJSON();
            debounce = debounce+1;
            if (debounce===1){
              this.buttonCommandParser(endpointId, frame);
            } else {
              debounce=0;
            }
          }
        };
      
    }

    buttonCommandParser(ep, frame) {
      var button = ep === 1 ? 'left' : 'right';
      var action = frame.data[3] === 0 ? 'oneClick' : frame.data[3] === 1 ? 'twoClicks' : 'longPress';
      return this.driver.buttonTrigger.trigger(this, {}, { action: `${button}-${action}` })
      .then(() => this.log(`Triggered 2 Gang Smart Switch, action=${button}-${action}`))
      .catch(err => this.error('Error triggering 2 Gang Smart Switch', err));
    }

    onDeleted() {
      this._removeButtons?.();
      this.log("2 Gang Wall Remote removed");
      return super.onDeleted();
    }

}

module.exports = wall_remote_2_gang;