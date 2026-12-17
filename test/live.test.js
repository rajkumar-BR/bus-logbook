// The driver's phone app: trips (runs), stops reached, bus positions kept for 7 days.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createLive } from '../src/live.js';
import { LIVE_TABS } from '../src/schema.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

// An in-memory stand-in with the same storage.live calls as the Postgres storage.
function memoryStorage(initial = {}) {
  const tables = { Buses: [], 'Bus stops': [], ...Object.fromEntries(Object.keys(LIVE_TABS).map((t) => [t, []])), ...initial };
  const matches = (row, equals) => Object.entries(equals).every(([k, v]) => String(row[k] ?? '') === String(v));
  return {
    tables,
    async read(tab) { return tables[tab].map((r) => ({ ...r })); },
    live: {
      async find(tab, { equals = {}, after = null, newestFirst = false, orderBy = '_id', limit = 0 } = {}) {
        let rows = tables[tab].map((r, i) => ({ ...r, _id: i })).filter((r) => matches(r, equals) && (!after || String(r[after[0]]) > after[1]));
        rows.sort((a, b) => (String(a[orderBy]) < String(b[orderBy]) ? -1 : String(a[orderBy]) > String(b[orderBy]) ? 1 : 0));
        if (newestFirst) rows.reverse();
        if (limit) rows = rows.slice(0, limit);
        return rows.map(({ _id, ...r }) => r);
      },
      async append(tab, rows) { tables[tab].push(...rows.map((r) => ({ ...r }))); return rows.length; },
      async patch(tab, equals, patch) { const hit = tables[tab].filter((r) => matches(r, equals)); hit.forEach((r) => Object.assign(r, patch)); return hit.length; },
      async prune(tab, column, before) { const keep = tables[tab].filter((r) => !(String(r[column]) < before)); const n = tables[tab].length - keep.length; tables[tab].length = 0; tables[tab].push(...keep); return n; },
    },
  };
}

const BUSES = [{ bus_no: '01', driver_name: 'Ravi', active: true }, { bus_no: '02', active: true }];
const STOPS = [
  { stop_id: 'S1', bus_no: '01', trip_number: 1, stop_order: 1, stop: 'Valaiyur', pickup_time: '07:40', drop_time: '17:10', latitude: 12.9716, longitude: 80.2209, radius_m: 100 },
  { stop_id: 'S2', bus_no: '01', trip_number: 1, stop_order: 2, stop: 'School', pickup_time: '08:30', drop_time: '16:00', latitude: 12.98, longitude: 80.23, radius_m: 150 },
  { stop_id: 'S3', bus_no: '01', trip_number: 1, stop_order: 3, stop: 'Removed stop', record_status: 'Removed' },
  { stop_id: 'T1', bus_no: '02', trip_number: 1, stop_order: 1, stop: 'Other bus stop' },
];

function setup(clock = { t: new Date('2026-12-02T03:00:00Z') }) {
  const storage = memoryStorage({ Buses: BUSES.map((b) => ({ ...b })), 'Bus stops': STOPS.map((s) => ({ ...s })) });
  const live = createLive(storage, { user: 'ravi@school.test', now: () => new Date(clock.t), today: () => '2026-12-02' });
  return { storage, live, clock };
}

test('a driver starts a morning trip and gets its stops with planned times and places', async () => {
  const { live } = setup();
  const r = await live.startRun('01', { trip_number: 1, direction: 'morning' });
  assert.equal(r.run.status, 'Running');
  assert.equal(r.run.run_date, '2026-12-02');
  assert.deepEqual(r.stops.map((s) => [s.stop, s.planned_time, s.latitude]), [['Valaiyur', '07:40', 12.9716], ['School', '08:30', 12.98]]); // a removed stop is not there
  const evening = await live.startRun('01', { trip_number: 1, direction: 'evening' });
  assert.deepEqual(evening.stops.map((s) => s.planned_time), ['17:10', '16:00']); // the drop times in the evening
  await assert.rejects(live.startRun('01', { trip_number: 1, direction: 'noon' }), /morning or evening/);
  await assert.rejects(live.startRun('01', { trip_number: 4, direction: 'morning' }), /no stops in trip 4/);
  await assert.rejects(live.startRun('09', { trip_number: 1, direction: 'morning' }), /not active or does not exist/);
});

test('starting a trip closes one left open, and the app can find the running trip again', async () => {
  const { live, storage } = setup();
  const first = await live.startRun('01', { trip_number: 1, direction: 'morning' });
  assert.equal((await live.currentRun('01')).run.run_id, first.run.run_id);
  assert.equal(await live.currentRun('02'), null);
  const second = await live.startRun('01', { trip_number: 1, direction: 'evening' });
  assert.equal((await live.currentRun('01')).run.run_id, second.run.run_id);
  assert.equal(storage.tables['Trip runs'].find((r) => r.run_id === first.run.run_id).status, 'Ended');
  await live.endRun(second.run.run_id);
  assert.equal(await live.currentRun('01'), null);
  await live.endRun(second.run.run_id); // again: nothing changes
});

test('a trip left open for a day is not treated as running', async () => {
  const { live, clock } = setup();
  await live.startRun('01', { trip_number: 1, direction: 'morning' });
  clock.t = new Date('2026-12-02T23:00:00Z');
  assert.equal(await live.currentRun('01'), null);
  assert.deepEqual(await live.getLive(), []);
});

test('arrived and left are saved once per stop; sending them again changes nothing', async () => {
  const { live } = setup();
  const { run } = await live.startRun('01', { trip_number: 1, direction: 'morning' });
  const a = await live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S1', at: '2026-12-02T02:08:00Z', source: 'auto', latitude: 12.9717, longitude: 80.2208, accuracy_m: 12.4 });
  assert.deepEqual([a.stop, a.planned_time, a.arrived_at, a.arrived_source, a.left_at, a.accuracy_m], ['Valaiyur', '07:40', '2026-12-02T02:08:00Z', 'auto', '', 12]);
  const again = await live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S1', at: '2026-12-02T02:09:00Z', source: 'manual' });
  assert.equal(again.arrived_at, '2026-12-02T02:08:00Z'); // the first one stays
  const left = await live.recordEvent(run.run_id, { kind: 'left', stop_id: 'S1', at: '2026-12-02T02:11:00Z', source: 'manual' });
  assert.deepEqual([left.arrived_at, left.left_at, left.left_source], ['2026-12-02T02:08:00Z', '2026-12-02T02:11:00Z', 'manual']);
  const onlyLeft = await live.recordEvent(run.run_id, { kind: 'left', stop_id: 'S2', at: '2026-12-02T02:40:00Z' }); // the arrival was missed
  assert.deepEqual([onlyLeft.arrived_at, onlyLeft.left_at], ['', '2026-12-02T02:40:00Z']);
  await assert.rejects(live.recordEvent(run.run_id, { kind: 'gone', stop_id: 'S1' }), /arrived or left/);
  await assert.rejects(live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'T1' }), /not on this trip/); // another bus's stop
  await assert.rejects(live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S2', at: '2026-12-05T00:00:00Z' }), /in the future/);
  await assert.rejects(live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S2', at: '2026-11-01T00:00:00Z' }), /more than a day old/);
  await assert.rejects(live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S2', at: 'tomorrow-ish' }), /not a valid time/);
  await assert.rejects(live.recordEvent('R-none', { kind: 'arrived', stop_id: 'S1' }), /not found/);
  assert.equal((await live.getRuns({ date: '2026-12-02' }))[0].events.length, 2);
});

test('positions are saved in batches, bad points are skipped, and the last one shows on the live list', async () => {
  const { live, clock } = setup();
  const { run } = await live.startRun('01', { trip_number: 1, direction: 'morning' });
  clock.t = new Date('2026-12-02T02:05:00Z');
  const saved = await live.addPositions(run.run_id, [
    { at: '2026-12-02T02:01:00Z', latitude: 12.97, longitude: 80.22, accuracy_m: 9, speed_kmh: 31 },
    { at: '2026-12-02T02:04:30Z', latitude: 12.9716, longitude: 80.2209, accuracy_m: 8 },
    { latitude: 999, longitude: 80 }, { latitude: 'x', longitude: 1 }, { at: 'not a time', latitude: 12, longitude: 80 },
  ]);
  assert.deepEqual(saved, { saved: 2, skipped: 3, events: [] });
  await live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S1', at: '2026-12-02T02:04:40Z' });
  const [bus] = await live.getLive();
  assert.deepEqual([bus.bus_no, bus.driver_name, bus.direction], ['01', 'Ravi', 'morning']);
  assert.deepEqual([bus.position.latitude, bus.position.at, bus.position.age_seconds], [12.9716, '2026-12-02T02:04:30Z', 30]);
  assert.deepEqual([bus.last_stop.stop, bus.next_stop], ['Valaiyur', 'School']);
  assert.equal((await live.getTrail(run.run_id)).points.length, 2);
  await assert.rejects(live.addPositions(run.run_id, 'nope'), /list of positions/);
});

test('sending positions records the stops the bus arrived at and left, by itself', async () => {
  const { live, clock } = setup();
  const { run } = await live.startRun('01', { trip_number: 1, direction: 'morning' });
  const at = (sec) => new Date(Date.UTC(2026, 11, 2, 3, 0, sec)).toISOString();
  const near = (m) => ({ latitude: 12.9716 + m / 111320, longitude: 80.2209, accuracy_m: 8, speed_kmh: 4 });
  clock.t = new Date('2026-12-02T03:02:00Z');
  const first = await live.addPositions(run.run_id, [{ at: at(10), ...near(-300) }, { at: at(40), ...near(-20) }, { at: at(55), ...near(0) }]);
  assert.deepEqual(first.events.map((e) => [e.stop, e.arrived_at, e.arrived_source, e.left_at]), [['Valaiyur', '2026-12-02T03:00:40Z', 'auto', '']]);
  const again = await live.addPositions(run.run_id, [{ at: at(70), ...near(3) }]); // still there: nothing new
  assert.deepEqual(again.events, []);
  const left = await live.addPositions(run.run_id, [{ at: at(90), ...near(160) }, { at: at(105), ...near(200) }]);
  assert.deepEqual(left.events.map((e) => [e.stop, e.left_at, e.left_source]), [['Valaiyur', '2026-12-02T03:01:30Z', 'auto']]);
  assert.equal((await live.getRuns({ date: '2026-12-02' }))[0].events.length, 1);
  await live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S2', at: '2026-12-02T03:01:50Z', source: 'manual' }); // the driver taps by hand
  assert.equal((await live.getRuns({ date: '2026-12-02' }))[0].events.find((e) => e.stop_id === 'S2').arrived_source, 'manual');
  await live.endRun(run.run_id);
  assert.deepEqual((await live.addPositions(run.run_id, [{ at: at(110), ...near(0) }])).events, []); // a finished trip records nothing more
});

test('positions older than 7 days are removed; the arrived and left times are not', async () => {
  const { live, storage, clock } = setup();
  const { run } = await live.startRun('01', { trip_number: 1, direction: 'morning' });
  await live.recordEvent(run.run_id, { kind: 'arrived', stop_id: 'S1', at: '2026-12-02T02:08:00Z' });
  storage.tables['Bus positions'].push(
    { run_id: run.run_id, bus_no: '01', recorded_at: '2026-11-20T02:00:00Z', latitude: 1, longitude: 1 },
    { run_id: run.run_id, bus_no: '01', recorded_at: '2026-11-26T01:59:00Z', latitude: 1, longitude: 1 }, // just over 7 days before
    { run_id: run.run_id, bus_no: '01', recorded_at: '2026-11-30T02:00:00Z', latitude: 1, longitude: 1 },
  );
  clock.t = new Date('2026-12-03T02:00:00Z');
  assert.equal(await live.pruneOldPositions({ force: true }), 2);
  assert.deepEqual(storage.tables['Bus positions'].map((p) => p.recorded_at), ['2026-11-30T02:00:00Z']);
  assert.equal(storage.tables['Stop events'].length, 1);
  assert.equal(storage.tables['Trip runs'].length, 1);
});

test('postgres: live tables work one query at a time and stay inside their organisation', opts, async () => {
  const base = await freshStorage();
  try {
    const mine = base.forSchool('school-001');
    const other = base.forSchool('school-002');
    await mine.live.append('Bus positions', [
      { run_id: 'R1', bus_no: '01', recorded_at: '2026-12-02T02:00:00Z', latitude: 12.9, longitude: 80.2, accuracy_m: 5 },
      { run_id: 'R1', bus_no: '01', recorded_at: '2026-12-02T02:00:30Z', latitude: 12.91, longitude: 80.21 },
    ]);
    await other.live.append('Bus positions', [{ run_id: 'R1', bus_no: '01', recorded_at: '2026-11-01T00:00:00Z', latitude: 1, longitude: 1 }]);
    const [last] = await mine.live.find('Bus positions', { equals: { run_id: 'R1' }, newestFirst: true, orderBy: 'recorded_at', limit: 1 });
    assert.deepEqual([last.recorded_at, last.latitude, last.accuracy_m], ['2026-12-02T02:00:30Z', 12.91, '']);
    assert.equal((await other.live.find('Bus positions')).length, 1);
    assert.equal(await mine.live.patch('Bus positions', { run_id: 'R1' }, { bus_no: '02' }), 2);
    assert.equal((await other.live.find('Bus positions'))[0].bus_no, '01'); // the other organisation's rows are untouched
    assert.equal(await mine.live.prune('Bus positions', 'recorded_at', '2026-12-02T02:00:10Z'), 1);
    assert.equal((await mine.live.find('Bus positions')).length, 1);
    assert.equal((await other.live.find('Bus positions')).length, 1); // pruning is per organisation too
    await assert.rejects(mine.live.find('Buses'), /not a live table/);
    await assert.rejects(mine.live.find('Bus positions', { equals: { 'run_id" OR 1=1 --': 'x' } }), /no column/);
  } finally { await base.drop(); }
});

test('the GPS day: the start and end times of each trip leg, for the Record a bus day form', async () => {
  const { live, storage } = setup();
  const at = (hhmm, day = '2026-12-02') => new Date(`${day}T${hhmm}:00`).toISOString().replace(/\.\d{3}Z$/, 'Z'); // local clock time, so the test does not depend on the zone
  const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const run = (run_id, direction, started, status, ended = '') => ({ run_id, bus_no: '01', trip_number: 1, direction, run_date: '2026-12-02', started_at: at(started), ended_at: ended ? at(ended) : '', status });
  const ev = (run_id, stop_id, stop, stop_order, arrived, left) => ({ event_id: `V-${run_id}-${stop_id}`, run_id, stop_id, stop, stop_order, arrived_at: arrived ? at(arrived) : '', left_at: left ? at(left) : '' });
  storage.tables['Trip runs'].push(
    run('R-old', 'morning', '07:00', 'Ended', '07:10'), // started by mistake, then started again: the later one counts
    run('R-m', 'morning', '07:30', 'Ended', '09:00'),
    run('R-e', 'evening', '15:55', 'Running'),
  );
  storage.tables['Stop events'].push(
    ev('R-old', 'S1', 'Valaiyur', 1, '07:01', '07:02'),
    ev('R-m', 'S1', 'Valaiyur', 1, '07:41', '07:42'), ev('R-m', 'S2', 'School', 2, '08:58', ''),
    ev('R-e', 'S2', 'School', 2, '', '16:02'),
  );
  const day = await live.getGpsDay('01', '2026-12-02');
  assert.deepEqual(day.legs.map((l) => [l.trip_number, l.session, l.actual_start, l.actual_end, l.running]), [
    [1, 'Morning', hhmm(at('07:42')), hhmm(at('08:58')), false], // leaves the first stop, reaches the school
    [1, 'Evening', hhmm(at('16:02')), '', true], // leaves the school; still running, so no end yet
  ]);
  // the evening trip reaches its last stop and is ended
  storage.tables['Stop events'].push(ev('R-e', 'S1', 'Valaiyur', 1, '17:20', ''));
  Object.assign(storage.tables['Trip runs'].find((r) => r.run_id === 'R-e'), { status: 'Ended', ended_at: at('17:25') });
  assert.equal((await live.getGpsDay('01', '2026-12-02')).legs[1].actual_end, hhmm(at('17:20')));
  // with no stop events the driver's own start and end of the trip are used
  storage.tables['Trip runs'].push({ ...run('R-x', 'morning', '07:35', 'Ended', '08:50'), trip_number: 2 });
  const second = (await live.getGpsDay('01', '2026-12-02')).legs.find((l) => l.trip_number === 2);
  assert.deepEqual([second.actual_start, second.actual_end], [hhmm(at('07:35')), hhmm(at('08:50'))]);
  // another day or another bus has nothing; a bad date is refused
  assert.deepEqual((await live.getGpsDay('01', '2026-12-01')).legs, []);
  assert.deepEqual((await live.getGpsDay('02', '2026-12-02')).legs, []);
  await assert.rejects(live.getGpsDay('01', 'yesterday'), /must look like/);
});
