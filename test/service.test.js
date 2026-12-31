import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/service.js';

function memoryStorage(initial = {}) {
  const tables = Object.fromEntries([
    'Buses', 'Routes', 'Route assignments', 'Daily reports', 'Trips', 'Entries', 'Parts changed',
    'Workshops', 'Lists', 'Settings', 'Bus documents', 'Change log', 'Tyres', 'Tyre fitments', 'Tyre retreads', 'Trip settings', 'Expense items', 'Bill lines', 'Bus stops', 'Bus trips', 'Fuel records', 'Diesel prices', 'Outpasses', 'Fee collections', 'Student fees', 'Student strength', 'Student roll', 'Village fees', 'Expense categories', 'Students', 'Bus changes', 'Bus moves',
  ].map((tab) => [tab, initial[tab] || []]));
  return {
    tables,
    async read(tab) { return tables[tab].map((row) => ({ ...row })); },
    async saveFile(folder, name) { return `${folder}/${name}`; },
    fileUrl(link) { return link ? `/files/${link}` : ''; },
    async transact(fn) {
      return fn({
        read(tab) { return tables[tab].map((row) => ({ ...row })); },
        append(tab, rows) { tables[tab].push(...rows.map((row) => ({ ...row }))); },
        update(tab, match, patch) {
          return tables[tab].filter(match).map((row) => {
            Object.assign(row, patch);
            return { after: { ...row } };
          });
        },
      });
    },
  };
}

test('daily report groups daily income and expense with three photographed odometer-linked trips', async () => {
  const storage = memoryStorage({
    Buses: [
      { bus_no: '01', driver_name: 'Driver A', active: true, status: 'On route' },
      { bus_no: '02', driver_name: 'Driver B', active: true, status: 'On route' },
    ],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });

  const saved = await service.saveDailyReport({
    report_date: '2026-10-23',
    bus_no: '01',
    driver_name: 'Driver A',
    income_collected: 4500,
    expenses: 1200,
    trips: [
      { origin: 'School', destination: 'Destination 1', scheduled_start: '07:00', actual_start: '07:02', scheduled_end: '08:00', actual_end: '07:58', planned_km: 42, start_odometer_km: 1000, end_odometer_km: 1047 },
      { origin: 'Destination 1', destination: 'Destination 2', scheduled_start: '10:00', actual_start: '10:00', scheduled_end: '11:00', actual_end: '11:05', planned_km: 30, start_odometer_km: 1047, end_odometer_km: 1082 },
      { origin: 'Destination 2', destination: 'Destination 3', scheduled_start: '13:00', actual_start: '13:00', scheduled_end: '14:00', actual_end: '14:00', planned_km: 35, start_odometer_km: 1082, end_odometer_km: 1115 },
    ],
  }, [1, 2, 3].map((number) => ({ originalname: `trip-${number}.jpg`, mimetype: 'image/jpeg', buffer: Buffer.from(`image-${number}`) })));

  const report = await service.getDailyReport('2026-10-23');
  assert.equal(saved.bus_no, '01');
  assert.equal(report.summary.reported_bus_days, 1);
  assert.equal(report.summary.missing_report_days, 1);
  assert.equal(report.summary.late_buses, 1);
  assert.equal(report.summary.trips, 3);
  assert.equal(report.summary.extra_km, 10);
  assert.equal(report.summary.income_collected, 4500);
  assert.equal(report.summary.expenses, 1200);
  assert.equal(report.buses[0].income_collected, 4500);
  assert.equal(report.buses[0].expenses, 1200);
  assert.equal(report.buses[0].net_collection, 3300);
  assert.equal(report.buses[0].trips[0].origin, 'School');
  assert.equal(report.buses[0].trips[0].photo_url, '/files/Photos/Bus 01/Daily trips/2026-10-23 Trip 1 trip-1.jpg');
  assert.equal(report.buses[0].trips[0].timing_status, 'Late by 2 min');
  assert.equal(report.buses[1].status, 'Not reported');
});

test('date-range report includes both endpoints and sums each bus-day once', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', driver_name: 'Driver A', active: true }],
    'Daily reports': [
      { report_id: 'D1', report_date: '2026-10-22', bus_no: '01', driver_name: 'Driver A', income_collected: 100, expenses: 40 },
      { report_id: 'D2', report_date: '2026-10-23', bus_no: '01', driver_name: 'Driver A', income_collected: 200, expenses: 60 },
    ],
    Trips: [
      { trip_id: 'T1', trip_date: '2026-10-22', bus_no: '01', trip_number: 1, actual_start: '07:00', actual_km: 12, extra_km: 2, on_time: false },
      { trip_id: 'T2', trip_date: '2026-10-23', bus_no: '01', trip_number: 1, actual_start: '07:00', actual_km: 10, extra_km: 0, on_time: true },
    ],
  });
  const service = createService(storage, { today: () => '2026-10-23' });
  const report = await service.getDailyReport('2026-10-22', '2026-10-23');
  assert.equal(report.days, 2);
  assert.equal(report.summary.total_bus_days, 2);
  assert.equal(report.summary.reported_bus_days, 2);
  assert.equal(report.summary.income_collected, 300);
  assert.equal(report.summary.expenses, 100);
  assert.equal(report.summary.net_collection, 200);
  assert.deepEqual(report.buses.map((row) => row.report_date), ['2026-10-22', '2026-10-23']);
  await assert.rejects(service.getDailyReport('2026-10-23', '2026-10-22'), /start date must be on or before/);
});

test('daily report can be filtered to one bus without including other buses', async () => {
  const storage = memoryStorage({
    Buses: [
      { bus_no: '01', driver_name: 'Driver A', active: true },
      { bus_no: '02', driver_name: 'Driver B', active: true },
    ],
    'Daily reports': [
      { report_id: 'D1', report_date: '2026-10-23', bus_no: '01', driver_name: 'Driver A', income_collected: 100, expenses: 25 },
      { report_id: 'D2', report_date: '2026-10-23', bus_no: '02', driver_name: 'Driver B', income_collected: 300, expenses: 75 },
    ],
  });
  const service = createService(storage, { today: () => '2026-10-23' });
  const report = await service.getDailyReport('2026-10-23', '2026-10-23', '02');
  assert.equal(report.bus_no, '02');
  assert.equal(report.bus_count, 1);
  assert.equal(report.buses.length, 1);
  assert.equal(report.buses[0].bus_no, '02');
  assert.equal(report.summary.income_collected, 300);
  assert.equal(report.summary.expenses, 75);
  await assert.rejects(service.getDailyReport('2026-10-23', '2026-10-23', '99'), /not active or does not exist/);
});

test('daily report rejects overlapping odometer readings between legs', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const trips = [1, 2, 3].map((trip_number) => ({
    origin: `Stop ${trip_number}`,
    destination: `Stop ${trip_number + 1}`,
    scheduled_start: '07:00', actual_start: '07:00', scheduled_end: '08:00', actual_end: '08:00',
    planned_km: 10, start_odometer_km: trip_number === 2 ? 50 : (trip_number - 1) * 100,
    end_odometer_km: trip_number * 100,
  }));
  const photos = trips.map((_, index) => ({ originalname: `trip-${index}.jpg`, mimetype: 'image/jpeg', buffer: Buffer.from('image') }));
  await assert.rejects(service.saveDailyReport({
    report_date: '2026-10-23', bus_no: '01', driver_name: 'Driver', income_collected: 0, expenses: 0, trips,
  }, photos), /odometer readings of Trip 2 morning overlap Trip 1 morning/);
});

test('expense can be added to an existing bus-day, replaced, or create a new one', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', driver_name: 'Driver A', active: true, status: 'On route' }],
    'Daily reports': [{ report_id: 'D-2026-10-22-01', report_date: '2026-10-22', bus_no: '01', driver_name: 'Driver A', income_collected: 5000, expenses: 0 }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  assert.equal((await service.saveExpense({ bus_no: '01', report_date: '2026-10-22', amount: 800, note: 'Diesel' })).expenses, 800);
  assert.equal((await service.saveExpense({ bus_no: '01', report_date: '2026-10-22', amount: 150, note: 'Toll' })).expenses, 950);
  assert.equal((await service.saveExpense({ bus_no: '01', report_date: '2026-10-22', amount: 900, mode: 'replace' })).expenses, 900);
  const created = await service.saveExpense({ bus_no: '01', report_date: '2026-10-21', amount: 300 });
  assert.equal(created.created, true);
  const day = await service.getDailyReport('2026-10-22');
  assert.equal(day.summary.income_collected, 5000);
  assert.equal(day.summary.expenses, 900);
  await assert.rejects(service.saveExpense({ bus_no: '99', report_date: '2026-10-22', amount: 5 }), /active bus/);
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-10-22', amount: -5 }), /amount/);
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-12-01', amount: 5 }), /future/);
});

test('a bus is offered as many trips as it has routes today, and a one-trip day can be saved', async () => {
  const storage = memoryStorage({
    Buses: [
      { bus_no: '01', driver_name: 'Driver A', active: true, status: 'On route' },
      { bus_no: '02', driver_name: 'Driver B', active: true, status: 'On route' },
    ],
    Routes: [{ route_id: 'R01', route_name: 'A' }, { route_id: 'R02', route_name: 'B' }, { route_id: 'R02-T2', route_name: 'C' }],
    'Route assignments': [
      { bus_no: '01', route_id: 'R01', from_date: '2026-06-01' },
      { bus_no: '02', route_id: 'R02', from_date: '2026-06-01' },
      { bus_no: '02', route_id: 'R02-T2', from_date: '2026-06-01' },
    ],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const lists = await service.getLists();
  assert.deepEqual(lists.buses.map((b) => [b.bus_no, b.trips]), [['01', 1], ['02', 2]]);
  const saved = await service.saveDailyReport({
    report_date: '2026-10-23', bus_no: '01', driver_name: 'Driver A', income_collected: 0, expenses: 0,
    trips: [{ origin: 'Kurur', destination: 'School', scheduled_start: '07:40', actual_start: '07:40', scheduled_end: '09:00', actual_end: '09:00', planned_km: 29, start_odometer_km: 100, end_odometer_km: 129 }],
  }, [{ originalname: 'a.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('x') }]);
  assert.equal(saved.trip_ids.length, 1);
  const day = await service.getDailyReport('2026-10-23');
  assert.deepEqual(day.buses.map((b) => [b.bus_no, b.trip_count, b.trips_expected]), [['01', 1, 1], ['02', 0, 2]]);
});

test('expected trip times are set on the trip and apply to every day, past ones included; fee-only days take trips', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '02', driver_name: 'Driver B', active: true, status: 'On route' }],
    Routes: [{ route_id: 'R02', route_name: 'Trip 1: A' }, { route_id: 'R02-T2', route_name: 'Trip 2: B' }],
    'Route assignments': [
      { bus_no: '02', route_id: 'R02', from_date: '2026-06-01' },
      { bus_no: '02', route_id: 'R02-T2', from_date: '2026-06-01' },
    ],
    'Daily reports': [{ report_id: 'D-2026-10-22-02', report_date: '2026-10-22', bus_no: '02', driver_name: 'Driver B', income_collected: 3600, expenses: 0 }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await assert.rejects(service.setTripTimes('R02', { expected_start: '9:00', expected_end: '10:00' }), /hours and minutes/);
  await assert.rejects(service.setTripTimes('R02', { expected_start: '09:00', expected_end: '08:00' }), /after/);
  await service.setTripTimes('R02', { expected_start: '08:10', expected_end: '08:30' });
  await service.setTripTimes('R02-T2', { expected_start: '08:45', expected_end: '09:05' });
  const leg = (o, d, s, e, a, b) => ({ origin: o, destination: d, scheduled_start: '00:00', actual_start: s, scheduled_end: '00:01', actual_end: e, planned_km: 7, start_odometer_km: a, end_odometer_km: b });
  const img = (n) => ({ originalname: `${n}.jpg`, mimetype: 'image/jpeg', buffer: Buffer.from(n) });
  // the day already has fee income and no trips: trips attach to it, income stays
  await service.saveDailyReport({ report_date: '2026-10-22', bus_no: '02', driver_name: 'Driver B', income_collected: 0, expenses: 0, trips: [leg('A', 'School', '08:10', '08:40', 100, 107), leg('B', 'School', '08:45', '09:05', 107, 114)] }, [img('1'), img('2')]);
  let day = await service.getDailyReport('2026-10-22');
  assert.equal(day.summary.income_collected, 3600);
  assert.deepEqual(day.buses[0].trips.map((t) => [t.scheduled_start, t.scheduled_end, t.timing_status]), [['08:10', '08:30', 'Late by 10 min'], ['08:45', '09:05', 'On time']]);
  await assert.rejects(service.saveDailyReport({ report_date: '2026-10-22', bus_no: '02', driver_name: 'x', income_collected: 0, expenses: 0, trips: [leg('A', 'School', '08:10', '08:40', 107, 114)] }, [img('3')]), /already exists/);
  // change the expected drop-off: the past day follows
  await service.setTripTimes('R02', { expected_start: '08:10', expected_end: '08:45' });
  day = await service.getDailyReport('2026-10-22');
  assert.equal(day.buses[0].trips[0].timing_status, 'On time');
  assert.equal(day.buses[0].trips[0].scheduled_end, '08:45');
  // several trips: the route field cannot be used to change them
  await assert.rejects(service.updateBus('02', { route_name: 'Somewhere else' }), /several trips/);
  assert.equal((await service.updateBus('02', { route_name: 'Trip 1: A + Trip 2: B' })).changed, 0);
});

test('trip photos are optional: none at all, or only for some trips', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '02', driver_name: 'Driver B', active: true, status: 'On route' }],
    Routes: [{ route_id: 'R02', route_name: 'A' }, { route_id: 'R02-T2', route_name: 'B' }],
    'Route assignments': [{ bus_no: '02', route_id: 'R02', from_date: '2026-06-01' }, { bus_no: '02', route_id: 'R02-T2', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const leg = (a, b) => ({ origin: 'A', destination: 'School', scheduled_start: '08:00', actual_start: '08:00', scheduled_end: '09:00', actual_end: '09:00', planned_km: 7, start_odometer_km: a, end_odometer_km: b });
  const base = { bus_no: '02', driver_name: 'Driver B', income_collected: 0, expenses: 0, trips: [leg(100, 107), leg(107, 114)] };
  await service.saveDailyReport({ ...base, report_date: '2026-10-21' }, []);
  await service.saveDailyReport({ ...base, report_date: '2026-10-22', photo_for: [1] }, [{ originalname: 'b.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('b') }]);
  const none = (await service.getDailyReport('2026-10-21')).buses[0].trips;
  assert.deepEqual(none.map((t) => t.photo_url), ['', '']);
  const some = (await service.getDailyReport('2026-10-22')).buses[0].trips;
  assert.equal(some[0].photo_url, '');
  assert.ok(some[1].photo_url);
  await assert.rejects(service.saveDailyReport({ ...base, report_date: '2026-10-20', photo_for: [5] }, [{ originalname: 'b.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('b') }]), /do not match/);
});

test('a saved trip can be corrected and lateness follows', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', driver_name: 'A', active: true, status: 'On route' }],
    Routes: [{ route_id: 'R01', route_name: 'A', expected_start: '07:40', expected_end: '09:00' }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
    'Daily reports': [{ report_id: 'D1', report_date: '2026-10-22', bus_no: '01', income_collected: 0, expenses: 0 }],
    Trips: [{ trip_id: 'D1-T1', report_id: 'D1', trip_date: '2026-10-22', bus_no: '01', trip_number: 1, origin: 'A', destination: 'School', scheduled_start: '07:40', actual_start: '07:40', scheduled_end: '09:00', actual_end: '09:00', planned_km: 29, start_odometer_km: 100, end_odometer_km: 129, actual_km: 29, extra_km: 0, late_by_minutes: 0, on_time: true }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await assert.rejects(service.updateTrip('D1-T1', { actual_start: '7:40', actual_end: '09:10' }), /hours and minutes/);
  assert.equal((await service.updateTrip('D1-T1', { actual_start: '07:40', actual_end: '09:15', start_odometer_km: 100, end_odometer_km: 131 })).changed, 2);
  const t = (await service.getDailyReport('2026-10-22')).buses[0].trips[0];
  assert.equal(t.timing_status, 'Late by 15 min');
  assert.equal(t.extra_km, 2);
  assert.equal((await service.updateTrip('D1-T1', { actual_start: '07:40', actual_end: '09:15' })).changed, 0);
  await assert.rejects(service.updateTrip('nope', {}), /no such trip/);
});

test('daily report can be filtered by status, late trips and extra km', async () => {
  const trip = (id, bus, start, end, km) => ({ trip_id: id, report_id: `D-${bus}`, trip_date: '2026-10-22', bus_no: bus, trip_number: 1, origin: 'A', destination: 'School', scheduled_start: '08:00', actual_start: start, scheduled_end: '09:00', actual_end: end, planned_km: 10, start_odometer_km: 100, end_odometer_km: 100 + km, actual_km: km, extra_km: km - 10, late_by_minutes: 0, on_time: true });
  const storage = memoryStorage({
    Buses: ['01', '02', '03'].map((bus_no) => ({ bus_no, driver_name: 'D', active: true, status: 'On route' })),
    'Daily reports': ['01', '02'].map((bus_no) => ({ report_id: `D-${bus_no}`, report_date: '2026-10-22', bus_no, income_collected: 0, expenses: 0 })),
    Trips: [trip('T1', '01', '08:00', '09:00', 10), trip('T2', '02', '08:10', '09:20', 13)],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const nos = async (f) => (await service.getDailyReport('2026-10-22', '2026-10-22', '', f)).buses.map((b) => b.bus_no);
  assert.deepEqual(await nos({}), ['01', '02', '03']);
  assert.deepEqual(await nos({ status: 'Late' }), ['02']);
  assert.deepEqual(await nos({ status: 'Not reported' }), ['03']);
  assert.deepEqual(await nos({ late: 'with' }), ['02']);
  assert.deepEqual(await nos({ late: 'none' }), ['01', '03']);
  assert.deepEqual(await nos({ extra: 'over' }), ['02']);
  assert.deepEqual(await nos({ status: 'Late', extra: 'within' }), []);
  assert.equal((await service.getDailyReport('2026-10-22', '2026-10-22', '', { late: 'with' })).summary.total_bus_days, 1);
});

test('tyres stay on their bus; retreads come back to stock and can go to any bus', async () => {
  const trip = (id, bus, date, n, km) => ({ trip_id: id, report_id: `D-${bus}-${date}`, trip_date: date, bus_no: bus, trip_number: n, actual_km: km, extra_km: 0, on_time: true, scheduled_start: '08:00', actual_start: '08:00', scheduled_end: '09:00', actual_end: '09:00', planned_km: km, start_odometer_km: 0, end_odometer_km: km });
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }, { bus_no: '02', active: true }],
    Routes: [{ route_id: 'R01', route_name: 'Kurur' }, { route_id: 'R02', route_name: 'Perahambi' }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }, { bus_no: '02', route_id: 'R02', from_date: '2026-06-01' }],
    Trips: [trip('a', '01', '2026-10-05', 1, 30), trip('b', '01', '2026-10-12', 1, 30), trip('c', '02', '2026-10-20', 1, 20), trip('d', '01', '2026-10-21', 1, 15)],
    Tyres: [{ tyre_no: 'A', status: 'In stock' }, { tyre_no: 'B', status: 'In stock' }, { tyre_no: 'C', status: 'In stock' }],
    'Tyre fitments': [
      { fitment_id: 'F1', tyre_no: 'A', bus_no: '02', position: 'Back right outer', fitted_date: '2026-10-01', fitted_km: 1000 },
      { fitment_id: 'F2', tyre_no: 'B', bus_no: '01', position: 'Back left outer', fitted_date: '2026-10-01', fitted_km: 5000 },
    ],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const move = (date, odometers, moves) => service.moveTyres({ date, odometers, moves });
  // a tyre on a bus cannot be lent to another bus, or put in stock
  await assert.rejects(move('2026-10-13', { '01': 5100, '02': 1200 }, [{ tyre_no: 'B', to: 'bus', bus_no: '02', position: 'Front left' }]), /belongs to Bus 01/);
  await assert.rejects(move('2026-10-13', { '01': 5100 }, [{ tyre_no: 'B', to: 'In stock' }]), /belongs to Bus 01/);
  // a new tyre cannot take a place that is still occupied
  await assert.rejects(move('2026-10-13', { '01': 5100 }, [{ tyre_no: 'C', to: 'bus', bus_no: '01', position: 'Back left outer' }]), /already has tyre B/);
  await assert.rejects(move('2026-10-13', { '01': 4000 }, [{ tyre_no: 'B', to: 'At retreader' }]), /cannot be less than 5,000/);
  // B goes to the retreader and stock tyre C replaces it on bus 1
  await move('2026-10-13', { '01': 5100 }, [{ tyre_no: 'B', to: 'At retreader' }, { tyre_no: 'C', to: 'bus', bus_no: '01', position: 'Back left outer' }]);
  await assert.rejects(move('2026-10-14', { '02': 1300 }, [{ tyre_no: 'B', to: 'bus', bus_no: '02', position: 'Front left' }]), /at the retreader/);
  await assert.rejects(service.returnRetread({ tyre_no: 'A', date: '2026-10-18' }), /not at the retreader/);
  await assert.rejects(service.returnRetread({ tyre_no: 'B', date: '2026-10-12' }), /cannot be earlier/);
  const back = await service.returnRetread({ tyre_no: 'B', date: '2026-10-18', company: 'Green Retreads', cost: 4500 });
  assert.deepEqual(back, { tyre_no: 'B', bus_no: '01', expense_saved: true });
  // the cost is an expense of bus 1 on the return date
  const rep = await service.getDailyReport('2026-10-18', '2026-10-18', '01');
  assert.equal(rep.summary.expenses, 4500);
  // the retreaded tyre B now goes on bus 2, the other bus
  await move('2026-10-19', { '02': 1500 }, [{ tyre_no: 'B', to: 'bus', bus_no: '02', position: 'Front left' }]);
  // tyre A, on bus 2, is sent for a puncture repair and must come back to bus 2
  await move('2026-10-20', { '02': 1600 }, [{ tyre_no: 'A', to: 'In repair' }]);
  await assert.rejects(move('2026-10-21', { '01': 5200 }, [{ tyre_no: 'A', to: 'bus', bus_no: '01', position: 'Front left' }]), /must go back to that bus/);
  const { tyres } = await service.getTyres();
  const by = Object.fromEntries(tyres.map((x) => [x.tyre_no, x]));
  assert.equal(by.B.status, 'Fitted');
  assert.equal(by.B.bus_no, '02');
  assert.equal(by.B.condition, 'Retreaded');
  assert.equal(by.B.retread_count, 1);
  assert.deepEqual(by.B.retreads, [{ returned_date: '2026-10-18', company: 'Green Retreads', cost: 4500, bus_no: '01', bill_url: '' }]);
  assert.deepEqual(by.B.lives.map((l) => [l.label, l.km]), [['Original', 100], ['Retread 1', 20]]); // 100 km by odometer on bus 1, then 20 logged km on bus 2
  assert.deepEqual(by.B.by_route, [{ route: 'Kurur', km: 60 }, { route: 'Perahambi', km: 20 }]);
  assert.equal(by.A.status, 'In repair');
  assert.equal(by.C.bus_no, '01');
  assert.equal(by.C.total_km, 15);
  // the retread cost shows in the bus it came off (bus 1), not the bus that now has the tyre
  const bus1 = await service.getBus('01');
  assert.deepEqual(bus1.entries.map((e) => [e.kind, e.title, e.total_cost, e.workshop]), [['Tyre retread', 'Tyre retread', 4500, 'Green Retreads']]);
  assert.equal(bus1.facts.spent_year, 4500);
  assert.equal((await service.getBus('02')).entries.length, 0);
  // tyre changes per bus: tyres taken off for repair, retreading or scrap; a tyre moved to another wheel is not one
  const fleet = Object.fromEntries((await service.getFleet()).buses.map((b) => [b.bus_no, b.tyre_changes]));
  assert.deepEqual(fleet, { '01': 1, '02': 1 });
});

test('new tyres are added as spares or fitted straight onto a bus', async () => {
  const service = createService(memoryStorage({ Buses: [{ bus_no: '01', active: true }] }), { today: () => '2026-10-23', user: 'test' });
  await assert.rejects(service.addTyres({ tyre_nos: '' }), /at least one/);
  await assert.rejects(service.addTyres({ fitted: { bus_no: '01', date: '2026-10-20', odometer: '', positions: { 'Front left': 'X1' } } }), /odometer/);
  const r = await service.addTyres({ tyre_nos: 'S1\nS2', condition: 'New', fitted: { bus_no: '01', date: '2026-10-20', odometer: 5000, positions: { 'Front left': 'X1', 'Front right': 'X2' } } });
  assert.deepEqual(r, { added: 4, fitted: 2, spares: 2, expense_saved: false });
  await assert.rejects(service.addTyres({ fitted: { bus_no: '01', date: '2026-10-20', odometer: 5000, positions: { 'Front left': 'X9' } } }), /already has a tyre/);
  await assert.rejects(service.addTyres({ tyre_nos: 'S1' }), /Already in the tyre list/);
  await service.addTyres({ tyre_nos: 'B1', condition: 'New', cost_each: 9000, bill_no: ' INV-77 ', fitted: { bus_no: '01', date: '2026-10-21', odometer: 5000, positions: { 'Rear left': 'B1' } } });
  assert.equal((await service.getTyres()).tyres.find((x) => x.tyre_no === 'B1').bill_no, 'INV-77');
  await service.updateTyreCosts('B1', { cost: 9000, bill_no: 'INV-78' });
  assert.equal((await service.getTyres()).tyres.find((x) => x.tyre_no === 'B1').bill_no, 'INV-78');
  const by = Object.fromEntries((await service.getTyres()).tyres.map((x) => [x.tyre_no, x]));
  assert.equal(by.X1.status, 'Fitted');
  assert.equal(by.X1.position, 'Front left');
  assert.equal(by.S1.status, 'In stock');
});

test('a trip has a morning and an evening leg with their own expected times', async () => {
  const leg = (trip_number, session, o, d, s, e, a, b) => ({ trip_number, session, origin: o, destination: d, planned_km: 20, start_odometer_km: s, end_odometer_km: e, scheduled_start: '00:00', scheduled_end: '23:59', actual_start: a, actual_end: b });
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }],
    Routes: [{ route_id: 'R01', route_name: 'Kurur', expected_start: '07:00', expected_end: '08:00' }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await service.setTripTimes('R01', { expected_start: '07:00', expected_end: '08:00', expected_evening_start: '15:30', expected_evening_end: '16:30' });
  await assert.rejects(service.saveDailyReport({ report_date: '2026-10-23', bus_no: '01', driver_name: 'D', income_collected: 0, expenses: 0, trips: [leg(1, 'Morning', 'A', 'School', 0, 20, '07:00', '08:00'), leg(1, 'Morning', 'A', 'School', 20, 40, '07:00', '08:00')] }), /entered twice/);
  const saved = await service.saveDailyReport({ report_date: '2026-10-23', bus_no: '01', driver_name: 'D', income_collected: 0, expenses: 0, trips: [leg(1, 'Morning', 'Kurur', 'School', 100, 120, '07:00', '08:00'), leg(1, 'Evening', 'School', 'Kurur', 120, 140, '15:30', '16:50')] });
  assert.equal(saved.trip_ids.length, 2);
  const row = (await service.getDailyReport('2026-10-23', '2026-10-23')).buses[0];
  assert.equal(row.trip_count, 1); // one trip, two legs
  assert.equal(row.trips_expected, 1);
  assert.deepEqual(row.trips.map((t) => [t.session, t.scheduled_start, t.scheduled_end, t.on_time]), [['Morning', '07:00', '08:00', true], ['Evening', '15:30', '16:30', true]]);
  assert.equal(row.late_trips, 0); // the evening leg ran 20 minutes late but lateness is judged on the morning only
  assert.equal(row.status, 'On time');
  assert.equal(row.trips[1].timing_status, 'Lateness not checked');
});

test('planned km is set once per trip and applied to every day', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }],
    Routes: [{ route_id: 'R01', route_name: 'Kurur', expected_start: '07:00', expected_end: '08:00' }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await assert.rejects(service.setTripTimes('R01', { planned_km: '-5' }), /more than zero/);
  await service.setTripTimes('R01', { expected_start: '07:00', expected_end: '08:00', planned_km: 20, planned_evening_km: 22 });
  const leg = (session, s, e) => ({ trip_number: 1, session, origin: 'A', destination: 'B', planned_km: 5, start_odometer_km: s, end_odometer_km: e, scheduled_start: '07:00', scheduled_end: '08:00', actual_start: '07:00', actual_end: '08:00' });
  await service.saveDailyReport({ report_date: '2026-10-23', bus_no: '01', driver_name: 'D', income_collected: 0, expenses: 0, trips: [leg('Morning', 100, 125), leg('Evening', 200, 222)] });
  const km = async () => (await service.getDailyReport('2026-10-23', '2026-10-23')).buses[0].trips.map((t) => [t.planned_km, t.extra_km]);
  assert.deepEqual(await km(), [[20, 5], [22, 0]]); // the typed 5 km is ignored
  await service.setTripTimes('R01', { planned_km: 25, planned_evening_km: 22 });
  assert.deepEqual(await km(), [[25, 0], [22, 0]]); // changing the setting changes every day
});

test('stops come from the trip setting, not from the daily form', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }],
    Routes: [{ route_id: 'R01', route_name: 'Kurur', notes: 'Starts 7.40 AM at Valaiyur, reaches school 9.00 AM', expected_start: '07:40', expected_end: '09:00', planned_km: 20, planned_evening_km: 20 }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const leg = (session, s, e) => ({ trip_number: 1, session, origin: 'typed', destination: 'typed', planned_km: 1, start_odometer_km: s, end_odometer_km: e, scheduled_start: '07:40', scheduled_end: '09:00', actual_start: '07:40', actual_end: '09:00' });
  await service.saveDailyReport({ report_date: '2026-10-23', bus_no: '01', driver_name: 'D', income_collected: 0, expenses: 0, trips: [leg('Morning', 10, 30), leg('Evening', 50, 70)] });
  const stops = async () => (await service.getDailyReport('2026-10-23', '2026-10-23')).buses[0].trips.map((t) => `${t.origin} > ${t.destination}`);
  assert.deepEqual(await stops(), ['Valaiyur > School', 'School > Valaiyur']); // first stop read from the route notes
  await service.setTripTimes('R01', { start_stop: 'Valaiyur', end_stop: 'Kannapadi' });
  assert.deepEqual(await stops(), ['Valaiyur > School', 'School > Kannapadi']); // changes every day
});

test('a change to a trip applies from its start date; earlier days keep the old stops, times and planned km', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }],
    Routes: [{ route_id: 'R01', route_name: 'Kurur', start_stop: 'Valaiyur', expected_start: '07:00', expected_end: '08:00', planned_km: 20 }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const day = (date, o) => ({ report_date: date, bus_no: '01', driver_name: 'D', income_collected: 0, expenses: 0, trips: [{ trip_number: 1, session: 'Morning', origin: '', destination: '', planned_km: 1, start_odometer_km: o, end_odometer_km: o + 30, scheduled_start: '07:00', scheduled_end: '08:00', actual_start: '07:00', actual_end: '08:00' }] });
  await service.saveDailyReport(day('2026-10-10', 100));
  await assert.rejects(service.setTripTimes('R01', { effective_from: '15/10', start_stop: 'X' }), /valid date/);
  const r = await service.setTripTimes('R01', { effective_from: '2026-10-15', start_stop: 'Pudhur', expected_start: '07:30', expected_end: '08:30', planned_km: 30 });
  assert.equal(r.effective_from, '2026-10-15');
  await service.saveDailyReport(day('2026-10-20', 200));
  const t = async (date) => { const x = (await service.getDailyReport(date, date)).buses[0].trips[0]; return [x.origin, x.scheduled_start, x.planned_km, x.extra_km]; };
  assert.deepEqual(await t('2026-10-10'), ['Valaiyur', '07:00', 20, 10]);
  assert.deepEqual(await t('2026-10-20'), ['Pudhur', '07:30', 30, 0]);
  assert.deepEqual((await service.getTripPlans('01', '2026-10-12')).plans[0].start_stop, 'Valaiyur');
  assert.deepEqual((await service.getTripPlans('01', '2026-10-15')).plans[0].start_stop, 'Pudhur');
  // editing the same date again replaces that change; "all days" changes the base
  await service.setTripTimes('R01', { effective_from: '2026-10-15', start_stop: 'Pudhur', expected_start: '07:30', expected_end: '08:30', planned_km: 28 });
  assert.equal((await service.getTripPlans('01', '2026-10-16')).plans[0].planned_km, 28);
  assert.equal(storage.tables['Trip settings'].length, 1);
  await service.setTripTimes('R01', { all_days: true, planned_km: 21 });
  assert.equal((await service.getTripPlans('01', '2026-10-12')).plans[0].planned_km, 21);
  assert.equal((await service.getTripPlans('01', '2026-10-16')).plans[0].planned_km, 28);
});

test('Sundays are not listed, and the evening planned km follows the morning one when not set', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }],
    Routes: [{ route_id: 'R01', route_name: 'Kurur', start_stop: 'Valaiyur', planned_km: 20 }],
    'Route assignments': [{ bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  // 2026-10-18 is a Sunday
  const rows = (await service.getDailyReport('2026-10-17', '2026-10-19')).buses.map((r) => r.report_date);
  assert.deepEqual(rows, ['2026-10-17', '2026-10-19']);
  assert.equal((await service.getTripPlans('01', '2026-10-19')).plans.length, 1);
  await service.saveDailyReport({ report_date: '2026-10-18', bus_no: '01', driver_name: 'D', income_collected: 0, expenses: 0, trips: [{ trip_number: 1, session: 'Evening', origin: '', destination: '', planned_km: 1, start_odometer_km: 10, end_odometer_km: 40, scheduled_start: '15:00', scheduled_end: '16:00', actual_start: '15:00', actual_end: '16:00' }] });
  const sunday = (await service.getDailyReport('2026-10-17', '2026-10-19')).buses.map((r) => r.report_date);
  assert.deepEqual(sunday, ['2026-10-17', '2026-10-18', '2026-10-19']); // a Sunday with a report is shown
  const eve = (await service.getDailyReport('2026-10-18', '2026-10-18')).buses[0].trips[0];
  assert.equal(eve.planned_km, 20); // no evening km set: same as the morning
  assert.equal(eve.extra_km, 10);
});

test('on Saturdays a two-trip bus runs one combined trip with its own stops, times and planned km', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '02', active: true }, { bus_no: '01', active: true }],
    Routes: [
      { route_id: 'R02', route_name: 'Kurur', start_stop: 'Nakkaselam', expected_start: '08:10', expected_end: '08:30', planned_km: 7 },
      { route_id: 'R02-T2', route_name: 'Perahambi', start_stop: 'Perahambi', expected_start: '08:45', expected_end: '09:05', planned_km: 14 },
      { route_id: 'R01', route_name: 'Valaiyur', start_stop: 'Valaiyur', expected_start: '07:40', expected_end: '09:00', planned_km: 29 },
    ],
    'Route assignments': [{ bus_no: '02', route_id: 'R02', from_date: '2026-06-01' }, { bus_no: '02', route_id: 'R02-T2', from_date: '2026-06-01' }, { bus_no: '01', route_id: 'R01', from_date: '2026-06-01' }],
  });
  const service = createService(storage, { today: () => '2026-10-30', user: 'test' });
  const plans = async (bus, date) => (await service.getTripPlans(bus, date)).plans;
  assert.equal((await plans('02', '2026-10-24')).length, 2); // Saturday plan not set yet: normal trips
  await service.setTripTimes('R02', { day_type: 'Saturday', start_stop: 'Nakkaselam', end_stop: 'Perahambi', expected_start: '07:50', expected_end: '09:00', expected_evening_start: '12:30', expected_evening_end: '13:40', planned_km: 25 });
  const sat = await plans('02', '2026-10-24');
  assert.equal(sat.length, 1);
  assert.deepEqual([sat[0].start_stop, sat[0].expected_start, sat[0].planned_km], ['Nakkaselam', '07:50', 25]);
  assert.equal((await plans('02', '2026-10-23')).length, 2); // Friday: two trips
  assert.equal((await plans('01', '2026-10-24')).length, 1); // one-trip buses are not affected
  const row = (await service.getDailyReport('2026-10-24', '2026-10-24', '02')).buses[0];
  assert.equal(row.trips_expected, 1);
  const leg = (session, s, e) => ({ trip_number: 1, session, origin: '', destination: '', planned_km: 1, start_odometer_km: s, end_odometer_km: e, scheduled_start: '07:00', scheduled_end: '08:00', actual_start: '07:50', actual_end: '09:00' });
  await service.saveDailyReport({ report_date: '2026-10-24', bus_no: '02', driver_name: 'D', income_collected: 0, expenses: 0, trips: [leg('Morning', 10, 35), leg('Evening', 40, 66)] });
  const saved = (await service.getDailyReport('2026-10-24', '2026-10-24', '02')).buses[0];
  assert.deepEqual(saved.trips.map((t) => [t.origin, t.destination, t.planned_km, t.extra_km]), [['Nakkaselam', 'School', 25, 0], ['School', 'Perahambi', 25, 1]]);
  assert.equal(saved.trip_count, 1);
  // a change from a date: later Saturdays use the new plan, earlier ones the old
  await service.setTripTimes('R02', { day_type: 'Saturday', effective_from: '2026-10-31', planned_km: 30 });
  assert.equal((await plans('02', '2026-10-24'))[0].planned_km, 25);
  assert.equal((await plans('02', '2026-10-31'))[0].planned_km, 30);
  assert.equal((await plans('02', '2026-10-31'))[0].expected_start, '07:50'); // fields not sent keep what was in force
  assert.equal((await service.getBus('02')).bus.trip_plans.length, 2); // Edit bus still shows the two weekday trips
});

test('a retread bill is optional; when given it is kept on the retread and on the bus history line', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true }],
    Tyres: [{ tyre_no: 'A', status: 'At retreader' }, { tyre_no: 'B', status: 'At retreader' }],
    'Tyre fitments': [
      { fitment_id: 'F1', tyre_no: 'A', bus_no: '01', position: 'Front left', fitted_date: '2026-10-01', fitted_km: 100, removed_date: '2026-10-05', removed_km: 200, removed_to: 'At retreader' },
      { fitment_id: 'F2', tyre_no: 'B', bus_no: '01', position: 'Front right', fitted_date: '2026-10-01', fitted_km: 100, removed_date: '2026-10-05', removed_km: 200, removed_to: 'At retreader' },
    ],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await service.returnRetread({ tyre_no: 'A', date: '2026-10-10', company: 'Green', cost: 1000 });
  await service.returnRetread({ tyre_no: 'B', date: '2026-10-11', company: 'Green', cost: 1200 }, { originalname: 'bill.pdf', mimetype: 'application/pdf', buffer: Buffer.from('pdf') });
  const by = Object.fromEntries((await service.getTyres()).tyres.map((x) => [x.tyre_no, x]));
  assert.equal(by.A.retreads[0].bill_url, '');
  assert.equal(by.B.retreads[0].bill_url, '/files/Bills/Tyre retreads/2026-10-11 tyre B Green.pdf');
  const entries = (await service.getBus('01')).entries;
  assert.deepEqual(entries.map((e) => [e.total_cost, e.bill_url]).sort(), [[1000, ''], [1200, '/files/Bills/Tyre retreads/2026-10-11 tyre B Green.pdf']]);
});

test('a new tyre cost is charged to the bus it is first fitted on', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }, { bus_no: '02', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await assert.rejects(service.addTyres({ tyre_nos: 'S1', cost_each: '-5' }), /tyre cost/);
  // two tyres fitted on bus 1 at 9,000 each: 18,000 on that day's expenses, and a line in its history for each
  const r = await service.addTyres({ condition: 'New', cost_each: 9000, bought_on: '2026-10-15', tyre_nos: 'S1', fitted: { bus_no: '01', date: '2026-10-20', odometer: 5000, positions: { 'Front left': 'X1', 'Front right': 'X2' } } });
  assert.equal(r.expense_saved, true);
  assert.equal((await service.getDailyReport('2026-10-20', '2026-10-20', '01')).summary.expenses, 18000);
  const bus1 = await service.getBus('01');
  assert.deepEqual(bus1.entries.map((e) => [e.kind, e.total_cost]), [['New tyre', 9000], ['New tyre', 9000]]);
  assert.equal(bus1.facts.spent_year, 18000);
  // the spare S1 has a cost but no bus yet; it is charged to the bus that first gets it
  let by = Object.fromEntries((await service.getTyres()).tyres.map((x) => [x.tyre_no, x]));
  assert.deepEqual([by.S1.cost, by.S1.cost_bus, by.S1.bought_on], [9000, '', '2026-10-15']);
  await service.moveTyres({ date: '2026-10-22', odometers: { '02': 100 }, moves: [{ tyre_no: 'S1', to: 'bus', bus_no: '02', position: 'Front left' }] });
  assert.equal((await service.getDailyReport('2026-10-22', '2026-10-22', '02')).summary.expenses, 9000);
  assert.equal((await service.getBus('02')).entries.length, 1);
  // sending it away and fitting it back is not charged again
  await service.moveTyres({ date: '2026-10-23', odometers: { '02': 120 }, moves: [{ tyre_no: 'S1', to: 'In repair' }] });
  await service.moveTyres({ date: '2026-10-23', odometers: { '02': 120 }, moves: [{ tyre_no: 'S1', to: 'bus', bus_no: '02', position: 'Front left' }] });
  assert.equal((await service.getBus('02')).entries.length, 1);
  by = Object.fromEntries((await service.getTyres()).tyres.map((x) => [x.tyre_no, x]));
  assert.equal(by.S1.cost_bus, '02');
});

test('daily expenses are the typed expenses plus every bill of that day, and follow a removed bill', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 700, note: 'Fuel' });
  const bill = await service.saveEntry({ bus_no: '01', kind: 'Repair', system: 'Brakes', problem_reported: 'Noise', root_cause: 'Worn pads, replaced', date_in: '2026-10-20', date_out: '2026-10-20', total_cost: 2500 });
  const day = async () => (await service.getDailyReport('2026-10-20', '2026-10-20', '01')).buses[0];
  assert.deepEqual([(await day()).expenses, (await day()).bill_expenses], [3200, 2500]);
  assert.equal((await day()).net_collection, -3200);
  await service.voidEntry(bill.entry_id, 'Entered against the wrong day');
  assert.deepEqual([(await day()).expenses, (await day()).bill_expenses], [700, 0]);
});

test('a tyre cost can be corrected or added later and the bus history and daily expenses follow', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await service.addTyres({ tyre_nos: '', fitted: { bus_no: '01', date: '2026-10-10', odometer: 100, positions: { 'Front left': 'A' } } });
  await service.moveTyres({ date: '2026-10-12', odometers: { '01': 200 }, moves: [{ tyre_no: 'A', to: 'At retreader' }] });
  await service.returnRetread({ tyre_no: 'A', date: '2026-10-15', company: 'Green', cost: 1000 });
  const day = async (d) => (await service.getDailyReport(d, d, '01')).buses[0].expenses;
  assert.equal(await day('2026-10-10'), 0); // no price was given when the tyre was added
  // the price is entered later: charged to the bus it was first fitted on, on that day
  assert.deepEqual(await service.updateTyreCosts('A', { cost: 9000, bought_on: '2026-10-05' }), { tyre_no: 'A', changed: 2 });
  assert.equal(await day('2026-10-10'), 9000);
  // a typo in the price, and in the retread cost
  await service.updateTyreCosts('A', { cost: 8500, retreads: [{ returned_date: '2026-10-15', cost: 1200 }] });
  assert.equal(await day('2026-10-10'), 8500);
  assert.equal(await day('2026-10-15'), 1200);
  const bus = await service.getBus('01');
  assert.equal(bus.facts.spent_year, 8500 + 1200);
  const tyre = (await service.getTyres()).tyres[0];
  assert.deepEqual([tyre.cost, tyre.bought_on, tyre.retread_cost, tyre.cost_bus], [8500, '2026-10-05', 1200, '01']);
  assert.equal((await service.updateTyreCosts('A', { cost: 8500 })).changed, 0);
  await assert.rejects(service.updateTyreCosts('A', { cost: '-1' }), /zero or more/);
  await assert.rejects(service.updateTyreCosts('A', { retreads: [{ returned_date: '2026-01-01', cost: 1 }] }), /no such retread/);
  // both tyre lines are listed in the bus's current spending
  assert.equal(bus.spending.current.jobs.length, 2);
});

test('a tyre carried as the stepney adds no km until it is moved onto a wheel', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await service.addTyres({ tyre_nos: '', fitted: { bus_no: '01', date: '2026-10-01', odometer: 1000, positions: { 'Front left': 'A', Stepney: 'S' } } });
  await service.moveTyres({ date: '2026-10-10', odometers: { '01': 1500 }, moves: [{ tyre_no: 'A', to: 'In repair' }, { tyre_no: 'S', to: 'bus', bus_no: '01', position: 'Front left' }] });
  const { positions, tyres } = await service.getTyres();
  assert.ok(positions.includes('Stepney'));
  const s = tyres.find((x) => x.tyre_no === 'S');
  assert.deepEqual(s.spells.map((x) => [x.position, x.km]), [['Stepney', 0], ['Front left', 0]]);
  assert.equal(tyres.find((x) => x.tyre_no === 'A').spells[0].km, 500);
});

test('categorised expenses add to the day, show by category, and can be replaced', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const day = async () => (await service.getDailyReport('2026-10-20', '2026-10-20', '01'));
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 700 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 3000, category: 'Insurance', valid_until: '2027-10-19' });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 500, category: 'Insurance', valid_until: '2027-10-19' });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 200, category: 'Road tax' });
  let r = await day();
  assert.equal(r.buses[0].expenses, 4400);
  assert.deepEqual(r.summary.by_category, { 'Daily running': 700, Insurance: 3500, 'Road tax': 200 });
  assert.equal(r.buses[0].net_collection, -4400);
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 3200, category: 'Insurance', valid_until: '2027-10-19', mode: 'replace' });
  r = await day();
  assert.deepEqual(r.summary.by_category, { 'Daily running': 700, Insurance: 3200, 'Road tax': 200 });
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 1, category: 'Lunch' }), /category/);
  assert.ok((await service.getLists()).expense_categories.includes('Broker expense'));
});

test('a bill can split its total over several categories, which are reported by category', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', driver_name: 'D', active: true }],
    Lists: [{ systems: 'Brakes' }, { systems: 'Battery & electrical' }, { systems: 'Doors & body' }, { systems: 'Insurance' }, { systems: 'Other' }],
  });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  // old names are merged, business costs are not bill categories
  const systems = (await service.getLists()).systems;
  assert.ok(systems.includes('Electrical Charges') && systems.includes('Body Work') && systems.includes('Under Chase') && systems.includes('Seat'));
  assert.ok(!systems.includes('Battery & electrical') && !systems.includes('Doors & body') && !systems.includes('Insurance') && !systems.includes('Tax'));
  const bill = { bus_no: '01', kind: 'Repair', date_in: '2026-10-20', date_out: '2026-10-20', problem_reported: 'x', total_cost: 3000 };
  await assert.rejects(service.saveEntry({ ...bill, lines: [{ category: 'Electrical Charges', amount: 2000 }, { category: 'Body Work', amount: 500 }] }), /add up to ₹2500 but the bill total is ₹3000/);
  await assert.rejects(service.saveEntry({ ...bill, lines: [{ category: 'Tax', amount: 3000 }] }), /Insurance \/ tax tab of the bus/);
  await assert.rejects(service.saveEntry({ ...bill, lines: [] }), /what the bill was for/);
  const saved = await service.saveEntry({ ...bill, lines: [{ category: 'Electrical Charges', amount: 2000, description: 'Fog lamp, wiring' }, { category: 'Body Work', amount: 1000, description: 'Mirror' }] });
  await service.saveEntry({ ...bill, total_cost: 700, date_in: '2026-10-20', lines: [{ category: 'Brakes', description: 'Pads' }] });
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 500, category: 'Body Work' }), /category/);
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 1200, category: 'Insurance', valid_until: '2027-10-19' });
  const r = await service.getDailyReport('2026-10-20', '2026-10-20', '01');
  assert.deepEqual(r.summary.by_category, { 'Body Work': 1000, 'Electrical Charges': 2000, Brakes: 700, Insurance: 1200 });
  assert.equal(r.summary.expenses, 4900);
  // the bill is one entry in the history, titled with its categories; each category counts in the repeat table
  const history = (await service.getBus('01')).entries.find((x) => x.entry_id === saved.entry_id);
  assert.equal(history.title, 'Electrical Charges + Body Work');
  const row = (await service.getRepeats()).matrix.find((x) => x.bus_no === '01');
  assert.ok(row.counts.reduce((a, b) => a + b, 0) >= 3);
  // an entry with an older system name is shown under the merged name
  assert.equal((await service.getEntry(saved.entry_id)).lines.length, 2);
});

test('diesel is not in the expense tabs: it comes from the fuel records and is reported as Diesel', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  assert.ok(!(await service.getLists()).expense_categories.includes('Diesel'));
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 4200, category: 'Diesel' }), /category from the list/);
  await service.addFuel('01', { fuel_date: '2026-10-20', litres: 45, amount: 4200 });
  const r = await service.getDailyReport('2026-10-20', '2026-10-20', '01');
  assert.deepEqual(r.summary.by_category, { 'Diesel / petrol': 4200 });
  assert.equal(r.buses[0].expenses, 4200);
});

test('driver weekly salary and beta are expense categories', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const cats = (await service.getLists()).expense_categories;
  assert.ok(cats.includes('Driver weekly salary') && cats.includes('Driver beta'));
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-17', amount: 3500, category: 'Driver weekly salary', note: 'Week ending Sat 17 Oct' });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-17', amount: 600, category: 'Driver beta' });
  const r = await service.getDailyReport('2026-10-17', '2026-10-17', '01');
  assert.deepEqual(r.summary.by_category, { 'Driver weekly salary': 3500, 'Driver beta': 600 });
});

test('yearly spend on the fleet and bus pages includes expenses, matching the daily report; service spend stays repairs only', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true }, { bus_no: '02', driver_name: 'E', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  await service.saveEntry({ bus_no: '01', kind: 'Repair', date_in: '2026-10-20', date_out: '2026-10-20', problem_reported: 'x', total_cost: 1000, lines: [{ category: 'Brakes' }] });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-21', amount: 4000, category: 'Driver beta' });
  await service.saveExpense({ bus_no: '01', report_date: '2026-10-21', amount: 500 });
  await service.saveExpense({ bus_no: '02', report_date: '2026-10-21', amount: 300, category: 'Road tax' });
  const fleet = await service.getFleet();
  assert.equal(fleet.buses.find((b) => b.bus_no === '01').spent_year, 5500);
  assert.equal(fleet.buses.find((b) => b.bus_no === '01').spent_since_service, 1000);
  assert.equal(fleet.summary.spendYear, 5800);
  const bus = await service.getBus('01');
  assert.equal(bus.facts.spent_year, 5500);
  const daily = await service.getDailyReport('2026-10-01', '2026-10-23');
  assert.equal(daily.summary.expenses, 5800);
});

test('several lines of one category, or several bills on one day, are one visit and not a repeat', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '04', active: true }] });
  const service = createService(storage, { today: () => '2026-11-18', user: 'test' });
  const bill = { bus_no: '04', kind: 'Repair', date_in: '2026-10-02', date_out: '2026-10-02' };
  const five = [100, 200, 270, 15, 120].map((amount) => ({ category: 'Under Chase', amount }));
  await service.saveEntry({ ...bill, total_cost: 705, lines: five });
  await service.saveEntry({ ...bill, total_cost: 850, lines: [{ category: 'Under Chase', amount: 850 }] });
  const r = await service.checkRepeat({ bus_no: '04', system: 'Under Chase', date_in: '2026-10-02', kind: 'Repair' });
  assert.equal(r.isRepeat, false);
  const again = await service.saveEntry({ ...bill, total_cost: 300, lines: [{ category: 'Under Chase', amount: 300 }] });
  assert.ok(again.entry_id);
  const row = (await service.getRepeats()).matrix.find((x) => x.bus_no === '04');
  assert.equal(row.counts[row.counts.length ? (await service.getRepeats()).systems.indexOf('Under Chase') : 0], 3);
  // two earlier days is a genuine repeat
  await service.saveEntry({ ...bill, date_in: '2026-10-09', date_out: '2026-10-09', total_cost: 100, lines: [{ category: 'Under Chase' }] });
  const later = await service.checkRepeat({ bus_no: '04', system: 'Under Chase', date_in: '2026-10-20', kind: 'Repair' });
  assert.deepEqual([later.isRepeat, later.count], [true, 2]);
});

test('a bill history title lists each category once', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '08', active: true }] });
  const service = createService(storage, { today: () => '2026-11-18', user: 'test' });
  const bill = { bus_no: '08', kind: 'Repair', date_in: '2026-10-02', date_out: '2026-10-02', total_cost: 600 };
  const a = await service.saveEntry({ ...bill, lines: [100, 200, 300].map((amount) => ({ category: 'Under Chase', amount })) });
  const b = await service.saveEntry({ ...bill, lines: [{ category: 'Under Chase', amount: 100 }, { category: 'Electrical Charges', amount: 200 }, { category: 'Under Chase', amount: 300 }] });
  const history = (await service.getBus('08')).entries;
  assert.equal(history.find((x) => x.entry_id === a.entry_id).title, 'Under Chase');
  assert.equal(history.find((x) => x.entry_id === b.entry_id).title, 'Under Chase + Electrical Charges');
});

test('a bus document can be added and removed, and an insurance, F.C or road tax expense sets the new valid-until date', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true }] });
  const service = createService(storage, { today: () => '2026-11-18', user: 'test' });
  const docs = async () => (await service.getBus('01')).documents;
  const insurance = async () => (await service.getBus('01')).facts.insurance_until;
  assert.equal(await insurance(), '');
  await service.addBusDocument('01', { doc_type: 'Insurance', doc_number: 'POL-1', valid_until: '2026-12-01' });
  assert.equal(await insurance(), '2026-12-01');
  assert.deepEqual((await docs()).map((x) => [x.doc_type, x.state]), [['Insurance', 'soon']]);
  await assert.rejects(service.addBusDocument('01', { doc_type: 'Lunch', valid_until: '2027-01-01' }), /type of document/);
  await assert.rejects(service.addBusDocument('01', { doc_type: 'Insurance', valid_until: '' }), /valid-until/);
  // paying the premium needs the new date, and sets it
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-11-18', amount: 30000, category: 'Insurance' }), /valid-until date for the insurance/);
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-11-18', amount: 30000, category: 'Insurance', valid_until: '2026-11-01' }), /after the date/);
  const r = await service.saveExpense({ bus_no: '01', report_date: '2026-11-18', amount: 30000, category: 'Insurance', valid_until: '2027-11-30', doc_number: 'POL-2' });
  assert.deepEqual([r.doc_type, r.valid_until], ['Insurance', '2027-11-30']);
  assert.equal(await insurance(), '2027-11-30');
  assert.equal((await docs()).length, 2);
  // F.C is required too; road tax is optional
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-11-18', amount: 900, category: 'F.C - expense' }), /fitness certificate/);
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-18', amount: 5000, category: 'Road tax' });
  assert.equal((await service.getBus('01')).facts.fitness_until, '');
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-18', amount: 900, category: 'F.C - expense', valid_until: '2027-05-01' });
  assert.equal((await service.getBus('01')).facts.fitness_until, '2027-05-01');
  // a wrong entry can be removed
  await service.removeBusDocument('01', { doc_type: 'Insurance', valid_until: '2027-11-30', doc_number: 'POL-2' });
  assert.equal(await insurance(), '2026-12-01');
  await assert.rejects(service.removeBusDocument('01', { doc_type: 'Insurance', valid_until: '2027-11-30', doc_number: 'POL-2' }), /not found/);
});

test('monthly expenses are totalled per bus and month, split by category', async () => {
  const storage = memoryStorage({
    Buses: [
      { bus_no: '01', active: true, status: 'On route' },
      { bus_no: '02', active: true, status: 'On route' },
    ],
    'Daily reports': [{ report_id: 'D1', report_date: '2026-10-05', bus_no: '01', income_collected: 0, expenses: 500 }],
    'Expense items': [
      { expense_id: 'X1', expense_date: '2026-10-09', bus_no: '01', category: 'Diesel / petrol', amount: 2000 },
      { expense_id: 'X2', expense_date: '2026-11-02', bus_no: '02', category: 'Diesel / petrol', amount: 700 },
      { expense_id: 'X3', expense_date: '2025-10-02', bus_no: '02', category: 'Diesel / petrol', amount: 900 },
      { expense_id: 'X4', expense_date: '2027-02-14', bus_no: '01', category: 'Diesel / petrol', amount: 100 }, // February 2027 is in the academic year 2026-27
      { expense_id: 'X5', expense_date: '2026-03-31', bus_no: '02', category: 'Diesel / petrol', amount: 50 }, // and 31 March 2026 in 2025-26
    ],
  });
  const service = createService(storage, { today: () => '2026-11-19', user: 'test' });
  const r = await service.getMonthlyExpenses('2026');
  assert.equal(r.months.length, 12);
  assert.deepEqual([r.months[0].month, r.months[8].month, r.months[9].month, r.months[11].month], ['2026-04', '2026-12', '2027-01', '2027-03']); // April first, March last
  assert.equal(r.months[6].buses['01'].total, 2500); // October
  assert.equal(r.months[6].buses['01'].by_category['Diesel / petrol'], 2000);
  assert.equal(r.months[7].buses['02'].total, 700); // November
  assert.equal(r.months[6].buses['02'], undefined);
  assert.deepEqual(r.years, ['2026', '2025']);
  assert.equal(r.months[10].buses['01'].total, 100); // February
  assert.deepEqual(r.yearly.map((y) => [y.year, y.buses['01']?.total, y.buses['02']?.total]), [['2025', undefined, 950], ['2026', 2600, 700]]);
});

test('expense detail lists every expense of a bus in a period', async () => {
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }],
    'Daily reports': [{ report_id: 'D1', report_date: '2026-10-05', bus_no: '01', income_collected: 0, expenses: 500, notes: 'toll' }],
    'Expense items': [
      { expense_id: 'X1', expense_date: '2026-10-09', bus_no: '01', category: 'Diesel / petrol', amount: 2000, note: 'full tank' },
      { expense_id: 'X2', expense_date: '2026-10-10', bus_no: '02', category: 'Diesel / petrol', amount: 700 },
      { expense_id: 'X3', expense_date: '2026-11-02', bus_no: '01', category: 'Diesel / petrol', amount: 900 },
    ],
  });
  const service = createService(storage, { today: () => '2026-11-19', user: 'test' });
  const one = await service.getExpenseDetail('01', '2026-10-01', '2026-10-31');
  assert.deepEqual(one.items.map((i) => [i.date, i.category, i.amount, i.source]), [['2026-10-05', 'Daily running', 500, 'Daily report'], ['2026-10-09', 'Diesel / petrol', 2000, 'Expense']]);
  assert.equal(one.total, 2500);
  assert.equal((await service.getExpenseDetail('', '2026-10-01', '2026-10-31')).total, 3200);
  await assert.rejects(service.getExpenseDetail('99', '2026-10-01', '2026-10-31'), /not active or does not exist/);
});

test('a bus timetable: trips with their stops and km, each change logged', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'Driver A', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-11-19', user: 'test' });
  const shape = async (bus = '01') => (await service.getTimetable(bus)).trips.map((t) => [t.trip_number, t.stops.map((x) => x.stop)]);

  // stops go to the last trip (trip 1 to begin with); "new" starts the next trip
  const a = await service.addStop('01', { stop: 'Valaiyur', pickup_time: '07:40', drop_time: '17:10', students: '2' });
  const b = await service.addStop('01', { stop: ' Sriperamputhur ', pickup_time: '07:50', drop_time: '17:00', students: 12 });
  const c = await service.addStop('01', { stop: 'School', pickup_time: '09:00', drop_time: '16:00' });
  assert.deepEqual(await shape(), [[1, ['Valaiyur', 'Sriperamputhur', 'School']]]);
  const d = await service.addStop('01', { stop: 'Mavalingai', pickup_time: '08:50', trip_number: 'new' });
  await service.addStop('01', { stop: 'School', pickup_time: '09:05', trip_number: 2 });
  let t = await service.getTimetable('01');
  assert.deepEqual(await shape(), [[1, ['Valaiyur', 'Sriperamputhur', 'School']], [2, ['Mavalingai', 'School']]]);
  assert.equal(t.driver_name, 'Driver A');
  assert.equal(t.stop_count, 5);
  assert.equal(t.total_students, 14);
  assert.equal(t.trips[0].students, 14);
  assert.deepEqual((await service.getTimetable('02')).trips, []); // another bus's timetable is separate

  // km are per trip: morning and evening totals
  assert.deepEqual(t.trips.map((x) => [x.morning_km, x.evening_km]), [['', ''], ['', '']]);
  const km = await service.setTripKm('01', 1, { morning_km: '29', evening_km: '29.5' });
  assert.equal(km.changed, true);
  assert.equal((await service.setTripKm('01', 1, { morning_km: 29, evening_km: 29.5 })).changed, false);
  await service.setTripKm('01', '2', { morning_km: 10, evening_km: '' });
  t = await service.getTimetable('01');
  assert.deepEqual(t.trips.map((x) => [x.morning_km, x.evening_km]), [[29, 29.5], [10, '']]);
  await assert.rejects(service.setTripKm('01', 1, { morning_km: -3 }), /Morning km must be/);
  await assert.rejects(service.setTripKm('01', 1, { evening_km: 'abc' }), /Evening km must be/);
  await assert.rejects(service.setTripKm('01', 7, { morning_km: 3 }), /no trip 7/);

  // a stop's place on the map: both coordinates or neither, the radius defaults to 100 m, and a save without them leaves them alone
  const placed = await service.updateStop(a.stop_id, { stop: 'Valaiyur', pickup_time: '07:40', drop_time: '17:10', students: 2, latitude: '12.9716', longitude: '80.2209', radius_m: '' });
  assert.deepEqual([placed.latitude, placed.longitude, placed.radius_m], [12.9716, 80.2209, 100]);
  await service.updateStop(a.stop_id, { stop: 'Valaiyur', pickup_time: '07:40', drop_time: '17:10', students: 2 });
  assert.equal((await service.getTimetable('01')).trips[0].stops[0].latitude, 12.9716);
  await assert.rejects(service.updateStop(a.stop_id, { stop: 'Valaiyur', latitude: '12.9' }), /both the latitude and the longitude/);
  await assert.rejects(service.updateStop(a.stop_id, { stop: 'Valaiyur', latitude: '120', longitude: '80' }), /Latitude must be/);
  await service.updateStop(a.stop_id, { stop: 'Valaiyur', pickup_time: '07:40', drop_time: '17:10', students: 2, latitude: '', longitude: '', radius_m: '' });
  assert.equal((await service.getTimetable('01')).trips[0].stops[0].latitude, '');

  // insert at a position, move a stop within its trip, and move one to another trip
  await service.addStop('01', { stop: 'Edhumalai', pickup_time: '08:00', trip_number: 1, stop_order: 3 });
  assert.deepEqual(await shape(), [[1, ['Valaiyur', 'Sriperamputhur', 'Edhumalai', 'School']], [2, ['Mavalingai', 'School']]]);
  const r = await service.updateStop(a.stop_id, { stop: 'Valaiyur', pickup_time: '07:35', drop_time: '17:10', students: 3, stop_order: 4 });
  assert.equal(r.changed, true);
  assert.deepEqual(await shape(), [[1, ['Sriperamputhur', 'Edhumalai', 'School', 'Valaiyur']], [2, ['Mavalingai', 'School']]]);
  await service.updateStop(b.stop_id, { stop: 'Sriperamputhur', pickup_time: '07:51', drop_time: '17:00', students: 12, stop_order: '' }); // blank keeps its place
  assert.equal((await service.getTimetable('01')).trips[0].stops[0].pickup_time, '07:51');
  await service.updateStop(d.stop_id, { stop: 'Mavalingai', pickup_time: '08:50', trip_number: 1 }); // to trip 1, at its end
  t = await service.getTimetable('01');
  assert.deepEqual(t.trips.map((x) => [x.trip_number, x.stops.map((y) => [y.stop_order, y.stop])]), [
    [1, [[1, 'Sriperamputhur'], [2, 'Edhumalai'], [3, 'School'], [4, 'Valaiyur'], [5, 'Mavalingai']]],
    [2, [[1, 'School']]],
  ]);

  await service.removeStop(c.stop_id);
  assert.deepEqual((await shape())[0], [1, ['Sriperamputhur', 'Edhumalai', 'Valaiyur', 'Mavalingai']]);
  await assert.rejects(service.removeStop(c.stop_id), /not found/);

  // removing a whole trip moves the later trips up
  await service.addStop('01', { stop: 'Kunnumedu', trip_number: 'new' });
  await service.setTripKm('01', 3, { morning_km: 6, evening_km: 6 });
  await service.removeTrip('01', 2);
  t = await service.getTimetable('01');
  assert.deepEqual(t.trips.map((x) => [x.trip_number, x.stops.map((y) => y.stop), x.morning_km]), [[1, ['Sriperamputhur', 'Edhumalai', 'Valaiyur', 'Mavalingai'], 29], [2, ['Kunnumedu'], 6]]);
  await assert.rejects(service.removeTrip('01', 9), /no trip 9/);

  const log = storage.tables['Change log'].filter((x) => x.tab === 'Bus stops').map((x) => x.action);
  assert.ok(log.includes('Added') && log.includes('Edited') && log.includes('Removed'));
});

test('timetable stops are checked', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-11-19', user: 'test' });
  await assert.rejects(service.addStop('01', { stop: '  ' }), /stop name/);
  await assert.rejects(service.addStop('01', { stop: 'X', pickup_time: '7:40' }), /Pickup time must be a time/);
  await assert.rejects(service.addStop('01', { stop: 'X', drop_time: '25:00' }), /Drop time must be a time/);
  await assert.rejects(service.addStop('01', { stop: 'X', students: -1 }), /Students must be/);
  await assert.rejects(service.addStop('01', { stop: 'X', students: 2.5 }), /Students must be/);
  await assert.rejects(service.addStop('99', { stop: 'X' }), /not active or does not exist/);
  await assert.rejects(service.getTimetable('99'), /not active or does not exist/);
  assert.deepEqual((await service.getTimetable('01')).trips, []); // nothing was saved by the failed adds
});

test('a whole timetable can be loaded at once, only for a bus that has none, and all or nothing', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-11-19', user: 'import' });
  const trips = [
    { stops: [{ stop: 'Valaiyur', pickup_time: '07:40', drop_time: '17:10', students: 2 }, { stop: 'SCHOOL', pickup_time: '09:00', drop_time: '16:00', students: '' }], morning_km: 29, evening_km: 29 },
    { stops: [{ stop: 'Mavalingai', pickup_time: '08:50', drop_time: '16:10', students: 36 }], morning_km: 10, evening_km: '' },
  ];
  assert.deepEqual(await service.loadTimetable('01', trips), { trips: 2, stops: 3 });
  const t = await service.getTimetable('01');
  assert.deepEqual(t.trips.map((x) => [x.trip_number, x.stops.map((y) => [y.stop_order, y.stop]), x.morning_km, x.evening_km]), [[1, [[1, 'Valaiyur'], [2, 'SCHOOL']], 29, 29], [2, [[1, 'Mavalingai']], 10, '']]);
  assert.equal(t.total_students, 38);
  assert.equal(storage.tables['Change log'].filter((l) => l.tab === 'Bus stops').length, 1);
  await assert.rejects(service.loadTimetable('01', trips), /already has a timetable/);
  await assert.rejects(service.loadTimetable('99', trips), /not active or does not exist/);
  // a bad stop in any trip saves nothing for the bus
  await assert.rejects(service.loadTimetable('02', [trips[0], { stops: [{ stop: 'X', pickup_time: '7:40' }] }]), /Pickup time must be a time/);
  assert.deepEqual((await service.getTimetable('02')).trips, []);
  // editing still works on a loaded timetable
  await service.addStop('01', { stop: 'Extra', trip_number: 1 });
  assert.equal((await service.getTimetable('01')).trips[0].stops.length, 3);
});

// ---------- fuel records, mileage and the diesel price list

function fuelSetup() {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  return { storage, service: createService(storage, { today: () => '2026-11-30', user: 'test' }) };
}

test('a refuelling is priced from the dated diesel price list and posted as a Diesel expense', async () => {
  const { storage, service } = fuelSetup();
  await service.addDieselPrice({ effective_from: '2026-10-01', price_per_litre: '90' });
  await service.addDieselPrice({ effective_from: '2026-11-15', price_per_litre: 95.5 });
  const a = await service.addFuel('01', { fuel_date: '2026-10-20', litres: '40', station: ' HP  Pump ', bill_no: 'B-7' }); // 40 x 90
  assert.deepEqual([a.price_per_litre, a.amount, a.station, a.bill_no, a.record_type, a.full_tank], [90, 3600, 'HP Pump', 'B-7', 'Refuelling', false]);
  const b = await service.addFuel('01', { fuel_date: '2026-11-20', litres: 10 }); // the later price applies from its date
  assert.deepEqual([b.price_per_litre, b.amount], [95.5, 955]);
  const c = await service.addFuel('01', { fuel_date: '2026-11-21', litres: 20, amount: 2000 }); // a bill total overrides; the price is worked back
  assert.deepEqual([c.price_per_litre, c.amount], [100, 2000]);
  const d = await service.addFuel('01', { fuel_date: '2026-11-22', litres: 10, price_per_litre: 92 }); // a typed price
  assert.equal(d.amount, 920);
  // each refuelling is a Diesel expense on its date, so the reports count it
  assert.deepEqual(storage.tables['Expense items'].map((x) => [x.expense_date, x.category, x.amount, x.fuel_id ? 'linked' : '']), [['2026-10-20', 'Diesel / petrol', 3600, 'linked'], ['2026-11-20', 'Diesel / petrol', 955, 'linked'], ['2026-11-21', 'Diesel / petrol', 2000, 'linked'], ['2026-11-22', 'Diesel / petrol', 920, 'linked']]);
  assert.equal((await service.getDailyReport('2026-11-20', '2026-11-20', '01')).summary.by_category['Diesel / petrol'], 955);
  const detail = await service.getExpenseDetail('01', '2026-10-01', '2026-10-31');
  assert.equal(detail.items[0].source, 'Fuel record');
});

test('fuel records are checked', async () => {
  const { service } = fuelSetup();
  await assert.rejects(service.addFuel('01', { litres: 10, amount: 900, record_type: 'Weekly' }), /Refuelling or Interval/);
  await assert.rejects(service.addFuel('01', { litres: '', amount: 900 }), /litres of diesel/);
  await assert.rejects(service.addFuel('01', { litres: 5000, amount: 900 }), /litres of diesel/);
  await assert.rejects(service.addFuel('01', { litres: 10 }), /No diesel price is saved for 2026-11-30/); // nothing to price it with
  await assert.rejects(service.addFuel('01', { litres: 10, amount: 900, fuel_date: '2026-12-25' }), /not in the future/);
  await assert.rejects(service.addFuel('01', { litres: 10, amount: 900, full_tank: true, fuel_date: '' }), /full-tank fill needs it/);
  await assert.rejects(service.addFuel('01', { litres: 10, amount: 900, full_tank: true, fuel_date: '2026-11-20', odometer_km: '0' }), /odometer reading/);
  await assert.rejects(service.addFuel('99', { litres: 10, amount: 900 }), /not active or does not exist/);
  await assert.rejects(service.addDieselPrice({ effective_from: 'x', price_per_litre: 90 }), /date the price starts/);
  await assert.rejects(service.addDieselPrice({ effective_from: '2026-11-01', price_per_litre: 0 }), /price per litre/);
  assert.equal((await service.getFuel('01')).records.length, 0); // nothing was saved by the failed ones
  const blankDate = await service.addFuel('01', { litres: 10, amount: 900, fuel_date: '' }); // a blank date on a plain fill means today
  assert.equal(blankDate.fuel_date, '2026-11-30');
  assert.equal((await service.addFuel('01', { litres: 10, amount: 900, odometer_km: 0 })).odometer_km, ''); // 0 means "not entered"
});

test('mileage is worked out between full-tank fills, counting the partial fills in between', async () => {
  const { service } = fuelSetup();
  const fill = (date, litres, odo, full, extra = {}) => service.addFuel('01', { fuel_date: date, litres, odometer_km: odo, full_tank: full, amount: litres * 90, ...extra });
  await fill('2026-11-01', 50, 10000, true); // the first full tank: nothing to compare with yet
  await fill('2026-11-05', 20, '', false); // a partial fill in between
  await fill('2026-11-09', 30, 10500, true); // 500 km on 20 + 30 litres = 10 km/l
  await fill('2026-11-15', 40, 10900, true); // 400 km on 40 litres = 10 km/l
  await fill('2026-11-25', 50, 11250, true); // 350 km on 50 litres = 7 km/l
  const f = await service.getFuel('01');
  assert.deepEqual(f.records.map((r) => [r.fuel_date, r.mileage ?? null]), [['2026-11-25', 7], ['2026-11-15', 10], ['2026-11-09', 10], ['2026-11-05', null], ['2026-11-01', null]]); // newest first
  assert.equal(f.records[0].interval_km, 350);
  assert.equal(f.records[2].interval_litres, 50);
  assert.equal(f.summary.last_mileage, 7);
  assert.equal(f.summary.average_mileage, 8.93); // 1250 km on 140 litres
  assert.equal(f.summary.intervals, 3);
  assert.equal(f.summary.litres, 190);
  assert.equal(f.summary.amount, 17100);
  assert.equal((await service.getFuel('02')).records.length, 0); // another bus's records are separate
});

test('an Interval record counts for mileage only: it is not posted as an expense', async () => {
  const { storage, service } = fuelSetup();
  await service.addFuel('01', { fuel_date: '2026-11-01', litres: 40, odometer_km: 5000, full_tank: true, amount: 3600 });
  const interval = await service.addFuel('01', { record_type: 'Interval', fuel_date: '2026-11-10', litres: 36, odometer_km: 5360 }); // no price needed, full tank is implied
  assert.equal(interval.full_tank, true);
  assert.equal(interval.amount, '');
  assert.equal(storage.tables['Expense items'].length, 1);
  const f = await service.getFuel('01');
  assert.equal(f.records[0].mileage, 10); // 360 km on 36 litres
  assert.equal(f.summary.amount, 3600);
  assert.equal(f.summary.litres, 40);
});

test('editing and removing a fuel record keeps its expense in step, and the price list can change', async () => {
  const { storage, service } = fuelSetup();
  const r = await service.addFuel('01', { fuel_date: '2026-11-10', litres: 40, amount: 3600 });
  const out = await service.updateFuel(r.fuel_id, { fuel_date: '2026-11-11', litres: 40, amount: 3800, station: 'IOC' });
  assert.equal(out.changed, true);
  let live = storage.tables['Expense items'].filter((x) => x.record_status !== 'Removed');
  assert.deepEqual(live.map((x) => [x.expense_date, x.amount]), [['2026-11-11', 3800]]); // moved to the new date and amount, not doubled
  assert.equal((await service.updateFuel(r.fuel_id, { fuel_date: '2026-11-11', litres: 40, amount: 3800, station: 'IOC' })).changed, false);
  await assert.rejects(service.updateFuel('F-nope', { litres: 1, amount: 1 }), /not found/);
  // turning it into an interval record takes the expense away
  await service.updateFuel(r.fuel_id, { record_type: 'Interval', fuel_date: '2026-11-11', litres: 40, odometer_km: 1000 });
  assert.equal(storage.tables['Expense items'].filter((x) => x.record_status !== 'Removed').length, 0);
  await service.updateFuel(r.fuel_id, { record_type: 'Refuelling', fuel_date: '2026-11-11', litres: 40, amount: 3800 });
  assert.equal(storage.tables['Expense items'].filter((x) => x.record_status !== 'Removed').length, 1);
  await service.removeFuel(r.fuel_id);
  live = storage.tables['Expense items'].filter((x) => x.record_status !== 'Removed');
  assert.equal(live.length, 0);
  assert.equal((await service.getFuel('01')).records.length, 0);
  await assert.rejects(service.removeFuel(r.fuel_id), /not found/);
  const log = storage.tables['Change log'].filter((x) => x.tab === 'Fuel records').map((x) => x.action);
  assert.ok(log.includes('Added') && log.includes('Edited') && log.includes('Removed'));

  // one price per start date: a new price for the same date replaces it; prices can be removed
  await service.addDieselPrice({ effective_from: '2026-11-01', price_per_litre: 90 });
  await service.addDieselPrice({ effective_from: '2026-11-01', price_per_litre: 91 });
  await service.addDieselPrice({ effective_from: '2026-11-20', price_per_litre: 93 });
  assert.deepEqual((await service.getFuel('01')).prices, [{ effective_from: '2026-11-20', price_per_litre: 93 }, { effective_from: '2026-11-01', price_per_litre: 91 }]);
  await service.removeDieselPrice('2026-11-20');
  assert.equal((await service.getFuel('01')).prices.length, 1);
  await assert.rejects(service.removeDieselPrice('2026-11-20'), /not found/);
});

test('every odometer reading gives a mileage: verified between full tanks, an estimate otherwise', async () => {
  const { service } = fuelSetup();
  const fill = (date, litres, odo, full) => service.addFuel('01', { fuel_date: date, litres, odometer_km: odo, full_tank: full, amount: litres * 90 });
  await fill('2026-11-01', 40, 10000, false); // first reading: nothing to compare with
  await fill('2026-11-06', 30, 10270, false); // 270 km on 30 litres, but the tank was not marked full: an estimate
  await fill('2026-11-12', 20, '', false); // no odometer: its litres count toward the next reading
  await fill('2026-11-15', 30, 10520, false); // 250 km on 20 + 30 litres
  let f = await service.getFuel('01');
  assert.deepEqual(f.records.map((r) => [r.fuel_date, r.mileage ?? null, r.est_mileage ?? null]), [['2026-11-15', null, 5], ['2026-11-12', null, null], ['2026-11-06', null, 9], ['2026-11-01', null, null]]);
  assert.equal(f.records[0].est_km, 250);
  assert.equal(f.records[0].est_litres, 50);
  assert.deepEqual([f.summary.estimated, f.summary.average_mileage, f.summary.last_mileage, f.summary.intervals], [true, 6.5, 5, 2]); // 520 km on 80 litres
  // two full-tank readings give a verified mileage, which replaces the estimates and becomes the average
  await fill('2026-11-20', 40, 10900, true);
  await fill('2026-11-27', 38, 11300, true); // 400 km on 38 litres
  f = await service.getFuel('01');
  assert.equal(f.records[0].mileage, 10.53);
  assert.equal(f.records[0].est_mileage, undefined);
  assert.deepEqual([f.summary.estimated, f.summary.average_mileage, f.summary.last_mileage, f.summary.intervals], [false, 10.53, 10.53, 1]);
});

test('the fuel and mileage report adds up each bus for a period, using the odometer readings', async () => {
  const { service } = fuelSetup();
  const fill = (bus, date, litres, odo, full, amount) => service.addFuel(bus, { fuel_date: date, litres, odometer_km: odo, full_tank: full, amount });
  await fill('01', '2026-10-28', 40, 10000, true, 3600); // before the period: it starts the interval
  await fill('01', '2026-11-05', 25, 10250, true, 2250); // 250 km on 25 litres = 10 km/L
  await fill('01', '2026-11-20', 30, 10550, true, 2850); // 300 km on 30 litres = 10 km/L
  await fill('02', '2026-11-10', 20, 5000, false, 1900); // bus 02: one reading, no mileage yet
  const r = await service.getFuelReport('2026-11-01', '2026-11-30');
  const one = r.buses.find((b) => b.bus_no === '01');
  assert.deepEqual([one.fills, one.litres, one.amount, one.avg_price, one.km, one.mileage, one.estimated, one.cost_per_km], [2, 55, 5100, 92.73, 550, 10, false, 9.27]);
  const two = r.buses.find((b) => b.bus_no === '02');
  assert.deepEqual([two.fills, two.litres, two.amount, two.mileage, two.km], [1, 20, 1900, '', 0]);
  assert.deepEqual([r.totals.fills, r.totals.litres, r.totals.amount, r.totals.km, r.totals.mileage], [3, 75, 7000, 550, 10]);
  // a period that holds no fills is empty, and a single bus can be asked for
  const none = await service.getFuelReport('2026-09-01', '2026-09-30');
  assert.deepEqual([none.totals.fills, none.totals.litres, none.totals.mileage], [0, 0, '']);
  assert.deepEqual((await service.getFuelReport('2026-11-01', '2026-11-30', '02')).buses.map((b) => b.bus_no), ['02']);
  await assert.rejects(service.getFuelReport('2026-11-30', '2026-11-01'), /on or before/);
  await assert.rejects(service.getFuelReport('x', 'y'), /valid start and end/);
  await assert.rejects(service.getFuelReport('2026-11-01', '2026-11-30', '99'), /not active or does not exist/);
});

// ---------- outpasses

function outpassSetup(now = '2026-11-30') {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: false, status: 'On route' }] });
  return { storage, service: createService(storage, { today: () => now, user: 'test' }) };
}
const OUT = { out_date: '2026-12-05', out_time: '16:30', return_date: '2026-12-05', return_time: '18:00', reason: ' Parent  meeting at the district office ' };

test('an outpass is saved with a number, listed newest first, and can be edited and removed', async () => {
  const { storage, service } = outpassSetup();
  const a = await service.addOutpass({ ...OUT, bus_no: '01' });
  const b = await service.addOutpass({ ...OUT, out_date: '2026-12-06', return_date: '2026-12-06', other_vehicle: '  TN 49  AB 1234 ', return_time: '' });
  assert.deepEqual([a.pass_no, b.pass_no, a.status, a.vehicle, b.vehicle, a.reason], ['OP-0001', 'OP-0002', 'Out', 'Bus 01', 'TN 49 AB 1234', 'Parent meeting at the district office']);
  assert.deepEqual((await service.listOutpasses()).map((x) => x.pass_no), ['OP-0002', 'OP-0001']); // newest first
  const edit = await service.updateOutpass(a.outpass_id, { ...OUT, bus_no: '', other_vehicle: 'Hired van', reason: 'Bank work' });
  assert.deepEqual([edit.changed, edit.vehicle, edit.reason], [true, 'Hired van', 'Bank work']);
  assert.equal((await service.updateOutpass(a.outpass_id, { ...OUT, bus_no: '', other_vehicle: 'Hired van', reason: 'Bank work' })).changed, false);
  await service.removeOutpass(a.outpass_id);
  assert.deepEqual((await service.listOutpasses()).map((x) => x.pass_no), ['OP-0002']);
  const c = await service.addOutpass(OUT); // numbers are not reused after a removal
  assert.equal(c.pass_no, 'OP-0003');
  await assert.rejects(service.removeOutpass(a.outpass_id), /not found/);
  await assert.rejects(service.updateOutpass('O-nope', OUT), /not found/);
  const log = storage.tables['Change log'].filter((x) => x.tab === 'Outpasses').map((x) => x.action);
  assert.ok(log.includes('Added') && log.includes('Edited') && log.includes('Removed'));
});

test('an outpass is checked', async () => {
  const { service } = outpassSetup();
  await assert.rejects(service.addOutpass({ ...OUT, out_date: '' }), /date of the outpass/);
  await assert.rejects(service.addOutpass({ ...OUT, out_time: '4pm' }), /departure time/);
  await assert.rejects(service.addOutpass({ ...OUT, return_date: '' }), /expected return date/);
  await assert.rejects(service.addOutpass({ ...OUT, return_time: '25:00' }), /expected return time/);
  await assert.rejects(service.addOutpass({ ...OUT, return_time: '15:00' }), /cannot be before the departure/);
  await assert.rejects(service.addOutpass({ ...OUT, return_date: '2026-12-04' }), /cannot be before the departure/);
  await assert.rejects(service.addOutpass({ ...OUT, reason: '  ' }), /reason/);
  await assert.rejects(service.addOutpass({ ...OUT, reason: 'x'.repeat(501) }), /500 characters/);
  await assert.rejects(service.addOutpass({ ...OUT, bus_no: '01', other_vehicle: 'TN 1' }), /not both/);
  await assert.rejects(service.addOutpass({ ...OUT, bus_no: '99' }), /active school vehicle/);
  await assert.rejects(service.addOutpass({ ...OUT, bus_no: '02' }), /active school vehicle/); // a retired bus
  assert.deepEqual(await service.listOutpasses(), []); // nothing was saved by the failed ones
  const noVehicle = await service.addOutpass(OUT); // a vehicle is optional
  assert.equal(noVehicle.vehicle, '');
  const noReturnTime = await service.addOutpass({ ...OUT, return_time: '' }); // and so is the return time
  assert.equal(noReturnTime.return_time, '');
});

test('a vehicle that is back is marked returned; one still out past its return time is overdue', async () => {
  const early = outpassSetup('2026-12-05'); // the day of the outing, return expected the next day: not overdue
  const p = await early.service.addOutpass({ ...OUT, return_date: '2026-12-06' });
  assert.equal(p.overdue, false);
  const { storage, service } = outpassSetup('2026-12-06'); // the next day
  storage.tables.Outpasses.push({ outpass_id: 'O-1', pass_no: 'OP-0001', ...OUT, bus_no: '01', status: 'Out', record_status: 'Active' });
  let [one] = await service.listOutpasses();
  assert.deepEqual([one.status, one.overdue], ['Out', true]);
  const back = await service.returnOutpass('O-1', { returned_at: '2026-12-05 17:45' });
  assert.deepEqual([back.status, back.returned_at, back.overdue], ['Returned', '2026-12-05 17:45', false]);
  [one] = await service.listOutpasses();
  assert.equal(one.overdue, false);
  await assert.rejects(service.returnOutpass('O-1', {}), /already marked as returned/);
  await assert.rejects(service.returnOutpass('O-nope', {}), /not found/);
  storage.tables.Outpasses.push({ outpass_id: 'O-2', pass_no: 'OP-0002', ...OUT, status: 'Out', record_status: 'Active' });
  await assert.rejects(service.returnOutpass('O-2', { returned_at: '2026-12-05 10:00' }), /before the departure/);
  await assert.rejects(service.returnOutpass('O-2', { returned_at: 'yesterday' }), /date and time/);
  assert.equal((await service.returnOutpass('O-2', {})).status, 'Returned'); // no time given: now
});

test('the fleet page shows each bus\'s cost per student: this year\'s total expenses / the students in its timetable', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }, { bus_no: '03', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.loadTimetable('01', [
    { stops: [{ stop: 'A', students: 10 }, { stop: 'B', students: 20 }, { stop: 'SCHOOL', students: '' }], morning_km: 20, evening_km: 20 },
    { stops: [{ stop: 'C', students: 10 }], morning_km: 5, evening_km: 5 },
  ]);
  await service.loadTimetable('03', [{ stops: [{ stop: 'D', students: '' }], morning_km: '', evening_km: '' }]); // a timetable without counts
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Driver beta', amount: 6000 });
  await service.addFuel('01', { fuel_date: '2026-11-21', litres: 50, amount: 4500 });
  await service.saveEntry({ bus_no: '01', kind: 'Repair', date_in: '2026-11-22', date_out: '2026-11-22', problem_reported: 'x', total_cost: 1500, lines: [{ category: 'Brakes' }] });
  await service.saveExpense({ bus_no: '02', report_date: '2026-11-20', category: 'Driver beta', amount: 3000 });
  await service.removeStop((await service.getTimetable('01')).trips[0].stops[2].stop_id); // taking a stop off leaves the others
  const fleet = await service.getFleet();
  const row = (n) => fleet.buses.find((b) => b.bus_no === n);
  assert.deepEqual([row('01').students, row('01').spent_year, row('01').cost_per_student], [40, 12000, 300]); // 6000 + 4500 + 1500 over 40 students
  assert.deepEqual([row('02').students, row('02').cost_per_student], [0, '']); // no timetable: no figure, not a division by zero
  assert.deepEqual([row('03').students, row('03').cost_per_student], [0, '']); // stops without student counts
  await service.removeTrip('01', 2); // the later trip's 10 students go with it
  assert.deepEqual([(await service.getFleet()).buses[0].students, (await service.getFleet()).buses[0].cost_per_student], [30, 400]);
});

// ---------- fees collected from the students (termly): income on the date collected

function feeSetup(now = '2026-12-01') {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  return { storage, service: createService(storage, { today: () => now, user: 'test' }) };
}

test('fees collected are saved per bus with the date, listed newest first, and can be edited and removed', async () => {
  const { storage, service } = feeSetup();
  const a = await service.addFee('01', { collected_date: '2026-06-02', term: 'Term 1', amount: '40000', note: ' first  term ' });
  const b = await service.addFee('01', { collected_date: '2026-09-15', term: 'Term 2', amount: 38000.456 });
  await service.addFee('01', { collected_date: '2025-06-05', term: 'All terms', amount: 100000 }); // last year
  await service.addFee('02', { collected_date: '2026-06-03', amount: 5000 }); // another bus, and a term is optional
  assert.deepEqual([a.amount, a.note, a.term, b.amount], [40000, 'first term', 'Term 1', 38000.46]);
  const f = await service.getFees('01');
  assert.deepEqual(f.records.map((r) => r.collected_date), ['2026-09-15', '2026-06-02', '2025-06-05']);
  assert.deepEqual([f.summary.year, f.summary.year_total, f.summary.total, f.summary.count], ['2026-27', 78000.46, 178000.46, 3]); // this academic year's total counts the dates from 1 April 2026 to 31 March 2027 only
  assert.equal((await service.getFees('02')).records.length, 1);
  const edit = await service.updateFee(a.fee_id, { collected_date: '2026-06-02', term: 'Term 1', amount: 42000, note: 'first term' });
  assert.deepEqual([edit.changed, edit.amount], [true, 42000]);
  assert.equal((await service.updateFee(a.fee_id, { collected_date: '2026-06-02', term: 'Term 1', amount: 42000, note: 'first term' })).changed, false);
  await service.removeFee(b.fee_id);
  assert.equal((await service.getFees('01')).summary.year_total, 42000);
  await assert.rejects(service.removeFee(b.fee_id), /not found/);
  await assert.rejects(service.updateFee('E-nope', { collected_date: '2026-06-02', amount: 1 }), /not found/);
  const log = storage.tables['Change log'].filter((x) => x.tab === 'Fee collections').map((x) => x.action);
  assert.ok(log.includes('Added') && log.includes('Edited') && log.includes('Removed'));
});

test('fees are checked', async () => {
  const { service } = feeSetup();
  await assert.rejects(service.addFee('01', { collected_date: '', amount: 100 }), /date the money was collected/);
  await assert.rejects(service.addFee('01', { collected_date: '2026-12-25', amount: 100 }), /cannot be in the future/);
  await assert.rejects(service.addFee('01', { collected_date: '2026-06-02', term: 'Term 9', amount: 100 }), /Choose a term/);
  await assert.rejects(service.addFee('01', { collected_date: '2026-06-02', amount: '' }), /amount collected/);
  await assert.rejects(service.addFee('01', { collected_date: '2026-06-02', amount: 0 }), /amount collected/);
  await assert.rejects(service.addFee('01', { collected_date: '2026-06-02', amount: -5 }), /amount collected/);
  await assert.rejects(service.addFee('99', { collected_date: '2026-06-02', amount: 100 }), /not active or does not exist/);
  assert.deepEqual((await service.getFees('01')).records, []); // nothing saved by the failed ones
});

test('fees count as income in the report on the date collected, however the parents paid', async () => {
  const { service } = feeSetup('2026-12-01');
  // one family pays all three terms at the start of the year, another pays each term, another late
  await service.addFee('01', { collected_date: '2026-06-01', term: 'All terms', amount: 90000 });
  await service.addFee('01', { collected_date: '2026-06-01', term: 'Term 1', amount: 30000 }); // two payments on one day add up
  await service.addFee('01', { collected_date: '2026-09-14', term: 'Term 2', amount: 30000 });
  await service.addFee('01', { collected_date: '2026-11-29', term: 'Term 3', amount: 30000 }); // a Sunday: still counted
  await service.addFee('02', { collected_date: '2026-09-14', term: 'Term 2', amount: 20000 });
  await service.saveDailyReport({ report_date: '2026-09-14', bus_no: '01', driver_name: 'D', income_collected: 500, trips: [] }).catch(() => {}); // income typed for a bus day still adds
  await service.saveExpense({ bus_no: '01', report_date: '2026-09-14', category: 'Driver beta', amount: 1000 });
  const june = await service.getDailyReport('2026-06-01', '2026-06-01', '01');
  assert.deepEqual([june.buses[0].income_collected, june.buses[0].fee_income, june.summary.income_collected], [120000, 120000, 120000]);
  const sept = await service.getDailyReport('2026-09-14', '2026-09-14');
  assert.equal(sept.buses.find((b) => b.bus_no === '02').income_collected, 20000);
  assert.equal(sept.buses.find((b) => b.bus_no === '01').net_collection, sept.buses.find((b) => b.bus_no === '01').income_collected - 1000); // net = income - expenses
  const sunday = await service.getDailyReport('2026-11-29', '2026-11-29', '01'); // a Sunday is not listed unless something happened on it
  assert.deepEqual([sunday.buses.length, sunday.buses[0].income_collected], [1, 30000]);
  const year = await service.getDailyReport('2026-01-01', '2026-12-01', '01'); // the yearly report adds up the whole year
  assert.equal(year.summary.income_collected >= 180000, true);
  assert.equal(year.buses.reduce((a, b) => a + b.fee_income, 0), 180000);
});

test('the buses list carries each bus\'s last service and service status, which the fleet page no longer shows', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }, { bus_no: '03', active: false, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.saveEntry({ bus_no: '01', kind: 'Scheduled service', date_in: '2026-10-20', date_out: '2026-10-20', odometer_km: 50000, problem_reported: 'Routine', total_cost: 5000, lines: [{ category: 'Other' }] });
  const buses = await service.listBuses();
  const one = buses.find((b) => b.bus_no === '01');
  assert.equal(one.last_service, '2026-10-20');
  assert.equal(one.service.state === 'unknown', false);
  assert.ok('kmLeft' in one.service && 'daysLeft' in one.service && 'progress' in one.service);
  const two = buses.find((b) => b.bus_no === '02');
  assert.deepEqual([two.last_service, two.service.state], ['', 'unknown']); // no service recorded yet
  assert.equal(buses.find((b) => b.bus_no === '03').active, false); // retired buses are still listed
  assert.equal(buses.find((b) => b.bus_no === '01').route, ''); // the other fields are still there
  const fleet = await service.getFleet(); // the fleet data keeps its service figures (the Service due tile counts them)
  assert.equal(fleet.buses.find((b) => b.bus_no === '01').last_service, '2026-10-20');
});

test('the fleet page splits this year\'s spending into fuel, bus and driver expense, adding up to the total', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.addFuel('01', { fuel_date: '2026-11-10', litres: 40, amount: 3600 }); // fuel
  await service.addFuel('01', { fuel_date: '2026-11-20', litres: 30, amount: 2700 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-15', category: 'Driver weekly salary', amount: 3500 }); // driver
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-15', category: 'Driver beta', amount: 600 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-15', category: 'Cleaner weekly salary', amount: 2000 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-15', category: 'Cleaner beta', amount: 400 });
  await service.saveEntry({ bus_no: '01', kind: 'Repair', date_in: '2026-11-22', date_out: '2026-11-22', problem_reported: 'x', total_cost: 1500, lines: [{ category: 'Brakes' }] }); // bus
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-23', category: 'Road tax', amount: 800 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-24', amount: 150 }); // daily running (toll...)
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-25', category: 'Insurance', amount: 9000, valid_until: '2027-11-25' });
  storage.tables['Expense items'].push({ expense_id: 'X-old', bus_no: '01', expense_date: '2025-12-30', category: 'Diesel / petrol', amount: 5000, record_status: 'Active' }); // last year: not counted
  await service.saveExpense({ bus_no: '02', report_date: '2026-11-15', category: 'Driver beta', amount: 700 });
  const fleet = await service.getFleet();
  const one = fleet.buses.find((b) => b.bus_no === '01');
  assert.deepEqual([one.fuel_expense, one.driver_expense, one.bus_expense], [6300, 6650, 11300]); // driver includes daily running (150); bus is 1500 + 800 + 9000
  assert.equal(one.fuel_expense + one.driver_expense + one.bus_expense, one.spent_year); // the three add up to the total
  const two = fleet.buses.find((b) => b.bus_no === '02');
  assert.deepEqual([two.fuel_expense, two.driver_expense, two.bus_expense, two.spent_year], [0, 700, 0, 700]);
  assert.equal(fleet.summary.spendYear, one.spent_year + two.spent_year);
});

test('a bus day can be saved without any income: fees are entered under Fees collected', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  const saved = await service.saveDailyReport({
    report_date: '2026-11-30', bus_no: '01', driver_name: 'D', // no income_collected, no expenses
    trips: [{ origin: 'School', destination: 'Stop 1', scheduled_start: '07:00', actual_start: '07:00', scheduled_end: '08:00', actual_end: '07:58', planned_km: 42, start_odometer_km: 1000, end_odometer_km: 1042 }],
  });
  assert.equal(saved.bus_no, '01');
  assert.equal(storage.tables['Daily reports'][0].income_collected, 0);
  await service.addFee('01', { collected_date: '2026-11-30', term: 'Term 2', amount: 25000 });
  const r = await service.getDailyReport('2026-11-30', '2026-11-30', '01');
  assert.deepEqual([r.buses[0].income_collected, r.buses[0].fee_income], [25000, 25000]); // the fee is the income of the day
  await assert.rejects(service.saveDailyReport({ report_date: '2026-11-29', bus_no: '01', driver_name: 'D', income_collected: -5, trips: [] }), /zero or a positive/); // a typed value is still checked
});

test('Add a category: a bus adds its own expense name under driver, fuel or insurance / tax, and can then book to it', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Toll pass', amount: 100 }), /Choose an expense category/); // not yet a category
  const toll = await service.addExpenseCategory({ bus_no: '01', kind: 'driver', name: '  Parking   fee ' });
  assert.deepEqual([toll.name, toll.kind, toll.kind_label], ['Parking fee', 'driver', 'Driver expense']);
  await service.addExpenseCategory({ bus_no: '01', kind: 'fuel', name: 'Toll pass' });
  await service.addExpenseCategory({ bus_no: '01', kind: 'insurance_tax', name: 'Pollution test' });
  const lists = await service.getLists();
  assert.deepEqual(lists.expense_groups.map((g) => g.label), ['Driver expense', 'Insurance / tax']);
  assert.ok(lists.expense_groups[0].categories.includes('Daily running') && lists.expense_groups[1].categories.includes('Road tax') && lists.expense_groups[1].categories.includes('Green tax') && !lists.expense_groups[1].categories.includes('Tax'));
  assert.deepEqual(lists.custom_expense_categories.map((c) => [c.bus_no, c.name, c.kind]), [['01', 'Parking fee', 'driver'], ['01', 'Toll pass', 'fuel'], ['01', 'Pollution test', 'insurance_tax']]);
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Parking fee', amount: 100 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Toll pass', amount: 250 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Pollution test', amount: 900 });
  const one = (await service.getFleet()).buses.find((b) => b.bus_no === '01');
  assert.deepEqual([one.fuel_expense, one.driver_expense, one.bus_expense], [250, 100, 900]); // each lands in its own part of the fleet split
  await assert.rejects(service.saveExpense({ bus_no: '02', report_date: '2026-11-20', category: 'Toll pass', amount: 5 }), /Choose an expense category/); // another bus does not have it
  // refused: a repeat (any case), a built-in name, a bad kind, a short name, an unknown bus
  for (const [input, re] of [[{ bus_no: '01', kind: 'fuel', name: 'toll pass' }, /already/], [{ bus_no: '01', kind: 'driver', name: 'Driver beta' }, /already/], [{ bus_no: '01', kind: 'bills', name: 'Oil' }, /Choose Driver/], [{ bus_no: '01', kind: 'fuel', name: 'x' }, /2 to 40/], [{ bus_no: '09', kind: 'fuel', name: 'Oil' }, /active bus/]]) await assert.rejects(service.addExpenseCategory(input), re);
  assert.ok(storage.tables['Change log'].some((x) => x.tab === 'Expense categories' && x.new_value === 'Bus 01: Toll pass'));
});

test('the Buses list carries the latest FC, insurance and road tax dates of each bus', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.addBusDocument('01', { doc_type: 'Fitness certificate', valid_until: '2026-12-09' });
  await service.addBusDocument('01', { doc_type: 'Insurance', valid_until: '2027-01-01' });
  await service.addBusDocument('01', { doc_type: 'Insurance', valid_until: '2027-11-18' }); // the latest one counts
  await service.addBusDocument('01', { doc_type: 'Road tax', valid_until: '2027-03-30' });
  await service.addBusDocument('01', { doc_type: 'Permit', valid_until: '2031-05-19' });
  const [one, two] = await service.listBuses();
  assert.deepEqual([one.fc_until, one.insurance_until, one.tax_until, one.permit_until], ['2026-12-09', '2027-11-18', '2027-03-30', '2031-05-19']);
  assert.deepEqual([two.fc_until, two.insurance_until, two.tax_until, two.permit_until], ['', '', '', '']);
  assert.equal((await service.getBus('01')).facts.tax_until, '2027-03-30');
});

test('engine oil and brake oil are expenses entered under the Fuel expense tab and count as fuel', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  assert.deepEqual((await service.getLists()).oil_expense_categories, ['Engine oil', 'Brake oil', 'Distilled water', 'Acid', 'AdBlue']);
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Engine oil', amount: 1800 });
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-21', category: 'Brake oil', amount: 400 });
  const one = (await service.getFleet()).buses[0];
  assert.deepEqual([one.fuel_expense, one.driver_expense, one.bus_expense, one.spent_year], [2200, 0, 0, 2200]);
  await assert.rejects(service.addExpenseCategory({ bus_no: '01', kind: 'fuel', name: 'engine oil' }), /already/); // a built-in name cannot be added again
  const groups = (await service.getLists()).expense_groups;
  assert.ok(!groups.some((g) => g.categories.includes('Engine oil'))); // not offered in the driver or insurance / tax tabs
});

test('engine oil, brake oil and a bus\'s own fuel names are typed in the fuel record and saved with it', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.addExpenseCategory({ bus_no: '01', kind: 'fuel', name: 'Toll pass' });
  const saved = await service.addFuel('01', { fuel_date: '2026-11-20', litres: 40, amount: 3600, extras: { 'Engine oil': '1800', 'Brake oil': '', 'Toll pass': 250 } });
  assert.deepEqual(saved.extras, { 'Engine oil': 1800, 'Toll pass': 250 });
  const items = () => storage.tables['Expense items'].filter((x) => x.record_status !== 'Removed');
  assert.deepEqual(items().map((x) => [x.category, x.amount, x.fuel_id]).sort(), [['Diesel / petrol', 3600, saved.fuel_id], ['Engine oil', 1800, saved.fuel_id], ['Toll pass', 250, saved.fuel_id]]);
  assert.deepEqual((await service.getFuel('01')).records[0].extras, { 'Engine oil': 1800, 'Toll pass': 250 });
  // editing without sending the oil amounts leaves them as they were; sending new ones replaces them
  await service.updateFuel(saved.fuel_id, { litres: 41, amount: 3700 });
  assert.deepEqual(items().map((x) => [x.category, x.amount]).sort(), [['Diesel / petrol', 3700], ['Engine oil', 1800], ['Toll pass', 250]]);
  const edited = await service.updateFuel(saved.fuel_id, { litres: 41, amount: 3700, extras: { 'Brake oil': 400 } });
  assert.equal(edited.changed, true);
  assert.deepEqual(items().map((x) => [x.category, x.amount]).sort(), [['Brake oil', 400], ['Diesel / petrol', 3700]]);
  assert.ok(storage.tables['Change log'].some((x) => x.tab === 'Fuel records' && x.field === 'extras' && x.new_value === 'Brake oil 400'));
  // refused: a name this bus does not have, a bad amount, oil with an interval record
  await assert.rejects(service.addFuel('01', { fuel_date: '2026-11-21', litres: 10, amount: 900, extras: { Coolant: 50 } }), /not a fuel expense/);
  await assert.rejects(service.addFuel('01', { fuel_date: '2026-11-21', litres: 10, amount: 900, extras: { 'Engine oil': 'abc' } }), /Enter the amount for Engine oil/);
  await assert.rejects(service.addFuel('01', { record_type: 'Interval', fuel_date: '2026-11-21', litres: 10, odometer_km: 5000, extras: { 'Engine oil': 50 } }), /refuelling/);
  // deleting the fuel record takes its oil off too
  await service.removeFuel(saved.fuel_id);
  assert.equal(items().length, 0);
});

test('every kind of expense lands in the reports, the charts, the expense details and the fleet totals alike', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.addExpenseCategory({ bus_no: '01', kind: 'driver', name: 'Parking fee' });
  await service.addExpenseCategory({ bus_no: '01', kind: 'fuel', name: 'Toll pass' });
  await service.addExpenseCategory({ bus_no: '01', kind: 'insurance_tax', name: 'Permit fee' });
  const day = '2026-11-20';
  const exp = (category, amount, extra = {}) => service.saveExpense({ bus_no: '01', report_date: day, category, amount, ...extra });
  await exp('Driver weekly salary', 100); await exp('Driver beta', 200); await exp('Cleaner weekly salary', 300); await exp('Cleaner beta', 400);
  await exp('Daily running', 500); await exp('Parking fee', 600);
  await exp('Insurance', 700, { valid_until: '2027-11-20' }); await exp('F.C - expense', 800, { valid_until: '2027-11-20' });
  await exp('Road tax', 900); await exp('Green tax', 1000); await exp('Broker expense', 1100); await exp('Permit fee', 1200); await exp('Permit', 50);
  await service.addFuel('01', { fuel_date: day, litres: 40, amount: 1300, extras: { 'Engine oil': 1400, 'Brake oil': 1500, 'Toll pass': 1600 } });
  await service.saveEntry({ bus_no: '01', kind: 'Repair', date_in: day, date_out: day, problem_reported: 'x', total_cost: 1700, lines: [{ category: 'Brakes' }] });
  const total = 50 + 100 + 200 + 300 + 400 + 500 + 600 + 700 + 800 + 900 + 1000 + 1100 + 1200 + 1300 + 1400 + 1500 + 1600 + 1700;
  const names = ['Driver weekly salary', 'Driver beta', 'Cleaner weekly salary', 'Cleaner beta', 'Daily running', 'Parking fee', 'Insurance', 'F.C - expense', 'Road tax', 'Green tax', 'Broker expense', 'Permit fee', 'Permit', 'Diesel / petrol', 'Engine oil', 'Brake oil', 'Toll pass', 'Brakes'];
  const report = await service.getDailyReport('2026-11-01', '2026-11-30', '01');
  const month = (await service.getMonthlyExpenses('2026')).months[7].buses['01'];
  const detail = await service.getExpenseDetail('01', '2026-11-01', '2026-11-30');
  const fleet = (await service.getFleet()).buses[0];
  assert.deepEqual(Object.keys(report.summary.by_category).sort(), [...names].sort());
  assert.deepEqual(Object.keys(month.by_category).sort(), [...names].sort());
  assert.deepEqual([...new Set(detail.items.map((i) => i.category))].sort(), [...names].sort());
  assert.deepEqual([report.summary.expenses, month.total, detail.items.reduce((a, i) => a + i.amount, 0), fleet.spent_year], [total, total, total, total]);
  // fleet split: fuel = diesel + oil + Toll pass; driver = salary, beta, daily running, parking fee; bus = insurance, FC, taxes, broker, permit fee and the repair
  assert.deepEqual([fleet.fuel_expense, fleet.driver_expense, fleet.bus_expense], [5800, 2100, 5700 + 50 + 1700]);
});

test('a vehicle can be marked as not running school trips, which the lists report for the Drive and Timetable pages', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '11', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  assert.deepEqual((await service.getLists()).buses.map((b) => [b.bus_no, b.school_trips]), [['01', true], ['11', true]]); // on by default
  await service.updateBus('11', { school_trips: false });
  assert.deepEqual((await service.getLists()).buses.map((b) => [b.bus_no, b.school_trips]), [['01', true], ['11', false]]); // still listed: other pages need it
  await service.updateBus('11', { make_model: 'Omni Maruthi' });
  assert.deepEqual((await service.getLists()).buses.map((b) => [b.model, b.label]), [['', 'Bus 01'], ['Omni Maruthi', 'Omni Maruthi']]); // a vehicle with no school trips goes by its model, a bus keeps its number
  assert.ok(storage.tables['Change log'].some((x) => x.tab === 'Buses' && x.field === 'school_trips' && x.old_value === 'true' && x.new_value === 'false'));
  await service.updateBus('11', { school_trips: true });
  assert.equal((await service.getLists()).buses[1].school_trips, true);
});

test('a Permit expense is in the Insurance / tax group and, with a valid-until date, renews the bus permit', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  const lists = await service.getLists();
  assert.ok(lists.expense_groups[1].categories.includes('Permit') && !lists.expense_groups[0].categories.includes('Permit'));
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-20', category: 'Permit', amount: 2500 }); // the date is optional
  assert.equal(storage.tables['Bus documents'].length, 0);
  await service.saveExpense({ bus_no: '01', report_date: '2026-11-21', category: 'Permit', amount: 2500, valid_until: '2031-11-21', doc_number: 'P-77' });
  assert.deepEqual(storage.tables['Bus documents'].map((x) => [x.doc_type, x.valid_until, x.doc_number]), [['Permit', '2031-11-21', 'P-77']]);
  assert.equal((await service.getBus('01')).facts.permit_until, '2031-11-21');
});

test('students: added one by one or in bulk, placed on a bus and a timetable stop, listed by bus, edited and removed', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }, { bus_no: '11', active: true, school_trips: false, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'Valaiyur', pickup_time: '07:00', drop_time: '16:00', students: 5 }, { stop: 'Kurur', pickup_time: '07:10', drop_time: '15:50', students: 3 }] }]);
  // the one-time import: one on a bus and stop, one on a bus only, one not on a bus yet; a repeat and a nameless row are skipped
  const r = await service.addStudents([
    { name: 'AADHARSH.M', admission_no: 'MS4005', class_sec: 'I - A', village: 'Kurur', bus_no: '01', stop: 'kurur' },
    { name: 'BHAVADHARANI.K', admission_no: 'MS3959', class_sec: 'I - A', village: 'Valaiyur', bus_no: '01' },
    { name: 'AATHIRA.D', admission_no: 'MS3940', class_sec: 'II - B', village: 'Nattarmangalam' },
    { name: 'AADHARSH.M', admission_no: 'ms4005' },
    { name: '', admission_no: 'MS1' },
  ]);
  assert.deepEqual([r.added, r.on_a_bus, r.not_on_a_bus, r.skipped.map((x) => x.reason)], [3, 2, 1, ['already there', 'Enter the name of the student.']]);
  const all = await service.getStudents();
  assert.equal(all.students.length, 3);
  assert.equal(all.unassigned, 1);
  assert.deepEqual(all.buses.map((b) => [b.bus_no, b.count, b.stops]), [['01', 2, ['Valaiyur', 'Kurur']], ['02', 0, []]]); // a vehicle with no school trips is not listed
  assert.equal(all.students.find((s) => s.admission_no === 'MS4005').stop, 'Kurur'); // the stop takes the timetable's spelling
  assert.deepEqual((await service.getStudents('01')).students.map((s) => s.admission_no).sort(), ['MS3959', 'MS4005']); // one bus only
  // the office puts the student who was not on a bus onto a bus and stop
  const id = all.students.find((s) => s.admission_no === 'MS3940').student_id;
  await assert.rejects(service.updateStudent(id, { bus_no: '01', stop: 'Nowhere' }), /not a stop of Bus 01/);
  await assert.rejects(service.updateStudent(id, { bus_no: '09' }), /not active or does not exist/);
  await assert.rejects(service.updateStudent(id, { stop: 'Kurur' }), /Choose a bus/);
  const moved = await service.updateStudent(id, { bus_no: '01', stop: 'Valaiyur' });
  assert.deepEqual([moved.bus_no, moved.stop, moved.changed], ['01', 'Valaiyur', true]);
  assert.equal((await service.getStudents()).unassigned, 0);
  // moving to another bus clears the old stop; no change writes nothing
  assert.equal((await service.updateStudent(id, { bus_no: '02' })).stop, '');
  assert.equal((await service.updateStudent(id, { bus_no: '02' })).changed, false);
  // a village at a time: everyone from it who is not on a bus goes onto one bus and stop
  await service.addStudents([{ name: 'Ravi', admission_no: 'V1', village: 'Nattar-Mangalam' }, { name: 'Gopi', admission_no: 'V2', village: 'nattarmangalam' }, { name: 'Sita', admission_no: 'V3', village: 'Other' }]);
  await assert.rejects(service.assignVillage({ village: 'Nattarmangalam', bus_no: '01', stop: 'Nowhere' }), /not a stop/);
  await assert.rejects(service.assignVillage({ village: 'Nowhere' , bus_no: '01' }), /no students from/);
  const bulk = await service.assignVillage({ village: 'Nattarmangalam', bus_no: '01', stop: 'Kurur' });
  assert.deepEqual([bulk.assigned, bulk.bus_no, bulk.stop], [2, '01', 'Kurur']);
  assert.deepEqual((await service.getStudents()).students.filter((s) => ['V1', 'V2'].includes(s.admission_no)).map((s) => s.bus_no), ['01', '01']);
  assert.equal((await service.getStudents()).unassigned, 1); // Sita is still waiting
  // one by one: admission numbers are unique, any case
  await assert.rejects(service.addStudent({ name: 'Another', admission_no: 'MS3940' }), /already belongs to AATHIRA.D/);
  const one = await service.addStudent({ name: 'New Student', admission_no: 'MS9', class_sec: 'III - A', bus_no: '01', stop: 'Kurur' });
  assert.equal((await service.getStudents('01')).students.length, 5);
  await service.removeStudent(one.student_id);
  assert.equal((await service.getStudents()).students.length, 6);
  await assert.rejects(service.removeStudent(one.student_id), /not found/);
  assert.ok(storage.tables['Change log'].some((x) => x.tab === 'Students' && x.field === 'bus_no' && x.new_value === '01'));
});

test('a timetable stop has a village of its own, kept when only the location is changed', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-11-19', user: 'test' });
  const a = await service.addStop('01', { stop: 'Bus stand', village: '  Valaiyur  ', pickup_time: '07:40' });
  assert.equal(a.village, 'Valaiyur');
  const b = await service.addStop('01', { stop: 'Temple', pickup_time: '07:50' });
  assert.equal(b.village, '');
  await service.updateStopLocation(a.stop_id, { latitude: 10.5, longitude: 78.5, radius_m: 100 });
  assert.equal((await service.getTimetable('01')).trips[0].stops[0].village, 'Valaiyur'); // not blanked by a location change
  await service.updateStop(a.stop_id, { stop: 'Bus stand', village: 'Perahambi' });
  assert.equal((await service.getTimetable('01')).trips[0].stops[0].village, 'Perahambi');
  const log = (await storage.read('Change log')).filter((r) => r.field === 'village');
  assert.deepEqual(log.map((r) => [r.old_value, r.new_value]), [['Valaiyur', 'Perahambi']]);
});

test('students: Outbus is a choice of its own (no school bus, no stop), and the students report counts each village', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'Kurur', pickup_time: '07:10', drop_time: '15:50' }] }]);
  await service.addStudents([
    { name: 'Anu', admission_no: 'A1', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
    { name: 'Babu', admission_no: 'A2', village: 'KURUR.' , bus_no: 'outbus', stop: 'Kurur' },
    { name: 'Chitra', admission_no: 'A3', village: 'Kurur' },
    { name: 'Devi', admission_no: 'A4', village: 'Puthur' },
    { name: 'Esha', admission_no: 'A5', village: '' },
  ]);
  const all = await service.getStudents();
  const babu = all.students.find((s) => s.admission_no === 'A2');
  assert.deepEqual([babu.bus_no, babu.stop], ['Outbus', '']);
  assert.deepEqual([all.unassigned, all.outbus], [3, 1]); // Outbus students are decided, so they are not "not on a bus yet"
  assert.deepEqual(all.buses.map((b) => b.bus_no), ['01']); // and Outbus is not a bus
  const chitra = all.students.find((s) => s.admission_no === 'A3');
  assert.equal((await service.updateStudent(chitra.student_id, { bus_no: 'Outbus' })).bus_no, 'Outbus');
  const moved = await service.assignVillage({ village: 'Puthur', bus_no: 'Outbus' });
  assert.deepEqual([moved.assigned, moved.bus_no], [1, 'Outbus']);
  const r = await service.getStudentReport();
  assert.deepEqual(r.villages.map((v) => [v.village, v.total, v.bus, v.outbus, v.pending]), [['Kurur', 3, 1, 2, 0], ['Puthur', 1, 0, 1, 0], ['', 1, 0, 0, 1]]);
  assert.deepEqual(r.totals, { villages: 2, total: 5, bus: 1, outbus: 3, hostel: 0, kg: 0, pending: 1, late_evening: 0, fee_paid: 0, fee_unpaid: 1, amount_pending: 0, fee_not_set: 1 });
  assert.equal((await service.getStudents('01')).students.length, 1); // a bus's own list has no Outbus students
  // Hostel is another choice that is no bus: no stop, counted on its own, not "not on a bus yet"
  const kid = (await service.getStudents()).students.find((x) => x.admission_no === 'A2');
  assert.deepEqual([(await service.updateStudent(kid.student_id, { bus_no: 'hostel', stop: 'Kurur' })).bus_no, (await service.updateStudent(kid.student_id, {})).stop], ['Hostel', '']);
  const after = await service.getStudents();
  assert.deepEqual([after.hostel, after.unassigned], [1, 1]);
  assert.deepEqual([(await service.getStudentReport()).totals.hostel, (await service.getStudentReport()).totals.outbus], [1, 2]);
});

test('an insurance discount comes off the amount saved, and only insurance takes one', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
  const saved = await service.saveExpense({ bus_no: '01', report_date: '2026-10-20', amount: 10000, discount: 1500, category: 'Insurance', valid_until: '2027-10-19' });
  assert.equal(saved.expenses, 8500);
  const item = storage.tables['Expense items'].find((x) => x.category === 'Insurance');
  assert.equal(item.amount, 8500);
  assert.match(item.note, /10000 less discount ₹1500/);
  // a blank discount changes nothing; a discount on another category is ignored
  assert.equal((await service.saveExpense({ bus_no: '01', report_date: '2026-10-21', amount: 700, discount: '', category: 'Insurance', valid_until: '2027-10-20' })).expenses, 700);
  assert.equal((await service.saveExpense({ bus_no: '01', report_date: '2026-10-21', amount: 400, discount: 100, category: 'Road tax', valid_until: '2027-10-20' })).expenses, 400);
  await assert.rejects(service.saveExpense({ bus_no: '01', report_date: '2026-10-22', amount: 1000, discount: 1000, category: 'Insurance', valid_until: '2027-10-21' }), /less than the insurance amount/);
});

test('a fuel record says diesel or petrol, and the report gives each its own average price', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', reg_no: 'TN01AB1234', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-11-30', user: 'test' });
  await service.addFuel('01', { fuel_date: '2026-11-02', litres: 50, amount: 4650 });
  await service.addFuel('01', { fuel_date: '2026-11-03', fuel_type: 'Petrol', litres: 10, amount: 1000 });
  assert.deepEqual((await service.getFuel('01')).records.map((r) => r.fuel_type).sort(), ['Diesel', 'Petrol']);
  await assert.rejects(service.addFuel('01', { fuel_date: '2026-11-04', fuel_type: 'Gas', litres: 5, amount: 500 }), /Diesel or Petrol/);
  const row = (await service.getFuelReport('2026-11-01', '2026-11-30', '')).buses[0];
  assert.deepEqual(row.avg_by_fuel, [{ fuel: 'Diesel', litres: 50, avg_price: 93 }, { fuel: 'Petrol', litres: 10, avg_price: 100 }]);
});

test('the fleet gives each bus the mileage at its last full-tank fill, with a green, orange or red band', async () => {
  const fuel = (id, bus, date, litres, odo, full = true) => ({ fuel_id: id, bus_no: bus, record_type: 'Refuelling', full_tank: full, fuel_date: date, litres, odometer_km: odo, record_status: 'Active', amount: litres * 100 });
  const storage = memoryStorage({
    Buses: [1, 2, 3, 4].map((n) => ({ bus_no: `0${n}`, driver_name: 'D', active: true })),
    'Fuel records': [
      fuel('a1', '01', '2026-06-01', 50, 1000), fuel('a2', '01', '2026-06-10', 50, 1300), // 300 km / 50 L = 6: green
      fuel('b1', '02', '2026-06-01', 50, 1000), fuel('b2', '02', '2026-06-10', 50, 1225), // 4.5: orange
      fuel('c1', '03', '2026-06-01', 50, 1000), fuel('c2', '03', '2026-06-10', 50, 1150), // 3: red
      // bus 04: an old good interval, then a newer poor one: the last full-tank fill counts, not an average
      fuel('d1', '04', '2025-01-01', 50, 1000), fuel('d2', '04', '2025-01-10', 50, 1300), fuel('d3', '04', '2026-11-20', 50, 1400),
    ],
  });
  const fleet = await createService(storage, { today: () => '2026-12-01', user: 'test' }).getFleet();
  const of = (n) => fleet.buses.find((b) => b.bus_no === n);
  assert.deepEqual([of('01'), of('02'), of('03'), of('04')].map((b) => [b.mileage, b.mileage_band]), [[6, 'good'], [4.5, 'average'], [3, 'bad'], [2, 'bad']]);
  assert.equal(of('01').mileage_date, '2026-06-10');
  assert.deepEqual(fleet.mileage_bands, { good: 5, average: 4 });
});

test('the fleet mileage follows the latest full-tank fill, and changes when a new fill is entered', async () => {
  const fuel = (id, date, litres, odo, full = true) => ({ fuel_id: id, bus_no: '01', record_type: 'Refuelling', full_tank: full, fuel_date: date, litres, odometer_km: odo, record_status: 'Active', amount: litres * 100 });
  const storage = memoryStorage({
    Buses: [{ bus_no: '01', driver_name: 'D', active: true }, { bus_no: '02', driver_name: 'D', active: true }],
    'Fuel records': [
      fuel('a', '2026-09-05', 50, 1000),
      fuel('b', '2026-10-05', 50, 1150), // 150 km / 50 L = 3
      fuel('x', '2026-10-06', 20, 5000, false), // bus 02: readings that are not full-tank fills: an estimate
      fuel('y', '2026-10-20', 20, 5060, false),
    ].map((r, i) => (i >= 2 ? { ...r, bus_no: '02' } : r)),
  });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  let fleet = await service.getFleet();
  assert.deepEqual([fleet.buses[0].mileage, fleet.buses[0].mileage_band, fleet.buses[0].mileage_date], [3, 'bad', '2026-10-05']);
  assert.deepEqual([fleet.buses[1].mileage, fleet.buses[1].mileage_estimated], [3, true]); // 60 km / 20 L, an estimate
  storage.tables['Fuel records'].push(fuel('c', '2026-11-05', 50, 1450)); // 300 km / 50 L = 6
  fleet = await service.getFleet();
  assert.deepEqual([fleet.buses[0].mileage, fleet.buses[0].mileage_band], [6, 'good']);
});

test("each bus can have its own lowest mileage: red below it, green at or above it", async () => {
  const fuel = (id, bus, date, litres, odo) => ({ fuel_id: id, bus_no: bus, record_type: 'Refuelling', full_tank: true, fuel_date: date, litres, odometer_km: odo, record_status: 'Active', amount: litres * 100 });
  const storage = memoryStorage({
    Buses: [1, 2, 3].map((n) => ({ bus_no: `0${n}`, driver_name: 'D', active: true })),
    'Fuel records': [
      fuel('a1', '01', '2026-11-01', 50, 1000), fuel('a2', '01', '2026-11-10', 50, 1190), // 190 / 50 = 3.8
      fuel('b1', '02', '2026-11-01', 50, 1000), fuel('b2', '02', '2026-11-10', 50, 1190), // 3.8
      fuel('c1', '03', '2026-11-01', 50, 1000), fuel('c2', '03', '2026-11-10', 50, 1190), // 3.8
    ],
  });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.updateBus('01', { min_mileage: '3.7' }); // 3.8 is above it: green (the general bands would say red)
  await service.updateBus('02', { min_mileage: 4 }); // 3.8 is below it: red
  await assert.rejects(service.updateBus('03', { min_mileage: 'abc' }), /km per litre/);
  const fleet = await service.getFleet();
  const of = (n) => fleet.buses.find((b) => b.bus_no === n);
  assert.deepEqual([of('01').mileage_band, of('01').min_mileage], ['good', 3.7]);
  assert.deepEqual([of('02').mileage_band, of('02').min_mileage], ['bad', 4]);
  assert.deepEqual([of('03').mileage_band, of('03').min_mileage], ['bad', '']); // no own limit: the general bands (under 4 is red)
  const report = await service.getFuelReport('2026-11-01', '2026-11-30', '');
  assert.deepEqual(report.buses.map((b) => b.min_mileage), [3.7, 4, '']); // the fuel report carries it for the chart's dotted line
  const listed = await service.listBuses(); // the Buses page shows the same pill as the Fleet page
  assert.deepEqual(listed.map((b) => [b.bus_no, b.mileage_band, b.mileage]), (await service.getFleet()).buses.map((b) => [b.bus_no, b.mileage_band, b.mileage]));
});

test('a bus has a chassis number and an engine number, each unique to one bus', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', driver_name: 'D', active: true }, { bus_no: '02', driver_name: 'D', active: true }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.updateBus('01', { chassis_no: ' mb1pbehc69eyb2735 ', engine_no: 'yxe112897z' });
  const one = (await service.listBuses()).find((b) => b.bus_no === '01');
  assert.deepEqual([one.chassis_no, one.engine_no], ['MB1PBEHC69EYB2735', 'YXE112897Z']);
  assert.equal((await service.getBus('01')).bus.chassis_no, 'MB1PBEHC69EYB2735');
  // the same number (any capitals, spaces or dashes) cannot go on another bus
  await assert.rejects(service.updateBus('02', { chassis_no: 'MB1 PBEHC69-EYB2735' }), /already on bus 01/);
  await assert.rejects(service.updateBus('02', { engine_no: 'yxe112897z' }), /engine number is already on bus 01/);
  await assert.rejects(service.addBus({ bus_no: '03', chassis_no: 'mb1pbehc69eyb2735' }), /already on bus 01/);
  await service.updateBus('02', { chassis_no: 'OTHER1', engine_no: '' }); // blank is fine
  await service.updateBus('01', { chassis_no: 'MB1PBEHC69EYB2735' }); // its own number again is not a clash
});

// ---- late evening trip, evening bus, bus changes, settings
const lateSetup = async () => {
  const storage = memoryStorage({ Buses: ['01', '02', '04'].map((n) => ({ bus_no: n, driver_name: 'D', active: true })) });
  const service = createService(storage, { today: () => '2026-12-10', user: 'test' });
  for (const [bus, stop] of [['01', 'Chettikulam'], ['01', 'Perambalur'], ['02', 'Velur']]) await service.addStop(bus, { stop });
  return { storage, service };
};

test('settings: the late evening classes, the bus change days and the repeat window are set, checked and logged', async () => {
  const { storage, service } = await lateSetup();
  let s = await service.getSettings();
  assert.deepEqual([s.late_evening_classes, s.bus_change_days, s.repeat_window_days, s.ai_enabled], [['X', 'XII'], 15, 180, true]); // the defaults
  s = await service.saveSettings({ late_evening_classes: ['xii', '10', 'XI'], bus_change_days: '20', repeat_window_days: 90, ai_enabled: false });
  assert.deepEqual([s.late_evening_classes, s.bus_change_days, s.repeat_window_days, s.ai_enabled], [['X', 'XI', 'XII'], 20, 90, false]);
  assert.ok(storage.tables['Change log'].some((x) => x.tab === 'Settings' && x.field === 'bus_change_days' && x.old_value === '15' && x.new_value === '20'));
  await assert.rejects(service.saveSettings({ bus_change_days: 0 }), /whole number from 1 to 365/);
  await assert.rejects(service.saveSettings({ late_evening_classes: 'banana' }), /classes from I to XII/);
  assert.deepEqual((await service.saveSettings({ late_evening_classes: [] })).late_evening_classes, []); // none at all is allowed
});

test('a late evening trip is a timetable trip of its own; its stops are not stops of the usual placement', async () => {
  const { service } = await lateSetup();
  const added = await service.addLateTrip('04', { late_time: '18:30', evening_km: 22 });
  assert.deepEqual([added.trip_number, added.trip_kind, added.late_time], [1, 'Late evening', '18:30']);
  await assert.rejects(service.addLateTrip('04', {}), /already has a late evening trip/);
  await assert.rejects(service.addLateTrip('02', { late_time: '6:30pm' }), /like 18:30/);
  await service.addStop('04', { stop: 'SP.Chettikulam', trip_number: 1, drop_time: '18:45' });
  const tt = await service.getTimetable('04');
  assert.deepEqual([tt.trips[0].trip_kind, tt.trips[0].late_time, tt.trips[0].evening_km], ['Late evening', '18:30', 22]);
  await service.setTripKm('04', 1, { evening_km: 25, late_time: '18:45', morning_km: 99 });
  const again = (await service.getTimetable('04')).trips[0];
  assert.deepEqual([again.late_time, again.evening_km, again.morning_km], ['18:45', 25, '']); // no morning km on a late trip
  const bus04 = (await service.getStudents()).buses.find((b) => b.bus_no === '04');
  assert.deepEqual([bus04.stops, bus04.late_stops, bus04.has_late_trip, bus04.late_time], [[], ['SP.Chettikulam'], true, '18:45']);
});

test('an evening bus and stop can be set only for the classes in Settings, and only on a bus with a late evening trip', async () => {
  const { service } = await lateSetup();
  await service.addLateTrip('04', { late_time: '18:30' });
  await service.addStop('04', { stop: 'SP.Chettikulam', trip_number: 1 });
  const a = await service.addStudent({ name: 'Anu', admission_no: 'A1', class_sec: 'X - A', bus_no: '01', stop: 'Chettikulam', evening_bus_no: '04', evening_stop: 'sp.chettikulam' });
  assert.deepEqual([a.evening_bus_no, a.evening_stop], ['04', 'SP.Chettikulam']);
  await assert.rejects(service.addStudent({ name: 'Babu', admission_no: 'A2', class_sec: 'V - A', bus_no: '01', evening_bus_no: '04' }), /only for classes X, XII/);
  await assert.rejects(service.addStudent({ name: 'Chitra', admission_no: 'A3', class_sec: 'XII - A', bus_no: '01', evening_bus_no: '02' }), /no late evening trip/);
  await assert.rejects(service.addStudent({ name: 'Dev', admission_no: 'A4', class_sec: 'XII - A', bus_no: '01', evening_bus_no: '04', evening_stop: 'Nowhere' }), /not a stop of Bus 04's late evening trip/);
  // moving the student to a class that has no evening bus clears it; the morning stop is untouched
  const moved = await service.updateStudent(a.student_id, { class_sec: 'XI - A' });
  assert.deepEqual([moved.evening_bus_no, moved.evening_stop, moved.stop], ['', '', 'Chettikulam']);
  // a class added in Settings can have one
  await service.saveSettings({ late_evening_classes: ['X', 'XI', 'XII'] });
  const again = await service.updateStudent(a.student_id, { evening_bus_no: '04', evening_stop: 'SP.Chettikulam' });
  assert.equal(again.evening_bus_no, '04');
  // the morning stop list does not offer the late trip's stops
  await assert.rejects(service.updateStudent(a.student_id, { bus_no: '04', stop: 'SP.Chettikulam' }), /not a stop of Bus 04/);
});

test('bus changes: added, checked, extended, reminded at 15 days, marked seen and removed', async () => {
  const { service } = await lateSetup();
  const st = await service.addStudent({ name: 'Anu', admission_no: 'A1', class_sec: 'V - A', bus_no: '01', stop: 'Chettikulam' });
  const c = await service.addBusChange({ student_id: st.student_id, to_bus_no: '02', to_stop: 'velur', from_date: '2026-12-01', to_date: '2026-12-10', reason: 'Parents travelling', informed_by: 'Office' });
  assert.deepEqual([c.to_stop, c.days, c.fee_due, c.state], ['Velur', 10, false, 'Now']);
  await assert.rejects(service.addBusChange({ student_id: st.student_id, to_bus_no: '02', from_date: '2026-12-05' }), /already has a bus change/); // overlaps
  await assert.rejects(service.addBusChange({ student_id: st.student_id, to_bus_no: '01', from_date: '2026-12-20' }), /already on Bus 01/);
  await assert.rejects(service.addBusChange({ student_id: st.student_id, to_bus_no: '02', from_date: '2026-12-20', to_date: '2026-12-19' }), /before the first day/);
  // extended to the 18th: 18 days, the reminder shows now
  const ext = await service.updateBusChange(c.change_id, { to_date: '2026-12-18' });
  assert.deepEqual([ext.days, ext.fee_due, ext.changed], [18, true, true]);
  assert.equal((await service.listBusChanges()).due, 1);
  await service.noteBusChangeFee(c.change_id);
  const list = await service.listBusChanges();
  assert.deepEqual([list.due, list.changes[0].fee_due, list.changes[0].fee_noted_by], [0, false, 'test']);
  // a later extension does not remind again once it was marked seen
  assert.equal((await service.updateBusChange(c.change_id, { to_date: '2026-12-31' })).fee_due, false);
  await service.removeBusChange(c.change_id);
  assert.equal((await service.listBusChanges()).changes.length, 0);
  // a student not on a bus cannot have a change
  const none = await service.addStudent({ name: 'Babu', admission_no: 'A2', class_sec: 'V - A' });
  await assert.rejects(service.addBusChange({ student_id: none.student_id, to_bus_no: '02', from_date: '2026-12-01' }), /not on a school bus/);
});

test('KG students ride their bus like the others, and are counted on their own in the roster and the students report', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'Kurur', pickup_time: '07:10', drop_time: '15:50' }] }]);
  await service.addStudents([
    { name: 'Anu', admission_no: 'K1', class_sec: 'LKG - A', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
    { name: 'Babu', admission_no: 'K2', class_sec: 'UKG', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
    { name: 'Chitra', admission_no: 'K3', class_sec: 'I - A', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
  ]);
  const all = await service.getStudents();
  assert.deepEqual([all.kg, all.students.filter((s) => s.bus_no === '01').length], [2, 3]); // they still ride bus 01
  const r = await service.getStudentReport();
  assert.deepEqual([r.totals.kg, r.totals.bus, r.villages[0].kg], [2, 3, 2]);
});

test('students report: who paid the terms due so far, who is pending which term, and who pays no fee', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'Kurur', pickup_time: '07:10', drop_time: '15:50' }] }]);
  await service.addStudents([
    { name: 'Anu', admission_no: 'F1', class_sec: 'V - A', village: 'Kurur', bus_no: '01', stop: 'Kurur' }, // paid terms 1 and 2
    { name: 'Babu', admission_no: 'F2', class_sec: 'V - B', village: 'Kurur', bus_no: '01', stop: 'Kurur' }, // paid term 1 only
    { name: 'Chitra', admission_no: 'F3', class_sec: 'LKG - A', village: 'Kurur', bus_no: '01' }, // KG: no fee
    { name: 'Devi', admission_no: 'F4', class_sec: 'VI - A', village: 'Puthur', bus_no: '01' }, // nothing paid
    { name: 'Esha', admission_no: 'F5', class_sec: 'X - A', village: 'Puthur', bus_no: 'hostel' },
    { name: 'Farid', admission_no: 'F6', class_sec: 'XII - A', village: 'Puthur', bus_no: '01' }, // special bus fee (class XII) settles a term
  ]);
  const pay = (admission_no, term, amount, kind = 'Bus fee') => ({ admission_no, term, kind, amount, paid_date: '2026-06-01' });
  const loaded = await service.loadStudentFees([pay('F1', 'Term 1', 3600), pay('F1', 'Term 2', 3600), pay('F2', 'Term 1', 3000), pay('F2', 'Term 2', 400, 'Extra bus fee'), pay('F6', 'Term 1', 8000, 'Special bus fee'), pay('F6', 'Term 2', 8000, 'Special bus fee'), pay('F1', 'Term 2', 400, 'Extra bus fee'), pay('F1', 'Term 1', 3600)]);
  assert.deepEqual(loaded, { added: 7, skipped: 1 }); // the last one is the same payment again
  assert.deepEqual(await service.loadStudentFees([pay('F1', 'Term 1', 3600)]), { added: 0, skipped: 1 });
  const r = await service.getStudentReport();
  assert.equal(r.fee_terms_due, 2); // two terms are due by default
  const by = Object.fromEntries(r.students.map((s) => [s.admission_no, s]));
  assert.deepEqual([by.F1.fee, by.F2.fee, by.F3.fee, by.F4.fee, by.F5.fee, by.F6.fee], ['Paid', 'Pending', 'No fee', 'Pending', 'No fee', 'Paid']);
  assert.match(by.F2.comment, /Term 2 pending/);
  assert.match(by.F2.comment, /Term 1 ₹3,000, Term 2 ₹400 \(extra bus fee only\)/); // the extra bus fee is part of the student's bus fee, but does not settle Term 2 alone
  assert.match(by.F1.comment, /Term 2 ₹4,000 \(with ₹400 extra bus fee\)/);
  assert.match(by.F4.comment, /Term 1, Term 2 pending · nothing paid yet/);
  assert.deepEqual(r.villages.map((v) => [v.village, v.fee_paid, v.fee_unpaid]), [['Kurur', 1, 1], ['Puthur', 1, 1]]);
  assert.deepEqual([r.totals.fee_paid, r.totals.fee_unpaid], [2, 2]);
  await service.saveSettings({ fee_terms_due: 1 }); // only Term 1 is due: Babu has paid it
  const one = await service.getStudentReport();
  assert.deepEqual([one.totals.fee_paid, one.totals.fee_unpaid], [3, 1]);
  await assert.rejects(service.saveSettings({ fee_terms_due: 4 }), /whole number from 1 to 3/);
});

test('village fees: a fee for each village (and a special fee for X and XII), linked to the students, with the amount pending', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.addStudents([
    { name: 'Anu', admission_no: 'V1', class_sec: 'V - A', village: 'Kurur', bus_no: '01' },
    { name: 'Babu', admission_no: 'V2', class_sec: 'X - A', village: 'KURUR', bus_no: '01' }, // special fee
    { name: 'Chitra', admission_no: 'V3', class_sec: 'XII - A', village: 'Puthur', bus_no: '01' }, // Puthur has no special fee: the term fee
    { name: 'Devi', admission_no: 'V4', class_sec: 'V - B', village: 'Thenur', bus_no: '01' }, // Thenur has no fee set
    { name: 'Esha', admission_no: 'V5', class_sec: 'LKG - A', village: 'Kurur', bus_no: '01' }, // KG pays nothing
  ]);
  const fees = await service.getVillageFees();
  assert.deepEqual(fees.villages.map((v) => [v.village, v.students, v.special_students, v.term_fee]), [['Kurur', 2, 1, ''], ['Puthur', 1, 1, ''], ['Thenur', 1, 0, '']]);
  await service.setVillageFee({ village_key: 'kurur', term_fee: 3000, special_fee: 4500 });
  await service.setVillageFee({ village_key: 'puthur', term_fee: 2000 });
  await assert.rejects(service.setVillageFee({ village_key: 'thenur', special_fee: 5000 }), /term fee/);
  await assert.rejects(service.setVillageFee({ village_key: 'nowhere', term_fee: 100 }), /not found/);
  await assert.rejects(service.setVillageFee({ village_key: 'thenur', term_fee: 'abc' }), /amount in rupees/);
  const pay = (admission_no, term, amount, kind = 'Bus fee') => ({ admission_no, term, kind, amount, paid_date: '2026-06-01' });
  await service.loadStudentFees([pay('V1', 'Term 1', 3000), pay('V2', 'Term 1', 4500), pay('V2', 'Term 2', 4500), pay('V3', 'Term 1', 1000), pay('V1', 'Term 2', 400, 'Extra bus fee')]);
  const r = await service.getStudentReport(); // two terms are due
  const by = Object.fromEntries(r.students.map((s) => [s.admission_no, s]));
  assert.deepEqual([by.V1.fee, by.V1.fee_rate, by.V1.fee_due, by.V1.fee_paid, by.V1.fee_pending], ['Pending', 3000, 6000, 3000, 3000]); // the extra bus fee is not part of the village fee
  assert.deepEqual([by.V2.fee, by.V2.rate_source, by.V2.fee_pending], ['Paid', 'Special fee', 0]);
  assert.deepEqual([by.V3.fee, by.V3.rate_source, by.V3.fee_due, by.V3.fee_pending], ['Pending', 'Village fee', 4000, 3000]); // a part-payment leaves the rest pending
  assert.match(by.V3.comment, /₹3,000 pending \(due ₹4,000, paid ₹1,000\)/);
  assert.deepEqual([by.V4.fee, by.V4.rate_source, by.V4.fee_pending], ['Pending', 'Not set', null]); // no fee set: the old rule (terms paid) is used
  assert.match(by.V4.comment, /village fee is not set/);
  assert.equal(by.V5.fee, 'No fee');
  assert.deepEqual(r.villages.map((v) => [v.village, v.amount_pending, v.fee_not_set]), [['Kurur', 3000, 0], ['Puthur', 3000, 0], ['Thenur', 0, 1]]);
  assert.deepEqual([r.totals.amount_pending, r.totals.fee_not_set], [6000, 1]);
  await service.setVillageFee({ village_key: 'kurur', term_fee: '', special_fee: '' }); // clearing a village's fee
  assert.equal((await service.getVillageFees()).villages[0].term_fee, '');
  assert.ok(storage.tables['Change log'].some((c) => c.tab === 'Village fees' && /3000 \/ 3000 \/ 3000, special ₹4500/.test(c.new_value)));
});

test('village fees: each term has its own fee, and the amount due adds the terms due so far', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.addStudents([{ name: 'Anu', admission_no: 'T1', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }]);
  await assert.rejects(service.setVillageFee({ village_key: 'kurur', term1_fee: 3600, term2_fee: 4000 }), /all three terms/);
  const saved = await service.setVillageFee({ village_key: 'kurur', term1_fee: 3600, term2_fee: 4000, term3_fee: 4000 });
  assert.deepEqual([saved.term1_fee, saved.term2_fee, saved.term3_fee], [3600, 4000, 4000]);
  const v = (await service.getVillageFees()).villages[0];
  assert.deepEqual([v.term1_fee, v.term2_fee, v.term3_fee], [3600, 4000, 4000]);
  await service.loadStudentFees([{ admission_no: 'T1', term: 'Term 1', kind: 'Bus fee', amount: 3600, paid_date: '2026-06-01' }]);
  const s = (await service.getStudentReport({ detail: true })).detail[0];
  assert.deepEqual([s.term1_fee, s.term2_fee, s.term3_fee], [3600, 4000, 4000]);
  assert.equal(s.fee_due, 3600 + 4000 * ((await service.getStudentReport()).fee_terms_due - 1));
  assert.equal(s.fee_pending, s.fee_due - 3600);
});

test('village fees: the special fee of X and XII has its own amount for each term', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.addStudents([{ name: 'Anu', admission_no: 'S1', class_sec: 'X - A', village: 'Kurur', bus_no: '01' }]);
  await assert.rejects(service.setVillageFee({ village_key: 'kurur', term_fee: 3000, special1_fee: 5000, special2_fee: 4500 }), /all three terms/);
  const saved = await service.setVillageFee({ village_key: 'kurur', term1_fee: 3000, term2_fee: 3000, term3_fee: 3000, special1_fee: 5000, special2_fee: 4500, special3_fee: 4000 });
  assert.deepEqual([saved.special1_fee, saved.special2_fee, saved.special3_fee], [5000, 4500, 4000]);
  const v = (await service.getVillageFees()).villages[0];
  assert.deepEqual([v.special1_fee, v.special2_fee, v.special3_fee], [5000, 4500, 4000]);
  const s = (await service.getStudentReport({ detail: true })).detail[0];
  assert.deepEqual([s.term1_fee, s.term2_fee, s.term3_fee], [5000, 4500, 4000]);
  await service.setVillageFee({ village_key: 'kurur', term_fee: 3000, special_fee: 4800 }); // one special fee: the same for every term
  const w = (await service.getVillageFees()).villages[0];
  assert.deepEqual([w.special1_fee, w.special2_fee, w.special3_fee], [4800, 4800, 4800]);
});

test('settings: the renewal reminder days are saved for the school and checked', async () => {
  const service = createService(memoryStorage({}), { today: () => '2026-12-01', user: 'office' });
  assert.deepEqual((await service.getSettings()).reminders, { on: true, first_days: 30, daily_before: 7, daily_after: 10, weekly: true, service_first_days: 30, service_second_days: 14, service_daily_before: 7 });
  const r = (await service.saveSettings({ reminders: { on: true, first_days: 20, daily_before: 5, daily_after: 3, weekly: false } })).reminders;
  assert.deepEqual(r, { on: true, first_days: 20, daily_before: 5, daily_after: 3, weekly: false, service_first_days: 30, service_second_days: 14, service_daily_before: 7 });
  const sv = (await service.saveSettings({ reminders: { service_first_days: 45, service_second_days: 21, service_daily_before: 10 } })).reminders;
  assert.deepEqual([sv.service_first_days, sv.service_second_days, sv.service_daily_before], [45, 21, 10]);
  await assert.rejects(service.saveSettings({ reminders: { service_first_days: 10, service_second_days: 21 } }), /first must come earliest/);
  await assert.rejects(service.saveSettings({ reminders: { first_days: 4, daily_before: 5 } }), /at least as many days/);
  await assert.rejects(service.saveSettings({ reminders: { daily_after: 500 } }), /whole number from 0 to 90/);
  assert.equal((await service.saveSettings({ reminders: { on: false } })).reminders.on, false);
});

test('the academic year runs April to March, and the fleet spending is added up for it', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const at = (day) => createService(storage, { today: () => day, user: 'office' });
  for (const [day, year] of [['2027-03-31', '2026-27'], ['2027-04-01', '2027-28'], ['2026-04-01', '2026-27'], ['2026-03-31', '2025-26']]) {
    assert.equal((await at(day).getSettings()).current_academic_year, year, day);
  }
  const svc = at('2026-12-01');
  await svc.saveEntry({ bus_no: '01', kind: 'Repair', date_in: '2026-02-10', date_out: '2026-02-10', problem_reported: 'x', total_cost: 1000, lines: [{ category: 'Brakes' }] }); // January to March 2026: last academic year
  await svc.saveEntry({ bus_no: '01', kind: 'Repair', date_in: '2026-05-10', date_out: '2026-05-10', problem_reported: 'x', total_cost: 2500, lines: [{ category: 'Brakes' }] });
  const fleet = await svc.getFleet();
  assert.deepEqual([fleet.summary.year, fleet.summary.spendYear, fleet.buses[0].spent_year], ['2026-27', 2500, 2500]);
  assert.equal((await at('2027-04-02').getFleet()).summary.spendYear, 0); // a new academic year starts at zero
});

test('a permanent move: the usual bus, stop and village change, the history is kept, and the fee follows the village term by term', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }, { bus_no: '02', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.saveSettings({ fee_terms_due: 2 });
  await service.addStudents([{ name: 'Anu', admission_no: 'M1', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }, { name: 'Babu', admission_no: 'M2', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }, { name: 'Chitra', admission_no: 'M3', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }]);
  await service.setVillageFee({ village_key: 'kurur', term1_fee: 3000, term2_fee: 3000, term3_fee: 3000 });
  const { students } = await service.getStudents();
  const id = (adm) => students.find((x) => x.admission_no === adm).student_id;
  const detail = async (adm) => (await service.getStudentReport({ detail: true })).detail.find((x) => x.admission_no === adm);
  // Thenur has its own fee, but only once it is set
  await assert.rejects(service.addBusChange({ permanent: true, student_id: id('M1'), to_bus_no: '02', move_date: '2026-10-10', village: '' }), /village/);
  await assert.rejects(service.addBusChange({ permanent: true, student_id: id('M1'), to_bus_no: '01', move_date: '2026-10-10', village: 'Thenur' }), /already on Bus 01/);
  const mv = await service.addBusChange({ permanent: true, student_id: id('M1'), to_bus_no: '02', move_date: '2026-10-10', village: 'thenur', fee_term: 2, reason: 'Family moved' });
  assert.deepEqual([mv.permanent, mv.from_bus_no, mv.to_bus_no, mv.from_village, mv.to_village, mv.fee_term, mv.term_fee_amount], [true, '01', '02', 'Kurur', 'Thenur', 2, '']);
  const now = (await service.getStudents()).students.find((x) => x.admission_no === 'M1');
  assert.deepEqual([now.bus_no, now.village], ['02', 'Thenur']); // the usual bus and village changed
  await service.setVillageFee({ village_key: 'thenur', term1_fee: 5000, term2_fee: 5000, term3_fee: 5000 });
  let a = await detail('M1');
  assert.deepEqual([a.term1_fee, a.term2_fee, a.term3_fee], [3000, 3000, 5000]); // Term 1 and the move's own term: the old village; Term 3: the new village
  assert.equal(a.fee_villages, 'Kurur / Kurur / Thenur');
  assert.equal(a.fee_due, 6000);
  assert.equal(a.bus_history, 'Bus 01 (Kurur): 1 Apr 2026 – 9 Oct 2026; Bus 02 (Thenur): 10 Oct 2026 – now');
  assert.match(a.comment || (await service.getStudentReport()).students.find((x) => x.admission_no === 'M1').comment, /Moved from Kurur \(Bus 01\) to Thenur \(Bus 02\) on 2026-10-10: Term 2 fee for management to decide/);
  // management decides the fee of the term of the move
  const edited = await service.updateBusChange(mv.move_id, { term_fee_amount: 4000 });
  assert.deepEqual([edited.changed, edited.term_fee_amount], [true, 4000]);
  a = await detail('M1');
  assert.deepEqual([a.term1_fee, a.term2_fee, a.term3_fee, a.fee_due], [3000, 4000, 5000, 7000]);
  // a move in Term 1: Terms 2 and 3 use the new village
  await service.addBusChange({ permanent: true, student_id: id('M2'), to_bus_no: '02', move_date: '2026-07-01', village: 'Thenur', fee_term: 1 });
  const b = await detail('M2');
  assert.deepEqual([b.term1_fee, b.term2_fee, b.term3_fee], [3000, 5000, 5000]);
  // a student who did not move is as before, with no history to show
  const c = await detail('M3');
  assert.deepEqual([c.term1_fee, c.fee_villages, c.bus_history], [3000, '', '']);
  // the list on the bus change page shows the moves, newest first, with each student's history; a move is never removed
  const list = await service.listBusChanges();
  assert.deepEqual(list.moves.map((x) => [x.admission_no, x.move_date]), [['M1', '2026-10-10'], ['M2', '2026-07-01']]);
  assert.match(list.moves[0].history, /Bus 01 \(Kurur\)/);
  assert.equal(list.fee_terms_due, 2);
  await assert.rejects(service.removeBusChange(mv.move_id), /cannot be removed/);
  // a move planned for a later day waits for its day: nothing changes until then, and it can be cancelled
  const plan = await service.addBusChange({ permanent: true, student_id: id('M3'), to_bus_no: '02', move_date: '2026-12-15', village: 'Thenur', fee_term: 2 });
  assert.deepEqual([plan.state, plan.applied_on], ['Scheduled', '']);
  assert.deepEqual((await service.getStudents()).students.find((x) => x.admission_no === 'M3').bus_no, '01'); // still on Bus 01
  assert.equal((await detail('M3')).fee_villages, ''); // and the fee is unchanged
  await assert.rejects(service.addBusChange({ permanent: true, student_id: id('M3'), to_bus_no: '02', move_date: '2026-12-20', village: 'Thenur' }), /already has a move waiting/);
  assert.equal((await service.applyDueBusMoves()).applied, 0); // today is 1 December
  await service.removeBusChange(plan.move_id); // cancelled before its day
  assert.equal((await service.listBusChanges()).moves.length, 2);
  const again = await service.addBusChange({ permanent: true, student_id: id('M3'), to_bus_no: '02', move_date: '2026-12-15', village: 'Thenur', fee_term: 2 });
  const later = createService(storage, { today: () => '2026-12-15', user: 'office' }); // the day comes
  assert.equal((await later.applyDueBusMoves()).applied, 1);
  assert.equal((await later.applyDueBusMoves()).applied, 0); // once only
  const moved = (await later.getStudents()).students.find((x) => x.admission_no === 'M3');
  assert.deepEqual([moved.bus_no, moved.village], ['02', 'Thenur']);
  const afterMove = (await later.listBusChanges()).moves.find((x) => x.move_id === again.move_id);
  assert.deepEqual([afterMove.state, afterMove.from_bus_no, afterMove.applied_on], ['Done', '01', '2026-12-15']);
  await assert.rejects(later.removeBusChange(again.move_id), /cannot be removed/);
  // a temporary change can be turned into a permanent move: the temporary change goes, the move stays
  await service.addStudents([{ name: 'Devi', admission_no: 'M4', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }]);
  const devi = (await service.getStudents()).students.find((x) => x.admission_no === 'M4').student_id;
  const tmp = await service.addBusChange({ student_id: devi, to_bus_no: '02', from_date: '2026-11-25', to_date: '' });
  assert.equal((await service.listBusChanges()).changes.length, 1);
  const conv = await service.addBusChange({ permanent: true, convert_change_id: tmp.change_id, student_id: devi, to_bus_no: '02', move_date: '2026-11-25', village: 'Thenur', fee_term: 2 });
  assert.deepEqual([conv.state, (await service.listBusChanges()).changes.length], ['Done', 0]);
  assert.equal((await service.getStudents()).students.find((x) => x.admission_no === 'M4').bus_no, '02');
  // a temporary change is still shown in the history, as temporary
  await later.addBusChange({ student_id: id('M3'), to_bus_no: '01', from_date: '2026-12-20', to_date: '2026-12-22' });
  assert.match((await later.getStudentReport({ detail: true })).detail.find((x) => x.admission_no === 'M3').bus_history, /Bus 02 \(Thenur\): 15 Dec 2026 – now; temporarily Bus 01: 20 Dec 2026 – 22 Dec 2026/);
});

test('KG bus fee: no fee by default; a share set in Settings for the year makes KG students pay that part of the village fee', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.addStudents([{ name: 'Anu', admission_no: 'K1', class_sec: 'LKG - A', village: 'Kurur', bus_no: '01' }, { name: 'Babu', admission_no: 'K2', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }]);
  await service.setVillageFee({ village_key: 'kurur', term1_fee: 4000, term2_fee: 4000, term3_fee: 4000 });
  const kg = async () => (await service.getStudentReport({ detail: true })).detail.find((x) => x.admission_no === 'K1');
  assert.equal((await kg()).fee_status, 'No fee');
  assert.equal((await service.getVillageFees()).villages[0].students, 1);
  assert.deepEqual((await service.getSettings()).kg_fee_years, [{ year: '2026-27', percent: 0 }, { year: '2027-28', percent: 0 }]);
  await assert.rejects(service.saveSettings({ kg_fee_percent: { '2026-27': 150 } }), /from 0 to 100/);
  await assert.rejects(service.saveSettings({ kg_fee_percent: { '2030-31': 50 } }), /this academic year and the next/);
  await service.saveSettings({ kg_fee_percent: { '2027-28': 50 } });
  assert.equal((await kg()).fee_status, 'No fee'); // next year's share does not touch this year
  await service.saveSettings({ kg_fee_percent: { '2026-27': 50 } });
  const k = await kg();
  assert.deepEqual([k.fee_status, k.term1_fee, k.fee_due, k.fee_pending], ['Pending', 2000, 4000, 4000]); // two terms due, half of 4000 each
  assert.equal((await service.getVillageFees()).villages[0].students, 2);
});

test('village fees Excel: every village with the three term fees, the total and the filters of the page', async () => {
  const { villageFeesWorkbook } = await import('../src/students-export.js');
  const ExcelJS = (await import('exceljs')).default;
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'office' });
  await service.addStudents([{ name: 'Anu', admission_no: 'X1', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }, { name: 'Babu', admission_no: 'X2', class_sec: 'V - A', village: 'Puthur', bus_no: '01' }]);
  await service.setVillageFee({ village_key: 'kurur', term1_fee: 2000, term2_fee: 2400, term3_fee: 2400 });
  const read = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb.worksheets[0]; };
  const all = await read(await villageFeesWorkbook(await service.getVillageFees()));
  assert.deepEqual([1, 2, 3].map((i) => all.getRow(4).getCell(i + 3).value).concat(all.getRow(4).getCell(7).value, all.getRow(5).getCell(11).value), [2000, 2400, 2400, 6800, 'No']);
  const missing = await read(await villageFeesWorkbook(await service.getVillageFees(), { show: 'missing' }));
  assert.deepEqual([missing.rowCount, missing.getRow(4).getCell(1).value], [5, 'Puthur']);
});

test('village fees are kept for each academic year; what a student owes from an earlier year shows in the report by that year\'s fee', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  let date = '2026-12-01';
  const service = createService(storage, { today: () => date, user: 'office' });
  await service.addStudents([{ name: 'Anu', admission_no: 'Y1', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }, { name: 'Babu', admission_no: 'Y2', class_sec: 'V - A', village: 'Kurur', bus_no: '01' }]);
  await service.setVillageFee({ village_key: 'kurur', term1_fee: 3600, term2_fee: 4000, term3_fee: 4000 }); // 2026-27
  await service.loadStudentFees([{ admission_no: 'Y1', term: 'Term 1', amount: 3600, paid_date: '2026-06-10' }, { admission_no: 'Y1', term: 'Term 2', amount: 4000, paid_date: '2026-09-10' }, { admission_no: 'Y1', term: 'Term 3', amount: 4000, paid_date: '2026-12-10' }, { admission_no: 'Y2', term: 'Term 1', amount: 3600, paid_date: '2026-06-10' }]);
  assert.equal((await service.getVillageFees()).year, '2026-27');
  await service.saveStrength({ year: '2026-27' }); // the list of the year that ends
  date = '2027-07-01'; // 2027-28 has started
  let fees = await service.getVillageFees();
  assert.deepEqual([fees.year, fees.years, fees.villages[0].term1_fee], ['2027-28', ['2027-28', '2026-27'], '']); // nothing set yet for the new year
  assert.equal((await service.getVillageFees({ year: '2026-27' })).villages[0].term2_fee, 4000); // the earlier year keeps its fees
  assert.deepEqual(await service.copyVillageFees({ from: '2026-27', to: '2027-28' }), { copied: 1, from: '2026-27', to: '2027-28' });
  await service.setVillageFee({ village_key: 'kurur', term1_fee: 4000, term2_fee: 4400, term3_fee: 4400 });
  assert.equal((await service.getVillageFees({ year: '2026-27' })).villages[0].term1_fee, 3600); // changing this year does not touch the last one
  assert.equal((await service.getVillageFees()).villages[0].term3_fee, 4400);
  await service.loadStudentFees([{ admission_no: 'Y1', term: 'Term 1', amount: 4000, paid_date: '2027-06-05' }]);
  const r = await service.getStudentReport({ detail: true });
  const by = Object.fromEntries(r.detail.map((x) => [x.admission_no, x]));
  assert.deepEqual([by.Y1.fee_paid, by.Y1.fee_prev_pending, by.Y1.fee_pending], [4000, 0, 4400]); // Anu paid all of 2026-27; this year only Term 1 of 2027-28 is paid
  assert.deepEqual([by.Y2.fee_prev_pending, by.Y2.fee_pending, by.Y2.fee_total_pending], [8000, 8400, 16400]); // Babu owes Terms 2 and 3 of 2026-27 (₹4,000 each)
  assert.match(by.Y2.fee_prev_detail, /2026-27: ₹8,000/);
  assert.equal(by.Y2.fee_status, 'Pending');
  const rep = await service.getStudentReport();
  assert.equal(rep.totals.amount_pending, 4400 + 16400);
  await service.loadStudentFees([{ admission_no: 'Y2', term: 'Term 2', amount: 8000, paid_date: '2027-07-02', academic_year: '2026-27' }]); // paying the old year's fee
  assert.equal((await service.getStudentReport({ detail: true })).detail.find((x) => x.admission_no === 'Y2').fee_prev_pending, 0);
});

test('fees tab: a payment can name the student, who then shows with the class, and the payment counts for that student', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }], Students: [{ student_id: 'S1', name: 'Ravi', admission_no: 'A1', class_sec: 'VII-A', bus_no: '01' }, { student_id: 'S2', name: 'Moved', admission_no: 'A2', class_sec: 'V-B', bus_no: '02' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await assert.rejects(service.addFee('01', { collected_date: '2026-06-02', term: 'Term 1', amount: 100, admission_no: 'NOPE' }), /student was not found/);
  await service.addFee('01', { collected_date: '2026-06-02', term: 'Term 1', amount: 5000, admission_no: 'A1', kind: 'Bus fee' });
  const f = await service.getFees('01');
  assert.deepEqual(f.students.map((s) => s.admission_no), ['A1']);
  assert.deepEqual([f.records[0].student_name, f.records[0].class_sec, f.records[0].admission_no], ['Ravi', 'VII-A', 'A1']);
  const sf = (await storage.read('Student fees')).filter((r) => r.record_status !== 'Removed');
  assert.deepEqual([sf.length, sf[0].admission_no, sf[0].term, sf[0].amount], [1, 'A1', 'Term 1', 5000]);
  await service.updateFee(f.records[0].fee_id, { collected_date: '2026-06-02', term: 'Term 2', amount: 5000, admission_no: 'A1', kind: 'Bus fee' });
  assert.equal((await storage.read('Student fees')).find((r) => r.record_status !== 'Removed').term, 'Term 2');
});

test('students who left: marked from a file by admission number, out of every list, and in the detailed report with the year they left and what they paid', async () => {
  const storage = memoryStorage({ Buses: [{ bus_no: '01', active: true, status: 'On route' }] });
  const service = createService(storage, { today: () => '2026-12-01', user: 'test' });
  await service.loadTimetable('01', [{ stops: [{ stop: 'Kurur', pickup_time: '07:10', drop_time: '15:50' }] }]);
  await service.addStudents([
    { name: 'Anu', admission_no: 'L1', class_sec: 'V - A', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
    { name: 'Babu', admission_no: 'L2', class_sec: 'VII - B', village: 'Kurur', bus_no: '01', stop: 'Kurur' },
    { name: 'Esha', admission_no: 'L3', class_sec: 'X - A', village: 'Puthur', bus_no: 'Hostel' },
  ]);
  await service.loadStudentFees([{ admission_no: 'L2', term: 'Term 1', kind: 'Bus fee', amount: 3000, paid_date: '2026-06-01' }]);
  const { leftTemplate, planLeftImport, applyLeftImport, dateOf } = await import('../src/left-import.js');
  assert.deepEqual(['15/08/2026', '2026-08-15', 'x'].map(dateOf), ['2026-08-15', '2026-08-15', '']);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['Sl', 'Student Name', 'Admn No', 'Class - Sec', 'Left Date', 'Reason']);
  ws.addRow([1, 'BABU K', 'L2', 'VII - B', '15/08/2026', 'Transfer']);
  ws.addRow([2, 'Nobody', 'ZZ9', 'V - A', '', '']);
  ws.addRow([3, 'Esha', 'L3', 'X - A', '', '']);
  const source = Buffer.from(await wb.xlsx.writeBuffer());
  assert.ok((await leftTemplate()).length > 100);
  const plan = await planLeftImport({ service, source, today: '2026-12-01' });
  assert.deepEqual([plan.summary.leaving, plan.summary.problems, plan.students[0].left_date, plan.students[1].left_date], [2, 1, '2026-08-15', '2026-12-01']);
  assert.match(plan.students[0].note, /the app has the name Babu/);
  assert.deepEqual(await applyLeftImport({ service, plan }), { marked: 2, skipped: [] });
  assert.deepEqual((await service.getStudents()).students.map((s) => s.admission_no), ['L1']); // out of the lists
  assert.equal((await service.getStudentReport()).totals.total, 1);
  assert.deepEqual((await service.getLeftStudents()).map((s) => [s.admission_no, s.left_date, s.left_year, s.reason]), [['L3', '2026-12-01', '2026-27', ''], ['L2', '2026-08-15', '2026-27', 'Transfer']]);
  const again = await planLeftImport({ service, source, today: '2026-12-01' });
  assert.deepEqual([again.summary.leaving, again.skipped.length], [0, 2]); // loading it again changes nothing
  const d = (await service.getStudentReport({ detail: true })).detail;
  assert.deepEqual(d.map((x) => [x.admission_no, x.status]), [['L1', 'Studying'], ['L2', 'Left'], ['L3', 'Left']]);
  const anu = d[0];
  assert.deepEqual([anu.transport, anu.bus_no, anu.trip_no, anu.boarding_stop, anu.boarding_time, anu.village, anu.class, anu.level], ['School bus', '01', 1, 'Kurur', '07:10', 'Kurur', 'V', 'Primary (I-V)']);
  const babu = d.find((x) => x.admission_no === 'L2');
  assert.deepEqual([babu.fee_paid, babu.term1, babu.fee_pending, babu.fee_status, babu.left_date, babu.left_year, babu.left_reason], [3000, 3000, null, 'Left', '2026-08-15', '2026-27', 'Transfer']);
  assert.equal(d.find((x) => x.admission_no === 'L3').transport, 'Hostel');
});
