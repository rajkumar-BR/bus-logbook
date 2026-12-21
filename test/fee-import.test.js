// The fee collection report (MAY (3-10) Bus fees collection report layout): which bus a payment goes to, what is skipped, and the duplicate check.

import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createService } from '../src/service.js';
import { planFeeImport, applyFeeImport, feeTemplate } from '../src/fee-import.js';

function memoryStorage(initial = {}) {
  const tables = Object.fromEntries([
    'Buses', 'Routes', 'Route assignments', 'Daily reports', 'Trips', 'Entries', 'Parts changed', 'Workshops', 'Lists', 'Settings', 'Bus documents', 'Change log',
    'Tyres', 'Tyre fitments', 'Tyre retreads', 'Trip settings', 'Expense items', 'Bill lines', 'Bus stops', 'Bus trips', 'Fuel records', 'Students', 'Fee collections', 'Student fees', 'Student strength', 'Student roll', 'Village fees',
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

const report = async (rows) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(['SL', 'ReceiptNo', 'ReceiptDate', 'Name', 'Admnno', 'Class-Sec', 'Payment Mode', 'BUS FEES I - (26-27)', 'BUS FEES II -(26-27)', 'BUS FEES III -(26-27)', 'Total']);
  rows.forEach((r, i) => ws.addRow([String(i + 1), ...r]));
  ws.addRow(['Total', '', '', '', '', '', 'NaN', '', '', '', '']);
  return Buffer.from(await wb.xlsx.writeBuffer());
};

const setup = (extra = {}) => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '02', driver_name: 'D', active: true }, { bus_no: '07', driver_name: 'D', active: true }],
    Students: [
      { student_id: 'S1', name: 'ANU', admission_no: 'MS1', bus_no: '07', record_status: 'Active' },
      { student_id: 'S2', name: 'BABU', admission_no: 'MS2', bus_no: '02', record_status: 'Active' },
      { student_id: 'S3', name: 'CHITRA', admission_no: 'MS3', bus_no: '', record_status: 'Active' },
    ],
    ...extra,
  });
  return { storage, service: createService(storage, { today: () => '2026-12-10', user: 'import' }) };
};
const plan = (storage, buf) => planFeeImport({ school: storage, files: [{ name: 'MAY.xlsx', source: buf }], today: '2026-12-10' });

test('a payment goes to the student\'s bus on the receipt date; students with no bus or not in the app are listed, not loaded', async () => {
  const { storage, service } = setup();
  const buf = await report([
    ['60', '05/05/2026', 'ANU', 'MS1', 'I-C', 'UPI - 1 - QR Code', '2,000', '-', '-', '2,000'],
    ['61', '06/05/2026', 'BABU', 'MS2', 'V-B', 'Cash-In-Hand', '3,600', '-', '-', '3,600'],
    ['62', '07/05/2026', 'CHITRA', 'MS3', 'V-B', 'Cash-In-Hand', '3,600', '-', '-', '3,600'], // on no bus
    ['63', '07/05/2026', 'NOBODY', 'MS9', 'V-B', 'Cash-In-Hand', '3,600', '-', '-', '3,600'], // not in the app
    ['64', '07/05/2027', 'ANU', 'MS1', 'I-C', 'Cash-In-Hand', '3,600', '-', '-', '3,600'], // a date in the future
  ]);
  const p = await plan(storage, buf);
  assert.deepEqual(p.fresh.map((x) => [x.receipt, x.bus, x.date, x.term, x.amount]), [['60', '07', '2026-05-05', 'Term 1', 2000], ['61', '02', '2026-05-06', 'Term 1', 3600]]);
  assert.deepEqual(p.skipped.map((x) => x.receipt), ['62', '63', '64']);
  assert.match(p.skipped[0].reason, /not on a bus/);
  const done = await applyFeeImport({ service, plan: p });
  assert.deepEqual([done.added, done.failed.length], [2, 0]);
  const fees = storage.tables['Fee collections'];
  assert.deepEqual(fees.map((f) => [f.bus_no, f.collected_date, f.term, f.amount, f.receipt_no, f.admission_no]), [['07', '2026-05-05', 'Term 1', 2000, '60', 'MS1'], ['02', '2026-05-06', 'Term 1', 3600, '61', 'MS2']]);
  assert.match(fees[0].note, /Receipt 60 · ANU \(MS1\)/);
});

test('loading the same file again adds nothing, but term 1, 2 and 3 of one student are all kept', async () => {
  const { storage, service } = setup();
  const buf = await report([
    ['60', '05/05/2026', 'ANU', 'MS1', 'I-C', 'Cash', '2,000', '-', '-', '2,000'],
    ['91', '05/08/2026', 'ANU', 'MS1', 'I-C', 'Cash', '-', '2,000', '-', '2,000'], // term 2, a later receipt
    ['120', '05/11/2026', 'ANU', 'MS1', 'I-C', 'Cash', '-', '-', '2,000', '2,000'], // term 3, the same amount
    ['121', '05/11/2026', 'ANU', 'MS1', 'I-C', 'Cash', '2,000', '2,000', '-', '4,000'], // two terms on one receipt: two payments
  ]);
  const first = await plan(storage, buf);
  assert.equal(first.fresh.length, 5);
  assert.deepEqual(first.fresh.map((x) => x.term).sort(), ['Term 1', 'Term 1', 'Term 2', 'Term 2', 'Term 3']);
  await applyFeeImport({ service, plan: first });
  const again = await plan(storage, buf);
  assert.equal(again.fresh.length, 0);
  assert.equal(again.already.length, 5);
  // the same payment twice in one file is counted once
  const dup = await plan(storage, await report([
    ['200', '05/06/2026', 'BABU', 'MS2', 'V-B', 'Cash', '3,600', '-', '-', '3,600'],
    ['200', '05/06/2026', 'BABU', 'MS2', 'V-B', 'Cash', '3,600', '-', '-', '3,600'],
  ]));
  assert.deepEqual([dup.fresh.length, dup.already.length], [1, 1]);
});

test('fee income already entered as a day\'s income on a bus is not entered a second time', async () => {
  const { storage } = setup({ 'Daily reports': [{ report_id: 'D1', report_date: '2026-05-05', bus_no: '07', income_collected: 2000, notes: 'Bus fees: 1 payment (from BUS FEES PAID REPORT 26-27)' }] });
  const p = await plan(storage, await report([
    ['60', '05/05/2026', 'ANU', 'MS1', 'I-C', 'Cash', '2,000', '-', '-', '2,000'], // covered by that income
    ['61', '06/05/2026', 'BABU', 'MS2', 'V-B', 'Cash', '3,600', '-', '-', '3,600'], // not covered
  ]));
  assert.deepEqual(p.fresh.map((x) => x.receipt), ['61']);
  assert.match(p.already[0].why, /already counted/);
});

test('a file that is not the fee report is explained', async () => {
  const { storage } = setup();
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('x').addRow(['a', 'b']);
  const p = await plan(storage, Buffer.from(await wb.xlsx.writeBuffer()));
  assert.match(p.files[0].problem, /fee collection report/);
});

test('the sample template is a file the import accepts', async () => {
  const { storage } = setup({ Students: [{ student_id: 'S1', name: 'ANU.R', admission_no: 'MS1001', bus_no: '07', record_status: 'Active' }, { student_id: 'S2', name: 'BABU.M', admission_no: 'MS1002', bus_no: '02', record_status: 'Active' }] });
  const p = await plan(storage, await feeTemplate());
  assert.deepEqual(p.fresh.map((x) => [x.receipt, x.bus, x.term, x.amount]), [['101', '07', 'Term 1', 2000], ['102', '02', 'Term 1', 3600], ['230', '02', 'Term 2', 3600]]);
  assert.equal(p.files[0].sheet_total, 9200);
});

test('a special bus fee column is shared two thirds to the morning bus and one third to the evening bus, and is not loaded twice', async () => {
  const { storage, service } = setup({ Students: [
    { student_id: 'S1', name: 'ANU', admission_no: 'MS1', class_sec: 'X - A', bus_no: '07', evening_bus_no: '02', record_status: 'Active' }, // morning 07, evening 02
    { student_id: 'S2', name: 'BABU', admission_no: 'MS2', class_sec: 'X - B', bus_no: '02', evening_bus_no: '', record_status: 'Active' }, // no evening bus: all on 02
  ] });
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(['SL', 'ReceiptNo', 'ReceiptDate', 'Name', 'Admnno', 'Class-Sec', 'Payment Mode', 'Sp. Bus Fee - I (26-27)', 'Total']);
  ws.addRow(['1', '70', '05/05/2026', 'ANU', 'MS1', 'X-A', 'Cash-In-Hand', '6,000', '6,000']);
  ws.addRow(['2', '71', '05/05/2026', 'BABU', 'MS2', 'X-B', 'Cash-In-Hand', '4,100', '4,100']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const p = await plan(storage, buf);
  assert.deepEqual(p.fresh.map((x) => [x.receipt, x.bus, x.term, x.amount]), [['70', '07', 'Term 1', 4000], ['70', '02', 'Term 1', 2000], ['71', '02', 'Term 1', 4100]]);
  await applyFeeImport({ service, plan: p });
  assert.deepEqual(storage.tables['Student fees'].map((r) => [r.admission_no, r.kind, r.term]), [['MS1', 'Special bus fee', 'Term 1'], ['MS1', 'Special bus fee', 'Term 1'], ['MS2', 'Special bus fee', 'Term 1']]);
  const again = await plan(storage, buf);
  assert.deepEqual([again.fresh.length, again.already.length], [0, 2]);
});

test('an E. B. fees column is the extra bus fee: saved on the student\'s bus, and kept as an extra bus fee in the student\'s record', async () => {
  const { storage, service } = setup();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(['SL', 'ReceiptNo', 'ReceiptDate', 'Name', 'Admnno', 'Class-Sec', 'Payment Mode', 'BUS FEES II -(26-27)', 'E. B . FEES II -(26-27)', 'Total']);
  ws.addRow(['1', '80', '05/08/2026', 'ANU', 'MS1', 'I-C', 'Cash-In-Hand', '3,600', '400', '4,000']);
  const p = await plan(storage, Buffer.from(await wb.xlsx.writeBuffer()));
  assert.deepEqual(p.fresh.map((x) => [x.bus, x.term, x.amount, Boolean(x.extra)]), [['07', 'Term 2', 3600, false], ['07', 'Term 2', 400, true]]);
  await applyFeeImport({ service, plan: p });
  assert.deepEqual(storage.tables['Student fees'].map((r) => [r.kind, r.amount]), [['Bus fee', 3600], ['Extra bus fee', 400]]);
});
