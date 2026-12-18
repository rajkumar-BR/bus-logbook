// The new academic year (students move up a class) and the new admissions import.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/service.js';
import { promote, rungOf } from '../src/promotion.js';
import { planStudentImport, applyStudentImport, studentTemplate } from '../src/student-import.js';

function memoryStorage(initial = {}) {
  const tables = Object.fromEntries([
    'Buses', 'Routes', 'Route assignments', 'Daily reports', 'Trips', 'Entries', 'Parts changed',
    'Workshops', 'Lists', 'Settings', 'Bus documents', 'Change log', 'Tyres', 'Tyre fitments', 'Tyre retreads', 'Trip settings', 'Expense items', 'Bill lines', 'Bus stops', 'Bus trips', 'Fuel records', 'Diesel prices', 'Outpasses', 'Fee collections', 'Expense categories', 'Students', 'Bus changes',
  ].map((tab) => [tab, initial[tab] || []]));
  return {
    tables,
    async read(tab) { return tables[tab].map((row) => ({ ...row })); },
    async transact(fn) {
      return fn({
        read(tab) { return tables[tab].map((row) => ({ ...row })); },
        append(tab, rows) { tables[tab].push(...rows.map((row) => ({ ...row }))); },
        update(tab, match, patch) { return tables[tab].filter(match).map((row) => { Object.assign(row, patch); return { after: { ...row } }; }); },
      });
    },
  };
}

test('the class ladder: LKG > UKG > I ... > XII, the section is kept, XII leaves, an unreadable class is left alone', () => {
  assert.deepEqual([promote('LKG - A').class_sec, promote('UKG').class_sec, promote('UKG - B').class_sec, promote('I - C').class_sec], ['UKG - A', 'I', 'I - B', 'II - C']);
  assert.deepEqual([promote('IX-A').class_sec, promote('X - A').class_sec, promote('XI - B').class_sec, promote('10th').class_sec], ['X-A', 'XI - A', 'XII - B', 'XI']);
  assert.deepEqual([promote('XII - A').to, promote('XII - A').class_sec], [null, '']);
  assert.deepEqual([promote('KG'), promote('Nursery'), promote(''), rungOf('L.K.G - A')], [null, null, null, 'LKG']);
});

const setup = async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2027-06-01', user: 'office' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'Kurur', pickup_time: '07:10', drop_time: '15:50' }] }]);
  await service.addLateTrip('01', {});
  await service.addStudents([
    { name: 'Anu', admission_no: 'A1', class_sec: 'LKG - A', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
    { name: 'Babu', admission_no: 'A2', class_sec: 'UKG - A', village: 'Kurur', bus_no: '01' },
    { name: 'Chitra', admission_no: 'A3', class_sec: 'IX - A', village: 'Kurur', bus_no: '01' },
    { name: 'Devi', admission_no: 'A4', class_sec: 'X - A', village: 'Kurur', bus_no: '01' },
    { name: 'Esha', admission_no: 'A5', class_sec: 'XII - A', village: 'Kurur', bus_no: '01' },
    { name: 'Farid', admission_no: 'A6', class_sec: 'KG', village: 'Kurur' },
  ]);
  const all = (await service.getStudents()).students;
  const id = (adm) => all.find((s) => s.admission_no === adm).student_id;
  await service.updateStudent(id('A4'), { evening_bus_no: '01' }); // class X has a late evening bus
  return { storage, service, id };
};

test('start the academic year: a preview first, then everyone moves up once; XII leaves; the late bus follows the class', async () => {
  const { storage, service, id } = await setup();
  const preview = await service.startAcademicYear({ year: '2027-28' });
  assert.deepEqual([preview.done, preview.students, preview.leaving, preview.unreadable.map((s) => s.admission_no)], [false, 6, 1, ['A6']]);
  assert.deepEqual(preview.steps.map((x) => `${x.from}>${x.to}:${x.count}`), ['LKG>UKG:1', 'UKG>I:1', 'IX>X:1', 'X>XI:1', 'XII>null:1']);
  assert.deepEqual([preview.entering_late.map((s) => s.admission_no), preview.losing_late.map((s) => s.admission_no)], [['A3'], ['A4']]); // IX enters X (late class); X leaves it
  assert.equal(storage.tables.Students.find((s) => s.admission_no === 'A1').class_sec, 'LKG - A'); // nothing saved by a preview
  await assert.rejects(service.startAcademicYear({ year: '2027-29', commit: true }), /like 2027-28/);
  await assert.rejects(service.startAcademicYear({ commit: true }), /academic year/);

  const done = await service.startAcademicYear({ year: '2027-28', commit: true });
  assert.deepEqual([done.done, done.moved], [true, 4]);
  const now = Object.fromEntries((await service.getStudents()).students.map((s) => [s.admission_no, s.class_sec]));
  assert.deepEqual(now, { A1: 'UKG - A', A2: 'I - A', A3: 'X - A', A4: 'XI - A', A6: 'KG' }); // Esha (XII) left; Farid's "KG" cannot be read, so it is untouched
  assert.equal((await service.getStudents()).students.find((s) => s.admission_no === 'A4').evening_bus_no, ''); // XI is not a late class
  assert.ok(storage.tables.Students.find((s) => s.admission_no === 'A5').record_status === 'Removed');
  assert.ok(storage.tables['Change log'].some((c) => c.record_id === 'academic_year'));
  assert.equal((await service.getSettings()).late_evening_classes.join(','), 'X,XII');
  // the same year cannot be started again
  await assert.rejects(service.startAcademicYear({ year: '2027-28', commit: true }), /already been started/);
  await assert.rejects(service.startAcademicYear({ year: '2027-28' }), /already been started/);
  void id;
});

test('new admissions: a student already in the app is skipped; a village that is one bus stop puts the student on that bus', async () => {
  const { service } = await setup();
  const plan = await planStudentImport({ service, source: await studentTemplate() });
  assert.deepEqual([plan.summary.rows, plan.summary.new, plan.summary.already], [2, 2, 0]); // Kurur is a stop of bus 01; Puthur is not
  assert.deepEqual([plan.summary.on_a_bus, plan.summary.no_bus, plan.students[0].stop], [1, 1, 'Kurur']);
  const done = await applyStudentImport({ service, plan });
  assert.deepEqual([done.added, done.on_a_bus], [2, 1]);
  const again = await planStudentImport({ service, source: await studentTemplate() });
  assert.deepEqual([again.summary.new, again.summary.already], [0, 2]);
});
