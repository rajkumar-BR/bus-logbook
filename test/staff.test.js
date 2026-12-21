// Drivers and cleaners: allocation to buses (regular and substitute), attendance (by hand and from START) and the weekly beta.

import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createStaff, mondayOf, betaWorkbook, staffWorkbook } from '../src/staff.js';

function memoryStorage(initial = {}) {
  const tables = Object.fromEntries(['Buses', 'Staff', 'Staff allocations', 'Staff attendance', 'Staff payments', 'Staff extra pay', 'Expense items', 'Change log'].map((tab) => [tab, initial[tab] || []]));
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
const setup = (day = '2026-12-16') => { // a Wednesday
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, driver_name: 'Old driver' }, { bus_no: '02', active: true }] });
  const staff = createStaff(storage, { user: 'office', now: () => new Date(`${day}T10:00:00Z`), today: () => day });
  return { storage, staff };
};

test('weeks run Monday to Sunday', () => {
  assert.deepEqual([mondayOf('2026-12-16'), mondayOf('2026-12-14'), mondayOf('2026-12-20')], ['2026-12-14', '2026-12-14', '2026-12-14']);
});

test('a driver is added, put on a bus, and the bus shows the name; a new regular driver replaces the old one from that day; a substitute covers some days', async () => {
  const { storage, staff } = setup();
  await assert.rejects(staff.saveStaff({ name: 'A', role: 'Driver' }), /name/);
  await assert.rejects(staff.saveStaff({ name: 'Ravi', role: 'Pilot' }), /Driver, Cleaner or Casual/);
  await assert.rejects(staff.saveStaff({ name: 'Ravi', role: 'Driver', joined_date: '2026-05-02', left_date: '2026-05-01' }), /before the joining/);
  const ravi = await staff.saveStaff({ name: 'Ravi', role: 'Driver', salary: 15000, beta: 300, joined_date: '2026-06-01', phone: '9000000001' });
  const mani = await staff.saveStaff({ name: 'Mani', role: 'Driver', beta: 350, joined_date: '2026-12-10' });
  const kala = await staff.saveStaff({ name: 'Kala', role: 'Cleaner', beta: 150 });
  await staff.allocate({ staff_id: ravi.staff_id, bus_no: '01', from_date: '2026-06-01' });
  assert.equal(storage.tables.Buses[0].driver_name, 'Ravi'); // the bus follows its regular driver
  await staff.allocate({ staff_id: kala.staff_id, bus_no: '01', from_date: '2026-06-01' });
  assert.equal(storage.tables.Buses[0].cleaner_name, 'Kala');
  await assert.rejects(staff.allocate({ staff_id: mani.staff_id, bus_no: '01', kind: 'Substitute', from_date: '2026-12-17' }), /last day/);
  await staff.allocate({ staff_id: mani.staff_id, bus_no: '01', kind: 'Substitute', from_date: '2026-12-17', to_date: '2026-12-18' });
  let list = await staff.getStaff();
  const by = Object.fromEntries(list.staff.map((s) => [s.name, s]));
  assert.deepEqual(by.Ravi.buses_now, [{ bus_no: '01', kind: 'Regular' }]);
  assert.deepEqual(by.Mani.buses_now, []); // his substitute days have not started: today is the 16th
  // a new regular driver for the bus: Ravi's allocation ends the day before
  await staff.allocate({ staff_id: mani.staff_id, bus_no: '01', from_date: '2026-12-16' });
  list = await staff.getStaff();
  const ravi2 = list.staff.find((s) => s.name === 'Ravi');
  assert.equal(ravi2.allocations[0].to_date, '2026-12-15');
  assert.deepEqual(ravi2.buses_now, []);
  assert.equal(storage.tables.Buses[0].driver_name, 'Mani');
  await assert.rejects(staff.allocate({ staff_id: ravi.staff_id, bus_no: '01', from_date: '2026-06-01' }), /Remove that line first|already/); // earlier than the current line of the bus
  // leaving ends what is open
  await staff.saveStaff({ staff_id: kala.staff_id, name: 'Kala', role: 'Cleaner', beta: 150, left_date: '2026-12-15' });
  const kalaNow = (await staff.getStaff()).staff.find((s) => s.name === 'Kala');
  assert.deepEqual([kalaNow.status, kalaNow.buses_now, kalaNow.allocations[0].to_date], ['Left', [], '2026-12-15']);
});

test('attendance by hand and from START, and the weekly beta: days present x beta, a half day counts 0.5', async () => {
  const { staff } = setup();
  const ravi = await staff.saveStaff({ name: 'Ravi', role: 'Driver', beta: 300, joined_date: '2026-06-01', user_id: '42' });
  const kala = await staff.saveStaff({ name: 'Kala', role: 'Cleaner', beta: 150, joined_date: '2026-06-01' });
  await staff.saveStaff({ name: 'Nobody beta', role: 'Cleaner', joined_date: '2026-06-01' });
  await assert.rejects(staff.saveStaff({ name: 'Other', role: 'Driver', user_id: '42' }), /already linked/);
  await staff.allocate({ staff_id: ravi.staff_id, bus_no: '01', from_date: '2026-06-01' });
  // Monday and Tuesday by hand, Wednesday (today) from START
  await staff.setAttendance({ staff_id: ravi.staff_id, date: '2026-12-14', status: 'Present' });
  await staff.setAttendance({ staff_id: ravi.staff_id, date: '2026-12-15', status: 'Absent' });
  await staff.setAttendance({ staff_id: kala.staff_id, date: '2026-12-14', status: 'Half day' });
  await staff.setAttendance({ staff_id: kala.staff_id, date: '2026-12-15', status: 'Present' });
  await assert.rejects(staff.setAttendance({ staff_id: ravi.staff_id, date: '2026-12-30', status: 'Present' }), /future/);
  await assert.rejects(staff.setAttendance({ staff_id: ravi.staff_id, date: '2026-12-14', status: 'Late' }), /Present, Half day or Absent/);
  assert.equal(await staff.markFromStart({ user_id: '99', bus_no: '01' }), null); // a login nobody is linked to
  assert.deepEqual(await staff.markFromStart({ user_id: '42', bus_no: '01', date: '2026-12-16' }), { staff_id: ravi.staff_id, status: 'Present', kept: false });
  // a second START the same day changes nothing; a mark made by hand is not overwritten by START
  assert.equal((await staff.markFromStart({ user_id: '42', bus_no: '01', date: '2026-12-16' })).kept, true);
  assert.equal((await staff.markFromStart({ user_id: '42', bus_no: '01', date: '2026-12-15' })).status, 'Absent');
  const week = await staff.getAttendance('2026-12-16');
  assert.deepEqual([week.week_start, week.week_end, week.rows.map((r) => r.name)], ['2026-12-14', '2026-12-20', ['Ravi', 'Kala', 'Nobody beta']]); // drivers first
  assert.deepEqual([week.rows[0].cells['2026-12-16'].source, week.rows[0].cells['2026-12-14'].source], ['App start', 'Manual']);
  const beta = await staff.getBeta('2026-12-14');
  const row = (n) => beta.rows.find((r) => r.name === n);
  assert.deepEqual([row('Ravi').days_present, row('Ravi').amount, row('Ravi').buses], [2, 600, ['01']]); // Monday and Wednesday
  assert.deepEqual([row('Kala').days_present, row('Kala').amount], [1.5, 225]);
  assert.deepEqual([beta.total.days_present, beta.total.amount], [3.5, 825]);
  await staff.setAttendance({ staff_id: ravi.staff_id, date: '2026-12-16', status: '' }); // taken away
  assert.equal((await staff.getBeta('2026-12-14')).rows.find((r) => r.name === 'Ravi').days_present, 1);
  // the Excel files
  const read = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb; };
  const wb = await read(await betaWorkbook(await staff.getBeta('2026-12-14')));
  const ws = wb.getWorksheet('Weekly beta');
  const last = ws.getRow(ws.rowCount - 2); // the total line is above the blank line and the note
  assert.equal(last.getCell(1).value, 'Total');
  assert.equal((await read(await staffWorkbook(await staff.getStaff()))).getWorksheet('Drivers and cleaners').rowCount, 4);
});

test('several cleaners can be on one bus; recorded weekly payments are kept once and shown with the week', async () => {
  const { storage, staff } = setup();
  const a = await staff.saveStaff({ name: 'Nalla', role: 'Cleaner' });
  const b = await staff.saveStaff({ name: 'Shanthi', role: 'Cleaner' });
  await staff.allocate({ staff_id: a.staff_id, bus_no: '02', from_date: '2026-06-01' });
  await staff.allocate({ staff_id: b.staff_id, bus_no: '02', from_date: '2026-06-01' });
  assert.deepEqual((await staff.getStaff()).staff.map((s) => s.buses_now.length), [1, 1]); // neither replaced the other
  assert.equal(storage.tables.Buses[1].cleaner_name, 'Nalla, Shanthi');
  const list = [{ staff_id: a.staff_id, week_start: '2026-12-14', amount: 500 }, { staff_id: b.staff_id, week_start: '2026-12-14', amount: 700 }, { staff_id: a.staff_id, week_start: '2026-12-14', amount: 500 }, { staff_id: a.staff_id, week_start: '2026-12-07', amount: 0 }];
  assert.deepEqual(await staff.loadPayments(list), { added: 2, skipped: 2 });
  const beta = await staff.getBeta('2026-12-14');
  assert.deepEqual([beta.rows.map((r) => r.paid), beta.total.paid], [[500, 700], 1200]);
});

test('a casual leave driver is a role of its own and is only ever a substitute, for the days given', async () => {
  const { storage, staff } = setup();
  const casual = await staff.saveStaff({ name: 'Selvam', role: 'Casual leave driver', beta: 150 });
  await staff.allocate({ staff_id: casual.staff_id, bus_no: '01', from_date: '2026-12-16', to_date: '2026-12-17' }); // asked for Regular: made a substitute
  const person = (await staff.getStaff()).staff[0];
  assert.deepEqual([person.role, person.allocations[0].kind, person.buses_now], ['Casual leave driver', 'Substitute', [{ bus_no: '01', kind: 'Substitute' }]]);
  await assert.rejects(staff.allocate({ staff_id: casual.staff_id, bus_no: '02', from_date: '2026-12-18' }), /last day/); // the days are needed
  assert.equal(storage.tables.Buses[0].driver_name, 'Old driver'); // the bus's own driver name is not changed
  const driver = await staff.saveStaff({ name: 'Ravi', role: 'Driver' });
  const order = (await staff.getAttendance('2026-12-14')).rows.map((r) => r.role);
  assert.deepEqual(order, ['Driver', 'Casual leave driver']); // drivers first, then casual leave drivers, then cleaners
  void driver;
});

test('mark all present: everyone working who has no mark yet; marks already there and casual leave drivers are left alone', async () => {
  const { staff } = setup();
  const ravi = await staff.saveStaff({ name: 'Ravi', role: 'Driver', joined_date: '2026-06-01' });
  await staff.saveStaff({ name: 'Kala', role: 'Cleaner', joined_date: '2026-06-01' });
  await staff.saveStaff({ name: 'Selvam', role: 'Casual leave driver' });
  await staff.saveStaff({ name: 'New', role: 'Driver', joined_date: '2026-12-16' }); // joins on the 16th
  await staff.saveStaff({ name: 'Gone', role: 'Cleaner', joined_date: '2026-06-01', left_date: '2026-12-14' });
  await staff.setAttendance({ staff_id: ravi.staff_id, date: '2026-12-14', status: 'Absent' });
  await assert.rejects(staff.markAllPresent({ dates: ['2026-12-30'] }), /not in the future/);
  const r = await staff.markAllPresent({ dates: ['2026-12-14', '2026-12-15'] });
  assert.deepEqual(r, { marked: 4, days: 2 }); // the 14th: Kala and Gone (Ravi was marked absent); the 15th: Ravi and Kala (Gone had left)
  const week = await staff.getAttendance('2026-12-14');
  const cell = (n, d) => week.rows.find((x) => x.name === n).cells[d]?.status || '';
  assert.deepEqual([cell('Ravi', '2026-12-14'), cell('Ravi', '2026-12-15'), cell('Kala', '2026-12-14'), cell('Gone', '2026-12-15'), cell('Selvam', '2026-12-14'), cell('New', '2026-12-15')], ['Absent', 'Present', 'Present', '', '', '']);
  assert.deepEqual(await staff.markAllPresent({ date: '2026-12-14' }), { marked: 0, days: 1 }); // nothing more to mark
});

test('clear all: every mark of the days is taken away (by hand or from START) and the days can be marked again', async () => {
  const { staff } = setup();
  const ravi = await staff.saveStaff({ name: 'Ravi', role: 'Driver', joined_date: '2026-06-01', user_id: '7' });
  const kala = await staff.saveStaff({ name: 'Kala', role: 'Cleaner', joined_date: '2026-06-01' });
  await staff.markAllPresent({ dates: ['2026-12-14', '2026-12-15'] });
  await staff.markFromStart({ user_id: '7', bus_no: '01', date: '2026-12-16' });
  await staff.setAttendance({ staff_id: kala.staff_id, date: '2026-12-16', status: 'Absent' });
  assert.deepEqual(await staff.clearAttendance({ dates: ['2026-12-14'] }), { cleared: 2, days: 1 });
  const marks = async () => (await staff.getAttendance('2026-12-14')).rows.map((r) => Object.values(r.cells).filter(Boolean).length);
  assert.deepEqual(await marks(), [2, 2]); // Ravi: 15th and 16th; Kala: 15th and 16th
  assert.deepEqual(await staff.clearAttendance({ dates: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'] }), { cleared: 4, days: 7 });
  assert.deepEqual(await marks(), [0, 0]);
  await assert.rejects(staff.clearAttendance({ dates: [] }), /days to clear/);
  assert.deepEqual(await staff.markAllPresent({ dates: ['2026-12-14'] }), { marked: 2, days: 1 }); // the day can be marked again
  void ravi;
});

test('extra pay for a week, what was paid, and the expense booked to the bus', async () => {
  const { storage, staff } = setup();
  const ravi = await staff.saveStaff({ name: 'Ravi', role: 'Driver', beta: 150, joined_date: '2026-06-01' });
  const kala = await staff.saveStaff({ name: 'Kala', role: 'Cleaner', beta: 100, joined_date: '2026-06-01' });
  const bare = await staff.saveStaff({ name: 'No bus', role: 'Driver', beta: 150, joined_date: '2026-06-01' });
  await staff.allocate({ staff_id: ravi.staff_id, bus_no: '01', from_date: '2026-06-01' });
  await staff.allocate({ staff_id: kala.staff_id, bus_no: '02', from_date: '2026-06-01' });
  await staff.markAllPresent({ dates: ['2026-12-14', '2026-12-15'] }); // two days each
  await assert.rejects(staff.setExtraPay({ staff_id: ravi.staff_id, week: '', amount: 100 }), /Choose the week/);
  await assert.rejects(staff.setExtraPay({ staff_id: ravi.staff_id, week: '2026-12-16', amount: -5 }), /amount in rupees/);
  await staff.setExtraPay({ staff_id: ravi.staff_id, week: '2026-12-16', amount: 300, comment: 'Holiday trip to the workshop' }); // any day of the week
  let beta = await staff.getBeta('2026-12-14');
  const row = (n) => beta.rows.find((r) => r.name === n);
  assert.deepEqual([row('Ravi').amount, row('Ravi').extra, row('Ravi').extra_comment, row('Ravi').total], [300, 300, 'Holiday trip to the workshop', 600]); // 2 x 150 + 300
  assert.deepEqual([row('Kala').amount, row('Kala').extra, row('Kala').total, row('Kala').paid, row('Kala').balance], [200, '', 200, '', 200]);
  assert.deepEqual([beta.total.amount, beta.total.extra, beta.total.total, beta.total.paid, beta.total.balance], [800, 300, 1100, 0, 1100]); // the driver with no bus has two days too (300)
  await staff.setExtraPay({ staff_id: ravi.staff_id, week: '2026-12-14', amount: 350, comment: 'Changed' }); // edited
  assert.equal((await staff.getBeta('2026-12-14')).rows.find((r) => r.name === 'Ravi').total, 650);
  // paid: Ravi by hand, then everyone
  const paid = await staff.setPaid({ staff_id: ravi.staff_id, week: '2026-12-14', amount: 650 });
  assert.deepEqual([paid.bus_no, paid.category, paid.paid], ['01', 'Driver beta', 650]);
  const items = () => storage.tables['Expense items'].filter((x) => x.record_status === 'Active');
  assert.deepEqual(items().map((x) => [x.bus_no, x.category, x.amount, x.expense_date]), [['01', 'Driver beta', 650, '2026-12-16']]); // the week is not over: dated today
  const all = await staff.markAllPaid({ week: '2026-12-14' });
  assert.deepEqual([all.paid, all.skipped.length], [1, 1]); // Kala; Ravi was already paid; the driver with no bus cannot be booked to a bus
  assert.deepEqual(items().map((x) => [x.bus_no, x.category, x.amount]), [['01', 'Driver beta', 650], ['02', 'Cleaner beta', 200]]);
  beta = await staff.getBeta('2026-12-14');
  assert.deepEqual([row('Ravi').paid, row('Ravi').balance, row('Ravi').paid_source].map(String), ['650', '0', 'app']);
  assert.deepEqual([beta.total.paid, beta.total.balance], [850, 300]); // only the driver with no bus is still unpaid (300)
  // a different amount paid: the expense follows; clearing takes it back
  await staff.setPaid({ staff_id: kala.staff_id, week: '2026-12-14', amount: 150 });
  assert.equal(items().find((x) => x.category === 'Cleaner beta').amount, 150);
  assert.equal((await staff.getBeta('2026-12-14')).rows.find((r) => r.name === 'Kala').balance, 50);
  await staff.setPaid({ staff_id: kala.staff_id, week: '2026-12-14', amount: '' });
  assert.deepEqual(items().map((x) => x.category), ['Driver beta']);
  assert.equal((await staff.getBeta('2026-12-14')).rows.find((r) => r.name === 'Kala').paid, '');
  await assert.rejects(staff.setPaid({ staff_id: bare.staff_id, week: '2026-12-14', amount: 100 }), /on a bus first/);
  await assert.rejects(staff.setPaid({ staff_id: ravi.staff_id, week: '2026-12-14', amount: 100, paid_date: '2027-01-01' }), /future/);
  // a week loaded from the payment sheet is already in the expenses: not changed here
  await staff.loadPayments([{ staff_id: ravi.staff_id, week_start: '2026-12-07', amount: 900 }]);
  await assert.rejects(staff.setPaid({ staff_id: ravi.staff_id, week: '2026-12-07', amount: 500 }), /loaded from the payment sheet/);
  assert.equal((await staff.getBeta('2026-12-07')).rows.find((r) => r.name === 'Ravi').paid_source, 'sheet');
  await staff.setExtraPay({ staff_id: ravi.staff_id, week: '2026-12-14', amount: '' }); // taken away
  assert.equal((await staff.getBeta('2026-12-14')).rows.find((r) => r.name === 'Ravi').extra, '');
});
