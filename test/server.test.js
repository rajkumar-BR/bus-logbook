// The real server, started against a throw-away database schema: what each role can and cannot reach.
// Runs only when DATABASE_URL is set (see test/helpers/pg-storage.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createAccounts } from '../src/accounts.js';
import { createService } from '../src/service.js';
import { opts, freshStorage, url } from './helpers/pg-storage.js';

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function startServer(storage) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, DATABASE_URL: url, DB_SCHEMA: storage.schemaName, DATA_DIR: storage.dataDir, PORT: String(port), HOST: '127.0.0.1', ALLOW_SIGNUP: 'false' },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { base, stop: () => child.kill() };
}

const cookieOf = (res) => (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('buslogbook_session=')) || '';

async function world() {
  const storage = await freshStorage();
  const accounts = createAccounts(storage);
  await accounts.init();
  const school = await accounts.createSchool({ name: 'Test School' });
  const service = createService(storage.forSchool(school), { user: 'setup', today: () => '2026-12-01' });
  await service.addBus({ bus_no: '01', driver_name: 'Ravi' });
  await service.addBus({ bus_no: '02' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'A', pickup_time: '07:40', drop_time: '17:10', students: 5 }], morning_km: 10, evening_km: 10 }]);
  await service.loadTimetable('02', [{ stops: [{ stop: 'B', pickup_time: '07:50', drop_time: '17:00', students: 7 }], morning_km: 12, evening_km: 12 }]);
  await accounts.createUser({ schoolId: school, email: 'boss@school.test', password: 'long enough pw', name: 'Boss', role: 'management' });
  const code = await accounts.getJoinCode(school);
  const server = await startServer(storage);
  const call = async (cookie, method, path, body) => {
    const hasBody = Boolean(body) && method !== 'GET' && method !== 'HEAD';
    const res = await fetch(`${server.base}${path}`, { method, redirect: 'manual', headers: { ...(cookie ? { Cookie: cookie } : {}), ...(hasBody ? { 'Content-Type': 'application/json' } : {}) }, body: hasBody ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.clone().json(); } catch { /* not json */ }
    return { status: res.status, json, res };
  };
  const login = async (identifier, password = 'long enough pw') => {
    const r = await call('', 'POST', '/api/login', { identifier, password });
    return { ...r, cookie: cookieOf(r.res) };
  };
  return { storage, accounts, school, service, code, server, call, login, done: async () => { server.stop(); await storage.drop(); } };
}

test('each role reaches only what it should, on the real server', opts, async () => {
  const w = await world();
  try {
    const { call, login, code } = w;
    // joining: a wrong code, then staff (active at once) and a driver (waits for approval)
    assert.equal((await call('', 'POST', '/api/join', { code: 'WRONGCODE', name: 'Asha K', phone: '9876543210', password: 'long enough pw', role: 'staff' })).status, 403);
    const joinStaff = await call('', 'POST', '/api/join', { code, name: 'Asha K', phone: '9876543210', password: 'long enough pw', role: 'staff' });
    assert.deepEqual([joinStaff.status, joinStaff.json.approved], [201, true]);
    const staffCookie = cookieOf(joinStaff.res); // logged in straight away
    assert.equal((await call(staffCookie, 'GET', '/api/account')).json.role, 'staff');
    const joinDriver = await call('', 'POST', '/api/join', { code, name: 'Ravi', email: 'ravi@school.test', password: 'long enough pw', role: 'driver' });
    assert.deepEqual([joinDriver.status, joinDriver.json.approved, cookieOf(joinDriver.res)], [201, false, '']);
    const waiting = await login('ravi@school.test');
    assert.equal(waiting.status, 403);
    assert.match(waiting.json.error, /waiting for approval/);
    assert.equal((await login('ravi@school.test', 'wrong password')).status, 401);
    assert.equal((await call('', 'GET', '/api/fleet')).status, 401); // not logged in

    // management approves the driver and links bus 01
    const manager = await login('boss@school.test');
    assert.equal(manager.status, 200);
    const mgr = manager.cookie;
    const users = (await call(mgr, 'GET', '/api/users')).json;
    assert.equal(users.join_code, code);
    assert.deepEqual(users.users.map((u) => [u.name, u.role, u.status]), [['Ravi', 'driver', 'pending'], ['Boss', 'management', 'active'], ['Asha K', 'staff', 'active']]);
    assert.deepEqual(users.roles.map((r) => r.role), ['management', 'staff', 'security', 'staff_in_charge', 'driver']);
    const driverId = users.users.find((u) => u.name === 'Ravi').user_id;
    assert.equal((await call(mgr, 'PUT', `/api/users/${driverId}`, { approved: true, bus_no: '99' })).status, 400); // a bus that does not exist
    assert.equal((await call(mgr, 'PUT', `/api/users/${driverId}`, { approved: true, bus_no: '01' })).status, 200);
    const driver = await login('ravi@school.test');
    assert.equal(driver.status, 200);
    const drv = driver.cookie;
    const staff = await login('098765 43210'); // the phone number typed another way
    assert.equal(staff.status, 200);
    const stf = staff.cookie;

    // MANAGEMENT sees everything
    for (const p of ['/api/fleet', '/api/reports/daily?start_date=2026-12-01', '/api/changelog', '/api/repeats', '/api/buses/01', '/api/buses/02/timetable']) assert.equal((await call(mgr, 'GET', p)).status, 200, p);
    assert.ok('entries' in (await call(mgr, 'GET', '/api/buses/01')).json); // the service history is there for management

    // STAFF: no fleet, reports, charts data, change log, users; the bus page has no service history
    for (const p of ['/api/fleet', '/api/reports/daily?start_date=2026-12-01', '/api/reports/monthly-expenses', '/api/reports/fuel?start_date=2026-12-01&end_date=2026-12-02', '/api/changelog', '/api/repeats', '/api/approvals', '/api/entries/E1']) assert.equal((await call(stf, 'GET', p)).status, 403, p);
    for (const p of ['/api/lists', '/api/buses', '/api/tyres', '/api/outpasses', '/api/buses/01/timetable', '/api/buses/02/fuel', '/api/buses/02/fees']) assert.equal((await call(stf, 'GET', p)).status, 200, p);
    const staffBus = (await call(stf, 'GET', '/api/buses/01')).json;
    assert.deepEqual([staffBus.limited, staffBus.bus.bus_no, 'entries' in staffBus, 'facts' in staffBus, 'spending' in staffBus, 'findings' in staffBus], [true, '01', false, false, false, false]);
    // students: staff add and assign, a driver sees only the students of their own bus, nobody but management removes
    const st1 = await call(stf, 'POST', '/api/students', { name: 'Anu S', admission_no: 'MS1', class_sec: 'I - A', village: 'Kurur' });
    const st2 = await call(stf, 'POST', '/api/students', { name: 'Babu R', admission_no: 'MS2', class_sec: 'II - B', village: 'Kurur', bus_no: '02' });
    assert.deepEqual([st1.status, st2.status], [200, 200]);
    assert.equal((await call(stf, 'PUT', `/api/students/${st1.json.student_id}`, { bus_no: '01' })).status, 200);
    assert.equal((await call(stf, 'POST', '/api/students/assign', { village: 'Nowhere', bus_no: '01' })).status, 404);
    assert.deepEqual((await call(stf, 'GET', '/api/students')).json.students.map((x) => [x.admission_no, x.bus_no]).sort(), [['MS1', '01'], ['MS2', '02']]);
    assert.deepEqual((await call(drv, 'GET', '/api/students')).json.students.map((x) => x.admission_no), ['MS1']); // the driver's bus is 01: Babu is on 02
    assert.deepEqual((await call(drv, 'GET', '/api/students?bus_no=02')).json.students.map((x) => x.admission_no), ['MS1']); // asking for another bus changes nothing
    for (const [m, pth, b] of [['POST', '/api/students', { name: 'X Y', admission_no: 'MS3' }], ['PUT', `/api/students/${st1.json.student_id}`, { bus_no: '02' }], ['DELETE', `/api/students/${st1.json.student_id}`]]) assert.equal((await call(drv, m, pth, b)).status, 403, `driver ${m} ${pth}`);
    assert.equal((await call(stf, 'DELETE', `/api/students/${st2.json.student_id}`)).status, 403);
    for (const [m, pth, body] of [['GET', '/api/attendance?bus_no=01&date=2026-12-01&session=Morning'], ['PUT', '/api/attendance', { bus_no: '01', date: '2026-12-01', session: 'Morning', present: [] }]]) assert.equal((await call(drv, m, pth, body)).status, 403, `driver ${m} attendance`); // a driver cannot mark
    assert.equal((await call(mgr, 'DELETE', `/api/students/${st2.json.student_id}`)).status, 200);
    // staff add data
    assert.equal((await call(stf, 'POST', '/api/buses/01/fuel', { fuel_date: '2026-11-30', litres: 40, amount: 3600 })).status, 200);
    assert.equal((await call(stf, 'POST', '/api/buses/01/fees', { collected_date: '2026-11-30', amount: 5000 })).status, 200);
    assert.equal((await call(stf, 'POST', '/api/reports/expense', { bus_no: '01', report_date: '2026-11-30', category: 'Road tax', amount: 100 })).status, 200);
    assert.equal((await call(stf, 'POST', '/api/outpasses', { out_date: '2026-11-30', out_time: '10:00', return_date: '2026-11-30', reason: 'Bank work' })).status, 200);
    // ...but not edit, delete, or change the master data
    const fuelId = (await call(mgr, 'GET', '/api/buses/01/fuel')).json.records[0].fuel_id;
    const passId = (await call(mgr, 'GET', '/api/outpasses')).json[0].outpass_id;
    for (const [m, p, b] of [['PUT', `/api/fuel/${fuelId}`, { litres: 1, amount: 1 }], ['DELETE', `/api/fuel/${fuelId}`], ['PUT', `/api/outpasses/${passId}`, {}], ['DELETE', `/api/outpasses/${passId}`],
      ['PUT', '/api/buses/01', { driver_name: 'X' }], ['POST', '/api/diesel-prices', { effective_from: '2026-12-01', price_per_litre: 90 }], ['POST', `/api/users/${driverId}/approve`], ['DELETE', `/api/users/${driverId}`], ['POST', '/api/join-code/regenerate']]) {
      assert.equal((await call(stf, m, p, b)).status, 403, `${m} ${p}`);
    }
    assert.equal((await call(stf, 'POST', `/api/outpasses/${passId}/return`, {})).status, 200); // staff may mark an outpass returned

    // DRIVER: only bus 01
    assert.deepEqual((await call(drv, 'GET', '/api/buses')).json.map((b) => b.bus_no), ['01']);
    assert.deepEqual((await call(drv, 'GET', '/api/lists')).json.buses.map((b) => b.bus_no), ['01']);
    assert.equal((await call(drv, 'GET', '/api/buses/01/timetable')).json.trips[0].stops[0].stop, 'A');
    assert.equal((await call(drv, 'GET', '/api/buses/01/fuel')).status, 200);
    for (const p of ['/api/buses/02', '/api/buses/02/timetable', '/api/buses/02/fuel', '/api/buses/01/fees', '/api/fleet', '/api/tyres', '/api/outpasses', '/api/reports/daily?start_date=2026-12-01', '/api/changelog', '/api/users']) assert.equal((await call(drv, 'GET', p)).status, 403, p);
    assert.equal((await call(drv, 'GET', '/api/trip-plans?bus_no=02')).status, 403);
    assert.equal((await call(drv, 'GET', '/api/users')).status, 403);
    assert.equal((await call(drv, 'POST', '/api/users', { name: 'X', role: 'staff', phone: '9000000009', password: 'long enough pw' })).status, 403);
    assert.equal((await call(drv, 'GET', '/api/trip-plans?bus_no=01&date=2026-12-01')).status, 200);
    assert.equal((await call(drv, 'POST', '/api/buses/01/fuel', { fuel_date: '2026-11-29', litres: 30, amount: 2700 })).status, 200);
    assert.equal((await call(drv, 'POST', '/api/buses/02/fuel', { fuel_date: '2026-11-29', litres: 30, amount: 2700 })).status, 403);
    assert.equal((await call(drv, 'POST', '/api/buses/01/fees', { collected_date: '2026-11-30', amount: 5 })).status, 403);
    assert.equal((await call(drv, 'POST', '/api/reports/expense', { bus_no: '01', report_date: '2026-11-30', category: 'Road tax', amount: 100 })).status, 403);
    assert.equal((await call(drv, 'GET', '/files/schools/x/y.pdf')).status, 403);
    // a driver's bus day must be for their own bus
    const bus = async (busNo) => (await fetch(`${w.server.base}/api/reports/daily`, { method: 'POST', headers: { Cookie: drv }, body: (() => { const f = new FormData(); f.set('report', JSON.stringify({ report_date: '2026-11-30', bus_no: busNo, driver_name: 'Ravi', trips: [] })); return f; })() })).status;
    assert.equal(await bus('02'), 403);
    assert.notEqual(await bus('01'), 403);

    // the phone app: a driver runs a trip of their own bus; management watches; staff are kept out
    const stopA = (await call(drv, 'GET', '/api/buses/01/timetable')).json.trips[0].stops[0];
    assert.equal((await call(mgr, 'PUT', `/api/stops/${stopA.stop_id}`, { stop: 'A', latitude: '12.9716', longitude: '80.2209', radius_m: '120' })).status, 200);
    assert.deepEqual((await call(drv, 'GET', '/api/buses/01/run')).json, { run: null });
    assert.equal((await call(drv, 'POST', '/api/buses/02/runs', { trip_number: 1, direction: 'morning' })).status, 403);
    const started = await call(drv, 'POST', '/api/buses/01/runs', { trip_number: 1, direction: 'morning' });
    assert.equal(started.status, 200);
    assert.equal(started.json.stops[0].latitude, 12.9716);
    const runId = started.json.run.run_id;
    assert.equal((await call(drv, 'POST', `/api/runs/${runId}/events`, { kind: 'arrived', stop_id: stopA.stop_id, source: 'auto', latitude: 12.9717, longitude: 80.2208, accuracy_m: 9 })).status, 200);
    assert.equal((await call(drv, 'POST', `/api/runs/${runId}/positions`, { points: [{ latitude: 12.9717, longitude: 80.2208, accuracy_m: 9, speed_kmh: 0 }] })).json.saved, 1);
    assert.equal((await call(drv, 'GET', '/api/buses/01/run')).json.run.run_id, runId); // the app finds its trip again
    const watching = (await call(mgr, 'GET', '/api/live')).json;
    assert.deepEqual([watching.length, watching[0].bus_no, watching[0].position.latitude, watching[0].last_stop.stop], [1, '01', 12.9717, 'A']);
    assert.equal((await call(mgr, 'GET', `/api/runs/${runId}/trail`)).json.points.length, 1);
    assert.equal((await call(mgr, 'GET', '/api/runs')).json[0].events[0].arrived_source, 'auto');
    const otherRun = (await call(mgr, 'POST', '/api/buses/02/runs', { trip_number: 1, direction: 'evening' })); // management may start any bus (bus 02 may have no stops)
    if (otherRun.status === 200) assert.equal((await call(drv, 'POST', `/api/runs/${otherRun.json.run.run_id}/events`, { kind: 'arrived', stop_id: 'x' })).status, 403);
    for (const [m, p, b] of [['GET', '/api/live'], ['GET', '/api/runs'], ['GET', `/api/runs/${runId}/trail`], ['GET', '/api/buses/01/run'], ['POST', '/api/buses/01/runs', { trip_number: 1, direction: 'morning' }], ['POST', `/api/runs/${runId}/events`, { kind: 'left', stop_id: stopA.stop_id }]]) assert.equal((await call(stf, m, p, b)).status, 403, `staff ${m} ${p}`);
    assert.equal((await call(drv, 'GET', '/api/live')).status, 403);
    assert.equal((await call(drv, 'POST', `/api/runs/${runId}/end`, {})).status, 200);

    // users: management only, and not on their own account
    const meId = users.me;
    assert.equal((await call(mgr, 'DELETE', `/api/users/${meId}`)).status, 400);
    assert.equal((await call(mgr, 'PUT', `/api/users/${meId}`, { role: 'staff' })).status, 400);
    assert.equal((await call(mgr, 'PUT', `/api/users/${driverId}`, { role: 'staff', bus_no: '' })).status, 200); // a role change ends that user's sessions
    assert.equal((await call(drv, 'GET', '/api/account')).status, 401);
    // management adds an account directly: active at once, a driver needs an existing bus
    assert.equal((await call(mgr, 'POST', '/api/users', { name: 'Kumar', role: 'driver', phone: '9000000005', password: 'long enough pw' })).status, 400);
    assert.equal((await call(mgr, 'POST', '/api/users', { name: 'Kumar', role: 'driver', bus_no: '01', phone: '9000000005', password: 'long enough pw' })).status, 200);
    assert.equal((await login('9000000005', 'long enough pw')).status, 200);
    // security: outpasses only; staff in charge: the timetable's stop locations only (both are added by management here, so they work at once)
    const addedSecurity = await call(mgr, 'POST', '/api/users', { name: 'Gate', role: 'security', phone: '9000000011', password: 'long enough pw' });
    const addedCharge = await call(mgr, 'POST', '/api/users', { name: 'In Charge', role: 'staff_in_charge', phone: '9000000012', password: 'long enough pw' });
    assert.deepEqual([addedSecurity.status, addedCharge.status], [200, 200]);
    const sec = (await login('9000000011', 'long enough pw')).cookie;
    const chg = (await login('9000000012', 'long enough pw')).cookie;
    // attendance: management, admin staff and staff in charge mark who was present on a trip; a driver and security cannot
    const trip = { bus_no: '01', date: '2026-12-01', session: 'Morning' };
    assert.equal((await call(stf, 'PUT', '/api/attendance', { ...trip, present: [st1.json.student_id] })).status, 200);
    assert.deepEqual((await call(chg, 'GET', '/api/attendance?bus_no=01&date=2026-12-01&session=Morning')).json.present, [st1.json.student_id]); // a staff in charge sees it
    assert.equal((await call(chg, 'PUT', '/api/attendance', { ...trip, present: [] })).status, 200); // and marks it
    assert.deepEqual((await call(mgr, 'GET', '/api/attendance?bus_no=01&date=2026-12-01&session=Morning')).json.present, []);
    assert.equal((await call(mgr, 'PUT', '/api/attendance', { ...trip, session: 'Evening', present: [st1.json.student_id] })).status, 200);
    assert.equal((await call(stf, 'PUT', '/api/attendance', { ...trip, present: [st2.json.student_id] })).status, 400); // Babu is on bus 02, not 01
    assert.equal((await call(chg, 'GET', '/api/students')).status, 200); // a staff in charge sees the students but cannot change them
    assert.equal((await call(chg, 'PUT', `/api/students/${st1.json.student_id}`, { bus_no: '02' })).status, 403);
    for (const [m, pth, b] of [['GET', '/api/attendance?bus_no=01&date=2026-12-01&session=Morning'], ['PUT', '/api/attendance', { ...trip, present: [] }]]) {
      assert.equal((await call(sec, m, pth, b)).status, 403, `security ${m}`);
    }
    assert.equal((await call(sec, 'GET', '/api/account')).json.role, 'security');
    assert.equal((await call(sec, 'GET', '/api/outpasses')).status, 200);
    assert.equal((await call(sec, 'POST', '/api/outpasses', { out_date: '2026-12-02', out_time: '10:00', reason: 'Service', return_date: '2026-12-02', other_vehicle: 'TN 01 AB 1234' })).status, 200);
    for (const [m, p, b] of [['GET', '/api/buses'], ['GET', '/api/users'], ['GET', '/api/fleet'], ['POST', '/api/users', { name: 'X', role: 'staff', phone: '9000000013', password: 'long enough pw' }], ['GET', '/api/buses/01/timetable'], ['POST', `/api/outpasses/${passId}/return`, {}], ['DELETE', `/api/outpasses/${passId}`]]) assert.equal((await call(sec, m, p, b)).status, 403, `security ${m} ${p}`);
    const stopOne = (await call(chg, 'GET', '/api/buses/01/timetable')).json.trips[0].stops[0];
    const placed2 = await call(chg, 'PUT', `/api/stops/${stopOne.stop_id}/location`, { latitude: '12.5', longitude: '80.5', radius_m: '90', stop: 'Hacked', pickup_time: '01:00', students: 999 });
    assert.equal(placed2.status, 200);
    const after = (await call(chg, 'GET', '/api/buses/01/timetable')).json.trips[0].stops[0];
    assert.deepEqual([after.latitude, after.longitude, after.radius_m, after.stop, after.pickup_time, after.students], [12.5, 80.5, 90, stopOne.stop, stopOne.pickup_time, stopOne.students]); // only the location changed
    for (const [m, p, b] of [['PUT', `/api/stops/${stopOne.stop_id}`, { stop: 'X' }], ['POST', '/api/buses/01/stops', { stop: 'X' }], ['DELETE', `/api/stops/${stopOne.stop_id}`], ['GET', '/api/outpasses'], ['GET', '/api/users']]) assert.equal((await call(chg, m, p, b)).status, 403, `in charge ${m} ${p}`);
    // staff see the users (without the organisation code) and add staff and drivers; a manager cannot be added by them, and a driver waits for approval
    const seen = (await call(stf, 'GET', '/api/users')).json;
    assert.equal(seen.join_code, undefined);
    assert.ok(seen.users.length >= 3);
    assert.equal((await call(stf, 'POST', '/api/users', { name: 'Boss', role: 'management', phone: '9000000007', password: 'long enough pw' })).status, 403);
    const addedStaff = await call(stf, 'POST', '/api/users', { name: 'New Staff', role: 'staff', phone: '9000000006', password: 'long enough pw' });
    assert.deepEqual([addedStaff.status, addedStaff.json.approved], [200, true]);
    assert.equal((await login('9000000006', 'long enough pw')).status, 200);
    const addedDriver = await call(stf, 'POST', '/api/users', { name: 'New Driver', role: 'driver', bus_no: '01', phone: '9000000008', password: 'long enough pw' });
    assert.deepEqual([addedDriver.status, addedDriver.json.approved], [200, false]);
    assert.equal((await login('9000000008', 'long enough pw')).status, 403); // waits for management
    assert.equal((await call(stf, 'PUT', `/api/users/${addedDriver.json.user_id}`, { approved: true })).status, 403);
    assert.equal((await call(stf, 'DELETE', `/api/users/${addedDriver.json.user_id}`)).status, 403);
    assert.equal((await call(stf, 'POST', '/api/join-code/regenerate')).status, 403);
    const regenerated = (await call(mgr, 'POST', '/api/join-code/regenerate')).json.join_code;
    assert.notEqual(regenerated, code);
    assert.equal((await call('', 'POST', '/api/join', { code, name: 'Late One', phone: '9000000001', password: 'long enough pw', role: 'staff' })).status, 403); // the old code no longer works
    assert.equal((await call('', 'POST', '/api/join', { code: regenerated, name: 'Late One', phone: '9000000001', password: 'long enough pw', role: 'staff' })).status, 201);
    assert.equal((await call(mgr, 'POST', `/api/users/${driverId}/reset-password`, { password: 'a brand new password' })).status, 200);
    assert.equal((await login('ravi@school.test', 'a brand new password')).status, 200);
    assert.equal((await call(mgr, 'DELETE', `/api/users/${driverId}`)).status, 200);
    assert.equal((await login('ravi@school.test', 'a brand new password')).status, 401);
  } finally { await w.done(); }
});

test('a forgotten password: a request anyone can make, approved or rejected on the approvals page', opts, async () => {
  const w = await world();
  try {
    const { call, login, code, accounts, school } = w;
    const mate = await accounts.createUser({ schoolId: school, email: 'mate@school.test', password: 'long enough pw', name: 'Mate', role: 'management' });
    const staff = await call('', 'POST', '/api/join', { code, name: 'Asha K', phone: '9876543210', password: 'old password 1', role: 'staff' });
    const driver = await call('', 'POST', '/api/join', { code, name: 'Ravi', email: 'ravi@school.test', password: 'long enough pw', role: 'driver' });
    assert.equal(staff.status, 201);
    assert.equal(driver.status, 201);
    const boss = (await login('boss@school.test')).cookie;

    // the request is public, and the answer is the same for a real and an unknown account
    const real = await call('', 'POST', '/api/forgot-password', { identifier: '+91 98765 43210', password: 'my new password' });
    const unknown = await call('', 'POST', '/api/forgot-password', { identifier: '9000000000', password: 'my new password' });
    assert.deepEqual([real.status, unknown.status, real.json.message === unknown.json.message], [200, 200, true]);
    assert.equal((await call('', 'POST', '/api/forgot-password', { identifier: '', password: 'my new password' })).status, 400);
    assert.equal((await call('', 'POST', '/api/forgot-password', { identifier: '9876543210', password: 'short' })).status, 400);

    // until approved: the old password works; the new one says it is waiting
    assert.equal((await login('9876543210', 'old password 1')).status, 200);
    const waiting = await login('9876543210', 'my new password');
    assert.deepEqual([waiting.status, /waiting for approval/.test(waiting.json.error)], [403, true]);
    assert.equal((await login('9876543210', 'a wrong password')).status, 401);

    // the approvals page lists the waiting driver account and the reset request; nobody else can see it
    const approvals = (await call(boss, 'GET', '/api/approvals')).json;
    assert.deepEqual([approvals.pending, approvals.accounts.map((a) => a.name), approvals.resets.map((r) => [r.name, r.status])], [2, ['Ravi'], [['Asha K', 'pending']]]);
    assert.equal((await call(boss, 'GET', '/api/account')).json.pending_approvals, 2); // the badge
    const staffCookie = (await login('9876543210', 'old password 1')).cookie;
    for (const [m, p] of [['GET', '/api/approvals'], ['POST', '/api/approvals/resets/1/approve'], ['POST', '/api/approvals/accounts/1/approve']]) assert.equal((await call(staffCookie, m, p, {})).status, 403, p);
    assert.equal((await call(staffCookie, 'GET', '/api/account')).json.pending_approvals, 0);

    // approve the reset: the new password works and the old session ends
    const resetId = approvals.resets[0].request_id;
    assert.equal((await call(boss, 'POST', `/api/approvals/resets/${resetId}/approve`, {})).status, 200);
    assert.equal((await call(staffCookie, 'GET', '/api/account')).status, 401);
    assert.equal((await login('9876543210', 'my new password')).status, 200);
    assert.equal((await login('9876543210', 'old password 1')).status, 401);
    assert.equal((await call(boss, 'POST', `/api/approvals/resets/${resetId}/approve`, {})).status, 400); // already decided

    // reject a later request
    await call('', 'POST', '/api/forgot-password', { identifier: '9876543210', password: 'sneaky new one' });
    const second = (await call(boss, 'GET', '/api/approvals')).json.resets.find((r) => r.status === 'pending');
    assert.equal((await call(boss, 'POST', `/api/approvals/resets/${second.request_id}/reject`, {})).status, 200);
    const rejected = await login('9876543210', 'sneaky new one');
    assert.deepEqual([rejected.status, /did not approve/.test(rejected.json.error)], [403, true]);
    assert.equal((await login('9876543210', 'my new password')).status, 200);

    // the driver account: a bus is needed to approve; reject tells them so at login
    const driverId = approvals.accounts[0].user_id;
    assert.equal((await call(boss, 'POST', `/api/approvals/accounts/${driverId}/approve`, {})).status, 400);
    assert.equal((await call(boss, 'POST', `/api/approvals/accounts/${driverId}/approve`, { bus_no: '99' })).status, 400);
    assert.equal((await call(boss, 'POST', `/api/approvals/accounts/${driverId}/reject`, {})).status, 200);
    const noEntry = await login('ravi@school.test');
    assert.deepEqual([noEntry.status, /did not approve this account/.test(noEntry.json.error)], [403, true]);
    assert.equal((await call(boss, 'POST', `/api/approvals/accounts/${driverId}/approve`, { bus_no: '01' })).status, 200);
    assert.equal((await login('ravi@school.test')).status, 200);
    assert.equal((await call(boss, 'GET', '/api/approvals')).json.pending, 0);

    // a manager cannot decide their own request; another manager can
    await call('', 'POST', '/api/forgot-password', { identifier: 'mate@school.test', password: 'mate new password' });
    const mine = (await call(boss, 'GET', '/api/approvals')).json.resets.find((r) => r.name === 'Mate' && r.status === 'pending');
    const mateCookie = (await login('mate@school.test')).cookie;
    assert.equal((await call(mateCookie, 'POST', `/api/approvals/resets/${mine.request_id}/approve`, {})).status, 400);
    assert.equal((await call(boss, 'POST', `/api/approvals/resets/${mine.request_id}/approve`, {})).status, 200);
    assert.equal((await login('mate@school.test', 'mate new password')).status, 200);
    assert.ok(mate);
  } finally { await w.done(); }
});
