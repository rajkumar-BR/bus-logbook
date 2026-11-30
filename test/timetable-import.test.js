// Reading the "BUS DETAILS WITH TIMINGS" sheet into trips.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTime, parseTimetableRows } from '../src/timetable-import.js';

test('times like "7.40 AM" become 24-hour times; a drop time before noon is read as afternoon', () => {
  assert.equal(parseTime('7.40 AM', 'pick').time, '07:40');
  assert.equal(parseTime('8.00AM ', 'pick').time, '08:00');
  assert.equal(parseTime('5.10 PM', 'drop').time, '17:10');
  assert.equal(parseTime('4.30 pm', 'drop').time, '16:30');
  assert.equal(parseTime('12.30 PM', 'drop').time, '12:30');
  assert.equal(parseTime('17:10', 'drop').time, '17:10');
  const wrong = parseTime('5.10 AM', 'drop');
  assert.equal(wrong.time, '17:10');
  assert.match(wrong.note, /read as 17:10/);
  assert.equal(parseTime('', 'drop').time, '');
  assert.equal(parseTime(null, 'pick').time, '');
  assert.match(parseTime('soon', 'pick').error, /cannot read/);
  assert.match(parseTime('13.00 PM', 'pick').error, /not a valid time/);
  assert.match(parseTime('7.75 AM', 'pick').error, /not a valid time/);
});

const HEADER = ['Bus No', 'Vec . No', 'Driver name', 'PICK UP TIMINGS', 'DROP TIMINGS', 'Village Name ', 'Students Strength', 'KMS MORNING', 'KMS EVENING'];

test('stops are grouped into trips that end at SCHOOL, with the trip km taken from its rows', () => {
  const { buses, warnings } = parseTimetableRows([
    [],
    HEADER,
    [8, 'TN1', 'Durai', '7.50 AM', '5.10 PM', 'Nagalapuram', 3, 23, 19],
    [8, 'TN1', 'Durai', '8.45 AM', '4.20 PM', ' SCHOOL ', null, 23, 19],
    [8, 'TN1', 'Durai', '8.55 AM', '4.10 PM', 'Kunnumedu  ', 38, null, null], // no km on this row
    [8, 'TN1', 'Durai', '9.05 AM', '4.00 PM', 'SCHOOL', null, 6, 6],
    [],
    [10, 'TN2', 'Kamal', '8.00 AM', '5.00 PM', 'Perambalur', 2, 36, 36], // a bus with no SCHOOL row is one trip
  ]);
  assert.deepEqual(buses.map((b) => b.bus), ['8', '10']);
  const [eight, ten] = buses;
  assert.equal(eight.driver, 'Durai');
  assert.equal(eight.vehicle, 'TN1');
  assert.deepEqual(eight.trips.map((t) => [t.stops.map((x) => x.stop), t.morning_km, t.evening_km]), [[['Nagalapuram', 'SCHOOL'], 23, 19], [['Kunnumedu', 'SCHOOL'], 6, 6]]);
  assert.deepEqual(eight.trips[0].stops[0], { stop: 'Nagalapuram', pickup_time: '07:50', drop_time: '17:10', students: 3 });
  assert.equal(eight.trips[0].stops[1].students, '');
  assert.equal(ten.trips.length, 1);
  assert.equal(ten.trips[0].morning_km, 36);
  assert.deepEqual(warnings, []);
});

test('problems are reported and the rest is still read', () => {
  const { buses, warnings } = parseTimetableRows([
    HEADER,
    [2, 'TN', 'Siva', '8.10 AM', '5.10 AM', 'Nakkaselam', 12, 7, 7],
    [2, 'TN', 'Siva', 'late', null, 'Puthur', 'many', 7, 'x'],
    [2, 'TN', 'Siva', '8.30 AM', '4.35 PM', 'SCHOOL', 40, 7, 8],
    [2, 'TN', 'Siva', '8.40 AM', '4.30 PM', '', 1, 7, 7], // no stop name
  ]);
  assert.equal(buses[0].trips[0].stops.length, 3);
  assert.equal(buses[0].trips[0].stops[0].drop_time, '17:10');
  assert.equal(buses[0].trips[0].stops[1].pickup_time, '');
  assert.equal(buses[0].trips[0].stops[1].students, '');
  assert.equal(buses[0].trips[0].evening_km, 7); // the first value is used
  const all = warnings.join('\n');
  assert.match(all, /read as 17:10/);
  assert.match(all, /cannot read the time "late"/);
  assert.match(all, /students "many"/);
  assert.match(all, /evening km "x"/);
  assert.match(all, /SCHOOL stop's 40 students were left out/);
  assert.equal(buses[0].trips[0].stops[2].students, ''); // and it is saved without them
  assert.match(all, /skipped, it has no stop name/);
  assert.match(all, /several evening km values \(7, 8\)/);
});

test('a sheet without the expected columns is refused', () => {
  assert.throws(() => parseTimetableRows([['Name', 'Age']]), /header row/);
  assert.throws(() => parseTimetableRows([['Bus No', 'PICK UP TIMINGS']]), /DROP TIMINGS/);
});
