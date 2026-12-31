// The fuel station's monthly statements: which bus a line is for, what is loaded, skipped or guessed, and the odometer from the km sheet.

import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createService } from '../src/service.js';
import { planFuelImport, applyFuelImport, skippedCsv, statementTemplate, kmSheetTemplate } from '../src/fuel-import.js';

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

const statement = async (lines) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['Sl.No', 'Date', 'Details', 'Debit']);
  lines.forEach((l, i) => ws.addRow([i + 1, l[0], l[1], l[2]]));
  ws.addRow(['Total Amount', '', '', lines.reduce((a, l) => a + l[2], 0)]);
  return Buffer.from(await wb.xlsx.writeBuffer());
};
const kmSheet = async (rows) => { // the km sheet: a vehicle block with LITRE, QTY, OPENING K.M, CLOSING K.M
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['BUS NO : 4']);
  ws.addRow(['VECHILE NO.    TN64 6655']);
  ws.addRow(['DATE', 'BILL NO.', 'LITRE', 'QTY', 'OPENING K.M', 'CLOSING  K.M']);
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
};

const setup = () => {
  const storage = memoryStorage({ Buses: [
    { bus_no: '04', reg_no: 'TN646655', driver_name: 'D', active: true }, { bus_no: '12', reg_no: 'TN46P3555', driver_name: 'D', active: true },
    { bus_no: '09', reg_no: 'TN46AE3271', driver_name: 'D', active: true }, { bus_no: '10', reg_no: 'TN46AE3287', driver_name: 'D', active: true },
  ] });
  return { storage, service: createService(storage, { today: () => '2026-12-10', user: 'import' }) };
};

test('a statement: bus found by registration or a clear typo, extras kept, the rest listed as not loaded', async () => {
  const { storage, service } = setup();
  const file = await statement([
    ['2026-05-02', 'Cr.Bill:100, TN646655, Diesel, Rate:100.35x50.00 lt/nos', 5017.5], // exact
    ['2026-05-03', 'Cr.Bill:101, TN46P355, Petrol, Rate:108.5x10.00 lt/nos', 1085], // a slip: bus 12
    ['2026-05-04', 'Cr.Bill:102, CAR 3555, Power, Rate:117.33x10.00 lt/nos', 1173.3], // last four digits: bus 12, Power = Petrol
    ['2026-05-05', 'Cr.Bill:103, BUS NO 4, MILCY TURBO 15/40 1 ltr, Rate:300x1.00 lt/nos', 300], // engine oil on bus 04
    ['2026-05-06', 'Cr.Bill:104, TN646655,DISTILLED WATER, Rate:20x2.00 lt/nos', 40],
    ['2026-05-07', 'Cr.Bill:105, AUTO, Petrol, Rate:108.5x10.00 lt/nos', 1085], // not a bus
    ['2026-05-08', 'Cr.Bill:106, TN46AE3281, Diesel, Rate:100.35x40.00 lt/nos', 4014], // could be bus 09 or 10
    ['2026-05-09', 'Cr.Bill:107, ACID, Rate:20x1.00 lt/nosTN646655', 20], // acid: an expense on bus 04
    ['2026-05-10', 'Cr.Bill:108, TN646655, Rate:100.35x20.00 lt/nos', 2007], // no fuel word: the price says diesel
  ]);
  const plan = await planFuelImport({ service, school: storage, statements: [{ name: 'MAY.xlsx', source: file }] });
  const byBill = Object.fromEntries(plan.fuel.map((f) => [f.bill, f]));
  assert.deepEqual(Object.keys(byBill).sort(), ['100', '101', '102', '108']);
  assert.deepEqual([byBill['101'].bus, byBill['102'].bus, byBill['102'].fuel_type, byBill['108'].fuel_type], ['12', '12', 'Petrol', 'Diesel']);
  assert.deepEqual(plan.extras.map((x) => [x.kind, x.bus, x.amount]).sort(), [['Acid', '04', 20], ['Distilled water', '04', 40], ['Engine oil', '04', 300]]);
  assert.deepEqual(plan.guesses.map((g) => g.bill).sort(), ['101', '102', '103']);
  assert.deepEqual(plan.skipped.map((k) => [k.bill, /unclear|no bus/.test(k.reason)]).sort(), [['105', true], ['106', true]]);
  // what is loaded plus what is not loaded is the sheet's own total
  const st = plan.statements[0];
  assert.equal(Math.round((st.to_load + st.not_loaded) * 100) / 100, st.sheet_total);
  assert.match(skippedCsv(plan.skipped), /AUTO/);
  // loading saves the records once; loading the same file again adds nothing
  const done = await applyFuelImport({ service, plan });
  assert.deepEqual([done.added, done.failed.length], [7, 0]); // 4 fuel bills + oil + water + acid
  assert.equal(storage.tables['Fuel records'].length, 4);
  assert.ok(storage.tables['Expense items'].some((x) => x.category === 'Engine oil' && x.bus_no === '04'));
  const again = await planFuelImport({ service, school: storage, statements: [{ name: 'MAY.xlsx', source: file }] });
  assert.deepEqual([again.summary.fuel_new, again.summary.extras_new, again.summary.fuel_already], [0, 0, 4]);
});

test('the km sheet gives the odometer reading and marks the fill as a full tank', async () => {
  const { storage, service } = setup();
  const file = await statement([['2026-06-10', 'Cr.Bill:200, TN646655, Diesel, Rate:100.35x50.00 lt/nos', 5017.5], ['2026-06-20', 'Cr.Bill:201, TN646655, Diesel, Rate:100.35x40.00 lt/nos', 4014]]);
  const km = await kmSheet([[new Date(Date.UTC(2026, 9, 6)), 9, 50, 50, 1000, 1300], ['20/6/26', 10, 40, 40, null, null]]); // the first date cell was typed 10/6 and read as 6 Oct; the second has no readings
  const plan = await planFuelImport({ service, school: storage, statements: [{ name: 'JUNE.xlsx', source: file }], km: { source: km } });
  assert.deepEqual([plan.summary.odometer_found, plan.summary.odometer_unusable], [1, 1]);
  await applyFuelImport({ service, plan });
  const rec = storage.tables['Fuel records'].find((f) => f.bill_no === '200');
  assert.deepEqual([rec.odometer_km, rec.full_tank], [1300, true]);
  const other = storage.tables['Fuel records'].find((f) => f.bill_no === '201');
  assert.deepEqual([other.odometer_km, other.full_tank], ['', false]);
});

test('duplicate check: a bill typed by hand, or the same bill twice in the files, is not loaded again', async () => {
  const { storage, service } = setup();
  await service.addFuel('04', { record_type: 'Refuelling', fuel_type: 'Diesel', fuel_date: '2026-07-02', litres: 50, amount: 5017.5, bill_no: '' }); // typed in by hand
  const file = await statement([
    ['2026-07-02', 'Cr.Bill:300, TN646655, Diesel, Rate:100.35x50.00 lt/nos', 5017.5], // same day, litres and amount as the hand entry
    ['2026-07-05', 'Cr.Bill:301, TN646655, Diesel, Rate:100.35x40.00 lt/nos', 4014],
    ['2026-07-05', 'Cr.Bill:301, TN646655, Diesel, Rate:100.35x40.00 lt/nos', 4014], // the same bill again
  ]);
  const plan = await planFuelImport({ service, school: storage, statements: [{ name: 'JULY.xlsx', source: file }] });
  assert.deepEqual([plan.summary.fuel_new, plan.summary.fuel_already], [1, 2]);
  assert.deepEqual(plan.duplicates.map((d) => d.bill).sort(), ['300', '301']);
});

test('the sample statement and km sheet are read by the importer: bills load and the odometer is found', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', reg_no: 'TN01AB1234', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-12-10', user: 'import' });
  const plan = await planFuelImport({ service, school: storage, statements: [{ name: 'sample.xlsx', source: await statementTemplate() }], km: { source: await kmSheetTemplate() } });
  assert.deepEqual([plan.summary.fuel_new, plan.summary.extras_new, plan.summary.skipped], [2, 1, 0]);
  assert.deepEqual([plan.summary.odometer_found, plan.summary.odometer_unusable], [2, 0]);
  assert.equal(plan.statements[0].to_load, plan.statements[0].sheet_total);
});

test('a km sheet loaded later gives the odometer reading to bills already in the app, once', async () => {
  const { storage, service } = setup();
  const file = await statement([['2026-06-10', 'Cr.Bill:200, TN646655, Diesel, Rate:100.35x50.00 lt/nos', 5017.5], ['2026-06-20', 'Cr.Bill:201, TN646655, Diesel, Rate:100.35x40.00 lt/nos', 4014]]);
  await applyFuelImport({ service, plan: await planFuelImport({ service, school: storage, statements: [{ name: 'JUNE.xlsx', source: file }] }) }); // the statement first, no km sheet
  assert.deepEqual(storage.tables['Fuel records'].map((f) => f.odometer_km), ['', '']);
  const km = await kmSheet([['10/6/26', 9, 50, 50, 1000, 1300], ['20/6/26', 10, 40, 40, null, null]]);
  const plan = await planFuelImport({ service, school: storage, statements: [{ name: 'JUNE.xlsx', source: file }], km: { source: km } });
  assert.deepEqual([plan.summary.fuel_new, plan.summary.odometer_updates], [0, 1]);
  const done = await applyFuelImport({ service, plan });
  assert.deepEqual([done.added, done.updated, done.failed.length], [0, 1, 0]);
  const rec = storage.tables['Fuel records'].find((f) => f.bill_no === '200');
  assert.deepEqual([rec.odometer_km, rec.full_tank, rec.litres, rec.amount], [1300, true, 50, 5017.5]);
  assert.equal(storage.tables['Expense items'].filter((x) => x.record_status !== 'Removed' && x.fuel_id).length, 2); // the expense is not doubled
  const again = await planFuelImport({ service, school: storage, statements: [{ name: 'JUNE.xlsx', source: file }], km: { source: km } });
  assert.equal(again.summary.odometer_updates, 0);
});

test('the km sheet alone (no statement) gives the odometer reading to the bills already in the app', async () => {
  const { storage, service } = setup();
  const file = await statement([['2026-06-10', 'Cr.Bill:200, TN646655, Diesel, Rate:100.35x50.00 lt/nos', 5017.5], ['2026-06-20', 'Cr.Bill:201, TN646655, Diesel, Rate:100.35x40.00 lt/nos', 4014]]);
  await applyFuelImport({ service, plan: await planFuelImport({ service, school: storage, statements: [{ name: 'JUNE.xlsx', source: file }] }) });
  const km = await kmSheet([['10/6/26', 9, 50, 50, 1000, 1300], ['20/6/26', 10, 40, 40, null, null], ['25/6/26', 11, 30, 30, 1300, 1400]]);
  const plan = await planFuelImport({ service, school: storage, statements: [], km: { source: km, name: 'NOV.xlsx' } });
  assert.deepEqual([plan.summary.odometer_updates, plan.summary.fuel_new, plan.skipped.length], [1, 0, 2]); // one reading to add; one with no closing km; one with no bill in the app
  assert.match(plan.skipped.map((k) => k.reason).join('|'), /load the fuel statement first/);
  const done = await applyFuelImport({ service, plan });
  assert.deepEqual([done.added, done.updated, done.failed.length], [0, 1, 0]);
  assert.deepEqual([storage.tables['Fuel records'].find((f) => f.bill_no === '200').odometer_km, storage.tables['Fuel records'].find((f) => f.bill_no === '200').full_tank], [1300, true]);
  assert.equal((await planFuelImport({ service, school: storage, statements: [], km: { source: km } })).summary.odometer_updates, 0); // not twice
});
