'use strict';

const TuyaSpecificCluster = require("../../lib/TuyaSpecificCluster");
const TuyaOnOffCluster = require("../../lib/TuyaOnOffCluster");
const TuyaSpecificClusterDevice = require("../../lib/TuyaSpecificClusterDevice");
const {getDataValue} = require("./helpers");
const UnmappedDpLogLimiter = require('./unmapped-dp-log');
const {Cluster} = require("zigbee-clusters");

Cluster.addCluster(TuyaOnOffCluster);
Cluster.addCluster(TuyaSpecificCluster);

/**
 * These are the "Data points" which the Tuya cluster exposes, and can be written against.
*/
const THERMOSTAT_DATA_POINTS = {
    onOff: 1,
    mode: 2,
    targetTemperature: 16,
    currentTemperature: 24,
    childlock: 40
}

/**
 * Per-identity behaviour. Every identity that is not listed here keeps the
 * original BHT-002 handling: DP16 is written and read as a raw value, Tuya
 * frames are decoded as a single datapoint and the device is never polled.
 *
 * The `_TZE204_wc2w9t1s` profile expects the setpoint in tenths of a degree
 * (DP16 × 10), accepts several datapoints in one Tuya frame and asks the
 * device for all datapoints every 5 minutes, because its measured temperature
 * is not pushed reliably. Device evidence for this identity is tracked in #1479.
 *
 * The BHT-002 family scale (#1479) is intentionally left unchanged here.
 */
const LEGACY_PROFILE = Object.freeze({
    id: 'bht002',
    targetTemperatureScale: 1,
    multiDatapointFrames: false,
    dataQueryInterval: 0,
});

const PROFILES_BY_MANUFACTURER = Object.freeze({
    _TZE204_wc2w9t1s: Object.freeze({
        id: 'wc2w9t1s',
        targetTemperatureScale: 10,
        multiDatapointFrames: true,
        dataQueryInterval: 5 * 60 * 1000,
    }),
});

function resolveProfile(manufacturerName) {
    return PROFILES_BY_MANUFACTURER[manufacturerName] || LEGACY_PROFILE;
}

/**
 * The shared Tuya cluster parser decodes only the first datapoint of a frame
 * and leaves the remaining bytes in `data`. Split such a frame into one entry
 * per datapoint: dp (1 byte), datatype (1), length (2, big endian), data.
 */
function splitDataPoints(frame, log = () => {}) {
    const length = Number(frame.length);
    const buffer = Buffer.from(frame.data || []);

    if (!Number.isInteger(length) || buffer.length <= length) {
        return [frame];
    }

    const dataPoints = [{...frame, data: buffer.subarray(0, length)}];

    let offset = length;
    while (offset + 4 <= buffer.length) {
        const dpLength = buffer.readUInt16BE(offset + 2);
        if (offset + 4 + dpLength > buffer.length) {
            log('Truncated Tuya datapoint ignored', buffer.subarray(offset));
            break;
        }
        dataPoints.push({
            status: frame.status,
            transid: frame.transid,
            dp: buffer[offset],
            datatype: buffer[offset + 1],
            length: dpLength,
            data: buffer.subarray(offset + 4, offset + 4 + dpLength),
        });
        offset += 4 + dpLength;
    }

    return dataPoints;
}

/**
 * `WallThermostatDevice` makes the Tuya Wall Thermostat for Electric Floor heating (BHT-002-GCLZB) available in Homey.
 *  The device can be set to a target temperature, turned on and off, and will show current temperature.
 *
 * Most likely also works for the Water/Gas Boiler and Water heating version too.
 * https://smarthomescene.com/reviews/moes-zigbee-smart-thermostat-bht-002/
 *
 * Device manual:
 * https://manuals.plus/beca/bht-002-series-wifi-thermostat-manual.pdf
 *
 * Implementation details:
 * - The device does not implement cluster attributes for thermostat, deviceTemperature, and temperatureMeasurement clusters.
 * - This code is using the Tuya cluster to receive and send Tuya data points back and forth between Homey and the Wall Thermostat.
 */
class WallThermostatDevice extends TuyaSpecificClusterDevice {
    async onNodeInit({zclNode, node}) {
/*     debug(true);
    this.enableDebug(); */

        this.profile = resolveProfile(this.resolveManufacturerName(node));

        // Preserve the first diagnostic for each unknown DP, but avoid flooding
        // logs when a device repeats the same value at a high frequency.
        this._unmappedDpLogLimiter = new UnmappedDpLogLimiter((...args) => this.log(...args));

        if (!this.hasCapability('thermostat_programming')) {
          await this.addCapability('thermostat_programming');
          }
          
          if (!this.hasCapability('child_lock')) {
          await this.addCapability('child_lock');
        }

        this.registerCapabilityListener('onoff', async (onOff) => {
            await this.writeBool(THERMOSTAT_DATA_POINTS.onOff, onOff);
            this.log('Device on/off set', onOff)
        });

        this.registerCapabilityListener('thermostat_programming', async (mode) => {
            await this.writeEnum(THERMOSTAT_DATA_POINTS.mode, mode );
            this.log('Device mode set', mode)
        });

        this.registerCapabilityListener('target_temperature', async (targetTemperature) => {
            await this.writeData32(THERMOSTAT_DATA_POINTS.targetTemperature, this.toDeviceTargetTemperature(targetTemperature));
            this.log('Target temperature set', targetTemperature)
        });

        this.registerCapabilityListener('measure_temperature', async (currentTemperature) => {
            this.log('Current temperature received', currentTemperature)
        });

        this.registerCapabilityListener('child_lock', async (childlock) => {
            await this.writeBool(THERMOSTAT_DATA_POINTS.childlock, childlock);
            this.log('Childlock set', childlock)
        });

        zclNode.endpoints[1].clusters.tuya.on("reporting", async value => {
      try {
        await this.processResponse(value);
      } catch (err) {
        this.error('Failed to process Tuya reporting', err);
      }
    });
        zclNode.endpoints[1].clusters.tuya.on("response", async value => {
      try {
        await this.processResponse(value);
      } catch (err) {
        this.error('Failed to process Tuya response', err);
      }
    });

        if (this.profile.dataQueryInterval > 0) {
            this.queryAllDataPoints();
            this.dataQueryInterval = this.homey.setInterval(() => this.queryAllDataPoints(), this.profile.dataQueryInterval);
        }

        this.log("🚀 Wall Thermostat booted up!");
    }

    resolveManufacturerName(node) {
        let manufacturerName;
        if (typeof this.getSetting === 'function') {
            try {
                manufacturerName = this.getSetting('zb_manufacturer_name');
            } catch (e) {
                this.log('Failed to read zb_manufacturer_name setting', e);
            }
        }
        if (typeof manufacturerName !== 'string' || manufacturerName === '') {
            manufacturerName = (node || this.node || {}).manufacturerName;
        }
        return manufacturerName;
    }

    toDeviceTargetTemperature(targetTemperature) {
        const scale = this.profile.targetTemperatureScale;
        return scale === 1 ? targetTemperature : Math.round(targetTemperature * scale);
    }

    fromDeviceTargetTemperature(rawValue) {
        const scale = this.profile.targetTemperatureScale;
        return scale === 1 ? rawValue : rawValue / scale;
    }

    async queryAllDataPoints() {
        try {
            await this.zclNode.endpoints[1].clusters.tuya.dataQuery({});
        } catch (e) {
            this.log('Failed to send Tuya dataQuery', e);
        }
    }

    clearDataQueryInterval() {
        if (this.dataQueryInterval) {
            this.homey.clearInterval(this.dataQueryInterval);
            this.dataQueryInterval = null;
        }
    }

    async onUninit() {
        this.clearDataQueryInterval();
        if (typeof super.onUninit === 'function') {
            await super.onUninit();
        }
    }

    onDeleted() {
        this.clearDataQueryInterval();
        super.onDeleted();
    }

    async processResponse(frame) {
        if (!this.profile.multiDatapointFrames) {
            return this.processDataPoint(frame);
        }

        for (const dataPoint of splitDataPoints(frame, (...args) => this.log(...args))) {
            await this.processDataPoint(dataPoint);
        }
    }

    async processDataPoint(data) {

        const dp = data.dp;
        const parsedValue = getDataValue(data);

        switch (dp) {

            case THERMOSTAT_DATA_POINTS.onOff:
                this.log('Thermostat on/off received', parsedValue);

                try {
                    await this.setCapabilityValue('onoff', parsedValue);
                } catch (e) {
                    this.log("Failed to set on/off", e);
                }

                break;

            case THERMOSTAT_DATA_POINTS.mode:
                this.log('Thermostat mode received', parsedValue);

                try {
                    await this.setCapabilityValue('thermostat_programming', (parsedValue === 0 ? "0" : "1"));
                } catch (e) {
                    this.log("Failed to set mode", e);
                }

                break;

            case THERMOSTAT_DATA_POINTS.currentTemperature:
                this.log('Current temperature received', parsedValue);

                try {
                    await this.setCapabilityValue('measure_temperature', parsedValue / 10)
                } catch (e) {
                    this.log("Failed to set current temperature", e);
                }

                break;

            case THERMOSTAT_DATA_POINTS.targetTemperature:
                this.log('Target Temperature received', parsedValue);

                try {
                    await this.setCapabilityValue('target_temperature', this.fromDeviceTargetTemperature(parsedValue));
                } catch (e) {
                    this.log("Failed to set target temperature", e);
                }

                break;

            case THERMOSTAT_DATA_POINTS.childlock:
                this.log('Thermostat childlock received', parsedValue);

                try {
                    await this.setCapabilityValue('child_lock', parsedValue);
                } catch (e) {
                    this.log("Failed to set childlock", e);
                }

                break;

            default:
                this._unmappedDpLogLimiter.record(dp, parsedValue);
        }
    }
}

module.exports = WallThermostatDevice;
module.exports.resolveProfile = resolveProfile;
module.exports.splitDataPoints = splitDataPoints;


/*

  "ids": {
    "modelId": "TS0601",
    "manufacturerName": "_TZE204_aoclfnxz"
  },
  "endpoints": {
    "networkAddress": 44768,
    "modelId": "TS0601",
    "manufacturerName": "_TZE204_aoclfnxz",
    "endpointDescriptors": [
      {
        "status": "SUCCESS",
        "nwkAddrOfInterest": 44768,
        "_reserved": 20,
        "endpointId": 1,
        "applicationProfileId": 260,
        "applicationDeviceId": 81,
        "applicationDeviceVersion": 0,
        "_reserved1": 1,
        "inputClusters": [
          4,
          5,
          61184,
          0
        ],
        "outputClusters": [
          25,
          10
        ]
      },
      {
        "status": "SUCCESS",
        "nwkAddrOfInterest": 44768,
        "_reserved": 10,
        "endpointId": 242,
        "applicationProfileId": 41440,
        "applicationDeviceId": 97,
        "applicationDeviceVersion": 0,
        "_reserved1": 0,
        "inputClusters": [],
        "outputClusters": [
          33
        ]
      }
    ],
    "deviceType": "router",
    "receiveWhenIdle": true,
    "capabilities": {
      "alternatePANCoordinator": false,
      "deviceType": true,
      "powerSourceMains": true,
      "receiveWhenIdle": true,
      "security": false,
      "allocateAddress": true
    },
    "extendedEndpointDescriptors": {
      "1": {
        "clusters": {
          "groups": {
            "attributes": [
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 0,
                "name": "nameSupport",
                "value": {
                  "type": "Buffer",
                  "data": [
                    0
                  ]
                },
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65533,
                "name": "clusterRevision",
                "value": 2,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              }
            ]
          },
          "scenes": {
            "attributes": [
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 0,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 1,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 2,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 3,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 4,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 65533,
                "name": "clusterRevision",
                "value": 2,
                "reportingConfiguration": {
                  "status": "NOT_FOUND",
                  "direction": "reported"
                }
              }
            ]
          },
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
                "value": 74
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
                "value": "_TZE204_aoclfnxz"
              },
              {
                "acl": [
                  "readable",
                  "reportable"
                ],
                "id": 5,
                "name": "modelId",
                "value": "TS0601"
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
                "value": "mains"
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
          }
        },
        "bindings": {
          "ota": {},
          "time": {
            "attributes": [
              {
                "acl": [
                  "readable"
                ],
                "id": 65533,
                "name": "clusterRevision",
                "value": 1
              }
            ]
          }
        }
      },
      "242": {
        "clusters": {},
        "bindings": {}
      }
    }
  }
*/