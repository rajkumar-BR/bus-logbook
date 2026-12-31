// The new academic year (students move up a class) and the new admissions import.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/service.js';
import { promote, rungOf } from '../src/promotion.js';
import { planStudentImport, applyStudentImport, studentTemplate } from '../src/student-import.js';

function memoryStorage(initial = {}) {
  const tables = Object.fromEntries([
    'Buses', 'Routes', 'Route assignments', 'Daily reports', 'Trips', 'Entries', 'Parts changed',
    'Workshops', 'Lists', 'Settings', 'Bus documents', 'Change log', 'Tyres', 'Tyre fitments', 'Tyre retreads', 'Trip settings', 'Expense items', 'Bill lines', 'Bus stops', 'Bus trips', 'Fuel records', 'Diesel prices', 'Outpasses', 'Fee collections', 'Student fees', 'Student strength', 'Student roll', 'Village fees', 'Expense categories', 'Students', 'Bus changes', 'Bus moves',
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

test('new admissions: a sheet with a Route letter and a Village column uses the village', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['Sl', 'Student Name', 'Admn No', 'Class - Sec', 'Route', 'Village', 'Boarding Point']);
  ws.addRow([1, 'ANU.R', 'MS7001', 'LKG', 'A', 'Kurur', 'Water tank stop']);
  ws.addRow([2, 'BABU.M', 'MS7002', 'UKG', 'A']);
  const { service } = await setup();
  const plan = await planStudentImport({ service, source: Buffer.from(await wb.xlsx.writeBuffer()) });
  assert.deepEqual(plan.students.map((x) => [x.village, x.bus_no || '']), [['Kurur', '01'], ['', '']]);
});

test('the special bus fee is shared two thirds to the morning bus and one third to the evening bus', async () => {
  const { specialShares, planSpecialSplit } = await import('../src/special-fees.js');
  assert.deepEqual(specialShares(7900, '04', '05'), [{ bus: '04', amount: 5266.67 }, { bus: '05', amount: 2633.33 }]);
  assert.deepEqual(specialShares(7900, '04', ''), [{ bus: '04', amount: 7900 }]);
  assert.deepEqual(specialShares(7900, '04', '04'), [{ bus: '04', amount: 7900 }]);

  const storage = memoryStorage({
    Buses: [{ bus_no: '04', active: true }, { bus_no: '05', active: true }, { bus_no: '06', active: true }],
    'Daily reports': [
      { report_id: 'D1', report_date: '2026-08-01', bus_no: '04', income_collected: 10000, notes: 'Bus fees: 2 payments (from BUS FEES PAID REPORT 26-27)' },
      { report_id: 'D2', report_date: '2026-08-02', bus_no: '06', income_collected: 3000, notes: 'Bus fees: 1 payments (from BUS FEES PAID REPORT 26-27)' },
    ],
  });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  const students = [
    { name: 'Anu', admission_no: 'S1', bus_no: '04', evening_bus_no: '05' }, // counted on 04, morning 04: 1/3 moves to 05
    { name: 'Babu', admission_no: 'S2', bus_no: '04', evening_bus_no: '' }, // counted on 06 (the village), morning 04: all of it moves to 04
  ];
  const plan = planSpecialSplit({
    payments: [{ admission_no: 'S1', term: 'Term 1', amount: 6000, paid_date: '2026-08-01' }, { admission_no: 'S2', term: 'Term 1', amount: 3000, paid_date: '2026-08-02' }],
    students, countedBy: new Map([['s2', '06']]),
  });
  assert.deepEqual(plan.reduce.map((x) => [x.bus, x.date, x.amount]).sort(), [['04', '2026-08-01', 2000], ['06', '2026-08-02', 3000]]);
  assert.deepEqual(plan.add.map((x) => [x.bus, x.date, x.amount]).sort(), [['04', '2026-08-02', 3000], ['05', '2026-08-01', 2000]]);
  const income = () => {
    const t = {};
    for (const d of storage.tables['Daily reports']) t[d.bus_no] = (t[d.bus_no] || 0) + Number(d.income_collected);
    for (const f of storage.tables['Fee collections']) t[f.bus_no] = (t[f.bus_no] || 0) + Number(f.amount);
    return t;
  };
  const before = Object.values(income()).reduce((a, b) => a + b, 0);
  await service.applySpecialSplit(plan);
  assert.deepEqual(income(), { '04': 10000 - 2000 + 3000, '06': 0, '05': 2000 });
  assert.equal(Object.values(income()).reduce((a, b) => a + b, 0), before); // the total income is the same, only the buses differ
  await assert.rejects(service.applySpecialSplit(plan), /already been split/); // once only
});

test('the Admission report: students of each class in each village, compared with a saved year; a new academic year saves the old one', async () => {
  const { service } = await setup();
  const now = await service.getAdmissionReport({});
  assert.deepEqual([now.year, now.years, now.classes], ['now', ['now'], ['LKG', 'UKG', 'IX', 'X', 'XII', 'Other']]); // Farid's plain "KG" is Other
  assert.deepEqual([now.villages[0].village, now.villages[0].total.a, now.totals.total.a], ['Kurur', 6, 6]);
  assert.deepEqual(now.villages[0].classes.X, { a: 1, b: 0 });
  await assert.rejects(service.saveStrength({ year: '2026' }), /like 2026-27/);
  await assert.rejects(service.getAdmissionReport({ year: '2025-26' }), /no saved numbers/);
  assert.deepEqual((await service.saveStrength({ year: '2026-27' })).students, 6);
  await service.startAcademicYear({ year: '2027-28', commit: true }); // the old year's numbers were saved first (2026-27 again: replaced, not doubled)
  const cmp = await service.getAdmissionReport({ year: 'now', compare: '2026-27' });
  assert.deepEqual(cmp.years, ['now', '2026-27']);
  const k = cmp.villages[0];
  assert.deepEqual([k.classes.X, k.classes.XI, k.classes.XII, k.total], [{ a: 1, b: 1 }, { a: 1, b: 0 }, { a: 0, b: 1 }, { a: 5, b: 6 }]); // Devi X-A is in XI now; Esha left
  assert.deepEqual([cmp.classes.includes('LKG'), cmp.classes.includes('XI')], [true, true]);
});

test('villages are written the same way everywhere: first letter of each word in capitals, the rest small', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.addStudents([
    { name: 'Anu', admission_no: 'V1', class_sec: 'I - A', village: 'MAVILANGAI' },
    { name: 'Babu', admission_no: 'V2', class_sec: 'I - A', village: 'mavilangai' },
    { name: 'Chitra', admission_no: 'V3', class_sec: 'II - A', village: 'M.R.PALAYAM' },
    { name: 'Devi', admission_no: 'V4', class_sec: 'II - A', village: 'Perahambi road' },
  ]);
  assert.deepEqual((await service.getStudents()).students.map((s) => s.village), ['Mavilangai', 'Mavilangai', 'M.R.Palayam', 'Perahambi Road']);
  const r = await service.getAdmissionReport({});
  assert.deepEqual(r.villages.map((v) => [v.village, v.total.a]), [['Mavilangai', 2], ['M.R.Palayam', 1], ['Perahambi Road', 1]]);
});

test('the Movement report: who is newly enrolled, who left and who continued, for each village and class, and the Excel file has the same table', async () => {
  const { computeMovement, movementWorkbook } = await import('../src/movement.js');
  const ExcelJS = (await import('exceljs')).default;
  const s = (adm, name, cls, village) => ({ admission_no: adm, name, class: cls, village, key: village.toLowerCase() });
  const before = [s('A1', 'Anu', 'I', 'Kurur'), s('A2', 'Babu', 'I', 'Kurur'), s('A3', 'Chitra', 'V', 'Puthur'), s('A4', 'Devi', 'XII', 'Kurur')];
  const now = [s('A1', 'Anu', 'II', 'Kurur'), s('A3', 'Chitra', 'VI', 'Puthur'), s('A5', 'Esha', 'I', 'Kurur'), s('A6', 'Farid', 'I', 'Kurur')]; // Babu and Devi left; Esha and Farid joined
  const m = computeMovement(now, before, 'village-class');
  const r = (village, cls) => m.rows.find((x) => x.village === village && x.class === cls);
  assert.deepEqual([r('Kurur', 'I').last, r('Kurur', 'I').left, r('Kurur', 'I').continued, r('Kurur', 'I').added, r('Kurur', 'I').now], [2, 1, 1, 2, 2]); // Last year = Left + Continued
  assert.deepEqual(r('Kurur', 'I').names.left, ['Babu (A2)']);
  assert.deepEqual([r('Kurur', 'I').names.last_bus, r('Kurur', 'I').names.now_bus], [[], []]); // none of these students are on a bus
  assert.deepEqual([r('Kurur', 'II').last, r('Kurur', 'II').now, r('Puthur', 'V').continued, r('Puthur', 'VI').now], [0, 1, 1, 1]); // Anu moved up: continued under I, now under II
  assert.deepEqual(m.total, { last: 4, last_bus: 0, left: 2, continued: 2, added: 2, now: 4, now_bus: 0 });
  assert.deepEqual(m.students.map((x) => [x.name, x.status]), [['Esha', 'New'], ['Farid', 'New'], ['Anu', 'Continued'], ['Chitra', 'Continued'], ['Babu', 'Left'], ['Devi', 'Left']]);
  // a village and class filter: only what belongs to the chosen village and class is counted and listed
  const f = computeMovement(now, before, 'village-class', { village: 'kurur', class: 'I' });
  assert.deepEqual([f.rows.length, f.total.last, f.total.left, f.total.added, f.total.now], [1, 2, 1, 2, 2]);
  assert.deepEqual(f.students.map((x) => [x.name, x.status]), [['Esha', 'New'], ['Farid', 'New'], ['Anu', 'Continued'], ['Babu', 'Left']]); // Anu moved up to II but was in class I
  assert.deepEqual(computeMovement(now, before, 'class', { village: 'puthur' }).rows.map((x) => [x.class, x.last, x.now]), [['V', 1, 0], ['VI', 0, 1]]);
  assert.deepEqual(computeMovement(now, before, 'village').rows.map((x) => [x.village, x.last, x.now]), [['Kurur', 3, 3], ['Puthur', 1, 1]]);
  assert.deepEqual(computeMovement(now, before, 'class').rows.map((x) => [x.class, x.left]), [['I', 1], ['II', 0], ['V', 0], ['VI', 0], ['XII', 1]]);
  const buf = await movementWorkbook(m, { year: '2027-28', compare: '2026-27', group: 'village-class' });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet('Movement');
  assert.deepEqual([ws.getRow(3).getCell(1).value, ws.getRow(ws.rowCount).getCell(1).value, ws.getRow(ws.rowCount).getCell(5).value], ['Class', 'Total', 4]); // the total of Now (after Last year and its Using bus)
  assert.equal(wb.getWorksheet('Students').rowCount, 7); // heading + six students
});

test('the Movement report from saved student lists: a year saved by hand, and again when the next academic year starts', async () => {
  const { service } = await setup();
  const empty = await service.getMovementReport({}); // no student list saved yet: today's students are listed, the earlier figures are left out
  assert.deepEqual([empty.compare, empty.no_compare, empty.total.now, empty.rows.length > 0], ['', true, 6, true]);
  await service.saveStrength({ year: '2026-27' });
  const id = (await service.getStudents()).students.find((x) => x.admission_no === 'A3').student_id;
  await service.updateStudent(id, { village: 'Puthur' }); // changes village: continues, not left
  await service.addStudents([{ name: 'Gita', admission_no: 'A7', class_sec: 'LKG - B', village: 'Kurur' }]);
  const m = await service.getMovementReport({ year: 'now', compare: '2026-27' });
  assert.deepEqual([m.years, m.total.left, m.total.added, m.total.continued], [['now', '2026-27'], 0, 1, 6]);
  assert.deepEqual([m.total.last_bus, m.total.now_bus], [5, 5]);
  assert.deepEqual([m.rows.reduce((n, x) => n + x.names.now_bus.length, 0), m.rows.reduce((n, x) => n + x.names.last_bus.length, 0)], [5, 5]); // the names behind each Using bus number // five of the six were on bus 01; Farid and Gita have no bus
  await assert.rejects(service.getMovementReport({ year: 'now', compare: '2025-26' }), /no student list saved/);
  await service.startAcademicYear({ year: '2027-28', commit: true }); // Esha (XII) leaves
  // the year's list was saved again just before everyone moved up, so Gita (who joined before that) belongs to 2026-27
  await service.addStudents([{ name: 'Hari', admission_no: 'A8', class_sec: 'I - A', village: 'Kurur' }]);
  const after = await service.getMovementReport({ year: 'now', compare: '2026-27' });
  assert.deepEqual([after.total.left, after.total.added], [1, 1]);
  assert.deepEqual(after.students.filter((x) => x.status === 'Left').map((x) => x.name), ['Esha']);
});

test('the academic year follows the date (April to March); "now" is that year and the year before it is the default to compare with', async () => {
  const run = async (day) => {
    const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
    const service = createService(storage, { today: () => day, user: 'office' });
    await service.addStudents([{ name: 'Anu', admission_no: 'D1', class_sec: 'I - A', village: 'Kurur' }]);
    return { storage, service };
  };
  const may = await run('2027-03-31');
  const june = await run('2027-04-01');
  assert.deepEqual([(await may.service.getAdmissionReport({})).current_year, (await june.service.getAdmissionReport({})).current_year, (await june.service.getSettings()).current_academic_year], ['2026-27', '2027-28', '2027-28']);
  assert.equal((await may.service.getAdmissionReport({})).previous_year, '2025-26');
  // this year's own saved numbers are not a year to compare with; the year before is the default once it is saved
  await may.service.saveStrength({ year: '2026-27' });
  let r = await may.service.getAdmissionReport({});
  assert.deepEqual([r.years, r.compare, r.default_compare], [['now'], '', '']);
  await may.service.saveStrength({ year: '2025-26' });
  r = await may.service.getAdmissionReport({});
  assert.deepEqual([r.years, r.compare, r.default_compare], [['now', '2025-26'], '2025-26', '2025-26']);
  assert.equal((await may.service.getAdmissionReport({ compare: 'none' })).compare, '');
  assert.equal((await may.service.getAdmissionReport({ year: 'now', compare: '2026-27' })).compare, '2025-26'); // an old link comparing the year with itself falls back to the year before
  assert.equal((await may.service.getMovementReport({ year: '2026-27', compare: '2026-27' })).compare, '2025-26');
  const mv = await may.service.getMovementReport({});
  assert.deepEqual([mv.compare, mv.years, mv.current_year], ['2025-26', ['now', '2025-26'], '2026-27']);
});

test('the Students report Excel files: the villages table and the students of one village with the filters chosen', async () => {
  const { studentReportWorkbook, filterVillageStudents } = await import('../src/students-export.js');
  const { applyFilters, VILLAGE_COLUMNS } = await import('../src/column-filters.js');
  const ExcelJS = (await import('exceljs')).default;
  const { service } = await setup();
  await service.loadStudentFees([{ admission_no: 'A3', term: 'Term 1', amount: 100, paid_date: '2026-06-01' }, { admission_no: 'A3', term: 'Term 2', amount: 100, paid_date: '2026-08-01' }]);
  const report = await service.getStudentReport();
  const key = report.villages[0].key;
  assert.deepEqual(report.villages[0].boarding, [{ bus_no: '01', time: '07:10' }]); // the morning pick-up time of the stop the students of the village use
  assert.deepEqual(applyFilters(report.villages, VILLAGE_COLUMNS, [{ key: 'boarding', value: '07:10' }]).length, 1);
  assert.deepEqual(filterVillageStudents(report, { village: key, fee: 'Paid' }).map((x) => x.name), ['Chitra']);
  assert.deepEqual(filterVillageStudents(report, { village: key, class: 'X' }).map((x) => x.name), ['Devi']);
  assert.deepEqual(filterVillageStudents(report, { village: key, q: 'chit' }).map((x) => x.name), ['Chitra']);
  const read = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb.worksheets[0]; };
  const one = await read(await studentReportWorkbook(report, { village: key, fee: 'Paid' }));
  assert.deepEqual([one.rowCount, one.getRow(4).getCell(1).value, one.getRow(4).getCell(16).value], [5, 'Chitra', 'Paid']); // title, blank, heading, one student, total
  // the Fee status report: the students of all villages, with the fee filter
  assert.equal(filterVillageStudents(report, { fee: 'Pending' }).length, report.students.filter((x) => x.fee === 'Pending').length);
  const everyone = await read(await studentReportWorkbook(report, { list: true, fee: 'Pending' }));
  assert.equal(everyone.rowCount, 4 + report.students.filter((x) => x.fee === 'Pending').length);
  assert.match(everyone.getRow(1).getCell(1).value, /^All villages/);
  const all = await read(await studentReportWorkbook(report, { fee: 'Pending' }));
  assert.equal(all.getRow(all.rowCount).getCell(1).value, 'Total');
  assert.deepEqual([all.getRow(3).getCell(2).value, all.getRow(4).getCell(2).value], ['Boarding time', '07:10 (bus 01)']); // the second column of the villages table
  assert.equal(all.getRow(all.rowCount).getCell(9).value, report.villages.filter((v) => v.fee_unpaid > 0).reduce((n, v) => n + v.fee_unpaid, 0));
});
