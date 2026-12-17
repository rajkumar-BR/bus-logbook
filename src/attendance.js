// Attendance: who was on a bus on a trip. A trip is the morning trip (to school), the evening trip (home) or the late evening trip (some classes) of a day.
// Who is expected on a trip comes from placement.js: a temporary bus change, a late evening bus, or the usual bus.
// One row per student marked present; a student not marked is absent. Saving a trip replaces its set of present students.
//
// Kept for good. It grows every school day, so it lives in a live table (one query at a time, see storage/postgres.js),
// not in the tables loaded with every transaction.

import { randomUUID } from 'node:crypto';
import { UserError } from './ai.js';
import { SESSIONS, LATE, tripRoster, awayRoster, lateClassesOf } from './placement.js';
import * as L from './logic.js';

export { SESSIONS };
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00`));

export function createAttendance(storage, { user = '', now = () => new Date(), today = () => now().toLocaleDateString('en-CA') } = {}) {
  const live = storage.live;
  if (!live) throw new Error('This storage cannot keep attendance.');

  async function checkTrip(input) {
    const bus_no = String(input.bus_no || '').trim();
    const date = String(input.date || '').trim() || today();
    const session = String(input.session || '').trim();
    if (!SESSIONS.includes(session)) throw new UserError('Choose the morning, the evening or the late evening trip.');
    if (!isDate(date) || date > today()) throw new UserError('Choose a valid date that is not in the future.');
    const bus = (await storage.read('Buses')).find((b) => b.bus_no === bus_no && b.active !== false);
    if (!bus) throw new UserError('Choose an active bus.', 404);
    return { bus_no, date, session };
  }
  // the students expected on this bus, date and trip: [{ student_id, stop, tag }]
  async function rosterOf({ bus_no, date, session }) {
    const [students, changes, settings] = await Promise.all([storage.read('Students'), storage.read('Bus changes'), storage.read('Settings')]);
    const active = students.filter((x) => x.student_id && x.record_status !== 'Removed');
    return [...tripRoster(active, changes, { bus_no, date, session, classes: lateClassesOf(L.settingsMap(settings)) }), ...awayRoster(active, changes, { bus_no, date, session })];
  }
  const present = async ({ bus_no, date, session }) => (await live.find('Attendance', { equals: { bus_no, att_date: date, session } })).filter((r) => r.status !== 'Removed');

  // Who was marked present on this bus, date and trip.
  async function getAttendance(input = {}) {
    const trip = await checkTrip(input);
    const rows = await present(trip);
    const last = rows.reduce((a, r) => (String(r.marked_at) > String(a.marked_at || '') ? r : a), {});
    return { ...trip, roster: await rosterOf(trip), present: rows.map((r) => r.student_id), marked_by: last.marked_by || '', marked_at: last.marked_at || '' };
  }

  // Replace the set of students present on this bus, date and trip with `present` (student ids of that bus).
  async function saveAttendance(input = {}) {
    const trip = await checkTrip(input);
    const wanted = [...new Set((Array.isArray(input.present) ? input.present : []).map(String))];
    const onBus = new Set((await rosterOf(trip)).filter((r) => r.tag !== 'away').map((r) => r.student_id));
    const stranger = wanted.find((id) => !onBus.has(id));
    if (stranger) throw new UserError('A student in the list is not on this bus. Reload the page and try again.');
    const have = await present(trip);
    const haveIds = new Set(have.map((r) => r.student_id));
    const add = wanted.filter((id) => !haveIds.has(id));
    const drop = have.filter((r) => !wanted.includes(r.student_id)).map((r) => r.attendance_id);
    const stamp = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
    if (drop.length) await live.patch('Attendance', { attendance_id: drop }, { status: 'Removed', marked_by: user, marked_at: stamp });
    if (add.length) await live.append('Attendance', add.map((student_id) => ({ attendance_id: `AT-${randomUUID().slice(0, 8)}`, student_id, ...trip, att_date: trip.date, marked_by: user, marked_at: stamp, status: 'Present' })));
    return { ...trip, present: wanted.length, students: onBus.size, added: add.length, taken_off: drop.length };
  }

  return { getAttendance, saveAttendance };
}
