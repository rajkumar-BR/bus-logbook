// Who may call what: management, staff and drivers.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mayCall, normaliseRole, isManagement, needsApproval, ROLES } from '../src/permissions.js';

const manager = { role: 'management' };
const staff = { role: 'staff' };
const driver = { role: 'driver', bus_no: '01' };
const unlinkedDriver = { role: 'driver', bus_no: '' };

test('roles: a login without a role is management, an unknown one gets the least access', () => {
  assert.deepEqual(ROLES, ['management', 'staff', 'security', 'staff_in_charge', 'driver']);
  assert.equal(normaliseRole(undefined), 'management');
  assert.equal(normaliseRole(''), 'management');
  assert.equal(normaliseRole('staff'), 'staff');
  assert.equal(normaliseRole('driver'), 'driver');
  assert.equal(normaliseRole('security'), 'security');
  assert.equal(normaliseRole('staff_in_charge'), 'staff_in_charge');
  assert.equal(normaliseRole('owner'), 'driver');
  assert.equal(isManagement(null), true);
  assert.equal(isManagement('staff'), false);
});

test('staff are active at once; every other role needs approval', () => {
  assert.deepEqual(ROLES.map((r) => [r, needsApproval(r)]), [['management', true], ['staff', false], ['security', true], ['staff_in_charge', true], ['driver', true]]);
});

test('management may do everything', () => {
  for (const [m, p] of [['GET', '/api/fleet'], ['GET', '/api/reports/daily'], ['PUT', '/api/buses/01'], ['POST', '/api/entries/E1/void'], ['POST', '/api/import'], ['GET', '/api/changelog'], ['GET', '/api/users'], ['DELETE', '/api/users/3'], ['PUT', '/api/users/3'], ['POST', '/api/users/3/reset-password'], ['GET', '/api/approvals'], ['POST', '/api/approvals/resets/3/approve'], ['GET', '/']]) {
    assert.equal(mayCall(manager, m, p), true, `${m} ${p}`);
  }
});

test('staff add data and look at buses and timetables', () => {
  for (const [m, p] of [
    ['GET', '/api/lists'], ['GET', '/api/account'], ['GET', '/api/buses'], ['GET', '/api/buses/01'], ['GET', '/api/buses/02/timetable'], ['GET', '/api/buses/02/fuel'], ['GET', '/api/buses/02/fees'], ['GET', '/api/buses/02/gps-day'],
    ['GET', '/api/trip-plans'], ['GET', '/api/tyres'], ['GET', '/api/outpasses'], ['GET', '/'], ['GET', '/files/schools/s/bill.pdf'],
    ['POST', '/api/entries'], ['POST', '/api/check-repeat'], ['POST', '/api/bills/read'], ['POST', '/api/reports/daily'], ['POST', '/api/reports/expense'],
    ['POST', '/api/tyres'], ['POST', '/api/tyres/move'], ['POST', '/api/tyres/retread-return'], ['POST', '/api/buses/02/fuel'], ['POST', '/api/buses/02/fees'],
    ['POST', '/api/outpasses'], ['POST', '/api/outpasses/O-1/return'], ['POST', '/api/buses'],
    ['GET', '/api/users'], ['POST', '/api/users'], // staff see and add users
    ['POST', '/api/buses/02/stops'], ['PUT', '/api/stops/S1'], ['PUT', '/api/buses/02/trips/1/km'], // staff edit the timetable
  ]) assert.equal(mayCall(staff, m, p), true, `${m} ${p}`);
});

test('staff cannot see the fleet, reports, charts, change log or users, and cannot edit or delete', () => {
  for (const [m, p] of [
    ['GET', '/api/fleet'], ['GET', '/api/reports/daily'], ['GET', '/api/reports/monthly-expenses'], ['GET', '/api/reports/fuel'], ['GET', '/api/reports/expense-detail'],
    ['GET', '/api/live'], ['GET', '/api/runs'], ['GET', '/api/buses/01/run'], ['POST', '/api/buses/01/runs'], ['POST', '/api/runs/R-1/events'], // the phone app is for drivers; management watches
    ['GET', '/api/repeats'], ['GET', '/api/changelog'], ['GET', '/api/entries/E1'],
    ['PUT', '/api/buses/01'], ['PUT', '/api/trips/T1'], ['PUT', '/api/routes/R1/times'], ['PUT', '/api/tyres/T1/costs'], ['PUT', '/api/fuel/F1'], ['PUT', '/api/fees/E1'], ['PUT', '/api/outpasses/O1'],
    ['POST', '/api/entries/E1/void'], ['POST', '/api/entries/E1/correct'], ['POST', '/api/buses/01/documents'], ['POST', '/api/buses/01/documents/remove'],
    ['POST', '/api/diesel-prices'], ['POST', '/api/users/3/approve'], ['POST', '/api/join-code/regenerate'], ['GET', '/api/approvals'], ['POST', '/api/approvals/accounts/3/approve'], ['POST', '/api/approvals/accounts/3/reject'], ['POST', '/api/approvals/resets/3/approve'], ['POST', '/api/approvals/resets/3/reject'],
    ['DELETE', '/api/stops/S1'], ['DELETE', '/api/fuel/F1'], ['DELETE', '/api/fees/E1'], ['DELETE', '/api/outpasses/O1'], ['DELETE', '/api/users/3'], ['DELETE', '/api/buses/01/trips/1'],
  ]) assert.equal(mayCall(staff, m, p), false, `${m} ${p}`);
});

test('a driver reaches only their own bus: its timetable and fuel, adding fuel and recording bus days', () => {
  for (const [m, p] of [
    ['GET', '/api/lists'], ['GET', '/api/account'], ['GET', '/api/buses'], ['GET', '/api/trip-plans'], ['GET', '/api/buses/01'], ['GET', '/api/buses/01/timetable'], ['GET', '/api/buses/01/fuel'], ['GET', '/api/buses/01/gps-day'], // the GPS times for Record a bus day
    ['POST', '/api/buses/01/fuel'], ['POST', '/api/reports/daily'], ['GET', '/'], ['GET', '/app.js'],
    ['GET', '/api/buses/01/run'], ['POST', '/api/buses/01/runs'], ['POST', '/api/runs/R-1/end'], ['POST', '/api/runs/R-1/events'], ['POST', '/api/runs/R-1/positions'], // the phone app's trips
  ]) assert.equal(mayCall(driver, m, p), true, `${m} ${p}`);
  for (const [m, p] of [
    ['GET', '/api/buses/02'], ['GET', '/api/buses/02/timetable'], ['GET', '/api/buses/02/fuel'], ['GET', '/api/buses/02/gps-day'], ['POST', '/api/buses/02/fuel'], ['GET', '/api/buses/02/run'], ['POST', '/api/buses/02/runs'], // another bus
    ['GET', '/api/live'], ['GET', '/api/runs'], ['GET', '/api/runs/R-1/trail'], // management watches the buses
    ['GET', '/api/buses/01/fees'], ['POST', '/api/buses/01/fees'], // fees are not for drivers
    ['GET', '/api/fleet'], ['GET', '/api/tyres'], ['GET', '/api/outpasses'], ['GET', '/api/reports/daily'], ['GET', '/api/changelog'], ['GET', '/api/users'], ['GET', '/api/approvals'], ['POST', '/api/approvals/resets/3/approve'],
    ['POST', '/api/entries'], ['POST', '/api/reports/expense'], ['POST', '/api/tyres'], ['POST', '/api/outpasses'], ['POST', '/api/buses/01/stops'],
    ['PUT', '/api/buses/01'], ['PUT', '/api/fuel/F1'], ['DELETE', '/api/fuel/F1'], ['GET', '/files/schools/s/bill.pdf'],
  ]) assert.equal(mayCall(driver, m, p), false, `${m} ${p}`);
});

test('a driver with no bus linked reaches no bus at all', () => {
  assert.equal(mayCall(unlinkedDriver, 'GET', '/api/buses/01'), false);
  assert.equal(mayCall(unlinkedDriver, 'POST', '/api/buses/01/fuel'), false);
  assert.equal(mayCall(unlinkedDriver, 'GET', '/api/lists'), true); // the page can still load and explain
  assert.equal(mayCall({ role: 'driver' }, 'GET', '/api/buses/01/timetable'), false);
});

test('bus numbers in a path are compared exactly, even when written with escapes', () => {
  assert.equal(mayCall({ role: 'driver', bus_no: '11A' }, 'GET', '/api/buses/11A/fuel'), true);
  assert.equal(mayCall({ role: 'driver', bus_no: '11A' }, 'GET', '/api/buses/11/fuel'), false);
  assert.equal(mayCall({ role: 'driver', bus_no: '1' }, 'GET', '/api/buses/01'), false);
  assert.equal(mayCall({ role: 'driver', bus_no: 'A B' }, 'GET', '/api/buses/A%20B'), true);
  assert.equal(mayCall(driver, 'GET', '/api/buses/01/../02'), false);
  assert.equal(mayCall(driver, 'GET', '/api/buses/01/fuel/extra'), false);
});

const security = { role: 'security' };
const incharge = { role: 'staff_in_charge' };

test('security sees the outpasses and adds one, nothing else', () => {
  for (const [m, p] of [['GET', '/api/account'], ['GET', '/api/lists'], ['GET', '/api/outpasses'], ['POST', '/api/outpasses'], ['GET', '/'], ['GET', '/app.js']]) assert.equal(mayCall(security, m, p), true, `${m} ${p}`);
  for (const [m, p] of [
    ['POST', '/api/outpasses/O-1/return'], ['PUT', '/api/outpasses/O-1'], ['DELETE', '/api/outpasses/O-1'], // not marked returned, edited or deleted
    ['GET', '/api/buses'], ['GET', '/api/buses/01'], ['GET', '/api/buses/01/timetable'], ['GET', '/api/users'], ['POST', '/api/users'], ['GET', '/api/fleet'], ['GET', '/api/tyres'], ['GET', '/api/live'],
    ['POST', '/api/entries'], ['POST', '/api/buses'], ['POST', '/api/buses/01/fuel'], ['POST', '/api/reports/daily'], ['PUT', '/api/stops/S1/location'], ['GET', '/files/schools/s/bill.pdf'],
  ]) assert.equal(mayCall(security, m, p), false, `${m} ${p}`);
});

test('a staff in charge sees the timetables and changes only the location of a stop', () => {
  for (const [m, p] of [['GET', '/api/account'], ['GET', '/api/lists'], ['GET', '/api/buses/01/timetable'], ['GET', '/api/buses/02/timetable'], ['PUT', '/api/stops/S1/location'], ['GET', '/']]) assert.equal(mayCall(incharge, m, p), true, `${m} ${p}`);
  for (const [m, p] of [
    ['PUT', '/api/stops/S1'], ['POST', '/api/buses/01/stops'], ['DELETE', '/api/stops/S1'], ['PUT', '/api/buses/01/trips/1/km'], ['DELETE', '/api/buses/01/trips/1'], // stops, times and km are not theirs
    ['GET', '/api/outpasses'], ['POST', '/api/outpasses'], ['GET', '/api/buses'], ['GET', '/api/buses/01'], ['GET', '/api/buses/01/fuel'], ['GET', '/api/users'], ['POST', '/api/users'], ['GET', '/api/fleet'],
    ['POST', '/api/entries'], ['POST', '/api/buses/01/fuel'], ['GET', '/files/schools/s/bill.pdf'],
  ]) assert.equal(mayCall(incharge, m, p), false, `${m} ${p}`);
});

test('adding a category is for management and staff, not drivers, security or staff in charge', () => {
  assert.equal(mayCall({ role: 'staff' }, 'POST', '/api/buses/01/categories'), true);
  assert.equal(mayCall({ role: 'management' }, 'POST', '/api/buses/01/categories'), true);
  for (const r of ['driver', 'security', 'staff_in_charge']) assert.equal(mayCall({ role: r, bus_no: '01' }, 'POST', '/api/buses/01/categories'), false, r);
});

test('students and attendance: management and admin staff see, add and edit; a staff in charge sees and marks; a driver only sees students (the server limits them to their bus); security nothing; only management removes', () => {
  for (const [r, m, p, ok] of [
    ['management', 'GET', '/api/students', true], ['management', 'DELETE', '/api/students/ST-1', true],
    ['staff', 'GET', '/api/students', true], ['staff', 'POST', '/api/students', true], ['staff', 'POST', '/api/students/assign', true], ['driver', 'POST', '/api/students/assign', false], ['staff', 'PUT', '/api/students/ST-1', true], ['staff', 'DELETE', '/api/students/ST-1', false],
    ['driver', 'GET', '/api/students', true], ['driver', 'POST', '/api/students', false], ['driver', 'PUT', '/api/students/ST-1', false], ['driver', 'DELETE', '/api/students/ST-1', false],
    ['security', 'GET', '/api/students', false], ['staff_in_charge', 'GET', '/api/students', true], ['security', 'PUT', '/api/students/ST-1', false], ['staff_in_charge', 'POST', '/api/students', true], ['staff_in_charge', 'PUT', '/api/students/ST-1', true], ['staff_in_charge', 'POST', '/api/students/assign', true], ['staff_in_charge', 'DELETE', '/api/students/ST-1', false],
    // marking who is present: management, admin staff and staff in charge; not a driver or security
    ['management', 'GET', '/api/attendance', true], ['management', 'PUT', '/api/attendance', true], ['staff', 'GET', '/api/attendance', true], ['staff', 'PUT', '/api/attendance', true], ['staff_in_charge', 'GET', '/api/attendance', true], ['staff_in_charge', 'PUT', '/api/attendance', true],
    ['driver', 'GET', '/api/attendance', false], ['driver', 'PUT', '/api/attendance', false], ['security', 'GET', '/api/attendance', false], ['security', 'PUT', '/api/attendance', false], ['staff_in_charge', 'POST', '/api/attendance', false], ['staff', 'DELETE', '/api/attendance', false],
  ]) assert.equal(mayCall({ role: r, bus_no: '01' }, m, p), ok, `${r} ${m} ${p}`);
});

test('bus changes and the late evening trip: management and admin staff; settings: management only', () => {
  const cases = [
    ['management', 'GET', '/api/settings', true], ['management', 'PUT', '/api/settings', true],
    ['staff', 'GET', '/api/settings', false], ['staff', 'PUT', '/api/settings', false], ['staff_in_charge', 'GET', '/api/settings', false], ['driver', 'GET', '/api/settings', false], ['security', 'PUT', '/api/settings', false],
    ['staff', 'GET', '/api/bus-changes', true], ['staff', 'POST', '/api/bus-changes', true], ['staff', 'PUT', '/api/bus-changes/BC-1', true], ['staff', 'POST', '/api/bus-changes/BC-1/fee-noted', true],
    ['staff', 'DELETE', '/api/bus-changes/BC-1', false], ['management', 'DELETE', '/api/bus-changes/BC-1', true],
    ['staff_in_charge', 'GET', '/api/bus-changes', false], ['staff_in_charge', 'POST', '/api/bus-changes', false], ['driver', 'GET', '/api/bus-changes', false], ['security', 'POST', '/api/bus-changes', false],
    ['management', 'POST', '/api/import/fuel', true], ['staff', 'POST', '/api/import/fuel', true], ['staff', 'POST', '/api/import/fees', true], ['staff', 'GET', '/api/import/fees/template', true], ['staff', 'GET', '/api/import/fuel/km-template', true], ['staff', 'GET', '/api/village-fees', true], ['staff', 'GET', '/api/village-fees.xlsx', true], ['security', 'GET', '/api/village-fees.xlsx', false], ['staff', 'GET', '/api/reports/students', true], ['staff', 'GET', '/api/reports/students.xlsx', true], ['staff', 'GET', '/api/reports/admissions', false], ['staff', 'GET', '/api/reports/movement', false], ['security', 'GET', '/api/reports/students', false], ['staff', 'GET', '/api/staff', true], ['staff', 'POST', '/api/staff', true], ['staff', 'POST', '/api/staff/attendance', true], ['staff', 'POST', '/api/staff/extra-pay', true], ['staff', 'POST', '/api/staff/paid', true], ['staff', 'POST', '/api/staff/paid/all', true], ['driver', 'POST', '/api/staff/paid', false], ['staff', 'GET', '/api/staff/beta.xlsx', true], ['security', 'GET', '/api/staff', false], ['driver', 'POST', '/api/staff/attendance', false], ['staff', 'POST', '/api/village-fees', true], ['staff', 'GET', '/api/village-fees/check.xlsx', true], ['security', 'GET', '/api/village-fees', false], ['driver', 'POST', '/api/village-fees', false], ['staff', 'POST', '/api/import/students', true], ['staff', 'GET', '/api/import/students/template', true], ['security', 'POST', '/api/import/students', false], ['management', 'POST', '/api/academic-year', true], ['staff', 'POST', '/api/academic-year', false], ['staff', 'GET', '/api/academic-year', false], ['staff', 'GET', '/api/import/fuel/statement-template', true], ['security', 'GET', '/api/import/fuel/km-template', false], ['security', 'GET', '/api/import/fees/template', false], ['security', 'POST', '/api/import/fees', false], ['staff', 'POST', '/api/import', true], ['staff', 'GET', '/api/import/template', true], ['security', 'POST', '/api/import', false], ['security', 'GET', '/api/import/template', false], ['staff_in_charge', 'POST', '/api/import/fuel', false], ['driver', 'POST', '/api/import/fuel', false],
    ['staff', 'POST', '/api/buses/04/late-trip', true], ['management', 'POST', '/api/buses/04/late-trip', true], ['staff_in_charge', 'POST', '/api/buses/04/late-trip', false], ['driver', 'POST', '/api/buses/04/late-trip', false],
  ];
  for (const [role, method, path, ok] of cases) assert.equal(mayCall({ role, bus_no: '04' }, method, path), ok, `${role} ${method} ${path}`);
});
