'use strict';

const { ZigBeeDevice } = require('homey-zigbeedriver');
const { installWallButtons } = require('../../lib/tuyaButtonFrame');

class wall_remote_4_gang_3 extends ZigBeeDevice {

    async onNodeInit({ zclNode }) {
      const node = await this.homey.zigbee.getNode(this);
      this._removeButtons?.();
      let manufacturerName = node.manufacturerName || zclNode.endpoints[1].clusters.basic?.attributes?.manufacturerName;

      if (!manufacturerName) {
        try {
          ({ manufacturerName } = await zclNode.endpoints[1].clusters.basic.readAttributes(['manufacturerName']));
        } catch (error) {
          this.error('Failed to read 4-gang remote manufacturerName', error);
        }
      }

      let debounce = 0;
      const bypassAlternatingDebounce = manufacturerName === '_TZ3000_wkai4ga5';

      // #457: this model can emit a single usable frame per press.
      if (bypassAlternatingDebounce) {
        this._removeButtons = installWallButtons(node, 4, (endpointId, parsedFrame) =>
          this.buttonCommandParser(endpointId, parsedFrame));
        return;
      }

      node.handleFrame = (endpointId, clusterId, frame) => {
        if (clusterId !== 6) return;
        const parsedFrame = frame.toJSON();
        debounce += 1;
        if (debounce === 1) {
          this.buttonCommandParser(endpointId, parsedFrame);
        } else {
          debounce = 0;
        }
      };
    }

    buttonCommandParser(ep, frame) {
      var button = ep === 1 ? 'leftUp' : ep === 2 ? 'rightUp' : ep === 3 ? 'leftDown' : 'rightDown';
      var action = frame.data[3] === 0 ? 'oneClick' : frame.data[3] === 1 ? 'twoClicks' : 'longPress';
      return this.driver.buttonTrigger.trigger(this, {}, { action: `${button}-${action}` })
      .then(() => this.log(`Triggered 4 Gang Smart Switch, action=${button}-${action}`))
      .catch(err => this.error('Error triggering 4 Gang Smart Switch', err));
    }

    onDeleted() {
      this._removeButtons?.();
      this.log("4 Gang Wall Remote removed");
      return super.onDeleted();
    }

}

module.exports = wall_remote_4_gang_3;

/*
  "ids": {
    "modelId": "TS0044",
    "manufacturerName": "_TZ3000_wkai4ga5"
  },
  "endpoints": {
    "endpointDescriptors": [
      {
        "endpointId": 1,
        "applicationProfileId": 260,
        "applicationDeviceId": 0,
        "applicationDeviceVersion": 0,
        "_reserved1": 1,
        "inputClusters": [
          0,
          1,
          6
        ],
        "outputClusters": [
          25,
          10
        ]
      },
      {
        "endpointId": 2,
        "applicationProfileId": 260,
        "applicationDeviceId": 0,
        "applicationDeviceVersion": 0,
        "_reserved1": 1,
        "inputClusters": [
          1,
          6
        ],
        "outputClusters": []
      },
      {
        "endpointId": 3,
        "applicationProfileId": 260,
        "applicationDeviceId": 0,
        "applicationDeviceVersion": 0,
        "_reserved1": 1,
        "inputClusters": [
          1,
          6
        ],
        "outputClusters": []
      },
      {
        "endpointId": 4,
        "applicationProfileId": 260,
        "applicationDeviceId": 0,
        "applicationDeviceVersion": 0,
        "_reserved1": 1,
        "inputClusters": [
          1,
          6
        ],
        "outputClusters": []
      }
    ],
    "endpoints": {
      "1": {
        "clusters": {
          "basic": {
            "attributes": [
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 0,
                "name": "zclVersion",
                "value": 3
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 1,
                "name": "appVersion",
                "value": 66
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 2,
                "name": "stackVersion",
                "value": 0
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 3,
                "name": "hwVersion",
                "value": 1
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 4,
                "name": "manufacturerName",
                "value": "_TZ3000_wkai4ga5"
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 5,
                "name": "modelId",
                "value": "TS0044"
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 6,
                "name": "dateCode",
                "value": ""
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 7,
                "name": "powerSource",
                "value": "battery"
              },
              {
                "acl": [
                  "readable",
                  "writable",
                  "reportable"
                ],
                "id": 65502
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65533,
                "name": "clusterRevision",
                "value": 2
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65534,
                "name": "attributeReportingStatus",
                "value": "PENDING"
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65504
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65505
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65506
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65507
              }
            ]
          },
          "powerConfiguration": {},
          "onOff": {}
        },
        "bindings": {
          "ota": {},
          "time": {}
        }
      },
      "2": {
        "clusters": {
          "powerConfiguration": {},
          "onOff": {}
        },
        "bindings": {}
      },
      "3": {
        "clusters": {
          "powerConfiguration": {},
          "onOff": {}
        },
        "bindings": {}
      },
      "4": {
        "clusters": {
          "powerConfiguration": {},
          "onOff": {}
        },
        "bindings": {}
      }
    }
  }

*/


  