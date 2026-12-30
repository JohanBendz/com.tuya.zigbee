'use strict';

const { Cluster } = require('zigbee-clusters');
const TuyaSpecificCluster = require('../../lib/TuyaSpecificCluster');
const TuyaSpecificClusterDevice = require('../../lib/TuyaSpecificClusterDevice');

Cluster.addCluster(TuyaSpecificCluster);

const dataTypes = {
	raw: 0, // [ bytes ]
	bool: 1, // [0/1]
	value: 2, // [ 4 byte value ]
	string: 3, // [ N byte string ]
	enum: 4, // [ 0-255 ]
	bitmap: 5, // [ 1,2,4 bytes ] as bits
};

const convertMultiByteNumberPayloadToSingleDecimalNumber = (chunks) => {
	let value = 0;

	for (let i = 0; i < chunks.length; i++) {
		value = value << 8;
		value += chunks[i];
	}

	return value;
};

const getDataValue = (dpValue) => {
	switch (dpValue.datatype) {
		case dataTypes.raw:
			return dpValue.data;
		case dataTypes.bool:
			return dpValue.data[0] === 1;
		case dataTypes.value:
			return convertMultiByteNumberPayloadToSingleDecimalNumber(dpValue.data);
		case dataTypes.string:
			let dataString = '';
			for (let i = 0; i < dpValue.data.length; ++i) {
				dataString += String.fromCharCode(dpValue.data[i]);
			}
			return dataString;
		case dataTypes.enum:
			return dpValue.data[0];
		case dataTypes.bitmap:
			return convertMultiByteNumberPayloadToSingleDecimalNumber(dpValue.data);
	}
}

class temphumidsensor4 extends TuyaSpecificClusterDevice {

	async onNodeInit({ zclNode, node }) {


		for (const capabilityId of ['measure_temperature', 'measure_humidity', 'measure_battery']) {
			if (!this.hasCapability(capabilityId)) {
				await this.addCapability(capabilityId);
			}
		}

		// Homey provides the Zigbee interview identity on the node. A live Basic
		// read can time out for sleepy sensors, so do not depend on it for DP4.
		let manufacturerName = node?.manufacturerName || this.getSetting('zb_manufacturer_name');
		if (!manufacturerName) {
			try {
				({ manufacturerName } = await zclNode.endpoints[1].clusters.basic.readAttributes(['manufacturerName']));
			} catch (err) {
				this.error('Error reading device manufacturerName', err);
			}
		}

		// TH05Z / _TZE200_vvmbj46n reports battery percentage on DP4.
		// Keep this runtime branch for devices paired before the profile split.
		this.isVvmbj46n = manufacturerName === '_TZE200_vvmbj46n';
		this.detachTh05zClock();
		// Both the legacy and dedicated driver pair TS0601 only. Reject a conflicting interview.
		if (this.isVvmbj46n && (node?.productId || this.getSetting('zb_product_id') || 'TS0601') === 'TS0601') {
			const tuya = zclNode.endpoints[1].clusters.tuya;
			const reply = () => this.replyToTh05zClock(tuya);
			tuya.on('timeSync', reply);
			this._th05zClock = { tuya, reply };
		}

		zclNode.endpoints[1].clusters.tuya.on("response", async value => {
      try {
        await this.processResponse(value);
      } catch (err) {
        this.error('Failed to process Tuya response', err);
      }
    });

		zclNode.endpoints[1].clusters.tuya.on("reporting", async value => {
      try {
        await this.processResponse(value);
      } catch (err) {
        this.error('Failed to process Tuya reporting', err);
      }
    });

		zclNode.endpoints[1].clusters.tuya.on("datapoint", value => {
      try {
        this.processDatapoint(value);
      } catch (err) {
        this.error('Failed to process Tuya datapoint', err);
      }
    });

	}

	detachTh05zClock() {
		if (!this._th05zClock) return;
		const { tuya, reply } = this._th05zClock;
		tuya.removeListener('timeSync', reply);
		this._th05zClock = null;
	}

	async replyToTh05zClock(tuya) {
		// #1680: answer EF00/0x24 only while the sensor is awake and asking.
		if (this._clockReplyPending) return;
		this._clockReplyPending = true;
		try {
			const now = new Date();
			const formatter = new Intl.DateTimeFormat('en-GB', {
				timeZone: this.homey.clock.getTimezone(), hourCycle: 'h23',
				year: 'numeric', month: '2-digit', day: '2-digit',
				hour: '2-digit', minute: '2-digit', second: '2-digit',
			});
			const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
			// Two Unix seconds fields. Encode local wall time independently of the host zone.
			const local = Date.UTC(parts.year, parts.month - 1, parts.day,
				parts.hour, parts.minute, parts.second);
			const payload = Buffer.alloc(8);
			payload.writeUInt32BE(Math.floor(now.getTime() / 1000), 0);
			payload.writeUInt32BE(local / 1000, 4);
			await tuya.timeSync({ payloadSize: payload.length, payload }, { waitForResponse: false });
		} catch (err) {
			this.error('Failed to answer TH05Z clock request', err);
		} finally {
			this._clockReplyPending = false;
		}
	}

	async processResponse(data) { // Based on the syren driver
		const dp = data.dp;
		const measuredValue = getDataValue(data);
		this.log('received data: ', data, ' dp: ', dp, ' measuredValue: ', measuredValue);
		switch (dp) {
			case 1:
				this.log('Temperature is ', (measuredValue / 10.0), ' C (', measuredValue, ')');
				this.reportTemperatureCapacity(measuredValue);
				break;

			case 2:
				this.log('Humidity Level is ', measuredValue, ' %RH (', measuredValue, ')');
				this.reportHumidityCapacity(measuredValue);
				break;

			case 3: {
				if (this.isVvmbj46n) {
					this.log('Ignoring DP3 battery-state mapping for TH05Z profile');
					break;
				}

				const batteryByState = { 0: 25, 1: 50, 2: 100 };
				const batteryLevel = batteryByState[measuredValue];

				if (batteryLevel === undefined) {
					this.log('Unknown battery state:', measuredValue);
					break;
				}

				this.log('Battery state:', measuredValue, '=>', batteryLevel, '%');
				this.reportBatteryPercentageCapacity(batteryLevel);
				this.reportAlarmBatteryCapacity(measuredValue === 0);
				break;
			}

			case 4:
				if (this.isVvmbj46n) {
					this.log('TH05Z battery percentage:', measuredValue, '%');
					this.reportBatteryPercentageCapacity(measuredValue);
					if (this.hasCapability('alarm_battery')) {
						this.reportAlarmBatteryCapacity(measuredValue < 20);
					}
					break;
				}
				this.log('Unhandled battery percentage DP4 for this profile:', measuredValue);
				break;

			default:
				this.error(`WARN: NOT PROCESSED Tuya cmd: dp='${dp}' value='${measuredValue}' descMap.data='${JSON.stringify(data)}'`);
				this.log('WARN: NOT PROCESSED Tuya cmd: dp=', dp, 'value=', measuredValue, 'descMap.data = ', data);
				break;
		}
	}

	reportHumidityCapacity(measuredValue) {
		const humidityOffset = this.getSetting('humidity_offset') || 0;
		const parsedValue = measuredValue;
		this.log('measure_humidity | relative humidity: ', parsedValue, ' + humidity offset', humidityOffset);
		this.setCapabilityValue('measure_humidity', parsedValue + humidityOffset).catch(this.error);
	}

	reportTemperatureCapacity(measuredValue) {
		const temperatureOffset = this.getSetting('temperature_offset') || 0;
		const parsedValue = measuredValue / 10;
		this.log('measure_temperature | temperature: ' , parsedValue, ' + temperature offset', temperatureOffset);
		this.setCapabilityValue('measure_temperature', parsedValue + temperatureOffset).catch(this.error);
	}

	reportBatteryPercentageCapacity(measuredValue) {
		const parsedValue = measuredValue;
		this.log('measure_battery | battery percentage remaining: ', parsedValue, '%');
		this.setCapabilityValue('measure_battery', parsedValue).catch(this.error);
	}

	reportAlarmBatteryCapacity(measuredValue) { //true or false
		this.log('alarm_battery | battery alarm: ', measuredValue);
		this.setCapabilityValue('alarm_battery', measuredValue).catch(this.error);
	}

	processReporting(data) {
		this.log("########### Reporting: ", data);
	}

	processDatapoint(data) {
		this.log("########### Datapoint: ", data);
	}

	onDeleted() {
		this.detachTh05zClock();
		this.log("sensortemphumidsensor removed");
	}

}

module.exports = temphumidsensor4;
