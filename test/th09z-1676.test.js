'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { CLUSTER } = require('zigbee-clusters');
const { drivers } = require('../app.json');

test('#1676 matches one TS0201 pair with climate and battery only', () => {
  const matches = drivers.filter(d => [].concat(d.zigbee?.manufacturerName || []).includes('_TZ3000_yupc0pb7'));
  assert.deepEqual(matches.map(d => d.id), ['temphumid_th09z']);
  const [sensor] = matches;
  assert.deepEqual(sensor.zigbee.productId, ['TS0201']);
  assert.deepEqual(sensor.zigbee.manufacturerName, ['_TZ3000_yupc0pb7']);
  assert.deepEqual(sensor.zigbee.endpoints, { 1: { clusters: [0, 1, 3, 1026, 1029], bindings: [1, 1026, 1029] } });
  assert.deepEqual(sensor.capabilities, ['measure_temperature', 'measure_humidity', 'measure_battery']);
  assert.deepEqual(sensor.energy.batteries, ['AAA', 'AAA']);
});

const sdk = require.resolve('homey-zigbeedriver');
const original = require.cache[sdk];
class ZigBeeDevice {
  constructor() { this.reports = {}; }
  registerCapability(id, cluster, options) {
    assert.equal(options.endpoint, 1);
    this.reports[id] = { cluster, ...options };
  }
}
require.cache[sdk] = { id: sdk, filename: sdk, loaded: true, exports: { ZigBeeDevice } };
const Th09z = require('../drivers/temphumid_th09z/device');
const Th01 = require('../drivers/temphumid_th01/device');
if (original) require.cache[sdk] = original;
else delete require.cache[sdk];

test('#1676 scales humidity in tenths only on TH09Z and filters out invalid values', async () => {
  const sensor = new Th09z();
  const standard = new Th01();
  await sensor.onNodeInit();
  await standard.onNodeInit();
  const humidity = sensor.reports.measure_humidity;
  assert.equal(humidity.cluster, CLUSTER.RELATIVE_HUMIDITY_MEASUREMENT);
  assert.equal(humidity.reportOpts.configureAttributeReporting.minChange, 10);
  for (const [raw, expected] of [[0, 0], [417, 41.7], [543, 54.3], [1000, 100]]) {
    assert.equal(humidity.reportParser(raw), expected);
  }
  for (const invalid of [-1, 1001, 5430, 65535, 41.7, '543', null, NaN]) {
    assert.equal(humidity.reportParser(invalid), null);
  }
  assert.equal(standard.reports.measure_humidity.reportParser(543), 5.43);
});

test('#1676 retains signed hundredths of a degree and half-percent battery reporting', async () => {
  const sensor = new Th09z();
  await sensor.onNodeInit();
  const { measure_temperature: temperature, measure_battery: battery } = sensor.reports;
  assert.equal(temperature.cluster, CLUSTER.TEMPERATURE_MEASUREMENT);
  assert.equal(battery.cluster, CLUSTER.POWER_CONFIGURATION);
  assert.equal(temperature.reportParser(2542), 25.42);
  assert.equal(temperature.reportParser(-125), -1.25);
  assert.equal(temperature.reportParser(-32768), null);
  assert.equal(battery.reportParser(200), 100);
  assert.equal(battery.reportParser(123), 61.5);
  assert.equal(battery.reportParser(255), null);
});
