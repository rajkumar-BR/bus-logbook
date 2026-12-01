// Schools, users and sessions. The database tests run only when DATABASE_URL is set (see test/helpers/pg-storage.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ExcelJS from 'exceljs';
import path from 'node:path';
import { createAccounts, hashPassword, verifyPassword } from '../src/accounts.js';
import { createService } from '../src/service.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

test('password hashes verify only the right password and are salted', async () => {
  const a = await hashPassword('correct horse');
  const b = await hashPassword('correct horse');
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('correct horse', a), true);
  assert.equal(await verifyPassword('wrong horse', a), false);
  assert.equal(await verifyPassword('anything', 'not-a-hash'), false);
});

async function setup() {
  const storage = await freshStorage();
  const accounts = createAccounts(storage);
  await accounts.init();
  return { storage, accounts };
}

test('a school sees only its own rows, and its rows are stamped with its id', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    assert.deepEqual([a, b], ['school-001', 'school-002']);

    await storage.forSchool(a).transact((tx) => tx.append('Buses', [{ bus_no: '01', school_id: 'school-002' }]));
    const mine = await storage.forSchool(a).read('Buses');
    assert.equal(mine.length, 1);
    assert.equal(mine[0].school_id, a); // a school cannot write into another school
    assert.equal((await storage.forSchool(b).read('Buses')).length, 0);
  } finally { await storage.drop(); }
});

test('a school cannot update another school\'s rows or change a row\'s school', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    await storage.forSchool(a).transact((tx) => tx.append('Buses', [{ bus_no: '01', status: 'On route' }]));
    await storage.forSchool(b).transact((tx) => tx.append('Buses', [{ bus_no: '01', status: 'On route' }]));

    const changes = await storage.forSchool(b).transact((tx) => tx.update('Buses', () => true, { status: 'In workshop', school_id: a }));
    assert.equal(changes.length, 1);
    assert.equal((await storage.forSchool(a).read('Buses'))[0].status, 'On route');
    const [theirs] = await storage.forSchool(b).read('Buses');
    assert.equal(theirs.status, 'In workshop');
    assert.equal(theirs.school_id, b);
  } finally { await storage.drop(); }
});

test('two schools can use the same bus number through the real service', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const sa = createService(storage.forSchool(a), { today: () => '2026-10-23', user: 'a@a.test' });
    const sb = createService(storage.forSchool(b), { today: () => '2026-10-23', user: 'b@b.test' });
    await sa.addBus({ bus_no: '04', make_model: 'Tata' });
    await sb.addBus({ bus_no: '04', make_model: 'Ashok Leyland' });
    await assert.rejects(sa.addBus({ bus_no: '04' }), /already exists/);
    assert.equal((await sa.listBuses())[0].make_model, 'Tata');
    assert.equal((await sb.listBuses())[0].make_model, 'Ashok Leyland');
    const log = await storage.forSchool(a).read('Change log');
    assert.deepEqual(log.map((l) => l.user), ['a@a.test']);
  } finally { await storage.drop(); }
});

test('a new school starts with the default lists and settings', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A', shortName: 'A', region: 'Kerala' });
    const own = storage.forSchool(a);
    assert.equal((await own.read('Schools'))[0].school_name, 'School A');
    assert.ok((await own.read('Lists')).length > 0);
    assert.ok((await own.read('Settings')).some((s) => s.key === 'default_service_km'));
    await assert.rejects(accounts.createSchool({ name: 'Again', id: a }), /already exists/);
  } finally { await storage.drop(); }
});

test('users sign in with email and password, in any letter case', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    await accounts.createUser({ schoolId: a, email: 'Office@School-A.test', password: 'long enough pw' });
    const user = await accounts.login('office@school-a.test', 'long enough pw');
    assert.equal(user.school_id, a);
    assert.equal(await accounts.login('office@school-a.test', 'wrong password'), null);
    assert.equal(await accounts.login('nobody@school-a.test', 'long enough pw'), null);
    await assert.rejects(accounts.createUser({ schoolId: a, email: 'OFFICE@school-a.test', password: 'long enough pw' }), /already exists/);
    await assert.rejects(accounts.createUser({ schoolId: a, email: 'x@y.test', password: 'short' }), /at least 8/);
    await assert.rejects(accounts.createUser({ schoolId: 'school-404', email: 'x@y.test', password: 'long enough pw' }), /does not exist/);
  } finally { await storage.drop(); }
});

test('sessions identify the user, expire, and end on logout, password change or disabling', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    await accounts.createUser({ schoolId: a, email: 'u@a.test', password: 'long enough pw' });
    const user = await accounts.login('u@a.test', 'long enough pw');

    const token = await accounts.createSession(user.user_id);
    assert.equal((await accounts.getSession(token)).email, 'u@a.test');
    assert.equal(await accounts.getSession('made-up-token'), null);
    await accounts.deleteSession(token);
    assert.equal(await accounts.getSession(token), null);

    const expiring = await accounts.createSession(user.user_id);
    await storage.pool.query(`UPDATE app_sessions SET expires_at = now() - interval '1 minute'`);
    assert.equal(await accounts.getSession(expiring), null);

    const t2 = await accounts.createSession(user.user_id);
    await accounts.setPassword('u@a.test', 'a brand new password');
    assert.equal(await accounts.getSession(t2), null);
    assert.equal(await accounts.login('u@a.test', 'long enough pw'), null);
    const again = await accounts.login('u@a.test', 'a brand new password');
    assert.ok(again);

    const t3 = await accounts.createSession(again.user_id);
    await accounts.setActive('u@a.test', false);
    assert.equal(await accounts.getSession(t3), null);
    assert.equal((await accounts.login('u@a.test', 'a brand new password')).status, 'disabled'); // the right password, but the account is switched off
    assert.equal(await accounts.login('u@a.test', 'wrong password again'), null);
  } finally { await storage.drop(); }
});

test('tokens are stored hashed, never as given', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const id = await accounts.createUser({ schoolId: a, email: 'u@a.test', password: 'long enough pw' });
    const token = await accounts.createSession(id);
    const { rows } = await storage.pool.query('SELECT token_hash FROM app_sessions');
    assert.notEqual(rows[0].token_hash, token);
    assert.equal(rows[0].token_hash.length, 64);
  } finally { await storage.drop(); }
});

test('uploaded files are kept under the school\'s own folder', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const link = await storage.forSchool(a).saveFile('Bills/Bus 04', 'bill.pdf', Buffer.from('x'));
    assert.equal(link, `schools/${a}/Bills/Bus 04/bill.pdf`);
    assert.equal(storage.forSchool(a).fileUrl(link), `/files/schools/${a}/Bills/Bus%2004/bill.pdf`);
    await fs.access(path.join(storage.dataDir, link));
    assert.throws(() => storage.forSchool('../etc'), /not a valid school id/);
  } finally { await storage.drop(); }
});

test('an Excel import lands in the importing school only, and importing twice adds nothing', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Entries');
    ws.addRow(['Bus No', 'Date', 'Amount', 'Garage']);
    ws.addRow(['04', '28/10/2026', 5000, 'Sri Murugan Motors']);
    ws.addRow(['04', '12/09/2026', 3000, 'Sri Murugan Motors']);
    const file = { originalname: 'old.xlsx', buffer: Buffer.from(await wb.xlsx.writeBuffer()) };

    const sa = createService(storage.forSchool(a), { today: () => '2026-11-03', user: 'a@a.test' });
    const first = await sa.importWorkbook(file, { commit: true });
    assert.equal(first.totals.errors, 0);
    assert.equal((await storage.forSchool(a).read('Entries')).length, 2);
    assert.equal((await storage.forSchool(a).read('Buses'))[0].status, 'In workshop');
    assert.equal((await storage.forSchool(b).read('Entries')).length, 0);
    assert.equal((await storage.forSchool(b).read('Buses')).length, 0);

    const again = await sa.importWorkbook(file, { commit: true });
    assert.equal(again.totals.add, 0);
    assert.equal((await storage.forSchool(a).read('Entries')).length, 2);

    // the other school can import the same file; its records are its own
    const sb = createService(storage.forSchool(b), { today: () => '2026-11-03', user: 'b@b.test' });
    assert.equal((await sb.importWorkbook(file, { commit: true })).totals.add > 0, true);
    assert.equal((await storage.forSchool(b).read('Entries')).length, 2);
  } finally { await storage.drop(); }
});

test('signup creates a school and its first user, who can sign in and sees only that school', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const one = await accounts.signUp({ organisationName: '  Little   Flower School ', email: 'Office@LF.test', password: 'long enough pw' });
    const two = await accounts.signUp({ organisationName: 'St Mary School', email: 'office@stmary.test', password: 'another long pw' });
    assert.notEqual(one.school_id, two.school_id);
    assert.match(one.school_id, /^school-[0-9a-f]{8}$/);
    assert.equal((await storage.forSchool(one.school_id).read('Schools'))[0].school_name, 'Little Flower School');
    assert.ok((await storage.forSchool(one.school_id).read('Lists')).length > 0);
    const user = await accounts.login('office@lf.test', 'long enough pw');
    assert.equal(user.school_id, one.school_id);

    await storage.forSchool(one.school_id).transact((tx) => tx.append('Buses', [{ bus_no: '01' }]));
    assert.equal((await storage.forSchool(two.school_id).read('Buses')).length, 0);
  } finally { await storage.drop(); }
});

test('a signup that fails leaves no school behind', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    await accounts.signUp({ organisationName: 'School A', email: 'a@a.test', password: 'long enough pw' });
    const before = (await storage.read('Schools')).length;

    await assert.rejects(accounts.signUp({ organisationName: 'School B', email: 'A@A.test', password: 'long enough pw' }), /already has an account/);
    await assert.rejects(accounts.signUp({ organisationName: 'School B', email: 'b@b.test', password: 'short' }), /at least 8/);
    await assert.rejects(accounts.signUp({ organisationName: 'School B', email: 'not-an-email', password: 'long enough pw' }), /valid email/);
    await assert.rejects(accounts.signUp({ organisationName: 'x', email: 'b@b.test', password: 'long enough pw' }), /organisation name/);
    await assert.rejects(accounts.signUp({ organisationName: 'School B', email: 'b@b.test', password: 'x'.repeat(201) }), /at most 200/);
    assert.equal((await storage.read('Schools')).length, before);
  } finally { await storage.drop(); }
});

test('two signups at the same moment both succeed, with separate schools', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => accounts.signUp({ organisationName: `School ${i}`, email: `u${i}@s.test`, password: 'long enough pw' })));
    assert.equal(new Set(results.map((r) => r.school_id)).size, 6);
    assert.equal((await storage.read('Schools')).length, 6);
  } finally { await storage.drop(); }
});

test('the same email signing up twice at once creates one account and no stray school', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const attempts = await Promise.allSettled(Array.from({ length: 3 }, (_, i) => accounts.signUp({ organisationName: `School ${i}`, email: 'same@s.test', password: 'long enough pw' })));
    assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
    assert.equal((await storage.read('Schools')).length, 1);
    assert.equal((await accounts.listUsers()).length, 1);
  } finally { await storage.drop(); }
});

test('organisations that sign up start pending; admin-created and older ones are approved', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const signedUp = await accounts.signUp({ organisationName: 'New Org', email: 'new@org.test', password: 'long enough pw' });
    const made = await accounts.createSchool({ name: 'Made By Admin' });
    await accounts.createUser({ schoolId: made, email: 'admin@made.test', password: 'long enough pw' });
    // an organisation from before approval existed has a blank status
    await storage.transact((tx) => tx.append('Schools', [{ school_id: 'school-old', school_name: 'Old School' }]));
    await accounts.createUser({ schoolId: 'school-old', email: 'old@old.test', password: 'long enough pw' });

    const status = async (email, password) => (await accounts.getSession(await accounts.createSession((await accounts.login(email, password)).user_id))).org_status;
    assert.equal(await status('new@org.test', 'long enough pw'), 'pending');
    assert.equal(await status('admin@made.test', 'long enough pw'), 'approved');
    assert.equal(await status('old@old.test', 'long enough pw'), 'approved');
    assert.equal((await storage.forSchool(signedUp.school_id).read('Schools'))[0].status, 'pending');
  } finally { await storage.drop(); }
});

test('approving and suspending change what an existing session sees, immediately', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const { user_id, school_id } = await accounts.signUp({ organisationName: 'New Org', email: 'new@org.test', password: 'long enough pw' });
    const token = await accounts.createSession(user_id);
    assert.equal((await accounts.getSession(token)).org_status, 'pending');
    await accounts.setStatus(school_id, 'approved');
    assert.equal((await accounts.getSession(token)).org_status, 'approved');
    await accounts.setStatus(school_id, 'suspended');
    assert.equal((await accounts.getSession(token)).org_status, 'suspended');
    await assert.rejects(accounts.setStatus(school_id, 'free'), /Status must be one of/);
    await assert.rejects(accounts.setStatus('school-404', 'approved'), /does not exist/);
    const list = await accounts.listSchools();
    assert.equal(list[0].status, 'suspended');
  } finally { await storage.drop(); }
});

test('removing an entry and editing a bus work in Postgres, and only within the organisation', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const sa = createService(storage.forSchool(a), { today: () => '2026-11-03', user: 'a@a.test' });
    const sb = createService(storage.forSchool(b), { today: () => '2026-11-03', user: 'b@b.test' });
    await sa.addBus({ bus_no: '04', route_name: 'North Gate' });
    await sb.addBus({ bus_no: '04' });
    const visit = await sa.saveEntry({ bus_no: '04', kind: 'Repair', system: 'Brakes', date_in: '2026-10-20', date_out: '2026-10-20', total_cost: 500 });

    await assert.rejects(sb.voidEntry(visit.entry_id, 'Not my entry at all'), /not found/);
    await sa.voidEntry(visit.entry_id, 'Entered twice by mistake');
    const row = (await storage.forSchool(a).read('Entries'))[0];
    assert.deepEqual([row.record_status, row.voided_reason, row.voided_by, row.voided_at.length], ['Voided', 'Entered twice by mistake', 'a@a.test', 16]);
    assert.equal((await sa.getBus('04')).voided.length, 1);

    await sa.updateBus('04', { driver_name: 'Kumar', route_name: 'Hillside', active: false });
    assert.equal((await storage.forSchool(a).read('Buses'))[0].driver_name, 'Kumar');
    assert.equal((await storage.forSchool(a).read('Buses'))[0].active, false);
    assert.equal((await storage.forSchool(b).read('Buses'))[0].driver_name, '');
    assert.equal((await storage.forSchool(b).read('Buses'))[0].active, true);
    // the route was set today, so changing it today repoints that assignment instead of adding one
    const assignments = await storage.forSchool(a).read('Route assignments');
    assert.deepEqual(assignments.map((r) => r.route_id), ['R02']);
    assert.equal((await storage.forSchool(b).read('Route assignments')).length, 0);
  } finally { await storage.drop(); }
});

test('the change log shows an organisation only its own events', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const sa = createService(storage.forSchool(a), { today: () => '2026-11-03', user: 'a@a.test' });
    const sb = createService(storage.forSchool(b), { today: () => '2026-11-03', user: 'b@b.test' });
    await sa.addBus({ bus_no: '04' });
    await sa.updateBus('04', { driver_name: 'Kumar' });
    await sb.addBus({ bus_no: '09' });

    const logA = await sa.getChangeLog();
    const logB = await sb.getChangeLog();
    assert.deepEqual(logA.events.map((e) => e.record_id).sort(), ['04', '04']);
    assert.deepEqual(logB.events.map((e) => e.record_id), ['09']);
    assert.ok(logA.events.every((e) => e.user === 'a@a.test'));
    assert.equal((await sb.getChangeLog({ q: 'kumar' })).total, 0);
  } finally { await storage.drop(); }
});

test('fuel records, mileage and the diesel price list work on the real database, per school', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const sa = createService(storage.forSchool(a), { today: () => '2026-11-30', user: 'a@a.test' });
    const sb = createService(storage.forSchool(b), { today: () => '2026-11-30', user: 'b@b.test' });
    await sa.addBus({ bus_no: '04' });
    await sb.addBus({ bus_no: '04' });
    await sa.addDieselPrice({ effective_from: '2026-11-01', price_per_litre: 90.5 });
    const first = await sa.addFuel('04', { fuel_date: '2026-11-02', litres: '40', odometer_km: 10000, full_tank: true, station: 'HP' }); // priced from the list
    assert.deepEqual([first.price_per_litre, first.amount, first.full_tank], [90.5, 3620, true]);
    await sa.addFuel('04', { fuel_date: '2026-11-12', litres: 45, odometer_km: 10450, full_tank: true, amount: 4000 });
    const f = await sa.getFuel('04');
    assert.equal(f.records.length, 2);
    assert.deepEqual([f.records[0].mileage, f.records[0].interval_km, f.records[0].full_tank, f.records[0].odometer_km], [10, 450, true, 10450]);
    assert.equal(f.summary.amount, 7620);
    assert.deepEqual(f.prices, [{ effective_from: '2026-11-01', price_per_litre: 90.5 }]);
    // the Diesel expense is in the reports
    assert.equal((await sa.getDailyReport('2026-11-02', '2026-11-02', '04')).summary.by_category.Diesel, 3620);
    // another school sees none of it
    assert.equal((await sb.getFuel('04')).records.length, 0);
    assert.deepEqual((await sb.getFuel('04')).prices, []);
    // edit and delete
    await sa.updateFuel(first.fuel_id, { fuel_date: '2026-11-02', litres: 40, odometer_km: 10000, full_tank: true, amount: 3700 });
    assert.equal((await sa.getDailyReport('2026-11-02', '2026-11-02', '04')).summary.by_category.Diesel, 3700);
    await sa.removeFuel(first.fuel_id);
    assert.equal((await sa.getFuel('04')).records.length, 1);
    assert.equal((await sa.getDailyReport('2026-11-02', '2026-11-02', '04')).summary.expenses, 0);
    await sa.removeDieselPrice('2026-11-01');
    assert.deepEqual((await sa.getFuel('04')).prices, []);
  } finally { await storage.drop(); }
});

test('outpasses work on the real database, per school', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const sa = createService(storage.forSchool(a), { today: () => '2026-12-06', user: 'a@a.test' });
    const sb = createService(storage.forSchool(b), { today: () => '2026-12-06', user: 'b@b.test' });
    await sa.addBus({ bus_no: '01' });
    const p = await sa.addOutpass({ out_date: '2026-12-05', out_time: '16:30', bus_no: '01', return_date: '2026-12-05', return_time: '18:00', reason: 'Parent meeting' });
    assert.deepEqual([p.pass_no, p.status, p.vehicle, p.overdue], ['OP-0001', 'Out', 'Bus 01', true]);
    const [read] = await sa.listOutpasses();
    assert.deepEqual([read.out_date, read.out_time, read.return_date, read.return_time, read.reason], ['2026-12-05', '16:30', '2026-12-05', '18:00', 'Parent meeting']);
    await sa.returnOutpass(p.outpass_id, { returned_at: '2026-12-05 17:45' });
    assert.deepEqual([(await sa.listOutpasses())[0].status, (await sa.listOutpasses())[0].returned_at], ['Returned', '2026-12-05 17:45']);
    assert.deepEqual(await sb.listOutpasses(), []); // another school sees none
    assert.equal((await sb.addOutpass({ out_date: '2026-12-05', out_time: '10:00', return_date: '2026-12-05', reason: 'Bank' })).pass_no, 'OP-0001'); // each school numbers its own
    await sa.removeOutpass(p.outpass_id);
    assert.deepEqual(await sa.listOutpasses(), []);
  } finally { await storage.drop(); }
});

// ---------- roles, phone login, approval, the organisation code

test('phone numbers are stored in one form, so any way of typing one finds the same account', async () => {
  const { normalisePhone, checkNewIdentity } = await import('../src/accounts.js');
  for (const typed of ['98765 43210', '+91 98765-43210', '09876543210', '(91) 9876543210', '919876543210']) assert.equal(normalisePhone(typed), '+919876543210', typed);
  assert.equal(normalisePhone('+44 7700 900123'), '+447700900123');
  for (const bad of ['', 'abc', '12345', '1234567890123456']) assert.equal(normalisePhone(bad), '', bad);
  assert.throws(() => checkNewIdentity({ password: 'long enough pw' }), /phone number or an email/);
  assert.throws(() => checkNewIdentity({ email: 'nope', password: 'long enough pw' }), /valid email/);
  assert.throws(() => checkNewIdentity({ phone: '123', password: 'long enough pw' }), /valid phone/);
  assert.throws(() => checkNewIdentity({ phone: '9876543210', password: 'short' }), /at least 8/);
  assert.doesNotThrow(() => checkNewIdentity({ phone: '9876543210', password: 'long enough pw' }));
});

test('people join an organisation with its code: staff are active at once, drivers and managers wait for approval', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    await accounts.createUser({ schoolId: a, email: 'boss@a.test', password: 'long enough pw', name: 'Boss' });
    const code = await accounts.getJoinCode(a);
    assert.match(code, /^[A-Z2-9]{8}$/);
    assert.equal(await accounts.getJoinCode(a), code); // it stays the same until it is changed
    assert.notEqual(await accounts.getJoinCode(b), code);
    assert.equal(await accounts.schoolForJoinCode(code.toLowerCase()), a); // the case and spaces do not matter
    assert.equal(await accounts.schoolForJoinCode(''), null);
    await assert.rejects(accounts.register({ code: 'WRONGCODE', name: 'X Y', phone: '9876543210', password: 'long enough pw', role: 'staff' }), /code is not right/);

    const staff = await accounts.register({ code, name: ' Asha  K ', phone: '98765 43210', password: 'long enough pw', role: 'staff' });
    assert.deepEqual([staff.role, staff.approved, staff.school_id], ['staff', true, a]);
    const driver = await accounts.register({ code, name: 'Ravi', email: 'RAVI@A.test', phone: '', password: 'long enough pw', role: 'driver' });
    assert.deepEqual([driver.role, driver.approved], ['driver', false]);
    const manager = await accounts.register({ code, name: 'New Manager', email: 'm@a.test', password: 'long enough pw', role: 'management' });
    assert.equal(manager.approved, false); // nobody can make themselves a manager

    // logging in by phone (typed another way) or by email
    const s1 = await accounts.login('+91 9876543210', 'long enough pw');
    assert.deepEqual([s1.status, s1.role, s1.name, s1.identifier], ['active', 'staff', 'Asha K', '+919876543210']);
    assert.equal((await accounts.login('ravi@a.test', 'long enough pw')).status, 'pending'); // right password, not approved yet
    assert.equal(await accounts.login('9876543210', 'wrong password'), null);
    assert.equal(await accounts.login('9999999999', 'long enough pw'), null);
    // a pending account has no session that works
    const pendingSession = await accounts.createSession(driver.user_id);
    assert.equal(await accounts.getSession(pendingSession), null);
    // duplicates
    await assert.rejects(accounts.register({ code, name: 'Again', phone: '09876543210', password: 'long enough pw', role: 'staff' }), /phone number \+919876543210 already exists/);
    await assert.rejects(accounts.register({ code, name: 'Again', email: 'ravi@a.test', password: 'long enough pw', role: 'staff' }), /email ravi@a.test already exists/);
    await assert.rejects(accounts.register({ code, name: 'Q', phone: '9876500000', password: 'long enough pw', role: 'staff' }), /your name/);
    await assert.rejects(accounts.register({ code, name: 'Quinn', phone: '9876500000', password: 'long enough pw', role: 'owner' }), /Choose your role/);
    await assert.rejects(accounts.register({ code, name: 'Quinn', password: 'long enough pw', role: 'staff' }), /phone number or an email/);

    // the code can be changed: the old one stops working
    const fresh = await accounts.regenerateJoinCode(a);
    assert.notEqual(fresh, code);
    assert.equal(await accounts.schoolForJoinCode(code), null);
    assert.equal(await accounts.schoolForJoinCode(fresh), a);
  } finally { await storage.drop(); }
});

test('management manages the users of its own organisation: approve, role, bus, disable, password, delete', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const boss = await accounts.createUser({ schoolId: a, email: 'boss@a.test', password: 'long enough pw', name: 'Boss' });
    const other = await accounts.createUser({ schoolId: b, email: 'boss@b.test', password: 'long enough pw', name: 'Other boss' });
    const code = await accounts.getJoinCode(a);
    const driver = await accounts.register({ code, name: 'Ravi', phone: '9876543210', password: 'long enough pw', role: 'driver' });
    await accounts.register({ code, name: 'Asha', phone: '9876500001', password: 'long enough pw', role: 'staff' });

    let users = await accounts.listSchoolUsers(a);
    assert.deepEqual(users.map((u) => [u.name, u.role, u.status]), [['Ravi', 'driver', 'pending'], ['Boss', 'management', 'active'], ['Asha', 'staff', 'active']]); // waiting ones first, then by role
    assert.equal(users[1].email, 'boss@a.test');
    assert.equal((await accounts.listSchoolUsers(b)).length, 1); // another organisation's users are not listed

    // approve the driver and link a bus
    assert.deepEqual(await accounts.updateUser(a, driver.user_id, { approved: true, bus_no: '01', name: ' Ravi  Kumar ' }), { changed: true });
    const approved = await accounts.login('9876543210', 'long enough pw');
    assert.deepEqual([approved.status, approved.role, approved.bus_no, approved.name], ['active', 'driver', '01', 'Ravi Kumar']);
    const token = await accounts.createSession(approved.user_id);
    assert.equal((await accounts.getSession(token)).bus_no, '01');
    assert.deepEqual(await accounts.updateUser(a, driver.user_id, {}), { changed: false });

    // a role change takes effect at the next login (the old sessions end)
    await accounts.updateUser(a, driver.user_id, { role: 'staff' });
    assert.equal(await accounts.getSession(token), null);
    assert.equal((await accounts.login('9876543210', 'long enough pw')).role, 'staff');
    await assert.rejects(accounts.updateUser(a, driver.user_id, { role: 'owner' }), /role must be one of/);

    // disable and enable, and a new password from management
    await accounts.updateUser(a, driver.user_id, { active: false });
    assert.equal((await accounts.login('9876543210', 'long enough pw')).status, 'disabled');
    await accounts.updateUser(a, driver.user_id, { active: true });
    await accounts.resetUserPassword(a, driver.user_id, 'a brand new password');
    assert.equal(await accounts.login('9876543210', 'long enough pw'), null);
    assert.equal((await accounts.login('9876543210', 'a brand new password')).status, 'active');
    await assert.rejects(accounts.resetUserPassword(a, driver.user_id, 'short'), /at least 8/);

    // the organisation always keeps one active manager
    await assert.rejects(accounts.updateUser(a, boss, { role: 'staff' }), /at least one active manager/);
    await assert.rejects(accounts.updateUser(a, boss, { active: false }), /at least one active manager/);
    await assert.rejects(accounts.removeUser(a, boss), /at least one active manager/);
    const second = await accounts.createUser({ schoolId: a, email: 'second@a.test', password: 'long enough pw', name: 'Second', role: 'management' });
    await accounts.updateUser(a, boss, { role: 'staff' }); // now there is another one
    await assert.rejects(accounts.updateUser(a, second, { active: false }), /at least one active manager/);

    // one organisation cannot touch another's users
    await assert.rejects(accounts.updateUser(a, other, { role: 'staff' }), /not found/);
    await assert.rejects(accounts.resetUserPassword(a, other, 'a brand new password'), /not found/);
    await assert.rejects(accounts.removeUser(a, other), /not found/);

    // delete
    await accounts.removeUser(a, driver.user_id);
    assert.equal(await accounts.login('9876543210', 'a brand new password'), null);
    assert.equal((await accounts.listSchoolUsers(a)).some((u) => u.user_id === driver.user_id), false);
  } finally { await storage.drop(); }
});

test('logins from before roles existed are management, and setRole changes a role by email or phone', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    await accounts.createUser({ schoolId: a, email: 'old@a.test', password: 'long enough pw' }); // no role given: management
    await accounts.createUser({ schoolId: a, phone: '9876543210', password: 'long enough pw', role: 'driver' });
    assert.equal((await accounts.login('old@a.test', 'long enough pw')).role, 'management');
    await accounts.setRole('+91 98765 43210', 'staff');
    assert.equal((await accounts.login('9876543210', 'long enough pw')).role, 'staff');
    await assert.rejects(accounts.setRole('nobody@a.test', 'staff'), /No user/);
    await assert.rejects(accounts.setRole('old@a.test', 'owner'), /role must be one of/);
    const login = await accounts.login('old@a.test', 'long enough pw');
    assert.ok(login.last_login_at === undefined);
    const [row] = (await accounts.listSchoolUsers(a)).filter((u) => u.email === 'old@a.test');
    assert.ok(row.last_login_at); // the login above was recorded
  } finally { await storage.drop(); }
});

// ---------- forgotten passwords and the approvals page

test('a forgotten password is replaced only when a manager approves the request', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const boss = await accounts.createUser({ schoolId: a, email: 'boss@a.test', password: 'long enough pw', name: 'Boss' });
    const code = await accounts.getJoinCode(a);
    await accounts.register({ code, name: 'Asha', phone: '98765 43210', password: 'old password 1', role: 'staff' });

    // the request: by phone typed another way; the answer is the same whether or not the account exists
    assert.deepEqual(await accounts.requestPasswordReset('+91 9876543210', 'my new password'), { requested: true });
    assert.deepEqual(await accounts.requestPasswordReset('9000000000', 'my new password'), { requested: false }); // no such account: nothing is stored
    await assert.rejects(accounts.requestPasswordReset('9876543210', 'short'), /at least 8/);

    // until it is approved the old password still works and the new one does not
    assert.equal((await accounts.login('9876543210', 'old password 1')).status, 'active');
    assert.equal(await accounts.login('9876543210', 'my new password'), null);
    assert.equal(await accounts.resetRequestStatus('9876543210', 'my new password'), 'pending'); // so the login page can say it is waiting
    assert.equal(await accounts.resetRequestStatus('9876543210', 'some other password'), null); // only the password they asked for is recognised
    assert.equal(await accounts.resetRequestStatus('9000000000', 'my new password'), null);
    const session = await accounts.createSession((await accounts.login('9876543210', 'old password 1')).user_id);

    let list = await accounts.listApprovals(a);
    assert.deepEqual([list.pending, list.accounts.length, list.resets.length], [1, 0, 1]);
    assert.deepEqual([list.resets[0].name, list.resets[0].status, list.resets[0].phone, list.resets[0].role], ['Asha', 'pending', '+919876543210', 'staff']);
    assert.equal(await accounts.countApprovals(a), 1);

    // a newer request replaces the waiting one
    await accounts.requestPasswordReset('9876543210', 'a different new one');
    list = await accounts.listApprovals(a);
    assert.equal(list.resets.filter((r) => r.status === 'pending').length, 1);
    assert.equal(await accounts.resetRequestStatus('9876543210', 'my new password'), null);

    // approve: the new password works, the old one stops, and they are logged out everywhere
    await accounts.decidePasswordReset(a, list.resets[0].request_id, true, { userId: String(boss), name: 'Boss' });
    assert.equal(await accounts.login('9876543210', 'old password 1'), null);
    assert.equal((await accounts.login('9876543210', 'a different new one')).status, 'active');
    assert.equal(await accounts.getSession(session), null);
    list = await accounts.listApprovals(a);
    assert.deepEqual([list.pending, list.resets[0].status, list.resets[0].decided_by], [0, 'approved', 'Boss']); // decided requests stay listed for a while
    await assert.rejects(accounts.decidePasswordReset(a, list.resets[0].request_id, true, { userId: String(boss) }), /already approved/);
    assert.equal(await accounts.countApprovals(a), 0);

    // reject: the password does not change, and the login page can say so
    await accounts.requestPasswordReset('9876543210', 'third attempt pw');
    const waiting = (await accounts.listApprovals(a)).resets.find((r) => r.status === 'pending');
    await accounts.decidePasswordReset(a, waiting.request_id, false, { userId: String(boss), name: 'Boss' });
    assert.equal(await accounts.login('9876543210', 'third attempt pw'), null);
    assert.equal((await accounts.login('9876543210', 'a different new one')).status, 'active');
    assert.equal(await accounts.resetRequestStatus('9876543210', 'third attempt pw'), 'rejected');
    await assert.rejects(accounts.decidePasswordReset(a, 999999, true, {}), /not found/);
  } finally { await storage.drop(); }
});

test('password reset requests are limited to their own organisation, cannot be self-approved, and need an active account', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    const boss = await accounts.createUser({ schoolId: a, email: 'boss@a.test', password: 'long enough pw', name: 'Boss' });
    await accounts.createUser({ schoolId: b, email: 'boss@b.test', password: 'long enough pw', name: 'Other' });
    const mate = await accounts.createUser({ schoolId: a, email: 'mate@a.test', password: 'long enough pw', name: 'Mate', role: 'management' });
    const code = await accounts.getJoinCode(a);
    const pendingDriver = await accounts.register({ code, name: 'Ravi', phone: '9876500002', password: 'long enough pw', role: 'driver' });

    // an account that is not approved yet (or is disabled) cannot ask for a reset
    assert.deepEqual(await accounts.requestPasswordReset('9876500002', 'my new password'), { requested: false });
    await accounts.updateUser(a, mate, { active: false });
    assert.deepEqual(await accounts.requestPasswordReset('mate@a.test', 'my new password'), { requested: false });
    await accounts.updateUser(a, mate, { active: true });

    // a manager's own request cannot be decided by themselves
    assert.deepEqual(await accounts.requestPasswordReset('boss@a.test', 'my new password'), { requested: true });
    const req = (await accounts.listApprovals(a)).resets[0];
    await assert.rejects(accounts.decidePasswordReset(a, req.request_id, true, { userId: String(boss) }), /cannot decide your own request/);
    // ...another manager can, and the other organisation cannot see or decide it
    assert.deepEqual((await accounts.listApprovals(b)).resets, []);
    await assert.rejects(accounts.decidePasswordReset(b, req.request_id, true, {}), /not found/);
    await accounts.decidePasswordReset(a, req.request_id, true, { userId: String(mate), name: 'Mate' });
    assert.equal((await accounts.login('boss@a.test', 'my new password')).status, 'active');
    assert.equal(pendingDriver.approved, false);
  } finally { await storage.drop(); }
});

test('new accounts are approved or rejected on the approvals page; a driver needs a bus', opts, async () => {
  const { storage, accounts } = await setup();
  try {
    const a = await accounts.createSchool({ name: 'School A' });
    const b = await accounts.createSchool({ name: 'School B' });
    await accounts.createUser({ schoolId: a, email: 'boss@a.test', password: 'long enough pw', name: 'Boss' });
    const code = await accounts.getJoinCode(a);
    const driver = await accounts.register({ code, name: 'Ravi', phone: '9876500002', password: 'long enough pw', role: 'driver' });
    const manager = await accounts.register({ code, name: 'New Manager', email: 'nm@a.test', password: 'long enough pw', role: 'management' });
    await accounts.register({ code, name: 'Asha', phone: '9876500003', password: 'long enough pw', role: 'staff' }); // active at once: not in the list

    let list = await accounts.listApprovals(a);
    assert.deepEqual(list.accounts.map((x) => [x.name, x.role, x.status]), [['Ravi', 'driver', 'pending'], ['New Manager', 'management', 'pending']]);
    assert.equal(list.pending, 2);

    // a driver needs a bus
    await assert.rejects(accounts.approveAccount(a, driver.user_id), /Choose the bus/);
    await accounts.approveAccount(a, driver.user_id, { busNo: '01' });
    const d = await accounts.login('9876500002', 'long enough pw');
    assert.deepEqual([d.status, d.role, d.bus_no], ['active', 'driver', '01']);
    await assert.rejects(accounts.approveAccount(a, driver.user_id), /already approved/);

    // reject: they cannot log in, and are told so; it stays listed so management can change their mind
    await accounts.rejectAccount(a, manager.user_id);
    assert.equal((await accounts.login('nm@a.test', 'long enough pw')).status, 'rejected');
    list = await accounts.listApprovals(a);
    assert.deepEqual(list.accounts.map((x) => [x.name, x.status]), [['New Manager', 'rejected']]);
    assert.equal(list.pending, 0);
    assert.equal((await accounts.listSchoolUsers(a)).find((u) => u.name === 'New Manager').status, 'rejected');
    await accounts.approveAccount(a, manager.user_id); // approving a rejected one clears the rejection
    assert.equal((await accounts.login('nm@a.test', 'long enough pw')).status, 'active');
    assert.equal((await accounts.listApprovals(a)).accounts.length, 0);

    // an approved account cannot be rejected here, and other organisations' accounts cannot be touched
    await assert.rejects(accounts.rejectAccount(a, driver.user_id), /already approved/);
    await assert.rejects(accounts.approveAccount(b, driver.user_id), /not found/);
    await assert.rejects(accounts.rejectAccount(b, driver.user_id), /not found/);
  } finally { await storage.drop(); }
});
