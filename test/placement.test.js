// Which bus a student is on for a date and a trip: a bus change, the late evening trip, or the usual bus.

import test from 'node:test';
import assert from 'node:assert/strict';
import { classOf, parseClasses, lateClassesOf, placementOn, tripRoster, changeDays, feeDue, LATE } from '../src/placement.js';

test('a class is read from the class text, in Roman or numbers', () => {
  assert.deepEqual(['X - A', 'XII - B', '10th', '12', 'XI', 'Class 10', 'x', '', 'LKG'].map(classOf), ['X', 'XII', 'X', 'XII', 'XI', 'X', 'X', '', '']);
  assert.deepEqual(parseClasses('X, 12;  xi'), ['X', 'XII', 'XI']);
  assert.deepEqual(lateClassesOf({}), ['X', 'XII']); // the default
  assert.deepEqual(lateClassesOf({ late_evening_classes: '' }), []);
});

const stu = (id, cls, bus, stop, eb = '', es = '') => ({ student_id: id, class_sec: cls, bus_no: bus, stop, evening_bus_no: eb, evening_stop: es });
const classes = ['X', 'XII'];

test('late evening students take the usual bus in the morning and the late evening trip in the evening', () => {
  const s = stu('A', 'X - A', '01', 'Village', '04', 'SP.Village');
  assert.deepEqual(placementOn(s, [], '2026-12-01', 'Morning', classes), { bus_no: '01', stop: 'Village', tag: '' });
  assert.equal(placementOn(s, [], '2026-12-01', 'Evening', classes), null); // not on the usual evening trip
  assert.deepEqual(placementOn(s, [], '2026-12-01', LATE, classes), { bus_no: '04', stop: 'SP.Village', tag: 'late' });
  // a class that is not a late evening class ignores an evening bus; a student with none is on the usual evening trip
  assert.equal(placementOn(stu('B', 'XI - A', '01', 'V', '04', 'S'), [], '2026-12-01', LATE, classes), null);
  assert.deepEqual(placementOn(stu('C', 'X - A', '01', 'V'), [], '2026-12-01', 'Evening', classes), { bus_no: '01', stop: 'V', tag: '' });
  assert.equal(placementOn(stu('D', 'X - A', 'Outbus', ''), [], '2026-12-01', 'Morning', classes), null);
});

test('a bus change moves the student for both trips, only on its days', () => {
  const s = stu('A', 'V - A', '01', 'Village');
  const ch = [{ change_id: 'C1', student_id: 'A', to_bus_no: '02', to_stop: 'Town', from_date: '2026-12-10', to_date: '2026-12-12', record_status: 'Active' }];
  assert.equal(placementOn(s, ch, '2026-12-09', 'Morning', classes).bus_no, '01');
  for (const session of ['Morning', 'Evening']) assert.deepEqual(placementOn(s, ch, '2026-12-11', session, classes), { bus_no: '02', stop: 'Town', tag: 'change' });
  assert.equal(placementOn(s, ch, '2026-12-13', 'Evening', classes).bus_no, '01');
  // an open change (no last day) goes on; a removed one is ignored
  assert.equal(placementOn(s, [{ ...ch[0], to_date: '' }], '2027-03-01', 'Morning', classes).bus_no, '02');
  assert.equal(placementOn(s, [{ ...ch[0], record_status: 'Removed' }], '2026-12-11', 'Morning', classes).bus_no, '01');
  // the change wins over the late evening bus: they ride the other bus both ways
  assert.equal(placementOn(stu('A', 'X - A', '01', 'V', '04', 'S'), ch, '2026-12-11', 'Evening', classes).bus_no, '02');
  assert.equal(placementOn(stu('A', 'X - A', '01', 'V', '04', 'S'), ch, '2026-12-11', LATE, classes), null);
});

test('the roster of a trip lists the students of that bus, with where they board', () => {
  const students = [stu('A', 'X - A', '01', 'V1', '04', 'S1'), stu('B', 'V - A', '01', 'V2'), stu('C', 'XII - A', '04', 'V3', '04', 'S3'), stu('D', 'IV - A', '02', 'V4')];
  const ch = [{ student_id: 'D', to_bus_no: '01', to_stop: '', from_date: '2026-12-01', to_date: '', record_status: 'Active' }];
  const ids = (bus, session) => tripRoster(students, ch, { bus_no: bus, date: '2026-12-05', session, classes }).map((r) => r.student_id + (r.tag ? `:${r.tag}` : ''));
  assert.deepEqual(ids('01', 'Morning'), ['A', 'B', 'D:change']);
  assert.deepEqual(ids('01', 'Evening'), ['B', 'D:change']); // A went on the late trip
  assert.deepEqual(ids('04', 'Evening'), []); // C is on the late trip too
  assert.deepEqual(ids('04', LATE), ['A:late', 'C:late']);
});

test('a bus change lasts from its first day to its last, both counted, and reminds at the limit', () => {
  const c = { from_date: '2026-12-01', to_date: '2026-12-15' };
  assert.equal(changeDays(c, '2026-12-30'), 15);
  assert.equal(changeDays({ from_date: '2026-12-01', to_date: '' }, '2026-12-10'), 10); // open: up to today
  assert.equal(feeDue(c, '2026-12-02', 15), true); // known to be 15 days from the start
  assert.equal(feeDue({ from_date: '2026-12-01', to_date: '2026-12-14' }, '2026-12-02', 15), false);
  assert.equal(feeDue({ ...c, fee_noted_at: '2026-12-02 10:00' }, '2026-12-02', 15), false); // marked seen
  // extending a 10-day change to 18 days reminds at that moment
  assert.equal(feeDue({ from_date: '2026-12-01', to_date: '2026-12-10' }, '2026-12-05', 15), false);
  assert.equal(feeDue({ from_date: '2026-12-01', to_date: '2026-12-18' }, '2026-12-05', 15), true);
});
