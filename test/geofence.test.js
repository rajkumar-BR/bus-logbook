// Knowing from positions when the bus arrived at and left a stop.

import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, distanceM } from '../src/geofence.js';

const M = 1 / 111320; // one metre of latitude, in degrees
const origin = { latitude: 12.9716, longitude: 80.2209 };
// stops in a line going north, 400 m apart, each with a radius of 100 m
const stops = [1, 2, 3].map((n) => ({ stop_id: `S${n}`, stop_order: n, latitude: origin.latitude + (n - 1) * 400 * M, longitude: origin.longitude, radius_m: 100 }));
// a fix `metres` north of the origin, `sec` seconds after the start
const fix = (metres, sec, extra = {}) => ({ at: sec * 1000, latitude: origin.latitude + metres * M, longitude: origin.longitude, accuracy_m: 8, speed_kmh: 5, ...extra });
const kinds = (found) => found.map((f) => `${f.kind} ${f.stop_id} @${f.at / 1000}`);

test('distance between two points is in metres', () => {
  assert.ok(Math.abs(distanceM(origin, { latitude: origin.latitude + 100 * M, longitude: origin.longitude }) - 100) < 0.5);
  assert.equal(distanceM(origin, origin), 0);
});

test('arrives after two slow fixes inside the radius, and leaves after two fixes clearly outside', () => {
  const positions = [fix(-300, 0), fix(-90, 20), fix(-60, 35), fix(0, 50), fix(10, 80), fix(130, 100), fix(200, 110)];
  assert.deepEqual(kinds(detect({ stops, positions })), ['arrived S1 @20', 'left S1 @100']); // the arrival time is the first fix inside
});

test('a bus driving past a stop at speed has not arrived; one fix alone is not enough', () => {
  assert.deepEqual(detect({ stops, positions: [fix(-50, 0, { speed_kmh: 40 }), fix(0, 12, { speed_kmh: 40 }), fix(60, 24, { speed_kmh: 38 })] }), []);
  assert.deepEqual(detect({ stops, positions: [fix(-300, 0), fix(0, 30)] }), []);
  assert.deepEqual(detect({ stops, positions: [fix(0, 0), fix(0, 3)] }), []); // two fixes only seconds apart
});

test('a fix with unknown speed counts; a poor fix is ignored', () => {
  assert.deepEqual(kinds(detect({ stops, positions: [fix(0, 0, { speed_kmh: '' }), fix(5, 15, { speed_kmh: null })] })), ['arrived S1 @0']);
  assert.deepEqual(detect({ stops, positions: [fix(0, 0, { accuracy_m: 200 }), fix(5, 15, { accuracy_m: 150 })] }), []);
});

test('GPS jitter at the edge of the radius does not make it leave', () => {
  const positions = [fix(0, 0), fix(0, 15), fix(105, 30), fix(95, 45), fix(112, 60), fix(98, 75)]; // 100 m radius, 20 m margin
  assert.deepEqual(kinds(detect({ stops, positions })), ['arrived S1 @0']);
});

test('stops are taken in order: an earlier stop is not arrived at again, a later one may be reached when one is skipped', () => {
  const back = [fix(0, 0), fix(0, 15), fix(150, 30), fix(160, 45), fix(5, 100), fix(5, 115)]; // comes back past stop 1
  assert.deepEqual(kinds(detect({ stops, positions: back })), ['arrived S1 @0', 'left S1 @30']);
  const skip = [fix(0, 0), fix(0, 15), fix(150, 30), fix(160, 45), fix(800, 200), fix(800, 215)]; // stop 2 skipped, stop 3 reached
  assert.deepEqual(kinds(detect({ stops, positions: skip })), ['arrived S1 @0', 'left S1 @30', 'arrived S3 @200']);
});

test('what is already known is not found again, and the left time is looked for only after the arrival', () => {
  const positions = [fix(300, 0), fix(250, 10), fix(0, 100), fix(0, 115), fix(200, 130), fix(210, 145)];
  const events = [{ stop_id: 'S1', stop_order: 1, arrived_at: 100000, left_at: null }];
  assert.deepEqual(kinds(detect({ stops, positions, events })), ['left S1 @130']); // the far fixes before the arrival do not count
  assert.deepEqual(detect({ stops, positions, events: [{ stop_id: 'S1', stop_order: 1, arrived_at: 100000, left_at: 130000 }] }), []);
});

test('moving on to the next stop closes the one that was not left', () => {
  const positions = [fix(0, 0), fix(0, 15), fix(400, 90), fix(402, 105)]; // no fix between the stops was outside both
  assert.deepEqual(kinds(detect({ stops, positions })), ['arrived S1 @0', 'left S1 @90', 'arrived S2 @90']);
});

test('stops without a place are ignored', () => {
  assert.deepEqual(detect({ stops: [{ stop_id: 'X', stop_order: 1, latitude: '', longitude: '' }], positions: [fix(0, 0), fix(0, 20)] }), []);
});
