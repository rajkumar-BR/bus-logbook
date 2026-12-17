// Attendance: who was on a bus on a trip (morning or evening of a day).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttendance } from '../src/attendance.js';
import { LIVE_TABS } from '../src/schema.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

// An in-memory stand-in with the same storage.live calls as the Postgres storage (a list of values matches any of them).
function memoryStorage(initial = {}) {
  const tables = { Buses: [], Students: [], 'Bus changes': [], Settings: [], ...Object.fromEntries(Object.keys(LIVE_TABS).map((t) => [t, []])), ...initial };
  const matches = (row, equals) => Object.entries(equals).every(([k, v]) => (Array.isArray(v) ? v.map(String).includes(String(row[k] ?? '')) : String(row[k] ?? '') === String(v)));
  return {
    tables,
    async read(tab) { return tables[tab].map((r) => ({ ...r })); },
    live: {
      async find(tab, { equals = {} } = {}) { return tables[tab].filter((r) => matches(r, equals)).map((r) => ({ ...r })); },
      async append(tab, rows) { tables[tab].push(...rows.map((r) => ({ ...r }))); return rows.length; },
      async patch(tab, equals, patch) { const hit = tables[tab].filter((r) => matches(r, equals)); hit.forEach((r) => Object.assign(r, patch)); return hit.length; },
    },
  };
}
const BUSES = [{ bus_no: '01', active: true }, { bus_no: '02', active: true }, { bus_no: '09', active: false }];
const STUDENTS = [
  { student_id: 'S1', name: 'Anu', bus_no: '01', record_status: 'Active' }, { student_id: 'S2', name: 'Babu', bus_no: '01', record_status: 'Active' },
  { student_id: 'S3', name: 'Chitra', bus_no: '01', record_status: 'Active' }, { student_id: 'S4', name: 'Dev', bus_no: '02', record_status: 'Active' },
  { student_id: 'S5', name: 'Gone', bus_no: '01', record_status: 'Removed' },
];
const setup = (who = 'Asha') => {
  const storage = memoryStorage({ Buses: BUSES.map((b) => ({ ...b })), Students: STUDENTS.map((s) => ({ ...s })) });
  const clock = { t: new Date('2026-12-02T03:00:00Z') };
  return { storage, clock, att: createAttendance(storage, { user: who, now: () => clock.t, today: () => '2026-12-02' }) };
};

test('attendance: the students ticked present are saved for a bus, date and trip, and read back', async () => {
  const { att } = setup();
  assert.deepEqual((await att.getAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning' })).present, []);
  const r = await att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning', present: ['S1', 'S3'] });
  assert.deepEqual([r.present, r.students, r.added, r.taken_off], [2, 3, 2, 0]);
  const back = await att.getAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning' });
  assert.deepEqual([back.present.sort(), back.marked_by], [['S1', 'S3'], 'Asha']);
  // the evening trip and another date are separate
  assert.deepEqual((await att.getAttendance({ bus_no: '01', date: '2026-12-02', session: 'Evening' })).present, []);
  assert.deepEqual((await att.getAttendance({ bus_no: '01', date: '2026-12-01', session: 'Morning' })).present, []);
});

test('attendance: saving again replaces the set; only the changes are written', async () => {
  const { att, storage } = setup();
  await att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning', present: ['S1', 'S2'] });
  const r = await att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning', present: ['S2', 'S3'] }); // S1 off, S3 on
  assert.deepEqual([r.added, r.taken_off], [1, 1]);
  assert.deepEqual((await att.getAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning' })).present.sort(), ['S2', 'S3']);
  assert.equal(storage.tables.Attendance.filter((x) => x.status === 'Removed').length, 1); // kept, marked removed
  await att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning', present: ['S2', 'S3'] }); // no change: nothing written
  assert.equal(storage.tables.Attendance.length, 3);
  await att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning', present: [] }); // everyone off
  assert.deepEqual((await att.getAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning' })).present, []);
  await att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning', present: ['S1'] }); // and back on
  assert.deepEqual((await att.getAttendance({ bus_no: '01', date: '2026-12-02', session: 'Morning' })).present, ['S1']);
});

test('attendance: bad requests are refused', async () => {
  const { att } = setup();
  const ok = { bus_no: '01', date: '2026-12-02', session: 'Morning', present: ['S1'] };
  for (const [input, re] of [
    [{ ...ok, session: 'Noon' }, /morning, the evening or the late evening/], [{ ...ok, session: '' }, /morning, the evening or the late evening/],
    [{ ...ok, date: '2026-12-03' }, /not in the future/], [{ ...ok, date: 'abc' }, /valid date/],
    [{ ...ok, bus_no: '09' }, /active bus/], [{ ...ok, bus_no: '77' }, /active bus/],
    [{ ...ok, present: ['S4'] }, /not on this bus/], [{ ...ok, present: ['S5'] }, /not on this bus/], [{ ...ok, present: ['nobody'] }, /not on this bus/],
  ]) await assert.rejects(att.saveAttendance(input), re);
  assert.deepEqual((await att.getAttendance({ bus_no: '01', session: 'Evening' })).date, '2026-12-02'); // no date means today
});

test('postgres attendance: saved, replaced and read back through the real live storage', opts, async () => {
  const storage = await freshStorage();
  try {
    await storage.transact((tx) => {
      tx.append('Buses', [{ bus_no: '01', active: true }]);
      tx.append('Students', [{ student_id: 'S1', name: 'Anu', bus_no: '01', record_status: 'Active' }, { student_id: 'S2', name: 'Babu', bus_no: '01', record_status: 'Active' }, { student_id: 'S3', name: 'Chitra', bus_no: '01', record_status: 'Active' }]);
    });
    const att = createAttendance(storage, { user: 'Asha', today: () => '2026-12-02' });
    const trip = { bus_no: '01', date: '2026-12-02', session: 'Evening' };
    await att.saveAttendance({ ...trip, present: ['S1', 'S2'] });
    await att.saveAttendance({ ...trip, present: ['S2', 'S3'] }); // S1 off (several ids in one patch), S3 on
    assert.deepEqual((await att.getAttendance(trip)).present.sort(), ['S2', 'S3']);
    assert.deepEqual((await att.getAttendance({ ...trip, session: 'Morning' })).present, []);
    const rows = await storage.live.find('Attendance', { equals: { bus_no: '01' } });
    assert.deepEqual([rows.length, rows.filter((r) => r.status === 'Removed').length, rows[0].att_date], [3, 1, '2026-12-02']);
  } finally { await storage.drop(); }
});

test('attendance: the late evening trip lists its own students, and a bus change moves a student to the other bus', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }, { bus_no: '02', active: true }, { bus_no: '04', active: true }],
    Students: [
      { student_id: 'A', name: 'Anu', class_sec: 'X - A', bus_no: '01', stop: 'V1', evening_bus_no: '04', evening_stop: 'SP.V1', record_status: 'Active' },
      { student_id: 'B', name: 'Babu', class_sec: 'V - A', bus_no: '01', stop: 'V2', record_status: 'Active' },
      { student_id: 'C', name: 'Chitra', class_sec: 'IV - A', bus_no: '02', stop: 'V3', record_status: 'Active' },
    ],
    'Bus changes': [{ change_id: 'BC1', student_id: 'C', to_bus_no: '01', to_stop: 'V2', from_date: '2026-12-01', to_date: '', record_status: 'Active' }],
  });
  const att = createAttendance(storage, { user: 'Asha', now: () => new Date('2026-12-02T03:00:00Z'), today: () => '2026-12-02' });
  const ids = async (bus, session) => (await att.getAttendance({ bus_no: bus, date: '2026-12-02', session })).roster.map((r) => r.student_id + (r.tag ? `:${r.tag}` : ''));
  assert.deepEqual(await ids('01', 'Morning'), ['A', 'B', 'C:change']);
  assert.deepEqual(await ids('01', 'Evening'), ['B', 'C:change']); // A is on the late evening trip
  assert.deepEqual(await ids('02', 'Morning'), ['C:away']); // C is on bus 01 for now: still listed on bus 02, greyed out
  await assert.rejects(att.saveAttendance({ bus_no: '02', date: '2026-12-02', session: 'Morning', present: ['C'] }), /not on this bus/); // and cannot be marked there
  assert.deepEqual(await ids('04', 'Late evening'), ['A:late']);
  // saving the late evening trip: only its own students
  assert.equal((await att.saveAttendance({ bus_no: '04', date: '2026-12-02', session: 'Late evening', present: ['A'] })).present, 1);
  await assert.rejects(att.saveAttendance({ bus_no: '04', date: '2026-12-02', session: 'Late evening', present: ['B'] }), /not on this bus/);
  await assert.rejects(att.saveAttendance({ bus_no: '01', date: '2026-12-02', session: 'Evening', present: ['A'] }), /not on this bus/); // A is not on the usual evening trip
  assert.deepEqual((await att.getAttendance({ bus_no: '04', date: '2026-12-02', session: 'Late evening' })).present, ['A']);
});
