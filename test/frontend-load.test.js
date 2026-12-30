// The browser scripts: they must at least start. A mistake near the top of public/app.js (a variable used before it is declared, a missing
// name) stops the whole page on "Loading…", and the server tests cannot see that. This runs each script against a stand-in for the browser.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (name) => fs.readFileSync(path.join(pub, name), 'utf8');

// An object that answers any property, call or assignment, so page code can touch the page without a real browser.
// pages that fail are caught by the router and shown as "Something went wrong": note the message so a test can see it
const shown = [];
const anything = () => new Proxy(function () {}, {
  get: (t, k) => (k === 'style' ? {} : k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'dataset' ? {} : k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : anything()),
  apply: () => anything(),
  set: (t, k, v) => { if (k === 'innerHTML' && /Something went wrong/.test(String(v))) shown.push(String(v).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()); return true; },
});

async function startPage(file, hash) {
  const source = read(file).replace(/^import .*$/gm, '').replace(/\bexport\b/g, '');
  const calls = [];
  const errors = [];
  shown.length = 0;
  const onRejection = (err) => errors.push(err);
  process.on('unhandledRejection', onRejection);
  const location = { hash, href: '', origin: 'http://localhost', pathname: '/' };
  const context = {
    document: { querySelector: () => anything(), querySelectorAll: () => [], getElementById: () => anything(), createElement: () => anything(), body: anything(), addEventListener() {}, documentElement: anything() },
    window: { addEventListener() {}, location, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    location, history: { replaceState() {} }, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} },
    navigator: { geolocation: {}, serviceWorker: undefined }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: async (url) => {
      calls.push(String(url));
      const path = String(url).split('?')[0];
      const base = { role: 'management', name: 'Test', buses: [], users: [], roles: [], students: [], villages: [], totals: {}, trips: [], today: '2026-01-01' };
      // answers shaped like the real ones for the pages that read more than the empty lists
      const shaped = {
        '/api/settings': { late_evening_classes: ['X', 'XII'], bus_change_days: 15, repeat_window_days: 180, ai_enabled: true, reminders: { on: true, first_days: 30, daily_before: 7, daily_after: 10, weekly: true, service_first_days: 30, service_second_days: 14, service_daily_before: 7 }, kg_fee_years: [{ year: '2026-27', percent: 0 }, { year: '2027-28', percent: 50 }], all_classes: [{ class: 'X', students: 3, with_evening_bus: 1 }, { class: 'XI', students: 2, with_evening_bus: 0 }] },
        '/api/students': { ...base, late_classes: ['X', 'XII'], students: [{ student_id: 'S1', name: 'Anu', admission_no: 'A1', class_sec: 'X - A', village: 'V', bus_no: '04', stop: 'V', evening_bus_no: '04', evening_stop: 'SP.V' }], buses: [{ bus_no: '04', make_model: '', stops: ['V'], late_stops: ['SP.V'], late_time: '18:30', has_late_trip: true, count: 1 }] },
        '/api/attendance': { bus_no: '04', date: '2026-01-01', session: 'Late evening', present: [], roster: [{ student_id: 'S1', stop: 'SP.V', tag: 'late' }] },
        '/api/buses/04/timetable': { bus_no: '04', label: 'Bus 04', driver_name: '', cleaner_name: '', incharge_name: '', stop_count: 2, trips: [
          { trip_number: 1, trip_kind: '', late_time: '', morning_km: 10, evening_km: 10, students: 3, stops: [{ stop_id: 'S1', bus_no: '04', trip_number: 1, stop_order: 1, stop: 'V', village: '', pickup_time: '07:00', drop_time: '17:00', students: 3 }] },
          { trip_number: 2, trip_kind: 'Late evening', late_time: '18:30', morning_km: '', evening_km: 12, students: 2, stops: [{ stop_id: 'S2', bus_no: '04', trip_number: 2, stop_order: 1, stop: 'SP.V', village: '', pickup_time: '', drop_time: '18:45', students: 2 }] }] },
        '/api/fleet': { today: '2026-01-01', mileage_bands: { good: 5, average: 4 }, summary: { onRoute: 1, inWorkshop: 0, dueSoon: 0, repairs12: 0, spendYear: 0, year: '2026' }, buses: [
          { bus_no: '04', route: 'R', make_model: '', year: '', status: 'On route', tyre_changes: 0, fuel_expense: 100, mileage: 5.5, mileage_band: 'good', mileage_date: '2026-01-01', min_mileage: 6, mileage_estimated: false, bus_expense: 0, driver_expense: 0, cost_per_student: '', spent_year: 0, students: 0, repairs12: 0, watch: [] },
          { bus_no: '05', route: 'R', make_model: '', year: '', status: 'On route', tyre_changes: 0, fuel_expense: 0, mileage: '', mileage_band: '', mileage_date: '', min_mileage: '', mileage_estimated: false, bus_expense: 0, driver_expense: 0, cost_per_student: '', spent_year: 0, students: 0, repairs12: 0, watch: [] }] },
        '/api/reports/daily': { from: '2026-01-01', to: '2026-01-31', buses: [], summary: { by_category: {}, reported_bus_days: 0, total_bus_days: 0, late_buses: 0, extra_km: 0 } },
        '/api/reports/movement': { years: ['now', '2026-27'], saved_years: ['2026-27'], current_year: '2027-28', year: 'now', compare: '2026-27', group: 'village-class', village: '', class: '', village_options: [{ key: 'kurur', village: 'Kurur' }], class_options: ['I', 'II'], rows: [{ village: 'Kurur', class: 'I', last: 2, last_bus: 2, now_bus: 1, left: 1, continued: 1, added: 2, now: 2, names: { left: ['Babu (A2)'], continued: ['Anu (A1)'], added: ['Esha (A5)', 'Farid (A6)'] } }], total: { last: 2, last_bus: 2, left: 1, continued: 1, added: 2, now: 2, now_bus: 1 }, students: [] },
        '/api/reports/students': { villages: [{ key: 'kurur', village: 'Kurur', total: 2, bus: 2, outbus: 0, hostel: 0, kg: 0, pending: 0, late_evening: 0, fee_paid: 1, fee_unpaid: 1 }], students: [{ village_key: 'kurur', name: 'Anu', admission_no: 'A1', class_sec: 'V - A', bus_no: '04', village: 'Kurur', stop: 'Gate', fee: 'Paid', comment: 'Paid: Term 1 ₹2,000' }, { village_key: 'kurur', name: 'Babu', admission_no: 'A2', class_sec: 'VI - A', bus_no: '04', village: 'Kurur', stop: '', fee: 'Pending', comment: 'Term 2 pending' }], fee_terms_due: 2, totals: { villages: 1, total: 2, bus: 2, outbus: 0, hostel: 0, kg: 0, pending: 0, late_evening: 0, fee_paid: 1, fee_unpaid: 1 } },
        '/api/reports/students/detail': { fee_terms_due: 2, columns: [{ key: 'admission_no', label: 'Admission no', type: 'text', kind: 'text' }, { key: 'name', label: 'Student', type: 'text', kind: 'text' }, { key: 'status', label: 'Status', type: 'select', kind: 'text' }, { key: 'bus_no', label: 'Bus', type: 'select', kind: 'bus' }, { key: 'fee_paid', label: 'Fee paid', type: 'number', kind: 'money' }, { key: 'fee_pending', label: 'Fee pending', type: 'number', kind: 'money' }, { key: 'fee_status', label: 'Fee status', type: 'select', kind: 'text' }, { key: 'left_date', label: 'Left on', type: 'text', kind: 'date' }],
          students: [{ admission_no: 'A1', name: 'Anu', class: 'X', status: 'Studying', transport: 'School bus', bus_no: '04', evening_bus_no: '04', village: 'Kurur', boarding_stop: 'Kurur', fee_paid: 3000, fee_pending: 0, fee_status: 'Paid', left_date: '' }, { admission_no: 'A2', name: 'Babu', class: 'V', status: 'Left', transport: 'School bus', bus_no: '04', evening_bus_no: '', village: 'Kurur', boarding_stop: '', fee_paid: 1000, fee_pending: null, fee_status: 'Left', left_date: '2026-08-15' }] },
        '/api/staff/salary': { year: 2026, years: [2026], months: [{ key: '2026-04', label: 'April 2026' }, { key: '2026-05', label: 'May 2026' }], rows: [{ staff_id: 'SF1', name: 'Ravi', role: 'Driver', buses: ['04'], months: { '2026-04': 9000 }, total: 9000 }], month_totals: { '2026-04': 9000, '2026-05': 0 }, total: 9000 },
        '/api/students/left': [{ student_id: 'S9', name: 'Babu', admission_no: 'A2', class_sec: 'V - A', village: 'Kurur', bus_no: '04', left_date: '2026-08-15', left_year: '2026-27', reason: 'Transfer' }],
        '/api/saved-filters': [{ filter_id: 'FL1', name: 'Class V pending', filters: [{ key: 'class', value: 'V' }, { key: 'fee', value: 'Pending' }] }],
        '/api/village-fees': { year: '2026-27', years: ['2026-27', '2025-26'], current_year: '2026-27', villages: [{ key: 'kurur', village: 'Kurur', students: 2, special_students: 1, term_fee: 3000, special_fee: '', entered_by: 'office', entered_at: '2026-12-01 10:00' }], fee_terms_due: 2 },
        '/api/village-fees/check': { villages: [{ key: 'kurur', village: 'Kurur', total: 2, bus: 2, outbus: 0, hostel: 0, kg: 0, pending: 0, late_evening: 0, fee_paid: 1, fee_unpaid: 1, amount_pending: 3000, fee_not_set: 0 }], students: [{ village_key: 'kurur', name: 'Anu', admission_no: 'A1', class_sec: 'V - A', bus_no: '04', village: 'Kurur', stop: 'Gate', fee: 'Pending', comment: '', fee_rate: 3000, fee_terms: [3000, 3400, 3400], rate_source: 'Village fee', fee_due: 6000, fee_paid: 3000, fee_pending: 3000 }], fee_terms_due: 2 },
        '/api/staff': { staff: [{ staff_id: 'SF1', name: 'Ravi', role: 'Driver', phone: '', licence_no: 'DL1', licence_valid_until: '2027-01-01', salary: 15000, beta: 300, joined_date: '2026-06-01', left_date: '', user_id: '', notes: '', status: 'Working', buses_now: [{ bus_no: '04', kind: 'Regular' }], allocations: [{ allocation_id: 'SA1', bus_no: '04', from_date: '2026-06-01', to_date: '', kind: 'Regular' }], entered_by: 'office', entered_at: '2026-12-01' }], buses: ['04', '05'], today: '2026-12-16' },
        '/api/staff/attendance': { week_start: '2026-12-14', week_end: '2026-12-20', days: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'], today: '2026-12-16', rows: [{ staff_id: 'SF1', name: 'Ravi', role: 'Driver', buses: ['04'], cells: { '2026-12-14': { status: 'Present', source: 'Manual' }, '2026-12-16': { status: 'Present', source: 'App start' } }, days_present: 2, joined_date: '2026-06-01', left_date: '', beta: 300 }] },
        '/api/staff/beta': { week_start: '2026-12-14', week_end: '2026-12-20', days: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'], rows: [{ staff_id: 'SF1', name: 'Ravi', role: 'Driver', buses: ['04'], days_present: 2, beta: 300, amount: 600, extra: 200, extra_comment: 'Holiday trip', total: 800, paid: '', paid_date: '', paid_source: '', balance: 800, marks: ['Present', '', 'Present', '', '', '', ''] }, { staff_id: 'SF2', name: 'Kala', role: 'Cleaner', buses: ['04'], days_present: 1, beta: 100, amount: 100, extra: '', extra_comment: '', total: 100, paid: 100, paid_date: '2026-12-15', paid_source: 'app', balance: 0, marks: ['Present', '', '', '', '', '', ''] }], total: { days_present: 3, amount: 700, extra: 200, total: 900, paid: 100, balance: 800, no_beta: 0 }, today: '2026-12-16' },
        '/api/reports/admissions': { years: ['now', '2026-27'], saved_years: ['2026-27'], current_year: '2027-28', year: 'now', compare: '2026-27', classes: ['I', 'II'], villages: [{ key: 'kurur', village: 'Kurur', classes: { I: { a: 3, b: 2 }, II: { a: 1, b: 1 } }, total: { a: 4, b: 3 } }], totals: { classes: { I: { a: 3, b: 2 }, II: { a: 1, b: 1 } }, total: { a: 4, b: 3 } } },
        '/api/tyres': { today: '2026-01-01', positions: ['Front left', 'Front right', 'Stepney'], places: [], buses: ['04'], tyres: [{ tyre_no: 'T1', make: 'MRF', condition: 'Unknown', status: 'Fitted', bus_no: '04', position: 'Front left', total_km: 0, journey: [], retreads: [], spells: [], cost: '', bought_on: '' }] },
        '/api/bus-changes': { limit: 15, due: 1, changes: [{ change_id: 'BC1', student_id: 'S1', name: 'Anu', admission_no: 'A1', class_sec: 'X - A', usual_bus_no: '04', to_bus_no: '02', to_stop: '', from_date: '2026-01-01', to_date: '', reason: '', informed_by: '', days: 16, fee_due: true, fee_noted_at: '', fee_noted_by: '', state: 'Now' }] },
      };
      return { status: 200, ok: true, json: async () => shaped[path] || base };
    },
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, URL, Date, Intl, FormData: class {}, AbortController, Promise, Map, Set,
  };
  context.globalThis = context;
  try {
    const result = new vm.Script(`(async () => {${source}\n})()`, { filename: file }).runInNewContext(context);
    await result;
    await new Promise((resolve) => setTimeout(resolve, 300)); // let the start-up requests and the first page draw
  } finally { process.off('unhandledRejection', onRejection); }
  errors.push(...shown.map((m) => new Error(m)));
  return { calls, errors };
}

test('the main page script starts, asks who is logged in and loads the lists and the first page', async () => {
  const { calls, errors } = await startPage('app.js', '#fleet');
  assert.deepEqual(errors.map((e) => e.message), []);
  assert.ok(calls.includes('/api/account'), `calls: ${calls}`);
  assert.ok(calls.includes('/api/lists'), `calls: ${calls}`);
});

test('every page of the Reports, Attendance and Users sections draws without an error', async () => {
  for (const hash of ['#tyres', '#tyres/add', '#tyres/move', '#fleet', '#attendance', '#attendance/04', '#settings', '#import', '#timetable/04', '#studentreport', '#villagestudents/kurur', '#feestatus', '#villagefees', '#drivers', '#drivers/attendance', '#drivers/beta', '#drivers/salary', '#studentdetail', '#studentdetail/Left', '#villagefees/check', '#feestatus/kurur!Pending!V', '#admissionreport', '#admissionreport/now!2026-27', '#movementreport', '#movementreport/now!2026-27!class', '#monthlyyearlyreport', '#users', '#timetable']) {
    const { calls, errors } = await startPage('app.js', hash);
    assert.deepEqual(errors.map((e) => e.message), [], hash);
    // the new pages really ran: the settings page asked for the settings; the attendance page for its list and the bus changes
    if (hash === '#settings') assert.ok(calls.includes('/api/settings'), `calls: ${calls}`);
    if (hash === '#attendance/04') assert.ok(calls.some((c) => c.startsWith('/api/attendance?bus_no=04')) && calls.includes('/api/bus-changes'), `calls: ${calls}`);
  }
});

test('the other page scripts are at least valid code', () => {
  for (const file of fs.readdirSync(pub).filter((f) => f.endsWith('.js'))) {
    const source = read(file).replace(/^import .*$/gm, '').replace(/\bexport\b/g, '');
    assert.doesNotThrow(() => new vm.Script(`(async () => {${source}\n})`, { filename: file }), file);
  }
});
