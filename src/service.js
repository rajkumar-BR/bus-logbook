// What the app can do. Each function reads from / writes to storage and applies
// the rules in logic.js. The HTTP layer (server.js) only translates requests.

import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { KINDS, STATUS, DEFAULT_LISTS, EXPENSE_CATEGORIES, FUEL_EXPENSE_CATEGORIES, OIL_EXPENSE_CATEGORIES, DRIVER_EXPENSE_CATEGORIES, DAILY_EXPENSE, RENEWALS, BUSINESS_EXPENSES, LEGACY_EXPENSES, BILL_CATEGORIES, SYSTEM_ALIASES, EXPENSE_GROUPS, CATEGORY_KINDS, FUEL_CATEGORY, MILEAGE_GOOD, MILEAGE_AVERAGE, DEFAULT_SETTINGS } from './schema.js';

const canon = (s) => SYSTEM_ALIASES[s] || s;
import * as L from './logic.js';
import { planPromotion, rungOf, LADDER } from './promotion.js';
import { computeMovement } from './movement.js';
import { reminderConfig } from './reminder-config.js';
import { yearStartOf, movesInYear, termVillages, busPeriods, historyText, isPending } from './bus-history.js';
import { LATE, classOf, parseClasses, lateClassesOf, hasLateEvening, changeDays, feeDue, tripRoster, isKg } from './placement.js';
import * as I from './importer.js';
import { UserError } from './ai.js';

export function localToday() {
  return new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
}

function localNow() {
  const d = new Date();
  return `${d.toLocaleDateString('en-CA')} ${d.toTimeString().slice(0, 5)}`;
}

export function createService(storage, { readBill = null, today = localToday, user = process.env.OFFICE_USER || os.userInfo().username } = {}) {
  const ALL_TABS = ['Buses', 'Routes', 'Route assignments', 'Daily reports', 'Trips', 'Entries', 'Parts changed', 'Workshops', 'Lists', 'Settings', 'Bus documents', 'Trip settings', 'Expense items', 'Bill lines', 'Fee collections', 'Expense categories'];
  // Most pages need only a few of these. The big ones (entries, bill lines, daily reports, trips, fees, expenses) grow every day, so a call
  // that does not need them asks for just its own tables: the rest come back empty.
  const LISTS_TABS = ['Buses', 'Routes', 'Route assignments', 'Trip settings', 'Workshops', 'Lists', 'Settings', 'Expense categories'];
  const PLAN_TABS = ['Buses', 'Routes', 'Route assignments', 'Trip settings'];
  async function load(only = ALL_TABS) {
    // read the tables at the same time: one after another, each is a round trip to the database and a page waited for all of them
    // all in one round trip when the storage can (a faraway database costs a round trip per query); otherwise one read each, at the same time
    const rows = storage.readMany ? await storage.readMany(only) : await Promise.all(only.map((tab) => storage.read(tab)));
    const t = Object.fromEntries(ALL_TABS.map((tab) => [tab, []]));
    only.forEach((tab, i) => { t[tab] = rows[i]; });
    const lists = { ...DEFAULT_LISTS, ...L.listsFrom(t.Lists) };
    const entries = t.Entries.filter((e) => e.entry_id && L.isActive(e)).map((e) => ({ ...e, system: canon(e.system) }));
    // A bill that covers several categories counts once in each for repeat checks; its money is split by line so totals stay the same.
    const linesByEntry = new Map(); // grouped once: looking the lines up for every entry one by one made this slower as the bills grew
    for (const l of t['Bill lines']) {
      if (l.record_status === 'Corrected' || l.record_status === 'Voided') continue;
      (linesByEntry.get(l.entry_id) || linesByEntry.set(l.entry_id, []).get(l.entry_id)).push(l);
    }
    const linesOf = (id) => linesByEntry.get(id) || [];
    // lines of the same category on one bill (one per item bought) are one repair of that category
    const byCategory = (ls) => { const m = new Map(); for (const l of ls) m.set(canon(l.category), (m.get(canon(l.category)) || 0) + (Number(l.amount) || 0)); return [...m]; };
    const repairLines = entries.flatMap((e) => { const g = byCategory(linesOf(e.entry_id)); return g.length > 1 ? g.map(([system, total_cost]) => ({ ...e, system, total_cost })) : [e]; });
    // A bill line is one of the repair categories: older names are merged (Battery & electrical, Doors & body) and business costs (insurance, tax…) belong in Add an expense.
    const base = [...new Set(lists.systems.map(canon))].filter((x) => !BUSINESS_EXPENSES.includes(x) && !LEGACY_EXPENSES.includes(x));
    const missing = BILL_CATEGORIES.filter((x) => !base.includes(x) && x !== 'Other');
    const other = base.indexOf('Other');
    lists.systems = other < 0 ? [...base, ...missing] : [...base.slice(0, other), ...missing, ...base.slice(other)];
    return {
      buses: t.Buses.filter((b) => b.bus_no),
      routes: t.Routes,
      assignments: t['Route assignments'],
      dailyReports: t['Daily reports'].filter((report) => report.report_id && L.isActive(report)),
      trips: t.Trips.filter((trip) => trip.trip_id && L.isActive(trip)),
      entries,
      billLines: t['Bill lines'].filter((l) => l.entry_id),
      repairLines,
      expenseItems: t['Expense items'].filter((x) => x.expense_id && x.record_status !== 'Removed'),
      customCategories: t['Expense categories'].filter((c) => c.category_id && c.record_status !== 'Removed'),
      fees: t['Fee collections'].filter((f) => f.fee_id && f.record_status !== 'Removed'),
      voided: t.Entries.filter((e) => e.entry_id && e.record_status === 'Voided'),
      parts: t['Parts changed'].filter(L.isActive),
      workshops: t.Workshops.map((w) => w.workshop_name).filter(Boolean),
      docs: t['Bus documents'].filter((x) => x.bus_no && L.isActive(x)),
      tripSettings: t['Trip settings'],
      lists,
      settings: L.settingsMap(t.Settings),
    };
  }

  // Written by "Retread came back" so the cost shows in the bus's history and spending. Not a kind that can be chosen on the bill form.
  const TYRE_RETREAD = 'Tyre retread';
  const NEW_TYRE = 'New tyre'; // the buying cost of a tyre, charged to the bus it is first fitted on
  const tyreLine = (kind) => kind === TYRE_RETREAD || kind === NEW_TYRE;
  const activeBuses = (d) => d.buses.filter((b) => b.active !== false); // blank counts as active
  const routeName = (d, id) => (d.routes.find((r) => r.route_id === id) || {}).route_name || id || '';
  // A bus can run several trips to different places: show every route it is on today.
  const currentRoute = (d, busNo) => {
    const t = today();
    return d.assignments
      .filter((a) => a.bus_no === busNo && a.from_date && a.from_date <= t && (!a.to_date || a.to_date >= t))
      .map((a) => routeName(d, a.route_id)).join(' + ');
  };
  // a car, auto or van that runs no school trips goes by its model instead of "Bus 11"
  const busName = (b) => (b.school_trips === false && b.make_model ? b.make_model : `Bus ${b.bus_no}`);
  const busLabel = (d, b) => `${busName(b)}${currentRoute(d, b.bus_no) ? ` · ${currentRoute(d, b.bus_no)}` : ''}`;

  function entryTitle(e, parts, cats = []) {
    if (e.kind === KINDS.SERVICE) return 'Scheduled service';
    if (e.kind === KINDS.INSPECTION) return 'Inspection';
    if (e.kind === TYRE_RETREAD) return 'Tyre retread';
    if (e.kind === NEW_TYRE) return 'New tyre';
    if (parts.length) return parts.map((p) => p.part_name).slice(0, 3).join(', ');
    const distinct = [...new Set(cats)];
    return distinct.length > 1 ? distinct.join(' + ') : distinct[0] || e.system || e.kind;
  }

  // One trip is a run that ends at the school; a bus that goes out again after reaching it has another route and so another trip.
  const tripsPerDay = (d, busNo) => {
    const t = today();
    return Math.max(1, d.assignments.filter((a) => a.bus_no === busNo && a.from_date && a.from_date <= t && (!a.to_date || a.to_date >= t)).length);
  };

  // The trips a bus runs today, in order, with the expected pick-up and drop-off time set on each trip's route.
  // The settings in force on a date: the latest dated change on or before it, else the trip's base settings.
  // Until a planned km is set for a trip, the distance written in its route details ("... · 29 km · ...") is used.
  const kmFromNotes = (route) => Number(String(route?.notes || '').match(/(\d+(?:\.\d+)?) km/i)?.[1]) || '';
  const weekdayPlans = (d, busNo, date) => {
    const t = date;
    return d.assignments
      .filter((a) => a.bus_no === busNo && a.from_date && a.from_date <= t && (!a.to_date || a.to_date >= t))
      .map((a, i) => {
        const base = d.routes.find((x) => x.route_id === a.route_id) || {};
        const history = (d.tripSettings || []).filter((x) => x.route_id === a.route_id && x.effective_from && !x.day_type).sort((x, y) => String(x.effective_from).localeCompare(String(y.effective_from)));
        const r = { ...base, ...([...history].reverse().find((x) => x.effective_from <= t) || {}), route_name: base.route_name, notes: base.notes };
        // first stop: the one set for the trip, else read from the route's notes ("Starts 7.40 AM at X, ..." or "Trip 1: X 7.40 AM ...")
        const first = String(r.start_stop || '').trim()
          || (String(r.notes || '').match(/Starts [\d.: ]*(?:AM|PM)? ?at (.+?), reaches school/i)?.[1]
          || String(r.notes || '').match(/^Trip \d+: (.+?) \d+\.\d+ ?[AP]M/i)?.[1] || '').trim();
        return { trip_number: i + 1, route_id: a.route_id, start_stop: first, end_stop: String(r.end_stop || '').trim() || first, route_name: r.route_name || a.route_id, expected_start: r.expected_start || '', expected_end: r.expected_end || '', expected_evening_start: r.expected_evening_start || '', expected_evening_end: r.expected_evening_end || '', planned_km: hasKm(r.planned_km) ? r.planned_km : kmFromNotes(base), planned_evening_km: r.planned_evening_km ?? '',
          history: history.map((x) => ({ effective_from: x.effective_from, start_stop: x.start_stop || '', end_stop: x.end_stop || '', expected_start: x.expected_start || '', expected_end: x.expected_end || '', expected_evening_start: x.expected_evening_start || '', expected_evening_end: x.expected_evening_end || '', planned_km: x.planned_km ?? '', planned_evening_km: x.planned_evening_km ?? '' })) };
      });
  };
  // First stop of a route when none is set: read from its notes ("Starts 7.40 AM at X, ..." or "Trip 1: X 7.40 AM ...").
  const firstStopOf = (route) => String(route?.notes || '').match(/Starts [\d.: ]*(?:AM|PM)? ?at (.+?), reaches school/i)?.[1] || String(route?.notes || '').match(/^Trip \d+: (.+?) \d+\.\d+ ?[AP]M/i)?.[1] || '';
  // On Saturdays a bus that runs two or more trips runs one combined trip instead (same first stop, straight to school), with its own times and planned km.
  // The Saturday plan is kept on the bus's first trip with day_type 'Saturday'.
  const saturdayPlan = (d, busNo, date) => {
    const list = d.assignments.filter((a) => a.bus_no === busNo && a.from_date && a.from_date <= date && (!a.to_date || a.to_date >= date));
    if (list.length < 2) return null;
    const route = d.routes.find((x) => x.route_id === list[0].route_id) || {};
    const history = (d.tripSettings || []).filter((x) => x.route_id === list[0].route_id && x.day_type === 'Saturday' && x.effective_from).sort((x, y) => String(x.effective_from).localeCompare(String(y.effective_from)));
    const r = [...history].reverse().find((x) => x.effective_from <= date);
    const first = String(r?.start_stop || '').trim() || firstStopOf(route).trim();
    return {
      trip_number: 1, route_id: list[0].route_id, set: Boolean(r), route_name: `${route.route_name || list[0].route_id} (Saturday, combined)`,
      start_stop: first, end_stop: String(r?.end_stop || '').trim() || first,
      expected_start: r?.expected_start || '', expected_end: r?.expected_end || '', expected_evening_start: r?.expected_evening_start || '', expected_evening_end: r?.expected_evening_end || '',
      planned_km: r?.planned_km ?? '', planned_evening_km: r?.planned_evening_km ?? '',
      history: history.map((x) => ({ effective_from: x.effective_from, start_stop: x.start_stop || '', end_stop: x.end_stop || '', expected_start: x.expected_start || '', expected_end: x.expected_end || '', expected_evening_start: x.expected_evening_start || '', expected_evening_end: x.expected_evening_end || '', planned_km: x.planned_km ?? '', planned_evening_km: x.planned_evening_km ?? '' })),
    };
  };
  const tripPlans = (d, busNo, date = today()) => {
    if (new Date(`${date}T00:00:00`).getDay() === 6) {
      const sat = saturdayPlan(d, busNo, date);
      if (sat && sat.set) return [sat];
    }
    return weekdayPlans(d, busNo, date);
  };
  // A trip has a morning leg (first stop to school) and an evening leg (school to the drop-offs). Older records have no session and are morning legs.
  const hasKm = (v) => v !== '' && v != null && Number(v) > 0;
  const SESSIONS = ['Morning', 'Evening'];
  const sessionOf = (t) => (t.session === 'Evening' ? 'Evening' : 'Morning');
  // Lateness is judged on the morning leg only. Extra km counts on both legs.
  const metricsFor = (trip) => (sessionOf(trip) === 'Evening' ? { ...L.tripMetrics(trip), on_time: true, late_by_minutes: 0 } : L.tripMetrics(trip));
  // Expected times and planned km are set once per trip (Edit bus → Trip times) and read for every day.
  // Morning runs from the first stop to the school; evening from the school to the last drop-off.
  const expectedFor = (plan, session) => (plan ? (session === 'Evening'
    ? { start: plan.expected_evening_start, end: plan.expected_evening_end, km: hasKm(plan.planned_evening_km) ? plan.planned_evening_km : plan.planned_km, origin: plan.end_stop ? 'School' : '', destination: plan.end_stop }
    : { start: plan.expected_start, end: plan.expected_end, km: plan.planned_km, origin: plan.start_stop, destination: plan.start_stop ? 'School' : '' }) : {});
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

  // ---------- reads

  async function getLists() {
    const d = await load(LISTS_TABS);
    return {
      ...d.lists,
      workshops: d.workshops,
      expense_categories: [DAILY_EXPENSE, ...EXPENSE_CATEGORIES],
      expense_renewals: RENEWALS,
      oil_expense_categories: OIL_EXPENSE_CATEGORIES, // Engine oil and Brake oil, added under the Fuel expense tab
      expense_groups: EXPENSE_GROUPS.map((g) => ({ key: g.key, label: g.label, categories: g.cats })), // the two groups of Add an expense
      custom_expense_categories: d.customCategories.map((c) => ({ category_id: c.category_id, bus_no: c.bus_no, name: c.name, kind: c.kind })), // names a bus added for itself
      buses: activeBuses(d).map((b) => ({ bus_no: b.bus_no, school_trips: b.school_trips !== false, model: b.make_model || '', seats: b.seats || '', label: busLabel(d, b), trips: tripsPerDay(d, b.bus_no), plans: tripPlans(d, b.bus_no) })),
      aiEnabled: Boolean(readBill) && String(d.settings.ai_enabled ?? 'TRUE').toUpperCase() !== 'FALSE',
      today: today(),
    };
  }

  // Everything spent on a bus in a year: bills (repairs, services, tyres) plus what was added as expenses (diesel, salary, insurance…) and typed in daily reports
  // (the year is an academic year like 2026-27: 1 April 2026 to 31 March 2027)
  const inAcademicYear = (date, year) => { const a = Number(String(year).slice(0, 4)); const x = String(date || '').slice(0, 10); return x >= `${a}-04-01` && x <= `${a + 1}-03-31`; };
  const spendInYear = (d, busNo, year) => {
    const sum = (rows, dateKey, amountKey) => rows.filter((r) => (!busNo || r.bus_no === busNo) && inAcademicYear(r[dateKey], year)).reduce((a, r) => a + (Number(r[amountKey]) || 0), 0);
    return sum(d.entries, 'date_in', 'total_cost') + sum(d.expenseItems, 'expense_date', 'amount') + sum(d.dailyReports, 'report_date', 'expenses');
  };

  // each bus's mileage at its last full-tank fill: km since the previous full tank / litres put in since then (the interval that ended at the latest
  // verified fill). A bus with no verified interval falls back to its latest estimate (as in the Fuel & mileage report).
  const lowestMileage = (b) => { const n = Number(b.min_mileage); return Number.isFinite(n) && n > 0 ? n : 0; }; // the bus's own lowest acceptable km/L (0 = none set)
  const mileageAt = (fuelRows, t) => (busNo, min = 0) => {
    const recs = withMileage(fuelRows.filter((r) => r.bus_no === busNo && r.record_status !== 'Removed' && r.fuel_date && r.fuel_date <= t));
    const verified = recs.filter((r) => r.mileage);
    const last = verified.at(-1) || recs.filter((r) => r.est_mileage).at(-1);
    if (!last) return { mileage: '', estimated: false, band: '', date: '' };
    const estimated = !verified.length;
    const m = estimated ? last.est_mileage : last.mileage;
    return { mileage: m, estimated, band: min ? (m < min ? 'bad' : 'good') : m >= MILEAGE_GOOD ? 'good' : m >= MILEAGE_AVERAGE ? 'average' : 'bad', date: last.fuel_date };
  };

  async function getFleet() {
    const d = await load();
    const t = today();
    const year = academicYearOf(t); // spending is added up for the academic year, 1 April to 31 March
    // a tyre change is a tyre taken off the bus for repair, retreading or scrap (moving it to another wheel is not one)
    const [fitments, stopRows, fuelRows] = await (storage.readMany ? storage.readMany(['Tyre fitments', 'Bus stops', 'Fuel records']) : Promise.all([storage.read('Tyre fitments'), storage.read('Bus stops'), storage.read('Fuel records')]));
    // each bus's mileage at its last full-tank fill: km since the previous full tank / litres put in since then (the interval that ended at the latest
    // verified fill). A bus with no verified interval falls back to its latest estimate (as in the Fuel & mileage report).
    const minOf = lowestMileage;
    const mileageOf = mileageAt(fuelRows, t);
    const tyreChanges = (busNo) => fitments.filter((f) => f.bus_no === busNo && f.removed_date && f.removed_to && f.removed_to !== 'Position changed').length;
    // the students a bus carries: the total of its timetable's stops
    const studentsOf = (busNo) => liveStops(stopRows, busNo).reduce((a, s) => a + (Number(s.students) || 0), 0);
    // this year's spending on each bus: fuel (diesel), driver (driver and cleaner salary and beta); the rest is the bus expense
    const fuelOf = {};
    const driverOf = {};
    const customKind = (busNo, name) => d.customCategories.find((c) => c.bus_no === busNo && c.name === name)?.kind;
    for (const a of expenseAtoms(d)) {
      if (!inAcademicYear(a.date, year)) continue;
      const amount = Number(a.amount) || 0;
      const kind = customKind(a.bus_no, a.category);
      if (FUEL_EXPENSE_CATEGORIES.includes(a.category) || kind === 'fuel') fuelOf[a.bus_no] = (fuelOf[a.bus_no] || 0) + amount;
      else if (DRIVER_EXPENSE_CATEGORIES.includes(a.category) || kind === 'driver') driverOf[a.bus_no] = (driverOf[a.bus_no] || 0) + amount;
    }
    const cents = (n) => Math.round(n * 100) / 100;
    const rows = activeBuses(d).map((b) => {
      const be = d.entries.filter((e) => e.bus_no === b.bus_no);
      const svc = L.serviceStatus(b, be, d.settings, t);
      const spent = L.spentSinceLastService(be);
      const spentYear = spendInYear(d, b.bus_no, year);
      const f = L.findings({ bus: b, busEntries: d.repairLines.filter((x) => x.bus_no === b.bus_no), busParts: d.parts.filter((p) => p.bus_no === b.bus_no), allEntries: d.repairLines, allParts: d.parts, activeBusCount: activeBuses(d).length, routes: d.routes, today: t });
      return {
        bus_no: b.bus_no,
        tyre_changes: tyreChanges(b.bus_no),
        route: currentRoute(d, b.bus_no),
        make_model: b.make_model,
        seats: b.seats || '',
        year: b.year,
        status: b.status || STATUS.ON_ROUTE,
        odometer: svc.odometer,
        last_service: svc.last ? svc.last.date_in : '',
        service: { state: svc.state, progress: svc.progress, kmLeft: svc.kmLeft ?? null, daysLeft: svc.daysLeft ?? null },
        spent_since_service: spent.total,
        spent_year: spentYear,
        ...(() => { const m = mileageOf(b.bus_no, minOf(b)); return { mileage: m.mileage, mileage_estimated: m.estimated, mileage_band: m.band, mileage_date: m.date, min_mileage: minOf(b) || '' }; })(),
        fuel_expense: cents(fuelOf[b.bus_no] || 0),
        driver_expense: cents(driverOf[b.bus_no] || 0),
        bus_expense: cents(spentYear - (fuelOf[b.bus_no] || 0) - (driverOf[b.bus_no] || 0)), // everything else, so the three always add up to the year's total
        students: studentsOf(b.bus_no),
        cost_per_student: studentsOf(b.bus_no) ? Math.round(spentYear / studentsOf(b.bus_no)) : '', // this year's total expenses for the bus / its students
        repairs12: L.repairsInLastYear(be, t).length,
        watch: f.watch.map((w) => `${w.system} ×${w.count}`),
      };
    });
    return {
      today: t,
      summary: {
        onRoute: rows.filter((r) => r.status === STATUS.ON_ROUTE).length,
        inWorkshop: rows.filter((r) => r.status === STATUS.IN_WORKSHOP).length,
        dueSoon: rows.filter((r) => r.service.state === 'due' || r.service.state === 'overdue').length,
        repairs12: rows.reduce((a, r) => a + r.repairs12, 0),
        spendYear: spendInYear(d, '', year),
        year,
      },
      mileage_bands: { good: MILEAGE_GOOD, average: MILEAGE_AVERAGE },
      buses: rows,
    };
  }

  // The bus page for staff and drivers: the bus itself, with none of the service history, costs or findings.
  async function getBusBasic(busNo) {
    const d = await load(PLAN_TABS);
    const b = d.buses.find((x) => x.bus_no === busNo);
    if (!b) throw new UserError(`There is no bus "${busNo}".`, 404);
    const bus = { bus_no: b.bus_no, reg_no: b.reg_no || '', chassis_no: b.chassis_no || '', engine_no: b.engine_no || '', make_model: b.make_model || '', year: b.year || '', seats: b.seats || '', driver_name: b.driver_name || '', cleaner_name: b.cleaner_name || '', incharge_name: b.incharge_name || '', status: b.status || STATUS.ON_ROUTE, active: b.active !== false, route: currentRoute(d, busNo) };
    return { bus, today: today(), limited: true };
  }

  async function getBus(busNo) {
    const d = await load();
    const t = today();
    const b = d.buses.find((x) => x.bus_no === busNo);
    if (!b) throw new UserError(`There is no bus "${busNo}".`, 404);
    const be = d.entries.filter((e) => e.bus_no === busNo);
    const bp = d.parts.filter((p) => p.bus_no === busNo);
    const svc = L.serviceStatus(b, be, d.settings, t);
    const periods = L.costPeriods(be);
    const spent = L.spentSinceLastService(be);
    const f = L.findings({ bus: b, busEntries: d.repairLines.filter((x) => x.bus_no === b.bus_no), busParts: bp, allEntries: d.repairLines, allParts: d.parts, activeBusCount: activeBuses(d).length, routes: d.routes, today: t });
    const docs = d.docs.filter((x) => x.bus_no === busNo);
    const docDate = (type) => (docs.filter((x) => x.doc_type === type).sort((a, z) => (a.valid_until < z.valid_until ? 1 : -1))[0] || {}).valid_until || '';

    const entries = [...be].sort(L.byDate).reverse().map((e) => {
      const parts = bp.filter((p) => p.entry_id === e.entry_id);
      const before = periods.find((p) => p.end && p.end.entry_id === e.entry_id);
      return {
        ...e,
        title: entryTitle(e, parts, d.billLines.filter((l) => l.entry_id === e.entry_id && l.record_status !== 'Corrected' && l.record_status !== 'Voided').map((l) => canon(l.category))),
        route_name: routeName(d, e.route_at_time),
        parts,
        bill_url: storage.fileUrl(e.bill_link),
        photo_urls: String(e.photo_links || '').split(',').map((s) => s.trim()).filter(Boolean).map(storage.fileUrl),
        between: before ? { since: before.start ? before.start.date_in : null, total: before.total, jobs: before.jobs.filter((j) => !tyreLine(j.kind)).length } : null,
      };
    });
    const tyreHistory = L.partHistory(bp.filter((part) => /tyre|tire/i.test(part.part_name)), Object.fromEntries(d.entries.map((entry) => [entry.entry_id, entry])))
      .flatMap((group) => group.items.map((item, index) => ({
        part_name: group.part_name,
        position: group.position,
        date: item.date_in,
        odometer_km: item.odometer_km || null,
        fitted_part_no: item.fitted_part_no,
        km_survived: group.items[index + 1] && item.odometer_km && group.items[index + 1].odometer_km
          ? group.items[index + 1].odometer_km - item.odometer_km
          : null,
        replaced_on: group.items[index + 1]?.date_in || '',
      })))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      today: t,
      documents: d.docs.filter((x) => x.bus_no === busNo).sort((a, z) => String(z.valid_until).localeCompare(String(a.valid_until))).map((x) => ({ doc_type: x.doc_type, doc_number: x.doc_number || '', valid_until: x.valid_until || '', file_url: storage.fileUrl(x.file_link), state: !x.valid_until ? 'unknown' : x.valid_until < t ? 'expired' : x.valid_until <= L.addDays(t, 30) ? 'soon' : 'valid' })),
      bus: { ...b, status: b.status || STATUS.ON_ROUTE, route: currentRoute(d, busNo), trip_plans: weekdayPlans(d, busNo, today()), saturday_plan: saturdayPlan(d, busNo, today()) },
      facts: {
        odometer: svc.odometer,
        last_service: svc.last ? svc.last.date_in : '',
        service: { state: svc.state, kmLeft: svc.kmLeft ?? null, daysLeft: svc.daysLeft ?? null },
        spent_since_service: spent.total,
        spent_since_date: spent.since ? spent.since.date_in : null,
        spent_year: spendInYear(d, busNo, academicYearOf(t)),
        repairs12: L.repairsInLastYear(be, t).length,
        fitness_until: docDate('Fitness certificate'),
        insurance_until: docDate('Insurance'),
        tax_until: docDate('Road tax'),
        permit_until: docDate('Permit'),
      },
      spending: {
        current: { total: spent.total, since: spent.since ? spent.since.date_in : null, jobs: spent.jobs.map((j) => entryTitle(j, bp.filter((p) => p.entry_id === j.entry_id))) },
        periods: periods.map((p) => ({ from: p.start ? p.start.date_in : null, to: p.end ? p.end.date_in : null, total: p.total, jobs: p.jobs.filter((j) => !tyreLine(j.kind)).length })),
      },
      findings: f.findings,
      lifeChart: f.lifeChart,
      tyreHistory,
      entries,
      voided: d.voided.filter((e) => e.bus_no === busNo).sort(L.byDate).reverse().map((e) => ({
        entry_id: e.entry_id, kind: e.kind, title: (d.billLines.filter((l) => l.entry_id === e.entry_id && l.record_status !== 'Corrected' && l.record_status !== 'Voided').map((l) => canon(l.category)).filter((c, i, all) => all.indexOf(c) === i).join(' + ')) || e.system || e.kind, date_in: e.date_in, total_cost: e.total_cost,
        reason: e.voided_reason, removed_by: e.voided_by, removed_at: e.voided_at,
      })),
    };
  }

  async function getEntry(entryId) {
    const d = await load();
    const e = d.entries.find((x) => x.entry_id === entryId);
    if (!e) throw new UserError(`Entry ${entryId} was not found, or it has already been corrected or removed.`, 404);
    const lines = d.billLines.filter((l) => l.entry_id === entryId && l.record_status !== 'Corrected' && l.record_status !== 'Voided').map((l) => ({ category: canon(l.category), amount: l.amount, description: l.description || '' }));
    return { ...e, lines: lines.length ? lines : [{ category: e.system, amount: '', description: '' }], parts: d.parts.filter((p) => p.entry_id === entryId), bill_url: storage.fileUrl(e.bill_link) };
  }

  async function getRepeats() {
    const d = await load();
    const t = today();
    const buses = activeBuses(d);
    const systems = d.lists.systems.filter((s) => s !== 'Other');
    const matrix = L.repeatMatrix(d.repairLines, buses, systems, t).map((r) => ({ ...r, route: currentRoute(d, r.bus_no) }));
    const patterns = buses.flatMap((b) => {
      const f = L.findings({ bus: b, busEntries: d.repairLines.filter((e) => e.bus_no === b.bus_no), busParts: d.parts.filter((p) => p.bus_no === b.bus_no), allEntries: d.repairLines, allParts: d.parts, activeBusCount: buses.length, routes: d.routes, today: t });
      if (!f.watch.length) return [];
      const extra = f.findings.find((x) => x.level === 'crit' && !/ repaired \d+ times/.test(x.title)) || f.findings.find((x) => !/ repaired \d+ times/.test(x.title));
      return [{ bus_no: b.bus_no, headline: `Bus ${b.bus_no} · ${f.watch[0].system} ×${f.watch[0].count}`, count: f.watch[0].count, detail: extra ? extra.title : '' }];
    }).sort((a, b) => b.count - a.count).slice(0, 6);
    return { systems, matrix, patterns, today: t };
  }

  async function getDailyReport(startDate = today(), endDate = startDate, busNo = '', filters = {}) {
    const from = String(startDate || today());
    const to = String(endDate || from);
    const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00`));
    if (!validDate(from) || !validDate(to)) throw new UserError('Choose valid start and end dates.');
    if (from > to) throw new UserError('The start date must be on or before the end date.');
    const dayCount = L.daysBetween(from, to) + 1;
    if (dayCount > 366) throw new UserError('Choose a date range of 366 days or less.');
    const d = await load();
    const active = activeBuses(d);
    const selectedBus = String(busNo || '').trim();
    if (selectedBus && !active.some((bus) => bus.bus_no === selectedBus)) throw new UserError(`Bus ${selectedBus} is not active or does not exist.`, 404);
    const buses = selectedBus ? active.filter((bus) => bus.bus_no === selectedBus) : active;
    // Buses do not run on Sundays, so those days are not listed (unless something was reported or billed on one).
    const isSunday = (date) => new Date(`${date}T00:00:00`).getDay() === 0;
    const days = Array.from({ length: dayCount }, (_, index) => L.addDays(from, index))
      .filter((date) => !isSunday(date) || d.dailyReports.some((r) => r.report_date === date) || d.trips.some((t) => t.trip_date === date) || d.entries.some((e) => e.date_in === date && Number(e.total_cost) > 0) || d.expenseItems.some((x) => x.expense_date === date) || d.fees.some((f) => f.collected_date === date));
    const allRows = days.flatMap((reportDate) => {
      const reports = d.dailyReports.filter((report) => report.report_date === reportDate);
      const trips = d.trips.filter((trip) => trip.trip_date === reportDate).sort((a, b) => (Number(a.trip_number) - Number(b.trip_number)) || (SESSIONS.indexOf(sessionOf(a)) - SESSIONS.indexOf(sessionOf(b))) || String(a.actual_start).localeCompare(String(b.actual_start)));
      return buses.map((bus) => {
        const daily = reports.find((report) => report.bus_no === bus.bus_no);
        const plans = tripPlans(d, bus.bus_no, reportDate);
        const busTrips = trips.filter((trip) => trip.bus_no === bus.bus_no).map((saved) => {
          // Expected times are read from the trip's route, so changing them there changes every day (past ones too).
          const plan = plans[Number(saved.trip_number) - 1];
          const trip = { ...saved };
          const exp = expectedFor(plan, sessionOf(saved));
          if (HHMM.test(exp.start)) trip.scheduled_start = exp.start;
          if (HHMM.test(exp.end)) trip.scheduled_end = exp.end;
          trip.session = sessionOf(saved);
          if (exp.origin && exp.destination) { trip.origin = exp.origin; trip.destination = exp.destination; }
          trip.planned_from_plan = hasKm(exp.km);
          if (trip.planned_from_plan) trip.planned_km = Number(exp.km);
          Object.assign(trip, metricsFor(trip), trip.planned_from_plan ? {} : { extra_km: saved.extra_km, actual_km: saved.actual_km });
          return {
            ...trip,
            photo_url: storage.fileUrl(trip.photo_link),
            timing_status: sessionOf(trip) === 'Evening' ? 'Lateness not checked' : trip.on_time ? 'On time' : `Late by ${trip.late_by_minutes} min`,
          };
        });
        // Everything spent on the bus that day: what was typed in the daily report, plus the bills entered for that day (repairs, services, tyres)
        const dayBills = d.entries.filter((e) => e.bus_no === bus.bus_no && e.date_in === reportDate);
        const billExpenses = dayBills.reduce((a, e) => a + (Number(e.total_cost) || 0), 0);
        const billByCategory = {};
        for (const e of dayBills) {
          const ls = d.billLines.filter((l) => l.entry_id === e.entry_id && l.record_status !== 'Corrected' && l.record_status !== 'Voided');
          for (const l of ls.length ? ls.map((x) => [canon(x.category), Number(x.amount) || 0]) : [[e.system || e.kind, Number(e.total_cost) || 0]]) billByCategory[l[0]] = (billByCategory[l[0]] || 0) + l[1];
        }
        // fees the students paid count as income on the day they were collected, on top of any income typed for the bus day in the past
        const feeIncome = d.fees.filter((f) => f.bus_no === bus.bus_no && f.collected_date === reportDate).reduce((a, f) => a + (Number(f.amount) || 0), 0);
        const typedExpenses = Number(daily?.expenses) || 0;
        const categoryExpenses = {};
        for (const x of d.expenseItems.filter((x) => x.bus_no === bus.bus_no && x.expense_date === reportDate)) categoryExpenses[x.category] = (categoryExpenses[x.category] || 0) + (Number(x.amount) || 0);
        const itemExpenses = Object.values(categoryExpenses).reduce((a, b) => a + b, 0);
        const reported = Boolean(daily);
        const lateTrips = busTrips.filter((trip) => !trip.on_time).length;
        return {
          report_date: reportDate,
          bus_no: bus.bus_no,
          driver_name: daily?.driver_name || bus.driver_name || '',
          route: currentRoute(d, bus.bus_no),
          status: !reported ? 'Not reported' : lateTrips ? 'Late' : 'On time',
          trip_count: new Set(busTrips.map((trip) => Number(trip.trip_number))).size,
          trips_expected: Math.max(1, plans.length),
          late_trips: lateTrips,
          income_collected: (Number(daily?.income_collected) || 0) + feeIncome,
          fee_income: feeIncome,
          expenses: typedExpenses + itemExpenses + billExpenses,
          bill_expenses: billExpenses,
          category_expenses: Object.entries({ ...(typedExpenses ? { [DAILY_EXPENSE]: typedExpenses } : {}), ...categoryExpenses }).concat(Object.entries(billByCategory).filter(([, v]) => v)).reduce((acc, [k, v]) => ({ ...acc, [k]: (acc[k] || 0) + v }), {}),
          net_collection: (Number(daily?.income_collected) || 0) + feeIncome - typedExpenses - itemExpenses - billExpenses,
          extra_km: busTrips.reduce((sum, trip) => sum + Math.max(0, Number(trip.extra_km) || 0), 0),
          trips: busTrips,
        };
      });
    });
    // Optional filters on the rows (the summary then covers just those rows).
    const { status = '', late = '', extra = '' } = filters || {};
    const rows = allRows.filter((row) => (!status || row.status === status)
      && (late !== 'with' || row.late_trips > 0) && (late !== 'none' || row.late_trips === 0)
      && (extra !== 'over' || row.extra_km > 0) && (extra !== 'within' || row.extra_km === 0));
    return {
      filters: { status, late, extra },
      from,
      to,
      bus_no: selectedBus,
      bus_count: buses.length,
      days: dayCount,
      buses: rows,
      summary: {
        total_bus_days: rows.length,
        reported_bus_days: rows.filter((row) => row.trip_count > 0).length,
        missing_report_days: rows.filter((row) => row.trip_count === 0).length,
        late_buses: rows.filter((row) => row.status === 'Late').length,
        trips: rows.reduce((sum, row) => sum + row.trips.length, 0),
        extra_km: rows.reduce((sum, row) => sum + row.extra_km, 0),
        income_collected: rows.reduce((sum, row) => sum + row.income_collected, 0),
        expenses: rows.reduce((sum, row) => sum + row.expenses, 0),
        by_category: rows.reduce((acc, row) => { for (const [k, v] of Object.entries(row.category_expenses)) acc[k] = (acc[k] || 0) + v; return acc; }, {}),
        net_collection: rows.reduce((sum, row) => sum + row.net_collection, 0),
      },
    };
  }

  // Every expense as one figure { bus_no, date, category, amount }: a bill's lines (or its total), added expenses and the typed daily totals.
  function* expenseAtoms(d) {
    for (const e of d.entries) {
      const lines = d.billLines.filter((l) => l.entry_id === e.entry_id && l.record_status !== 'Corrected' && l.record_status !== 'Voided');
      if (lines.length) for (const l of lines) yield { bus_no: e.bus_no, date: e.date_in, category: canon(l.category), amount: l.amount };
      else yield { bus_no: e.bus_no, date: e.date_in, category: canon(e.system || e.kind), amount: e.total_cost };
    }
    for (const x of d.expenseItems) yield { bus_no: x.bus_no, date: x.expense_date, category: x.category, amount: x.amount };
    for (const r of d.dailyReports) yield { bus_no: r.bus_no, date: r.report_date, category: DAILY_EXPENSE, amount: r.expenses };
  }

  // Expenses per bus per month of an academic year (April to March; the year is the year it starts in, 2026 for 2026-27), split by category: bills (by their lines), added expenses and the plain daily running total.
  async function getMonthlyExpenses(yearInput = '') {
    const d = await load();
    const startOf = (date) => { const y = Number(String(date).slice(0, 4)); return String(Number(String(date).slice(5, 7)) >= 4 ? y : y - 1); }; // the academic year a date is in
    const year = /^\d{4}$/.test(String(yearInput)) ? String(yearInput) : startOf(today());
    const buses = activeBuses(d);
    const known = new Set(buses.map((b) => b.bus_no));
    const years = new Set([startOf(today())]);
    const months = Array.from({ length: 12 }, (_, i) => { const m = ((3 + i) % 12) + 1; return { month: `${Number(year) + (m >= 4 ? 0 : 1)}-${String(m).padStart(2, '0')}`, buses: {} }; }); // April first, March last
    const yearly = {};
    const tally = (slot, busNo, category, value) => {
      const bus = slot[busNo] || (slot[busNo] = { total: 0, by_category: {} });
      bus.total += value;
      bus.by_category[category] = (bus.by_category[category] || 0) + value;
    };
    const add = (busNo, date, category, amount) => {
      const value = Number(amount) || 0;
      const text = String(date || '');
      if (!known.has(busNo) || !value || !/^\d{4}-\d{2}/.test(text)) return;
      const y = startOf(text);
      years.add(y);
      tally(yearly[y] || (yearly[y] = {}), busNo, category, value);
      if (y === year) tally(months[(Number(text.slice(5, 7)) + 8) % 12].buses, busNo, category, value);
    };
    for (const a of expenseAtoms(d)) add(a.bus_no, a.date, a.category, a.amount);
    return { year, years: [...years].sort().reverse(), yearly: [...years].sort().map((y) => ({ year: y, buses: yearly[y] || {} })), buses: buses.map((b) => ({ bus_no: b.bus_no, label: busLabel(d, b) })), months };
  }

  // Every individual expense of a bus (or all buses) between two dates: bill lines, added expenses and the old typed daily total.
  async function getExpenseDetail(busNo = '', startDate = '', endDate = '') {
    const valid = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00`));
    const from = String(startDate), to = String(endDate || startDate);
    if (!valid(from) || !valid(to)) throw new UserError('Choose valid start and end dates.');
    if (from > to) throw new UserError('The start date must be on or before the end date.');
    const d = await load();
    const buses = activeBuses(d);
    const bus = String(busNo || '').trim();
    if (bus && !buses.some((b) => b.bus_no === bus)) throw new UserError(`Bus ${bus} is not active or does not exist.`, 404);
    const known = new Set(buses.map((b) => b.bus_no));
    const inScope = (b, date) => (bus ? b === bus : known.has(b)) && date >= from && date <= to;
    const items = [];
    for (const e of d.entries) {
      if (!inScope(e.bus_no, e.date_in)) continue;
      const lines = d.billLines.filter((l) => l.entry_id === e.entry_id && l.record_status !== 'Corrected' && l.record_status !== 'Voided');
      const base = { date: e.date_in, bus_no: e.bus_no, source: 'Bill', workshop: e.workshop || '', bill_no: e.bill_no || '', bill_url: e.bill_link ? storage.fileUrl(e.bill_link) : '', entry_id: e.entry_id };
      if (lines.length) for (const l of lines) items.push({ ...base, category: canon(l.category), amount: Number(l.amount) || 0, detail: l.description || e.problem_reported || '' });
      else items.push({ ...base, category: canon(e.system || e.kind), amount: Number(e.total_cost) || 0, detail: e.problem_reported || '' });
    }
    for (const x of d.expenseItems) if (inScope(x.bus_no, x.expense_date)) items.push({ date: x.expense_date, bus_no: x.bus_no, source: x.fuel_id ? 'Fuel record' : 'Expense', category: x.category, amount: Number(x.amount) || 0, detail: x.note || '' });
    for (const r of d.dailyReports) if (inScope(r.bus_no, r.report_date) && Number(r.expenses)) items.push({ date: r.report_date, bus_no: r.bus_no, source: 'Daily report', category: DAILY_EXPENSE, amount: Number(r.expenses) || 0, detail: r.notes || '' });
    const rows = items.filter((i) => i.amount).sort((a, b) => a.date.localeCompare(b.date) || a.bus_no.localeCompare(b.bus_no));
    return { bus_no: bus, from, to, items: rows, total: rows.reduce((a, i) => a + i.amount, 0) };
  }

  async function saveDailyReport(input, photos = []) {
    const report = {
      report_date: String(input.report_date || '').trim(),
      bus_no: String(input.bus_no || '').trim(),
      driver_name: String(input.driver_name || '').trim(),
      income_collected: Number(input.income_collected ?? 0), // no longer typed in the bus-day form: fees are entered under Fees collected
      expenses: Number(input.expenses ?? 0), // no longer typed in the bus-day form: expenses are added as expenses or bills
      notes: String(input.notes || '').trim(),
    };
    const tripInputs = Array.isArray(input.trips) ? input.trips : [];
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(report.report_date) && !Number.isNaN(Date.parse(`${report.report_date}T00:00:00`));
    const validTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
    if (!validDate || report.report_date > today()) throw new UserError('Choose a valid report date that is not in the future.');
    if (!activeBuses(await load()).some((bus) => bus.bus_no === report.bus_no)) throw new UserError('Choose an active bus.');
    if (!report.driver_name) throw new UserError('Enter the driver name for this daily report.');
    if (![report.income_collected, report.expenses].every(Number.isFinite) || report.income_collected < 0 || report.expenses < 0) throw new UserError('Income and expenses must be zero or a positive amount.');
    if (tripInputs.length < 1 || tripInputs.length > 12) throw new UserError('Enter at least one trip.');
    // Photos are optional. photo_for says which trips (0-based) the uploaded files belong to, in order.
    const photoFor = Array.isArray(input.photo_for) ? input.photo_for.map(Number) : photos.map((_, i) => i);
    if (photoFor.length !== photos.length || new Set(photoFor).size !== photoFor.length || photoFor.some((i) => !Number.isInteger(i) || i < 0 || i >= tripInputs.length)) throw new UserError('The photos do not match the trips.');
    const photoOfTrip = tripInputs.map((_, i) => (photoFor.includes(i) ? photos[photoFor.indexOf(i)] : null));
    const plansNow = tripPlans(await load(), report.bus_no, report.report_date);
    const trips = tripInputs.map((item, index) => ({
      trip_number: item.trip_number === undefined || item.trip_number === '' ? index + 1 : Number(item.trip_number),
      session: item.session === undefined || item.session === '' ? 'Morning' : String(item.session),
      origin: expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).origin || String(item.origin || '').trim(),
      destination: expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).destination || String(item.destination || '').trim(),
      scheduled_start: HHMM.test(expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).start || '') ? expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).start : String(item.scheduled_start || '').trim(),
      actual_start: String(item.actual_start || '').trim(),
      scheduled_end: HHMM.test(expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).end || '') ? expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).end : String(item.scheduled_end || '').trim(),
      actual_end: String(item.actual_end || '').trim(),
      planned_km: hasKm(expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).km) ? Number(expectedFor(plansNow[Number(item.trip_number || index + 1) - 1], item.session).km) : Number(item.planned_km),
      start_odometer_km: Number(item.start_odometer_km),
      end_odometer_km: Number(item.end_odometer_km),
      notes: String(item.notes || '').trim(),
    }));
    for (let index = 0; index < trips.length; index++) {
      const trip = trips[index];
      const label = `Trip ${trip.trip_number} ${trip.session.toLowerCase()}`;
      if (!Number.isInteger(trip.trip_number) || trip.trip_number < 1 || trip.trip_number > 6 || !SESSIONS.includes(trip.session)) throw new UserError('Each trip must be a morning or evening leg of trip 1 to 6.');
      if (trips.findIndex((x) => x.trip_number === trip.trip_number && x.session === trip.session) !== index) throw new UserError(`${label} is entered twice.`);
      if (!trip.origin || !trip.destination) throw new UserError(`Enter the origin and destination for ${label}.`);
      if (![trip.scheduled_start, trip.actual_start, trip.scheduled_end, trip.actual_end].every(validTime)) throw new UserError(`Enter all scheduled and actual times for ${label}.`);
      if (![trip.planned_km, trip.start_odometer_km, trip.end_odometer_km].every(Number.isFinite) || trip.planned_km <= 0 || trip.start_odometer_km < 0 || trip.end_odometer_km <= trip.start_odometer_km) throw new UserError(`Enter a positive planned distance and increasing odometer readings for ${label}.`);
      if (photoOfTrip[index] && !photoOfTrip[index].mimetype.startsWith('image/')) throw new UserError(`The file for ${label} must be an image.`);
      const clash = trips.slice(0, index).find((x) => trip.start_odometer_km < x.end_odometer_km && x.start_odometer_km < trip.end_odometer_km);
      if (clash) throw new UserError(`The odometer readings of ${label} overlap Trip ${clash.trip_number} ${clash.session.toLowerCase()}.`);
    }
    const d = await load();
    const bus = d.buses.find((item) => item.bus_no === report.bus_no);
    const existingReport = d.dailyReports.find((item) => item.report_date === report.report_date && item.bus_no === report.bus_no);
    // A day that only has fee income (no trips yet) takes the trips and keeps its income, expenses and notes.
    if (existingReport && d.trips.some((t) => t.report_id === existingReport.report_id || (t.trip_date === report.report_date && t.bus_no === report.bus_no))) throw new UserError(`A daily report for Bus ${report.bus_no} already exists on ${report.report_date}.`);
    const photoLinks = await Promise.all(photoOfTrip.map((photo, index) => (photo ? storage.saveFile(
      `Photos/Bus ${report.bus_no}/Daily trips`,
      `${report.report_date} Trip ${trips[index].trip_number}${trips[index].session === 'Evening' ? ' evening' : ''} ${photo.originalname}`,
      photo.buffer,
    ) : '')));
    const now = localNow();
    return storage.transact((tx) => {
      const allReports = tx.read('Daily reports');
      const reportId = existingReport ? existingReport.report_id : `D-${report.report_date}-${report.bus_no}-${String(allReports.length + 1).padStart(3, '0')}`;
      const savedTrips = trips.map((trip, index) => {
        const metrics = metricsFor(trip);
        const tripId = `${reportId}-T${trip.trip_number}${trip.session === 'Evening' ? 'E' : ''}`;
        return {
          trip_id: tripId,
          report_id: reportId,
          trip_date: report.report_date,
          bus_no: report.bus_no,
          ...trip,
          ...metrics,
          photo_link: photoLinks[index],
          entered_by: user,
          entered_at: now,
        };
      });
      if (existingReport) tx.update('Daily reports', (r) => r.report_id === reportId, { driver_name: report.driver_name || existingReport.driver_name || bus?.driver_name || '' });
      else tx.append('Daily reports', [{
        report_id: reportId,
        ...report,
        driver_name: report.driver_name || bus?.driver_name || '',
        entered_by: user,
        entered_at: now,
      }]);
      tx.append('Trips', savedTrips);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Daily reports', record_id: reportId, field: '', old_value: '', new_value: `Bus ${report.bus_no}, income ${report.income_collected}, expenses ${report.expenses}, ${trips.length} trip${trips.length === 1 ? '' : 's'}` }]);
      return { report_id: reportId, bus_no: report.bus_no, driver_name: report.driver_name || bus?.driver_name || '', trip_ids: savedTrips.map((trip) => trip.trip_id) };
    });
  }

  // Add a category: a name of its own for one bus, under Driver expense, Fuel expense or Insurance / tax. The name then
  // appears in the Driver expense, Insurance / tax or Fuel expense tab of that bus.
  async function addExpenseCategory(input = {}) {
    const bus_no = String(input.bus_no || '').trim();
    const kind = String(input.kind || '').trim();
    const name = String(input.name || '').trim().replace(/\s+/g, ' ');
    if (!CATEGORY_KINDS[kind]) throw new UserError('Choose Driver expense, Fuel expense or Insurance / tax.');
    if (name.length < 2 || name.length > 40) throw new UserError('Type the name of the expense (2 to 40 characters).');
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === bus_no && b.active !== false);
      if (!bus) throw new UserError('Choose an active bus.', 404);
      const taken = [DAILY_EXPENSE, ...EXPENSE_CATEGORIES, ...FUEL_EXPENSE_CATEGORIES, ...tx.read('Expense categories').filter((c) => c.bus_no === bus_no && c.record_status !== 'Removed').map((c) => c.name)];
      if (taken.some((x) => x.toLowerCase() === name.toLowerCase())) throw new UserError(`"${name}" is already an expense category.`);
      const category_id = `C-${randomUUID().slice(0, 8)}`;
      tx.append('Expense categories', [{ category_id, bus_no, name, kind, record_status: 'Active', entered_by: user, entered_at: now }]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Expense categories', record_id: category_id, field: CATEGORY_KINDS[kind], old_value: '', new_value: `Bus ${bus_no}: ${name}` }]);
      return { category_id, bus_no, name, kind, kind_label: CATEGORY_KINDS[kind] };
    });
  }

  // Expenses for a bus-day without the full trip form. Adds to the day's expenses (or replaces them,
  // to correct a mistake), creating the daily report if the day has none yet.
  async function saveExpense(input) {
    const bus_no = String(input.bus_no || '').trim();
    const report_date = String(input.report_date || '').trim();
    let amount = Number(input.amount);
    const replace = input.mode === 'replace';
    let note = String(input.note || '').trim();
    const category = String(input.category || '').trim() || DAILY_EXPENSE;
    // Insurance only: a discount (if applicable) comes off what was typed, so the expense is what was actually paid
    const discount = category === 'Insurance' && String(input.discount ?? '').trim() !== '' ? Number(input.discount) : 0;
    if (discount) {
      if (!Number.isFinite(discount) || discount < 0) throw new UserError('Enter the discount in rupees, or leave it blank.');
      if (!Number.isFinite(amount) || discount >= amount) throw new UserError('The discount must be less than the insurance amount.');
      note = [note, `Insurance ₹${amount} less discount ₹${discount}`].filter(Boolean).join('; ');
      amount = Math.round((amount - discount) * 100) / 100;
    }
    if (category !== DAILY_EXPENSE && !EXPENSE_CATEGORIES.includes(category)) {
      // or a name this bus added for itself (Add a category)
      const own = (await storage.read('Expense categories')).some((c) => c.bus_no === bus_no && c.name === category && c.record_status !== 'Removed');
      if (!own) throw new UserError('Choose an expense category from the list.');
    }
    // a renewal (insurance, F.C, road tax) also sets the document's new valid-until date
    const renewal = RENEWALS[category] || null;
    const validUntil = String(input.valid_until || '').trim();
    if (renewal && renewal.required && !validUntil) throw new UserError(`Enter the new valid-until date for the ${renewal.doc_type.toLowerCase()}.`);
    if (renewal && validUntil && (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || Number.isNaN(Date.parse(`${validUntil}T00:00:00`)))) throw new UserError('Enter the valid-until date as a date.');
    if (renewal && validUntil && validUntil <= report_date) throw new UserError('The valid-until date must be after the date of the expense.');
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(report_date) && !Number.isNaN(Date.parse(`${report_date}T00:00:00`));
    if (!validDate || report_date > today()) throw new UserError('Choose a valid date that is not in the future.');
    const d = await load();
    const bus = d.buses.find((item) => item.bus_no === bus_no && item.active !== false);
    if (!bus) throw new UserError('Choose an active bus.');
    if (!Number.isFinite(amount) || amount < 0 || (!replace && amount === 0)) throw new UserError('Enter the expense amount in rupees.');
    const now = localNow();
    if (category !== DAILY_EXPENSE) {
      return storage.transact((tx) => {
        const same = (x) => x.bus_no === bus_no && x.expense_date === report_date && x.category === category && x.record_status !== 'Removed';
        const before = tx.read('Expense items').filter(same).reduce((a, x) => a + (Number(x.amount) || 0), 0);
        if (replace) tx.update('Expense items', same, { record_status: 'Removed' });
        const expense_id = `X-${report_date}-${bus_no}-${String(tx.read('Expense items').length + 1).padStart(4, '0')}`;
        if (renewal && validUntil) {
          tx.append('Bus documents', [{ bus_no, doc_type: renewal.doc_type, doc_number: String(input.doc_number || '').trim(), valid_until: validUntil, file_link: '', record_status: 'Active', entered_by: user, entered_at: now }]);
          tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus documents', record_id: bus_no, field: renewal.doc_type, old_value: '', new_value: `valid until ${validUntil} (renewed by expense)` }]);
        }
        if (amount > 0) tx.append('Expense items', [{ expense_id, bus_no, expense_date: report_date, category, amount, note, record_status: 'Active', entered_by: user, entered_at: now }]);
        const after = replace ? amount : before + amount;
        tx.append('Change log', [{ timestamp: now, user, action: replace ? 'Changed' : 'Added', tab: 'Expense items', record_id: expense_id, field: category, old_value: String(before), new_value: String(after) }]);
        return { bus_no, report_date, category, expenses: after, created: true, valid_until: renewal && validUntil ? validUntil : '', doc_type: renewal ? renewal.doc_type : '' };
      });
    }
    return storage.transact((tx) => {
      const existing = tx.read('Daily reports').find((r) => r.report_date === report_date && r.bus_no === bus_no);
      const log = (record_id, action, old_value, new_value) => tx.append('Change log', [{ timestamp: now, user, action, tab: 'Daily reports', record_id, field: 'expenses', old_value, new_value }]);
      if (existing) {
        const before = Number(existing.expenses) || 0;
        const expenses = replace ? amount : before + amount;
        const notes = note ? [existing.notes, note].filter(Boolean).join('; ') : existing.notes;
        tx.update('Daily reports', (r) => r.report_id === existing.report_id, { expenses, notes });
        log(existing.report_id, 'Changed', String(before), String(expenses));
        return { report_id: existing.report_id, bus_no, report_date, expenses, created: false };
      }
      const reportId = `D-${report_date}-${bus_no}-${String(tx.read('Daily reports').length + 1).padStart(3, '0')}`;
      tx.append('Daily reports', [{ report_id: reportId, report_date, bus_no, driver_name: bus.driver_name || '', income_collected: 0, expenses: amount, notes: note, entered_by: user, entered_at: now }]);
      log(reportId, 'Added', '', String(amount));
      return { report_id: reportId, bus_no, report_date, expenses: amount, created: true };
    });
  }

  // Stops, expected times and planned km of a trip. With input.effective_from the change applies from that day onwards
  // and earlier days keep what they had; without it (or with all_days) it replaces the trip's base settings, so every day without a dated change follows.
  async function setTripTimes(routeId, input) {
    const kmOf = (v, label) => { const t = String(v ?? '').trim(); if (t === '') return ''; const n = Number(t); if (!Number.isFinite(n) || n <= 0) throw new UserError(`${label} must be more than zero.`); return n; };
    const given = {
      start_stop: 'start_stop' in input, end_stop: 'end_stop' in input,
      expected_start: 'expected_start' in input, expected_end: 'expected_end' in input,
      expected_evening_start: 'expected_evening_start' in input, expected_evening_end: 'expected_evening_end' in input,
      planned_km: 'planned_km' in input, planned_evening_km: 'planned_evening_km' in input,
    };
    const text = (k) => String(input[k] ?? '').trim();
    const vals = {
      start_stop: text('start_stop'), end_stop: text('end_stop'),
      expected_start: text('expected_start'), expected_end: text('expected_end'),
      expected_evening_start: text('expected_evening_start'), expected_evening_end: text('expected_evening_end'),
      planned_km: kmOf(input.planned_km, 'Morning planned km'), planned_evening_km: kmOf(input.planned_evening_km, 'Evening planned km'),
    };
    for (const k of ['expected_start', 'expected_end', 'expected_evening_start', 'expected_evening_end']) if (vals[k] && !HHMM.test(vals[k])) throw new UserError('Enter times as hours and minutes, like 07:40.');
    if (vals.expected_start && vals.expected_end && vals.expected_start >= vals.expected_end) throw new UserError('The drop-off time must be after the pick-up time.');
    if (vals.expected_evening_start && vals.expected_evening_end && vals.expected_evening_start >= vals.expected_evening_end) throw new UserError('The evening drop-off time must be after the evening pick-up time.');
    const saturday = input.day_type === 'Saturday';
    let from = input.all_days ? '' : String(input.effective_from || '').trim();
    if (saturday && !from) from = '2000-01-01'; // a Saturday plan always has a start date; this one covers every Saturday
    if (from && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(`${from}T00:00:00`)))) throw new UserError('Choose a valid date for the change to start.');
    const now = localNow();
    return storage.transact((tx) => {
      const route = tx.read('Routes').find((r) => r.route_id === routeId);
      if (!route) throw new UserError('There is no such trip.', 404);
      // the first stop shown when none is set is the one read from the route details, so showing it back is not a change
      const shown = (src, k) => ((src[k] ?? '') === '' && k === 'start_stop' ? firstStopOf(route).trim() : (src[k] ?? ''));
      const log = [];
      if (!from && !saturday) {
        for (const [field, v] of Object.entries(vals)) {
          if (!given[field]) continue;
          if (String(shown(route, field)) !== String(v)) log.push({ timestamp: now, user, action: 'Updated', tab: 'Routes', record_id: routeId, field, old_value: String(shown(route, field)), new_value: String(v) });
        }
        if (!log.length) return { route_id: routeId, changed: 0 };
        tx.update('Routes', (r) => r.route_id === routeId, Object.fromEntries(Object.entries(vals).filter(([k]) => given[k])));
        tx.append('Change log', log);
        return { route_id: routeId, changed: log.length };
      }
      // dated change: a full row of settings; fields not sent keep what was in force on that day
      const kind = saturday ? 'Saturday' : '';
      const rows = tx.read('Trip settings').filter((x) => x.route_id === routeId && x.effective_from && (x.day_type || '') === kind);
      const before = [...rows].sort((x, y) => String(x.effective_from).localeCompare(String(y.effective_from))).reverse().find((x) => x.effective_from <= from) || (saturday ? {} : route);
      const row = { route_id: routeId, effective_from: from, day_type: kind, changed_by: user, changed_at: now };
      for (const k of Object.keys(vals)) row[k] = given[k] ? vals[k] : (before[k] ?? '');
      for (const k of Object.keys(vals)) {
        if (String(shown(before, k)) !== String(row[k])) log.push({ timestamp: now, user, action: 'Updated', tab: 'Trip settings', record_id: `${routeId}${saturday ? ' Saturdays' : ''} from ${from}`, field: k, old_value: String(shown(before, k)), new_value: String(row[k]) });
      }
      const same = rows.find((x) => x.effective_from === from);
      if (!log.length && !same) return { route_id: routeId, changed: 0 };
      if (same) tx.update('Trip settings', (x) => x.route_id === routeId && x.effective_from === from && (x.day_type || '') === kind, row);
      else tx.append('Trip settings', [row]);
      if (!log.length) return { route_id: routeId, changed: 0 };
      tx.append('Change log', log);
      return { route_id: routeId, changed: log.length, effective_from: from };
    });
  }

  // The trips a bus runs on a day, with the stops, times and planned km in force that day.
  async function getTripPlans(busNo, date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || Number.isNaN(Date.parse(`${date}T00:00:00`))) throw new UserError('Choose a valid date.');
    const d = await load(PLAN_TABS);
    if (!activeBuses(d).some((b) => b.bus_no === busNo)) throw new UserError('Choose an active bus.');
    const plans = tripPlans(d, busNo, date);
    return { trips: Math.max(1, plans.length), plans };
  }

  // Correct a saved trip: actual times, odometer readings, planned km. Expected times come from the trip's route.
  async function updateTrip(tripId, input) {
    const now = localNow();
    const num = (v, label) => { const n = Number(v); if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0) throw new UserError(`${label} must be zero or more.`); return n; };
    return storage.transact((tx) => {
      const trip = tx.read('Trips').find((t) => t.trip_id === tripId);
      if (!trip) throw new UserError('There is no such trip.', 404);
      const next = { actual_start: String(input.actual_start ?? trip.actual_start).trim(), actual_end: String(input.actual_end ?? trip.actual_end).trim() };
      if (!HHMM.test(next.actual_start) || !HHMM.test(next.actual_end)) throw new UserError('Enter the actual pick-up and drop-off as hours and minutes, like 07:40.');
      next.start_odometer_km = num(input.start_odometer_km ?? trip.start_odometer_km, 'Start km');
      next.end_odometer_km = num(input.end_odometer_km ?? trip.end_odometer_km, 'End km');
      next.planned_km = num(input.planned_km ?? trip.planned_km, 'Planned km');
      const planKm = expectedFor(tripPlans({ assignments: tx.read('Route assignments'), routes: tx.read('Routes'), tripSettings: tx.read('Trip settings') }, trip.bus_no, trip.trip_date)[Number(trip.trip_number) - 1], sessionOf(trip)).km;
      if (hasKm(planKm)) next.planned_km = Number(planKm);
      if (next.end_odometer_km <= next.start_odometer_km) throw new UserError('End km must be more than start km.');
      if ('notes' in input) next.notes = String(input.notes ?? '').trim();
      const plan = tripPlans({ assignments: tx.read('Route assignments'), routes: tx.read('Routes'), tripSettings: tx.read('Trip settings') }, trip.bus_no, trip.trip_date)[Number(trip.trip_number) - 1];
      const merged = { ...trip, ...next };
      const exp = expectedFor(plan, sessionOf(trip));
      if (HHMM.test(exp.start)) merged.scheduled_start = exp.start;
      if (HHMM.test(exp.end)) merged.scheduled_end = exp.end;
      const patch = { ...next, scheduled_start: merged.scheduled_start, scheduled_end: merged.scheduled_end, ...metricsFor(merged) };
      const log = [];
      for (const [field, v] of Object.entries(next)) {
        if (String(trip[field] ?? '') !== String(v ?? '')) log.push({ timestamp: now, user, action: 'Updated', tab: 'Trips', record_id: tripId, field, old_value: String(trip[field] ?? ''), new_value: String(v ?? '') });
      }
      if (!log.length) return { trip_id: tripId, changed: 0 };
      tx.update('Trips', (t) => t.trip_id === tripId, patch);
      tx.append('Change log', log);
      return { trip_id: tripId, changed: log.length };
    });
  }


  // ---------- tyres: each tyre is tracked on its own, with where it has been fitted and for how long

  // Spares are not per bus: unfitted tyres sit in the common "In stock" pool.
  // A tyre stays on its bus (it may change wheel position there) until it goes to repair, the retreader or scrap.
  // A retreaded tyre keeps its serial number and may be fitted to any bus when it comes back.
  const TYRE_POSITIONS = ['Front left', 'Front right', 'Back left outer', 'Back left inner', 'Back right outer', 'Back right inner', 'Stepney'];
  // the stepney is carried on the bus but does not run, so time spent as stepney adds no km
  const STEPNEY = 'Stepney';
  const TYRE_PLACES = ['In stock', 'In repair', 'At retreader', 'Scrapped'];
  const routeOfTrip = (d, trip) => {
    const on = d.assignments.filter((a) => a.bus_no === trip.bus_no && a.from_date && a.from_date <= trip.trip_date && (!a.to_date || a.to_date >= trip.trip_date));
    const a = on[Number(trip.trip_number) - 1] || on[0];
    return a ? routeName(d, a.route_id) : 'No route set';
  };

  async function getTyres() {
    const d = await load();
    const [tyres, fitments, retreads] = await Promise.all([storage.read('Tyres'), storage.read('Tyre fitments'), storage.read('Tyre retreads')]);
    const t = today();
    const kmByRoute = (f) => {
      if (f.position === STEPNEY) return new Map();
      const out = new Map();
      for (const trip of d.trips) {
        if (trip.bus_no !== f.bus_no || !f.fitted_date || trip.trip_date < f.fitted_date || trip.trip_date > (f.removed_date || t)) continue;
        // on the day it was fitted or removed, only trips driven while the tyre was on the bus count
        if (trip.trip_date === f.fitted_date && f.fitted_km !== '' && f.fitted_km != null && Number(trip.start_odometer_km) < Number(f.fitted_km)) continue;
        if (f.removed_date && trip.trip_date === f.removed_date && f.removed_km !== '' && f.removed_km != null && Number(trip.end_odometer_km) > Number(f.removed_km)) continue;
        const r = routeOfTrip(d, trip);
        out.set(r, (out.get(r) || 0) + (Number(trip.actual_km) || 0));
      }
      return out;
    };
    const rows = tyres.filter((x) => x.tyre_no).map((tyre) => {
      const spells = fitments.filter((f) => f.tyre_no === tyre.tyre_no).sort((a, b) => String(a.fitted_date).localeCompare(String(b.fitted_date)) || String(a.fitment_id).localeCompare(String(b.fitment_id)))
        .map((f) => {
          const routes = kmByRoute(f);
          const open = !f.removed_date;
          const stepney = f.position === STEPNEY;
          const odoKm = stepney ? 0 : !open && Number.isFinite(Number(f.removed_km)) && f.removed_km !== '' && f.removed_km !== null ? Number(f.removed_km) - Number(f.fitted_km) : null;
          const logged = [...routes.values()].reduce((a, b) => a + b, 0);
          // a stretch still running is measured to the bus's last logged odometer reading, like a finished one is measured to the odometer at removal
          const lastOdo = open ? Math.max(0, ...d.trips.filter((x) => x.bus_no === f.bus_no && f.fitted_date && x.trip_date >= f.fitted_date).map((x) => Number(x.end_odometer_km) || 0)) : 0;
          const openKm = stepney ? 0 : open && lastOdo > Number(f.fitted_km) ? lastOdo - Number(f.fitted_km) : null;
          return {
            fitment_id: f.fitment_id, bus_no: f.bus_no, position: f.position, fitted_date: f.fitted_date, fitted_km: f.fitted_km,
            removed_date: f.removed_date || '', removed_km: f.removed_km ?? '', removed_to: f.removed_to || '',
            km: odoKm ?? openKm ?? logged, km_from: odoKm !== null ? 'odometer at removal' : openKm !== null ? 'odometer at last logged trip' : 'logged trips', logged_km: logged,
            by_route: [...routes].map(([route, km]) => ({ route, km })).sort((a, b) => b.km - a.km),
          };
        });
      const open = spells.find((x) => !x.removed_date);
      const mine = retreads.filter((r) => r.tyre_no === tyre.tyre_no).sort((a, b) => String(a.returned_date).localeCompare(String(b.returned_date)));
      // a spell belongs to life n when n retreads had come back before it was fitted (life 0 = original)
      for (const sp of spells) sp.life = mine.filter((r) => r.returned_date <= sp.fitted_date).length;
      const lives = [];
      for (let n = 0; n <= mine.length; n++) {
        const inLife = spells.filter((x) => x.life === n);
        lives.push({ life: n, label: n === 0 ? 'Original' : `Retread ${n}`, km: (n === 0 ? Number(tyre.km_before) || 0 : 0) + inLife.reduce((a, x) => a + x.km, 0) });
      }
      // the whole journey: each stretch on a bus, and the time spent in stock, repair or at the retreader between them
      const journey = [];
      spells.forEach((sp, i) => {
        journey.push({ kind: 'bus', ...sp });
        if (!sp.removed_date || sp.removed_to === 'Position changed') return;
        const end = spells[i + 1] ? spells[i + 1].fitted_date : '';
        const place = (name, from, to) => journey.push({ kind: 'place', place: name, from, to });
        const back = sp.removed_to === 'At retreader' ? mine.find((r) => r.returned_date >= sp.removed_date) : null;
        if (back) { place('At retreader', sp.removed_date, back.returned_date); place('In stock', back.returned_date, end); } else place(sp.removed_to, sp.removed_date, end);
      });
      const byRoute = new Map();
      for (const sp of spells) for (const r of sp.by_route) byRoute.set(r.route, (byRoute.get(r.route) || 0) + r.km);
      const before = Number(tyre.km_before) || 0;
      return {
        tyre_no: tyre.tyre_no, make: tyre.make || '', condition: tyre.condition || '', notes: tyre.notes || '',
        km_before: before,
        status: open ? 'Fitted' : (tyre.status || 'In stock'),
        cost: Number(tyre.cost) || 0, bought_on: tyre.bought_on || '', bill_no: tyre.bill_no || '', cost_bus: tyre.cost_bus || '',
        retread_cost: mine.reduce((a, r) => a + (Number(r.cost) || 0), 0),
        retread_count: mine.length, lives, journey,
        retreads: mine.map((r) => ({ returned_date: r.returned_date, company: r.company || '', cost: Number(r.cost) || 0, bus_no: r.bus_no || '', bill_url: storage.fileUrl(r.bill_link) })),
        bus_no: open ? open.bus_no : '', position: open ? open.position : '',
        total_km: before + spells.reduce((a, x) => a + x.km, 0),
        by_route: [...byRoute].map(([route, km]) => ({ route, km })).sort((a, b) => b.km - a.km),
        spells,
      };
    }).sort((a, b) => a.tyre_no.localeCompare(b.tyre_no));
    return { today: t, positions: TYRE_POSITIONS, places: TYRE_PLACES, buses: activeBuses(d).map((b) => b.bus_no), tyres: rows };
  }

  const tyreCostEntry = (tyre_no, bus_no, date, cost, bill_no = '') => ({
    entry_id: `E-${date}-${bus_no}-NT-${tyre_no}`, bus_no, kind: NEW_TYRE, date_in: date, date_out: date, days_off_road: 0, system: 'Tyres & alignment',
    problem_reported: `New tyre ${tyre_no} fitted`, bill_no, total_cost: cost, labour_cost: 0, is_repeat: false, route_at_time: '', record_status: '', entered_by: user, entered_at: localNow(),
  });

  // A tyre sent to the retreader (status 'At retreader') comes back with the same serial number, into the common stock.
  // The cost is booked as an expense of the bus it last ran on.
  async function returnRetread(input, bill = null) {
    const tyre_no = String(input.tyre_no || '').trim();
    const date = String(input.date || '').trim();
    const company = String(input.company || '').trim();
    const cost = input.cost === '' || input.cost == null ? 0 : Number(input.cost);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00`)) || date > today()) throw new UserError('Choose a valid date that is not in the future.');
    if (!Number.isFinite(cost) || cost < 0) throw new UserError('Enter the retread cost in rupees.');
    const now = localNow();
    // The bill is optional. It is stored first; the retread record and the bus's history line then carry its link.
    let bill_link = '';
    if (bill) {
      const known = (await storage.read('Tyres')).find((x) => x.tyre_no.toLowerCase() === tyre_no.toLowerCase());
      if (!known) throw new UserError(`Tyre ${tyre_no} is not in the tyre list.`);
      const ext = path.extname(bill.originalname) || (bill.mimetype === 'application/pdf' ? '.pdf' : '.jpg');
      bill_link = await storage.saveFile('Bills/Tyre retreads', [date, 'tyre', known.tyre_no, company].filter(Boolean).join(' ') + ext, bill.buffer);
    }
    const result = await storage.transact((tx) => {
      const tyre = tx.read('Tyres').find((x) => x.tyre_no.toLowerCase() === tyre_no.toLowerCase());
      if (!tyre) throw new UserError(`Tyre ${tyre_no} is not in the tyre list.`);
      if (tyre.status !== 'At retreader') throw new UserError(`Tyre ${tyre.tyre_no} is not at the retreader.`);
      const f = tx.read('Tyre fitments').filter((x) => x.tyre_no === tyre.tyre_no).sort((a, b) => String(a.fitted_date).localeCompare(String(b.fitted_date)) || String(a.fitment_id).localeCompare(String(b.fitment_id))).pop();
      if (f && f.removed_date && date < f.removed_date) throw new UserError(`The tyre went to the retreader on ${f.removed_date}. The return date cannot be earlier.`);
      const bus_no = f ? f.bus_no : '';
      const n = tx.read('Tyre retreads').length + 1;
      tx.append('Tyre retreads', [{ retread_id: `RT-${String(n).padStart(4, '0')}-${tyre.tyre_no}`, tyre_no: tyre.tyre_no, returned_date: date, company, cost, bus_no, notes: '', bill_link }]);
      tx.update('Tyres', (x) => x.tyre_no === tyre.tyre_no, { status: 'In stock', condition: 'Retreaded' });
      if (bus_no && cost > 0) {
        const entryId = `E-${date}-${bus_no}-RT${String(n).padStart(4, '0')}`;
        tx.append('Entries', [{
          entry_id: entryId, bus_no, kind: TYRE_RETREAD, date_in: date, date_out: date, days_off_road: 0, system: 'Tyres & alignment',
          problem_reported: `Tyre ${tyre.tyre_no} retreaded`, workshop: company, bill_link, total_cost: cost, labour_cost: 0, is_repeat: false,
          route_at_time: '', record_status: '', entered_by: user, entered_at: now,
        }]);
      }
      tx.append('Change log', [{ timestamp: now, user, action: 'Retreaded', tab: 'Tyres', record_id: tyre.tyre_no, field: 'status', old_value: 'At retreader', new_value: `In stock${company ? `, ${company}` : ''}${cost ? `, Rs ${cost}` : ''}` }]);
      return { tyre_no: tyre.tyre_no, bus_no };
    });
    // the cost reaches that day's expenses through the bus history line written above
    return { ...result, expense_saved: cost > 0 && Boolean(result.bus_no) };
  }

  // New tyres enter the system either as spares (common stock) or fitted straight onto a bus.
  // input: { tyre_nos (spares), make, condition, km_before, fitted?: { bus_no, date, odometer, positions: { 'Front left': 'tyre no', ... } } }
  // Correct what a tyre cost: its buying price and date, and the cost of each retread. The bus history lines follow,
  // so the bus spending and the day's expenses change with them. A price entered later is charged to the bus the tyre was first fitted on.
  async function updateTyreCosts(tyreNo, input) {
    const money = (v, label) => { if (v === '' || v == null) return 0; const n = Number(String(v).replace(/[,₹\s]/g, '')); if (!Number.isFinite(n) || n < 0) throw new UserError(`${label} must be zero or more.`); return n; };
    const now = localNow();
    return storage.transact((tx) => {
      const tyre = tx.read('Tyres').find((x) => x.tyre_no === tyreNo);
      if (!tyre) throw new UserError(`Tyre ${tyreNo} is not in the tyre list.`, 404);
      const log = [];
      const note = (field, before, after) => { if (String(before ?? '') !== String(after ?? '')) log.push({ timestamp: now, user, action: 'Updated', tab: 'Tyres', record_id: tyreNo, field, old_value: String(before ?? ''), new_value: String(after ?? '') }); };
      const live = (e) => e.record_status !== 'Voided' && e.record_status !== 'Corrected';
      const lines = () => tx.read('Entries').filter(live);
      if ('cost' in input) {
        const cost = money(input.cost, 'The tyre cost');
        const boughtOn = 'bought_on' in input ? String(input.bought_on || '').trim() : (tyre.bought_on || '');
        if (boughtOn && (!/^\d{4}-\d{2}-\d{2}$/.test(boughtOn) || Number.isNaN(Date.parse(`${boughtOn}T00:00:00`)) || boughtOn > today())) throw new UserError('Choose a valid buying date that is not in the future.');
        let costBus = tyre.cost_bus || '';
        const line = lines().find((e) => e.kind === NEW_TYRE && e.bus_no === costBus && e.problem_reported === `New tyre ${tyreNo} fitted`);
        if (line) {
          if (Number(line.total_cost) !== cost) tx.update('Entries', (e) => e.entry_id === line.entry_id, { total_cost: cost });
          if ('bill_no' in input && String(line.bill_no || '') !== String(input.bill_no || '').trim()) tx.update('Entries', (e) => e.entry_id === line.entry_id, { bill_no: String(input.bill_no || '').trim().slice(0, 40) });
        } else if (cost > 0) {
          const first = tx.read('Tyre fitments').filter((f) => f.tyre_no === tyreNo).sort((a, b) => String(a.fitted_date).localeCompare(String(b.fitted_date)) || String(a.fitment_id).localeCompare(String(b.fitment_id)))[0];
          if (first) { costBus = first.bus_no; tx.append('Entries', [tyreCostEntry(tyreNo, first.bus_no, first.fitted_date, cost, 'bill_no' in input ? String(input.bill_no || '').trim().slice(0, 40) : tyre.bill_no || '')]); }
        }
        note('cost', tyre.cost, cost || '');
        note('bought_on', tyre.bought_on, boughtOn);
        const billNo = 'bill_no' in input ? String(input.bill_no || '').trim().slice(0, 40) : tyre.bill_no || '';
        note('bill_no', tyre.bill_no, billNo);
        tx.update('Tyres', (x) => x.tyre_no === tyreNo, { cost: cost || '', bought_on: boughtOn, bill_no: billNo, cost_bus: costBus });
      }
      for (const r of Array.isArray(input.retreads) ? input.retreads : []) {
        const row = tx.read('Tyre retreads').find((x) => x.tyre_no === tyreNo && x.returned_date === r.returned_date);
        if (!row) throw new UserError('There is no such retread for this tyre.', 404);
        const cost = money(r.cost, 'The retread cost');
        const line = lines().find((e) => e.kind === TYRE_RETREAD && e.bus_no === row.bus_no && e.date_in === row.returned_date && e.problem_reported === `Tyre ${tyreNo} retreaded`);
        if (line) {
          if (Number(line.total_cost) !== cost) tx.update('Entries', (e) => e.entry_id === line.entry_id, { total_cost: cost });
        } else if (cost > 0 && row.bus_no) {
          tx.append('Entries', [{ ...tyreCostEntry(tyreNo, row.bus_no, row.returned_date, cost), entry_id: `E-${row.returned_date}-${row.bus_no}-RT-${tyreNo}`, kind: TYRE_RETREAD, problem_reported: `Tyre ${tyreNo} retreaded`, workshop: row.company || '' }]);
        }
        note(`retread ${row.returned_date} cost`, row.cost, cost || '');
        tx.update('Tyre retreads', (x) => x.retread_id === row.retread_id, { cost: cost || '' });
      }
      if (!log.length) return { tyre_no: tyreNo, changed: 0 };
      tx.append('Change log', log);
      return { tyre_no: tyreNo, changed: log.length };
    });
  }

  async function addTyres(input) {
    const split = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/)).map((x) => String(x).trim()).filter(Boolean);
    const spares = split(input.tyre_nos);
    const fit = input.fitted && typeof input.fitted === 'object' ? input.fitted : null;
    const onBus = fit ? TYRE_POSITIONS.map((position) => ({ position, tyre_no: String(fit.positions?.[position] || '').trim() })).filter((x) => x.tyre_no) : [];
    const list = [...spares, ...onBus.map((x) => x.tyre_no)];
    if (!list.length) throw new UserError('Enter at least one tyre number.');
    const condition = ['New', 'Retreaded', 'Unknown'].includes(input.condition) ? input.condition : 'Unknown';
    const kmBefore = input.km_before === '' || input.km_before == null ? '' : Number(input.km_before);
    if (kmBefore !== '' && (!Number.isFinite(kmBefore) || kmBefore < 0)) throw new UserError('Km already run must be zero or more.');
    const make = String(input.make || '').trim();
    const costEach = input.cost_each === '' || input.cost_each == null ? 0 : Number(input.cost_each);
    if (!Number.isFinite(costEach) || costEach < 0) throw new UserError('Enter the tyre cost in rupees.');
    const billNo = String(input.bill_no || '').trim().slice(0, 40);
    const boughtOn = String(input.bought_on || '').trim();
    if (boughtOn && (!/^\d{4}-\d{2}-\d{2}$/.test(boughtOn) || Number.isNaN(Date.parse(`${boughtOn}T00:00:00`)) || boughtOn > today())) throw new UserError('Choose a valid buying date that is not in the future.');
    const date = fit ? String(fit.date || '').trim() : '';
    const odometer = fit ? Number(fit.odometer) : 0;
    if (onBus.length) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00`)) || date > today()) throw new UserError('Choose a valid fitting date that is not in the future.');
      if (!String(fit.odometer ?? '').trim() || !Number.isFinite(odometer) || odometer < 0) throw new UserError(`Enter Bus ${fit.bus_no || ''}'s odometer reading.`);
      const bus = (await load()).buses.find((b) => b.bus_no === String(fit.bus_no || '').trim() && b.active !== false);
      if (!bus) throw new UserError('Choose an active bus to fit the tyres on.');
      fit.bus_no = bus.bus_no;
    }
    const now = localNow();
    const added = await storage.transact((tx) => {
      const have = new Set(tx.read('Tyres').map((x) => x.tyre_no.toLowerCase()));
      const dupes = list.filter((x, i) => have.has(x.toLowerCase()) || list.findIndex((y) => y.toLowerCase() === x.toLowerCase()) !== i);
      if (dupes.length) throw new UserError(`Already in the tyre list: ${[...new Set(dupes)].join(', ')}.`);
      const fitments = tx.read('Tyre fitments');
      if (onBus.length) {
        const taken = onBus.find((x) => fitments.some((f) => !f.removed_date && f.bus_no === fit.bus_no && f.position === x.position));
        if (taken) throw new UserError(`Bus ${fit.bus_no} ${taken.position.toLowerCase()} already has a tyre. Use "Move or swap tyres" to change it.`);
        const last = Math.max(0, ...fitments.filter((f) => f.bus_no === fit.bus_no).flatMap((f) => [Number(f.fitted_km) || 0, Number(f.removed_km) || 0]));
        if (odometer < last) throw new UserError(`Bus ${fit.bus_no}'s odometer cannot be less than ${last.toLocaleString('en-IN')}, the last reading recorded for it.`);
      }
      tx.append('Tyres', list.map((tyre_no) => ({ tyre_no, make, condition, km_before: kmBefore, status: onBus.some((x) => x.tyre_no === tyre_no) ? 'Fitted' : 'In stock', notes: '', cost: costEach || '', bought_on: boughtOn, bill_no: billNo, cost_bus: costEach && onBus.some((x) => x.tyre_no === tyre_no) ? fit.bus_no : '' })));
      // a new tyre fitted straight onto a bus is charged to that bus now; a spare is charged to the bus it is first fitted on
      if (costEach > 0) tx.append('Entries', onBus.map((x) => tyreCostEntry(x.tyre_no, fit.bus_no, date, costEach, billNo)));
      let n = fitments.length;
      tx.append('Tyre fitments', onBus.map((x) => ({ fitment_id: `F-${String(++n).padStart(4, '0')}-${x.tyre_no}`, tyre_no: x.tyre_no, bus_no: fit.bus_no, position: x.position, fitted_date: date, fitted_km: odometer, removed_date: '', removed_km: '', removed_to: '' })));
      tx.append('Change log', list.map((tyre_no) => {
        const x = onBus.find((y) => y.tyre_no === tyre_no);
        return { timestamp: now, user, action: 'Added', tab: 'Tyres', record_id: tyre_no, field: '', old_value: '', new_value: `${condition}${make ? `, ${make}` : ''}${billNo ? `, bill ${billNo}` : ''}, ${x ? `Bus ${fit.bus_no} ${x.position}` : 'spare'}` };
      }));
      return { added: list.length, fitted: onBus.length, spares: spares.length };
    });
    return { ...added, expense_saved: costEach > 0 && onBus.length > 0 };
  }

  // One or more tyres change place on a date: fitted to a bus position, or sent to repair / scrap / stock.
  // A swap between two buses is one call with two moves. odometers = { busNo: km } for every bus involved.
  async function moveTyres(input) {
    const date = String(input.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00`)) || date > today()) throw new UserError('Choose a valid date that is not in the future.');
    const moves = (Array.isArray(input.moves) ? input.moves : []).map((m) => ({
      tyre_no: String(m.tyre_no || '').trim(), to: String(m.to || '').trim(), bus_no: String(m.bus_no || '').trim(), position: String(m.position || '').trim(),
    })).filter((m) => m.tyre_no);
    if (!moves.length) throw new UserError('Add at least one tyre to move.');
    const odo = {};
    for (const [bus, km] of Object.entries(input.odometers || {})) if (String(km).trim() !== '') odo[bus] = Number(km);
    const now = localNow();
    const buses = new Set((await load()).buses.filter((b) => b.active !== false).map((b) => b.bus_no));
    const charges = {};
    const moved = await storage.transact((tx) => {
      const tyres = tx.read('Tyres');
      const fitments = tx.read('Tyre fitments');
      const open = fitments.filter((f) => !f.removed_date);
      const seen = new Set();
      const targets = new Set();
      for (const m of moves) {
        if (seen.has(m.tyre_no.toLowerCase())) throw new UserError(`Tyre ${m.tyre_no} is listed twice.`);
        seen.add(m.tyre_no.toLowerCase());
        const tyre = tyres.find((x) => x.tyre_no.toLowerCase() === m.tyre_no.toLowerCase());
        if (!tyre) throw new UserError(`Tyre ${m.tyre_no} is not in the tyre list. Add it first.`);
        m.tyre_no = tyre.tyre_no;
        const cur = open.find((x) => x.tyre_no === m.tyre_no);
        const lastBus = fitments.filter((f) => f.tyre_no === m.tyre_no).sort((a, b) => String(a.fitted_date).localeCompare(String(b.fitted_date)) || String(a.fitment_id).localeCompare(String(b.fitment_id))).pop()?.bus_no || '';
        if (tyre.status === 'Scrapped') throw new UserError(`Tyre ${m.tyre_no} is scrapped.`);
        if (tyre.status === 'At retreader' && !cur) throw new UserError(`Tyre ${m.tyre_no} is at the retreader. Record its return first.`);
        if (m.to === 'bus') {
          if (cur && cur.bus_no !== m.bus_no) throw new UserError(`Tyre ${m.tyre_no} belongs to Bus ${cur.bus_no} and cannot go to another bus. Send it to repair, the retreader or scrap.`);
          if (!cur && tyre.status === 'In repair' && lastBus && lastBus !== m.bus_no) throw new UserError(`Tyre ${m.tyre_no} was taken off Bus ${lastBus} for repair and must go back to that bus.`);
          if (!buses.has(m.bus_no)) throw new UserError(`Choose an active bus for tyre ${m.tyre_no}.`);
          if (!TYRE_POSITIONS.includes(m.position)) throw new UserError(`Choose the wheel position for tyre ${m.tyre_no}.`);
          const slot = `${m.bus_no}|${m.position}`;
          if (targets.has(slot)) throw new UserError(`Bus ${m.bus_no} ${m.position.toLowerCase()} is given to two tyres.`);
          targets.add(slot);
        } else if (!TYRE_PLACES.includes(m.to)) throw new UserError(`Choose where tyre ${m.tyre_no} goes.`);
        else if (m.to === 'In stock' && (cur || (tyre.status === 'In repair' && lastBus))) throw new UserError(`Tyre ${m.tyre_no} belongs to Bus ${cur ? cur.bus_no : lastBus}. Fit it back on that bus, or send it to the retreader or scrap.`);
      }
      // tyres taken off: the ones being moved; a tyre sitting where a moved tyre is going must be moved too
      const closing = new Map(); // fitment_id -> removed_to
      for (const m of moves) {
        const f = open.find((x) => x.tyre_no === m.tyre_no);
        if (f) closing.set(f.fitment_id, m.to === 'bus' ? 'Position changed' : m.to);
      }
      for (const slot of targets) {
        const [bus, pos] = slot.split('|');
        const f = open.find((x) => x.bus_no === bus && x.position === pos);
        if (f && !closing.has(f.fitment_id)) throw new UserError(`Bus ${bus} ${pos.toLowerCase()} already has tyre ${f.tyre_no}. Move that tyre first.`);
      }
      const involved = new Set([...closing.keys()].map((id) => open.find((f) => f.fitment_id === id).bus_no));
      for (const m of moves) if (m.to === 'bus') involved.add(m.bus_no);
      const lastKm = (bus) => Math.max(0, ...fitments.filter((f) => f.bus_no === bus).flatMap((f) => [Number(f.fitted_km) || 0, Number(f.removed_km) || 0]));
      for (const bus of involved) {
        if (!Number.isFinite(odo[bus]) || odo[bus] < 0) throw new UserError(`Enter Bus ${bus}'s odometer reading for this change.`);
        if (odo[bus] < lastKm(bus)) throw new UserError(`Bus ${bus}'s odometer cannot be less than ${lastKm(bus).toLocaleString('en-IN')}, the last reading recorded for it.`);
      }
      const log = [];
      for (const [id, to] of closing) {
        const f = open.find((x) => x.fitment_id === id);
        tx.update('Tyre fitments', (x) => x.fitment_id === id, { removed_date: date, removed_km: odo[f.bus_no], removed_to: to });
        if (to !== 'Position changed') tx.update('Tyres', (x) => x.tyre_no === f.tyre_no, { status: to });
        log.push({ timestamp: now, user, action: 'Removed', tab: 'Tyres', record_id: f.tyre_no, field: 'fitted', old_value: `Bus ${f.bus_no} ${f.position}`, new_value: to });
      }
      let n = fitments.length;
      const fresh = [];
      for (const m of moves) {
        if (m.to === 'bus') {
          // the buying cost of a spare is charged to the bus that first gets it
          const own = tyres.find((x) => x.tyre_no === m.tyre_no);
          if (own && Number(own.cost) > 0 && !own.cost_bus) {
            tx.update('Tyres', (x) => x.tyre_no === m.tyre_no, { cost_bus: m.bus_no });
            tx.append('Entries', [tyreCostEntry(m.tyre_no, m.bus_no, date, Number(own.cost))]);
            charges[m.bus_no] = { amount: (charges[m.bus_no]?.amount || 0) + Number(own.cost), tyres: [...(charges[m.bus_no]?.tyres || []), m.tyre_no] };
          }
          n += 1;
          fresh.push({ fitment_id: `F-${String(n).padStart(4, '0')}-${m.tyre_no}`, tyre_no: m.tyre_no, bus_no: m.bus_no, position: m.position, fitted_date: date, fitted_km: odo[m.bus_no], removed_date: '', removed_km: '', removed_to: '' });
          log.push({ timestamp: now, user, action: 'Fitted', tab: 'Tyres', record_id: m.tyre_no, field: 'fitted', old_value: '', new_value: `Bus ${m.bus_no} ${m.position}` });
        } else if (!closing.size || !open.some((x) => x.tyre_no === m.tyre_no)) {
          tx.update('Tyres', (x) => x.tyre_no === m.tyre_no, { status: m.to });
          log.push({ timestamp: now, user, action: 'Moved', tab: 'Tyres', record_id: m.tyre_no, field: 'status', old_value: '', new_value: m.to });
        }
      }
      if (fresh.length) tx.append('Tyre fitments', fresh);
      tx.append('Change log', log);
      return { moved: moves.length, taken_off_unlisted: [...closing].filter(([id]) => !moves.some((m) => open.find((x) => x.fitment_id === id)?.tyre_no === m.tyre_no)).length };
    });
    return { ...moved, charged: Object.keys(charges) };
  }

  async function checkRepeat({ bus_no, system, date_in, kind, exclude_entry_id }) {
    if (![KINDS.REPAIR, KINDS.BREAKDOWN].includes(kind)) return { isRepeat: false, count: 0 };
    const d = await load();
    const r = L.repeatCheck(d.repairLines, { bus_no, system, date_in, exclude_entry_id }, Number(d.settings.repeat_window_days) || 180);
    const months = Math.round(r.windowDays / 30);
    return {
      isRepeat: r.isRepeat,
      count: r.count,
      message: r.isRepeat
        ? `Bus ${bus_no} has already had ${r.count} ${system.toLowerCase()} repairs in the last ${months} months (${r.previous.map((e) => L.shortDate(e.date_in)).join(', ')}). Please fill in the root cause so the pattern can be understood.`
        : '',
    };
  }

  // ---------- AI bill reading

  async function readBillFields(file) {
    if (!readBill) throw new UserError('AI bill reading is off. Add ANTHROPIC_API_KEY to the .env file and restart the app.', 503);
    if (!file) throw new UserError('Upload the bill first.');
    const lists = await getLists();
    if (!lists.aiEnabled) throw new UserError('AI bill reading is turned off in the Settings tab (ai_enabled).', 503);
    const fields = await readBill({
      buffer: file.buffer,
      mimetype: file.mimetype,
      systems: lists.systems,
      kinds: lists.entry_kinds,
      workshops: lists.workshops,
      buses: lists.buses.map((b) => b.label),
    });
    return fields;
  }

  // ---------- writes

  function validate(input, d) {
    const e = {
      bus_no: String(input.bus_no || '').trim(),
      kind: String(input.kind || '').trim(),
      date_in: String(input.date_in || '').trim(),
      date_out: String(input.date_out || '').trim(),
      odometer_km: input.odometer_km === '' || input.odometer_km == null ? '' : Number(String(input.odometer_km).replace(/[,\s]/g, '')),
      system: canon(String(input.system || '').trim()),
      problem_reported: String(input.problem_reported || '').trim(),
      root_cause: String(input.root_cause || '').trim(),
      workshop: String(input.workshop || '').trim(),
      bill_no: String(input.bill_no || '').trim(),
      labour_cost: input.labour_cost === '' || input.labour_cost == null ? '' : Number(String(input.labour_cost).replace(/[,₹\s]/g, '')),
      total_cost: input.total_cost === '' || input.total_cost == null ? '' : Number(String(input.total_cost).replace(/[,₹\s]/g, '')),
      filled_by_ai: Boolean(input.filled_by_ai),
    };
    const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (!d.buses.some((b) => b.bus_no === e.bus_no)) throw new UserError('Choose which bus this is for.');
    if (!d.lists.entry_kinds.includes(e.kind)) throw new UserError('Choose what kind of visit this was.');
    if (!isDate(e.date_in)) throw new UserError('Enter the date the bus went in.');
    if (e.date_in > today()) throw new UserError('The date in cannot be in the future.');
    if (e.date_out && !isDate(e.date_out)) throw new UserError('Enter the date out as a date, or leave it blank if the bus is still in the workshop.');
    if (e.date_out && e.date_out < e.date_in) throw new UserError('The date out is before the date in.');
    if (e.odometer_km !== '' && !(Number.isFinite(e.odometer_km) && e.odometer_km >= 0)) throw new UserError('The odometer reading must be a number of kilometres.');
    for (const k of ['labour_cost', 'total_cost']) {
      if (e[k] !== '' && !(Number.isFinite(e[k]) && e[k] >= 0)) throw new UserError('Costs must be amounts in rupees, like 18400.');
    }
    if (e.total_cost === '') throw new UserError('Enter the bill total (use 0 if there was no charge).');
    // Category lines: what the bill was for, and how much of the total went to each
    const lines = (Array.isArray(input.lines) ? input.lines : [])
      .map((l) => ({ category: canon(String(l.category || '').trim()), amount: l.amount === '' || l.amount == null ? '' : Number(String(l.amount).replace(/[,₹\s]/g, '')), description: String(l.description || '').trim() }))
      .filter((l) => l.category || l.amount !== '' || l.description);
    if (lines.length === 1 && lines[0].amount === '') lines[0].amount = e.total_cost;
    for (const l of lines) {
      if (!l.category) throw new UserError('Choose a category for every line of the bill.');
      if (!d.lists.systems.includes(l.category)) throw new UserError(`"${l.category}" is not a bill category. Insurance, tax, F.C and broker expenses go in the Insurance / tax tab of the bus.`);
      if (!(Number.isFinite(l.amount) && l.amount >= 0)) throw new UserError(`Enter the amount for ${l.category}.`);
    }
    if (lines.length) {
      const sum = lines.reduce((a, l) => a + l.amount, 0);
      if (Math.abs(sum - e.total_cost) > 0.01) throw new UserError(`The category amounts add up to ₹${sum} but the bill total is ₹${e.total_cost}.`);
      e.system = lines.reduce((best, l) => (l.amount > best.amount ? l : best), lines[0]).category;
    }
    if ([KINDS.REPAIR, KINDS.BREAKDOWN].includes(e.kind) && !e.system) throw new UserError('Choose what the bill was for (brakes, tyres…).');
    const parts = (Array.isArray(input.parts) ? input.parts : [])
      .map((p) => ({
        part_name: String(p.part_name || '').trim(),
        position: String(p.position || '').trim(),
        removed_part_no: String(p.removed_part_no || '').trim(),
        fitted_part_no: String(p.fitted_part_no || '').trim(),
        part_cost: p.part_cost === '' || p.part_cost == null ? '' : Number(String(p.part_cost).replace(/[,₹\s]/g, '')),
        warranty_until: String(p.warranty_until || '').trim(),
      }))
      .filter((p) => p.part_name);
    for (const p of parts) {
      if (p.part_cost !== '' && !Number.isFinite(p.part_cost)) throw new UserError(`The cost for "${p.part_name}" must be a number.`);
      if (p.warranty_until && !isDate(p.warranty_until)) throw new UserError(`The warranty date for "${p.part_name}" must be a date.`);
    }
    return { e, parts, lines };
  }

  // Keep the bus status in step: an active visit with no date out means the bus is still in the workshop.
  function syncBusStatus(tx, busNo, now) {
    const open = tx.read('Entries').filter((r) => r.bus_no === busNo && L.isActive(r) && r.entry_id && !r.date_out);
    const bus = tx.read('Buses').find((b) => b.bus_no === busNo);
    if (!bus) return;
    const want = open.length ? STATUS.IN_WORKSHOP : bus.status === STATUS.IN_WORKSHOP ? STATUS.ON_ROUTE : bus.status;
    if (want && want !== bus.status) {
      tx.update('Buses', (b) => b.bus_no === busNo, { status: want });
      tx.append('Change log', [{ timestamp: now, user, action: 'Updated', tab: 'Buses', record_id: busNo, field: 'status', old_value: bus.status || '', new_value: want }]);
    }
  }

  async function saveEntry(input, files = {}, { correctsId = null } = {}) {
    const d = await load();
    const { e, parts, lines } = validate(input, d);
    let old = null;
    if (correctsId) {
      old = d.entries.find((x) => x.entry_id === correctsId);
      if (!old) throw new UserError(`Entry ${correctsId} was not found, or it has already been corrected or removed.`, 404);
      if (old.bus_no !== e.bus_no) throw new UserError('A correction must stay on the same bus. Add a new entry for the other bus instead.');
    }

    let rep = await checkRepeat({ ...e, exclude_entry_id: correctsId });
    for (const l of lines) { if (rep.isRepeat) break; const more = await checkRepeat({ ...e, system: l.category, exclude_entry_id: correctsId }); if (more.isRepeat) rep = more; }
    if (rep.isRepeat && e.root_cause.length < 12) {
      throw new UserError(`${rep.message} Write at least a short sentence in "Root cause".`);
    }

    // Files are stored first; the sheet then records their links.
    let billLink = old ? old.bill_link : '';
    if (files.bill) {
      const ext = path.extname(files.bill.originalname) || (files.bill.mimetype === 'application/pdf' ? '.pdf' : '.jpg');
      const name = [e.date_in, e.workshop, e.bill_no].filter(Boolean).join(' ') + ext;
      billLink = await storage.saveFile(`Bills/Bus ${e.bus_no}`, name, files.bill.buffer);
    }
    const photoLinks = old ? String(old.photo_links || '').split(',').map((s) => s.trim()).filter(Boolean) : [];
    for (const ph of files.photos || []) {
      photoLinks.push(await storage.saveFile(`Photos/Bus ${e.bus_no}`, `${e.date_in} ${ph.originalname}`, ph.buffer));
    }

    const now = localNow();
    return storage.transact((tx) => {
      const all = tx.read('Entries');
      const year = e.date_in.slice(0, 4);
      const max = all.reduce((m, r) => {
        const mm = /^E-(\d{4})-(\d+)$/.exec(r.entry_id || '');
        return mm && mm[1] === year ? Math.max(m, Number(mm[2])) : m;
      }, 0);
      const entryId = `E-${year}-${String(max + 1).padStart(4, '0')}`;
      const assignments = tx.read('Route assignments');

      const row = {
        entry_id: entryId,
        ...e,
        days_off_road: e.date_out ? L.daysBetween(e.date_in, e.date_out) : '',
        bill_link: billLink,
        photo_links: photoLinks.join(', '),
        route_at_time: L.routeAt(assignments, e.bus_no, e.date_in),
        is_repeat: rep.isRepeat,
        record_status: 'Active',
        replaces_entry_id: correctsId || '',
        entered_by: user,
        entered_at: now,
      };
      tx.append('Entries', [row]);
      tx.append('Parts changed', parts.map((p) => ({ entry_id: entryId, bus_no: e.bus_no, system: e.system, ...p, record_status: 'Active' })));
      if (lines.length) tx.append('Bill lines', lines.map((l, i) => ({ entry_id: entryId, line_no: i + 1, bus_no: e.bus_no, ...l, record_status: 'Active' })));

      const log = [];
      if (old) {
        tx.update('Entries', (r) => r.entry_id === correctsId, { record_status: 'Corrected' });
        tx.update('Parts changed', (r) => r.entry_id === correctsId, { record_status: 'Corrected' });
        tx.update('Bill lines', (r) => r.entry_id === correctsId, { record_status: 'Corrected' });
        for (const k of Object.keys(e)) {
          if (String(old[k] ?? '') !== String(row[k] ?? '')) {
            log.push({ field: k, old_value: String(old[k] ?? ''), new_value: String(row[k] ?? '') });
          }
        }
        const partText = (p) => [p.part_name, p.position, p.removed_part_no, p.fitted_part_no, p.part_cost, p.warranty_until].filter((x) => x !== '' && x != null).join(' / ');
        const oldParts = d.parts.filter((p) => p.entry_id === correctsId).map(partText).join('; ');
        const newParts = parts.map(partText).join('; ');
        if (oldParts !== newParts) log.push({ field: 'parts', old_value: oldParts, new_value: newParts });
        if (!log.length) log.push({ field: '', old_value: '', new_value: 'No field changes (files only)' });
        tx.append('Change log', log.map((l) => ({ timestamp: now, user, action: 'Corrected', tab: 'Entries', record_id: `${correctsId} → ${entryId}`, ...l })));
      } else {
        tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Entries', record_id: entryId, field: '', old_value: '', new_value: `${e.kind}, Bus ${e.bus_no}, ₹${e.total_cost}` }]);
      }

      syncBusStatus(tx, e.bus_no, now);

      if (e.workshop && !tx.read('Workshops').some((w) => w.workshop_name.toLowerCase() === e.workshop.toLowerCase())) {
        tx.append('Workshops', [{ workshop_name: e.workshop }]);
      }
      return { entry_id: entryId, bus_no: e.bus_no };
    });
  }

  async function addBusDocument(busNo, input, file = null) {
    const d = await load();
    if (!d.buses.some((b) => b.bus_no === busNo)) throw new UserError(`There is no bus "${busNo}".`, 404);
    const doc_type = String(input.doc_type || '').trim();
    const valid_until = String(input.valid_until || '').trim();
    if (!d.lists.doc_types.includes(doc_type)) throw new UserError('Choose the type of document.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valid_until) || Number.isNaN(Date.parse(`${valid_until}T00:00:00`))) throw new UserError('Enter the valid-until date.');
    const doc_number = String(input.doc_number || '').trim();
    let file_link = '';
    if (file) {
      const ext = path.extname(file.originalname) || (file.mimetype === 'application/pdf' ? '.pdf' : '.jpg');
      file_link = await storage.saveFile(`Documents/Bus ${busNo}`, [doc_type, valid_until, doc_number].filter(Boolean).join(' ') + ext, file.buffer);
    }
    const now = localNow();
    return storage.transact((tx) => {
      tx.append('Bus documents', [{ bus_no: busNo, doc_type, doc_number, valid_until, file_link, record_status: 'Active', entered_by: user, entered_at: now }]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus documents', record_id: busNo, field: doc_type, old_value: '', new_value: `valid until ${valid_until}${doc_number ? `, no. ${doc_number}` : ''}` }]);
      return { bus_no: busNo, doc_type, valid_until };
    });
  }

  async function removeBusDocument(busNo, input) {
    const now = localNow();
    const same = (x) => x.bus_no === busNo && x.doc_type === String(input.doc_type || '') && String(x.valid_until || '') === String(input.valid_until || '') && String(x.doc_number || '') === String(input.doc_number || '') && L.isActive(x);
    return storage.transact((tx) => {
      const hit = tx.update('Bus documents', same, { record_status: 'Voided' });
      if (!hit.length) throw new UserError('That document was not found.', 404);
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Bus documents', record_id: busNo, field: String(input.doc_type || ''), old_value: `valid until ${input.valid_until}`, new_value: '' }]);
      return { removed: hit.length };
    });
  }

  // ---------- Fuel: a bus's refuelling records and mileage, priced from the dated diesel price list

  const FUEL_TYPES = ['Refuelling', 'Interval'];
  const FUELS = ['Diesel', 'Petrol'];
  const fuelOf = (r) => (FUELS.includes(r.fuel_type) ? r.fuel_type : 'Diesel'); // records saved before the fuel was recorded are diesel
  const r2 = (n) => Math.round(n * 100) / 100;
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00`));
  const livePrices = (rows) => rows.filter((p) => p.effective_from && p.record_status !== 'Removed').sort((a, b) => b.effective_from.localeCompare(a.effective_from));
  const priceOn = (rows, date) => livePrices(rows).find((p) => p.effective_from <= date) || null; // the latest price that started on or before the date
  const publicFuel = (r) => ({
    fuel_id: r.fuel_id, bus_no: r.bus_no, record_type: r.record_type, fuel_type: fuelOf(r), full_tank: r.full_tank === true || r.full_tank === 'true',
    fuel_date: r.fuel_date, litres: Number(r.litres) || 0, odometer_km: r.odometer_km === '' || r.odometer_km === null || r.odometer_km === undefined ? '' : Number(r.odometer_km),
    bill_no: r.bill_no || '', price_per_litre: r.price_per_litre === '' || r.price_per_litre === null || r.price_per_litre === undefined ? '' : Number(r.price_per_litre),
    amount: r.amount === '' || r.amount === null || r.amount === undefined ? '' : Number(r.amount), station: r.station || '',
  });

  // What is saved for a fuel record, checked. Amount: the bill total if entered, else litres x the price typed, else litres x the dated price that covers the date.
  function fuelFields(input, prices) {
    const type = String(input.record_type || 'Refuelling').trim();
    if (!FUEL_TYPES.includes(type)) throw new UserError('Choose Refuelling or Interval as the fuel record type.');
    const full = type === 'Interval' || input.full_tank === true || input.full_tank === 'true' || input.full_tank === 'on' || input.full_tank === 1;
    const fuel_type = String(input.fuel_type || 'Diesel').trim();
    if (!FUELS.includes(fuel_type)) throw new UserError('Choose Diesel or Petrol as the fuel.');
    const dateIn = String(input.fuel_date ?? '').trim();
    if (full && !dateIn) throw new UserError('Enter the date: a full-tank fill needs it.');
    const fuel_date = dateIn || today(); // a blank date means today
    if (!isDate(fuel_date) || fuel_date > today()) throw new UserError('Choose a valid date that is not in the future.');
    const num = (v) => { const t = String(v ?? '').trim(); return t === '' ? null : Number(t); };
    const litres = num(input.litres);
    if (litres === null || !Number.isFinite(litres) || litres <= 0 || litres > 2000) throw new UserError('Enter the litres of diesel: more than 0 and up to 2000.');
    let odometer = num(input.odometer_km);
    if (odometer !== null && (!Number.isFinite(odometer) || odometer < 0 || odometer > 5000000)) throw new UserError('Enter the odometer reading in km.');
    if (odometer === 0) odometer = null; // the form starts at 0, which means "not entered"
    if (full && odometer === null) throw new UserError('Enter the odometer reading: a full-tank fill needs it.');
    let price = num(input.price_per_litre);
    let amount = num(input.amount);
    if (price !== null && (!Number.isFinite(price) || price <= 0 || price > 1000)) throw new UserError('Enter the diesel price per litre in rupees.');
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) throw new UserError('Enter the amount in rupees.');
    if (amount === 0) amount = null;
    if (amount !== null) price = r2(amount / litres); // an entered bill total wins; the price is worked back from it
    else if (price !== null) amount = r2(litres * price);
    else {
      const listed = priceOn(prices, fuel_date);
      if (listed) { price = Number(listed.price_per_litre); amount = r2(litres * price); }
    }
    if (type === 'Refuelling' && amount === null) throw new UserError(`No diesel price is saved for ${fuel_date}. Enter the price or the bill amount.`);
    const text = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
    return { record_type: type, fuel_type, full_tank: full, fuel_date, litres, odometer_km: odometer ?? '', bill_no: text(input.bill_no, 40), price_per_litre: price ?? '', amount: amount ?? '', station: text(input.station, 80) };
  }

  // A refuelling is also an expense (category Diesel) so reports and charts count it; an interval record is for mileage only.
  const fuelNote = (f) => `Fuel: ${f.litres} L${f.station ? ` · ${f.station}` : ''}${f.bill_no ? ` · bill ${f.bill_no}` : ''}`;
  const appendFuelExpense = (tx, f, busNo, fuelId, now) => tx.append('Expense items', [{
    expense_id: `X-${f.fuel_date}-${busNo}-${String(tx.read('Expense items').length + 1).padStart(4, '0')}`,
    bus_no: busNo, expense_date: f.fuel_date, category: FUEL_CATEGORY, amount: f.amount, note: fuelNote(f), fuel_id: fuelId, record_status: 'Active', entered_by: user, entered_at: now,
  }]);

  // The oil (and other fuel-kind) amounts typed with a refuelling: { 'Engine oil': 500, ... } becomes [[name, amount], ...].
  // Allowed names: Engine oil, Brake oil and the names this bus added under Fuel expense (Add a category).
  function fuelExtras(raw, f, busNo, categories) {
    const entries = Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([, v]) => String(v ?? '').trim() !== '' && Number(v) !== 0);
    if (!entries.length) return [];
    if (f.record_type !== 'Refuelling') throw new UserError('Oil and other amounts go with a refuelling, not an interval record.');
    const allowed = [...OIL_EXPENSE_CATEGORIES, ...categories.filter((c) => c.bus_no === busNo && c.kind === 'fuel' && c.record_status !== 'Removed').map((c) => c.name)];
    return entries.map(([name, v]) => {
      if (!allowed.includes(name)) throw new UserError(`"${name}" is not a fuel expense of this bus.`);
      const amount = Number(String(v).trim());
      if (!Number.isFinite(amount) || amount <= 0) throw new UserError(`Enter the amount for ${name} in rupees.`);
      return [name, r2(amount)];
    });
  }
  const appendFuelExtras = (tx, extras, f, busNo, fuelId, now) => {
    for (const [category, amount] of extras) {
      tx.append('Expense items', [{
        expense_id: `X-${f.fuel_date}-${busNo}-${String(tx.read('Expense items').length + 1).padStart(4, '0')}`,
        bus_no: busNo, expense_date: f.fuel_date, category, amount, note: fuelNote(f), fuel_id: fuelId, record_status: 'Active', entered_by: user, entered_at: now,
      }]);
    }
  };
  // what was saved with a fuel record besides the diesel: { category: amount }
  const extrasOf = (items, fuelId) => Object.fromEntries(items.filter((x) => x.fuel_id === fuelId && x.category !== FUEL_CATEGORY && x.record_status !== 'Removed').map((x) => [x.category, Number(x.amount) || 0]));

  // Mileage between full-tank fills: km since the previous full tank / litres put in since then (partial fills included).
  function withMileage(rows) {
    const ordered = rows.map(publicFuel).sort((a, b) => a.fuel_date.localeCompare(b.fuel_date) || (a.odometer_km || 0) - (b.odometer_km || 0) || a.fuel_id.localeCompare(b.fuel_id));
    let last = null;
    let litresSince = 0;
    for (const r of ordered) {
      litresSince += r.litres;
      if (!r.full_tank || r.odometer_km === '') continue;
      if (last) {
        const km = r.odometer_km - last.odometer_km;
        if (km > 0 && litresSince > 0) Object.assign(r, { mileage: r2(km / litresSince), interval_km: km, interval_litres: r2(litresSince) });
      }
      last = r;
      litresSince = 0;
    }
    // Every odometer reading counts: where two readings are not both full-tank fills, the mileage between them is an estimate
    // (km between the readings / litres put in since the earlier reading), shown as such.
    let prev = null;
    let litresBetween = 0;
    for (const r of ordered) {
      litresBetween += r.litres;
      if (r.odometer_km === '') continue;
      if (prev && !r.mileage) {
        const km = r.odometer_km - prev.odometer_km;
        if (km > 0 && litresBetween > 0) Object.assign(r, { est_mileage: r2(km / litresBetween), est_km: km, est_litres: r2(litresBetween) });
      }
      prev = r;
      litresBetween = 0;
    }
    return ordered;
  }

  async function getFuel(busNo) {
    const [busRows, fuelRows, items, priceRows] = await (storage.readMany ? storage.readMany(['Buses', 'Fuel records', 'Expense items', 'Diesel prices']) : Promise.all(['Buses', 'Fuel records', 'Expense items', 'Diesel prices'].map((t) => storage.read(t))));
    const bus = busRows.find((b) => b.bus_no === String(busNo) && b.active !== false);
    if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
    const live = fuelRows.filter((r) => r.fuel_id && r.bus_no === bus.bus_no && r.record_status !== 'Removed');
    const ordered = withMileage(live);
    const verified = ordered.filter((r) => r.mileage);
    const estimated = ordered.filter((r) => !r.mileage && r.est_mileage);
    const useVerified = verified.length > 0; // the average comes from full-tank intervals when there are any, otherwise from the estimates
    const intervals = useVerified ? verified : estimated;
    const purchases = ordered.filter((r) => r.record_type === 'Refuelling');
    const km = intervals.reduce((a, r) => a + (useVerified ? r.interval_km : r.est_km), 0);
    const litres = intervals.reduce((a, r) => a + (useVerified ? r.interval_litres : r.est_litres), 0);
    return {
      bus_no: bus.bus_no,
      records: [...ordered].reverse().map((r) => ({ ...r, extras: extrasOf(items, r.fuel_id) })), // newest first, with the oil and other amounts saved with each
      summary: {
        records: ordered.length,
        litres: r2(purchases.reduce((a, r) => a + r.litres, 0)),
        amount: r2(purchases.reduce((a, r) => a + (Number(r.amount) || 0), 0)),
        average_mileage: litres ? r2(km / litres) : '',
        last_mileage: intervals.length ? (useVerified ? intervals.at(-1).mileage : intervals.at(-1).est_mileage) : '',
        estimated: !useVerified && estimated.length > 0, // true when the figures come from readings that are not both full tanks
        intervals: intervals.length,
      },
      prices: livePrices(priceRows).map((p) => ({ effective_from: p.effective_from, price_per_litre: Number(p.price_per_litre) })),
      today: today(),
    };
  }

  // Fuel and mileage per bus for a period: what was bought and spent, and the mileage worked out from the odometer readings.
  async function getFuelReport(startDate = '', endDate = '', busNo = '') {
    const from = String(startDate || '');
    const to = String(endDate || from);
    if (!isDate(from) || !isDate(to)) throw new UserError('Choose valid start and end dates.');
    if (from > to) throw new UserError('The start date must be on or before the end date.');
    if (L.daysBetween(from, to) + 1 > 366) throw new UserError('Choose a date range of 366 days or less.');
    const allBuses = (await storage.read('Buses')).filter((b) => b.bus_no && b.active !== false);
    const selected = String(busNo || '').trim();
    if (selected && !allBuses.some((b) => b.bus_no === selected)) throw new UserError(`Bus ${selected} is not active or does not exist.`, 404);
    const all = (await storage.read('Fuel records')).filter((r) => r.fuel_id && r.record_status !== 'Removed');
    const rows = (selected ? allBuses.filter((b) => b.bus_no === selected) : allBuses).map((b) => {
      // mileage needs the bus's whole history (an interval starts before the period), then the period's records are picked out
      const ordered = withMileage(all.filter((r) => r.bus_no === b.bus_no));
      const inRange = ordered.filter((r) => r.fuel_date >= from && r.fuel_date <= to);
      const purchases = inRange.filter((r) => r.record_type === 'Refuelling');
      const verified = inRange.filter((r) => r.mileage);
      const estimated = inRange.filter((r) => !r.mileage && r.est_mileage);
      const useVerified = verified.length > 0;
      const basis = useVerified ? verified : estimated;
      const km = basis.reduce((a, r) => a + (useVerified ? r.interval_km : r.est_km), 0);
      const basisLitres = basis.reduce((a, r) => a + (useVerified ? r.interval_litres : r.est_litres), 0);
      const litres = r2(purchases.reduce((a, r) => a + r.litres, 0));
      const amount = r2(purchases.reduce((a, r) => a + (Number(r.amount) || 0), 0));
      const mileage = basisLitres ? r2(km / basisLitres) : '';
      const avgPrice = litres ? r2(amount / litres) : '';
      return {
        avg_by_fuel: FUELS.map((fuel) => { const p = purchases.filter((r) => fuelOf(r) === fuel); const l = p.reduce((a, r) => a + r.litres, 0); const m = p.reduce((a, r) => a + (Number(r.amount) || 0), 0); return { fuel, litres: r2(l), avg_price: l ? r2(m / l) : '' }; }).filter((x) => x.litres > 0),
        bus_no: b.bus_no, reg_no: b.reg_no || '', min_mileage: Number(b.min_mileage) > 0 ? Number(b.min_mileage) : '', driver_name: b.driver_name || '', fills: purchases.length, records: inRange.length, litres, amount, avg_price: avgPrice,
        km: r2(km), basis_litres: r2(basisLitres), mileage, estimated: !useVerified && estimated.length > 0, cost_per_km: mileage && avgPrice ? r2(avgPrice / mileage) : '',
      };
    });
    const km = rows.reduce((a, r) => a + r.km, 0);
    const basisLitres = rows.reduce((a, r) => a + r.basis_litres, 0);
    const litres = r2(rows.reduce((a, r) => a + r.litres, 0));
    const amount = r2(rows.reduce((a, r) => a + r.amount, 0));
    const mileage = basisLitres ? r2(km / basisLitres) : '';
    const avgPrice = litres ? r2(amount / litres) : '';
    return {
      from, to, bus_no: selected, buses: rows,
      totals: { fills: rows.reduce((a, r) => a + r.fills, 0), litres, amount, avg_price: avgPrice, km: r2(km), mileage, estimated: rows.some((r) => r.estimated), cost_per_km: mileage && avgPrice ? r2(avgPrice / mileage) : '' },
    };
  }

  async function addFuel(busNo, input) {
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      const f = fuelFields(input || {}, tx.read('Diesel prices'));
      const fuel_id = `F-${f.fuel_date}-${bus.bus_no}-${randomUUID().slice(0, 6)}`;
      tx.append('Fuel records', [{ fuel_id, bus_no: bus.bus_no, ...f, record_status: 'Active', entered_by: user, entered_at: now }]);
      const extras = fuelExtras(input.extras, f, bus.bus_no, tx.read('Expense categories'));
      if (f.record_type === 'Refuelling') { appendFuelExpense(tx, f, bus.bus_no, fuel_id, now); appendFuelExtras(tx, extras, f, bus.bus_no, fuel_id, now); }
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Fuel records', record_id: bus.bus_no, field: f.record_type, old_value: '', new_value: `${f.litres} L${f.amount !== '' ? `, ₹${f.amount}` : ''} on ${f.fuel_date}` }]);
      return { ...publicFuel({ fuel_id, bus_no: bus.bus_no, ...f }), extras: Object.fromEntries(extras) };
    });
  }

  async function updateFuel(fuelId, input) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = tx.read('Fuel records').find((r) => r.fuel_id === fuelId && r.record_status !== 'Removed');
      if (!cur) throw new UserError('That fuel record was not found.', 404);
      const f = fuelFields(input || {}, tx.read('Diesel prices'));
      const before = publicFuel(cur);
      const changed = Object.keys(f).filter((k) => String(before[k] ?? '') !== String(f[k] ?? ''));
      // oil and other amounts: left as they are unless the request carries them
      const oldExtras = extrasOf(tx.read('Expense items'), fuelId);
      const extras = input && 'extras' in input ? fuelExtras(input.extras, f, cur.bus_no, tx.read('Expense categories')) : (f.record_type === 'Refuelling' ? Object.entries(oldExtras) : []);
      const newExtras = Object.fromEntries(extras);
      const extrasText = (o) => Object.entries(o).sort().map(([k, v]) => `${k} ${v}`).join(', ');
      if (extrasText(oldExtras) !== extrasText(newExtras)) changed.push('extras');
      if (changed.length) {
        tx.update('Fuel records', (r) => r.fuel_id === fuelId, f);
        tx.update('Expense items', (x) => x.fuel_id === fuelId && x.record_status !== 'Removed', { record_status: 'Removed' }); // re-posted below with the new figures
        if (f.record_type === 'Refuelling') { appendFuelExpense(tx, f, cur.bus_no, fuelId, now); appendFuelExtras(tx, extras, f, cur.bus_no, fuelId, now); }
      }
      for (const k of changed) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Fuel records', record_id: cur.bus_no, field: k, old_value: k === 'extras' ? extrasText(oldExtras) : String(before[k] ?? ''), new_value: k === 'extras' ? extrasText(newExtras) : String(f[k] ?? '') }]);
      return { ...publicFuel({ ...cur, ...f }), extras: newExtras, changed: changed.length > 0 };
    });
  }

  async function removeFuel(fuelId) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = tx.read('Fuel records').find((r) => r.fuel_id === fuelId && r.record_status !== 'Removed');
      if (!cur) throw new UserError('That fuel record was not found.', 404);
      tx.update('Fuel records', (r) => r.fuel_id === fuelId, { record_status: 'Removed' });
      tx.update('Expense items', (x) => x.fuel_id === fuelId && x.record_status !== 'Removed', { record_status: 'Removed' });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Fuel records', record_id: cur.bus_no, field: cur.record_type, old_value: `${cur.litres} L${cur.amount !== '' && cur.amount !== null ? `, ₹${cur.amount}` : ''} on ${cur.fuel_date}`, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // The diesel price list: a price applies from its date until the next one starts. Saved amounts keep the price they were worked out with.
  async function addDieselPrice(input) {
    const effective_from = String(input?.effective_from ?? '').trim();
    const raw = String(input?.price_per_litre ?? '').trim();
    const price = Number(raw);
    if (!isDate(effective_from)) throw new UserError('Enter the date the price starts from.');
    if (raw === '' || !Number.isFinite(price) || price <= 0 || price > 1000) throw new UserError('Enter the diesel price per litre in rupees.');
    const now = localNow();
    return storage.transact((tx) => {
      const same = (p) => p.effective_from === effective_from && p.record_status !== 'Removed';
      const before = tx.read('Diesel prices').find(same);
      if (before) tx.update('Diesel prices', same, { record_status: 'Removed' }); // one price per date: the new one replaces it
      tx.append('Diesel prices', [{ effective_from, price_per_litre: price, record_status: 'Active', entered_by: user, entered_at: now }]);
      tx.append('Change log', [{ timestamp: now, user, action: before ? 'Changed' : 'Added', tab: 'Diesel prices', record_id: effective_from, field: 'price_per_litre', old_value: before ? String(before.price_per_litre) : '', new_value: String(price) }]);
      return { effective_from, price_per_litre: price };
    });
  }

  async function removeDieselPrice(date) {
    const now = localNow();
    return storage.transact((tx) => {
      const same = (p) => p.effective_from === String(date) && p.record_status !== 'Removed';
      const cur = tx.read('Diesel prices').find(same);
      if (!cur) throw new UserError('That price was not found.', 404);
      tx.update('Diesel prices', same, { record_status: 'Removed' });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Diesel prices', record_id: String(date), field: 'price_per_litre', old_value: String(cur.price_per_litre), new_value: '' }]);
      return { removed: 1 };
    });
  }

  // ---------- Fees collected: what a bus's students paid (termly, so up to three times a year). Each counts as income on the date it was collected.

  const FEE_TERMS = ['Term 1', 'Term 2', 'Term 3', 'All terms', 'Other'];
  const STUDENT_TERMS = ['Term 1', 'Term 2', 'Term 3'];
  const publicFee = (r) => ({ fee_id: r.fee_id, bus_no: r.bus_no, collected_date: r.collected_date, term: r.term || '', amount: Number(r.amount) || 0, note: r.note || '', receipt_no: r.receipt_no || '', admission_no: r.admission_no || '' });
  const liveFees = (rows) => rows.filter((r) => r.fee_id && r.record_status !== 'Removed');
  const feeFields = (input) => {
    const collected_date = String(input.collected_date ?? '').trim();
    if (!isDate(collected_date) || collected_date > today()) throw new UserError('Choose the date the money was collected. It cannot be in the future.');
    const term = String(input.term ?? '').trim();
    if (term && !FEE_TERMS.includes(term)) throw new UserError(`Choose a term: ${FEE_TERMS.join(', ')}.`);
    const raw = String(input.amount ?? '').trim();
    const amount = Number(raw);
    if (raw === '' || !Number.isFinite(amount) || amount <= 0 || amount > 100000000) throw new UserError('Enter the amount collected in rupees.');
    const note = String(input.note ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    // a payment loaded from the school's fee receipts also keeps its receipt number and the student's admission number (the duplicate check uses them)
    const extra = {};
    if ('receipt_no' in input) extra.receipt_no = String(input.receipt_no ?? '').trim().slice(0, 40);
    if ('admission_no' in input) extra.admission_no = String(input.admission_no ?? '').trim().slice(0, 40);
    return { collected_date, term, amount: Math.round(amount * 100) / 100, note, ...extra };
  };

  async function getFees(busNo) {
    const bus = (await storage.read('Buses')).find((b) => b.bus_no === String(busNo) && b.active !== false);
    if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
    const allStudents = (await storage.read('Students')).filter((s) => s.record_status !== 'Removed');
    const byAdm = new Map(allStudents.map((s) => [String(s.admission_no), s]));
    const sfRows = (await storage.read('Student fees')).filter((p) => p.record_status !== 'Removed' && p.fee_id);
    const kinds = new Map(sfRows.map((p) => [p.fee_id, p.kind]));
    const feeYears = new Map(sfRows.map((p) => [p.fee_id, yearOfRow(p)]));
    const records = liveFees(await storage.read('Fee collections')).filter((r) => r.bus_no === bus.bus_no)
      .map((r) => ({ ...publicFee(r), student_name: byAdm.get(String(r.admission_no))?.name || '', class_sec: byAdm.get(String(r.admission_no))?.class_sec || '', kind: kinds.get(r.fee_id) || '', fee_year: feeYears.get(r.fee_id) || '' }))
      .sort((a, b) => b.collected_date.localeCompare(a.collected_date) || b.fee_id.localeCompare(a.fee_id)); // newest first
    const year = academicYearOf(today());
    const sum = (rows) => Math.round(rows.reduce((a, r) => a + r.amount, 0) * 100) / 100;
    const students = allStudents.filter((s) => s.bus_no === bus.bus_no && s.admission_no).map((s) => ({ admission_no: String(s.admission_no), name: s.name, class_sec: s.class_sec || '' })).sort((a, b) => a.name.localeCompare(b.name));
    return { bus_no: bus.bus_no, records, students, terms: FEE_TERMS, fee_years: [...new Set([academicYearOf(today()), previousYear(academicYearOf(today())), ...feeYears.values()])].sort().reverse(), current_fee_year: academicYearOf(today()), summary: { year, year_total: sum(records.filter((r) => inAcademicYear(r.collected_date, year))), total: sum(records), count: records.length }, today: today() };
  }

  async function addFee(busNo, input) {
    const f = feeFields(input || {});
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      if (f.admission_no && !tx.read('Students').some((s) => s.record_status !== 'Removed' && String(s.admission_no) === f.admission_no)) throw new UserError('That student was not found.');
      const row = { fee_id: `E-${f.collected_date}-${bus.bus_no}-${randomUUID().slice(0, 6)}`, bus_no: bus.bus_no, ...f, record_status: 'Active', entered_by: user, entered_at: now };
      tx.append('Fee collections', [row]);
      if (f.admission_no && STUDENT_TERMS.includes(f.term)) tx.append('Student fees', [{ payment_id: `SF-${randomUUID().slice(0, 8)}`, admission_no: f.admission_no, term: f.term, kind: input.kind === 'Special bus fee' || input.special ? 'Special bus fee' : input.kind === 'Extra bus fee' || input.extra ? 'Extra bus fee' : 'Bus fee', amount: f.amount, paid_date: f.collected_date, receipt_no: f.receipt_no || '', fee_id: row.fee_id, source: input.source === 'import' || input.receipt_no ? 'fee import' : 'fees tab', academic_year: feeYearOf(input), record_status: 'Active', entered_by: user, entered_at: now }]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Fee collections', record_id: bus.bus_no, field: f.term || 'fees', old_value: '', new_value: `₹${f.amount} collected on ${f.collected_date}` }]);
      return publicFee(row);
    });
  }

  async function updateFee(feeId, input) {
    const f = feeFields(input || {});
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveFees(tx.read('Fee collections')).find((r) => r.fee_id === feeId);
      if (!cur) throw new UserError('That fee entry was not found.', 404);
      const changed = Object.keys(f).filter((k) => String(cur[k] ?? '') !== String(f[k] ?? ''));
      if (changed.length) tx.update('Fee collections', (r) => r.fee_id === feeId, f);
      if (f.admission_no && !tx.read('Students').some((s) => s.record_status !== 'Removed' && String(s.admission_no) === f.admission_no)) throw new UserError('That student was not found.');
      const kind = input.kind === 'Special bus fee' ? 'Special bus fee' : input.kind === 'Extra bus fee' ? 'Extra bus fee' : 'Bus fee';
      const sfRows = tx.read('Student fees').filter((r) => r.fee_id === feeId && r.record_status !== 'Removed');
      const adm = 'admission_no' in f ? f.admission_no : cur.admission_no || '';
      if (sfRows.length && (changed.length || ('kind' in input && sfRows[0].kind !== kind))) tx.update('Student fees', (r) => r.fee_id === feeId && r.record_status !== 'Removed', { term: f.term, amount: f.amount, paid_date: f.collected_date, ...(adm ? { admission_no: adm } : {}), ...('kind' in input ? { kind } : {}), ...(input.fee_year ? { academic_year: checkYear(input.fee_year) } : {}) });
      if (sfRows.length && !adm) tx.update('Student fees', (r) => r.fee_id === feeId, { record_status: 'Removed' }); // the student was taken off this payment
      if (!sfRows.length && adm && STUDENT_TERMS.includes(f.term)) tx.append('Student fees', [{ payment_id: `SF-${randomUUID().slice(0, 8)}`, admission_no: adm, term: f.term, kind, amount: f.amount, paid_date: f.collected_date, receipt_no: cur.receipt_no || '', fee_id: feeId, source: 'fees tab', academic_year: feeYearOf(input), record_status: 'Active', entered_by: user, entered_at: now }]);
      for (const k of changed) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Fee collections', record_id: cur.bus_no, field: k, old_value: String(cur[k] ?? ''), new_value: String(f[k] ?? '') }]);
      return { ...publicFee({ ...cur, ...f }), changed: changed.length > 0 };
    });
  }

  async function removeFee(feeId) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveFees(tx.read('Fee collections')).find((r) => r.fee_id === feeId);
      if (!cur) throw new UserError('That fee entry was not found.', 404);
      tx.update('Fee collections', (r) => r.fee_id === feeId, { record_status: 'Removed' });
      tx.update('Student fees', (r) => r.fee_id === feeId, { record_status: 'Removed' });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Fee collections', record_id: cur.bus_no, field: cur.term || 'fees', old_value: `₹${cur.amount} collected on ${cur.collected_date}`, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // ---------- Outpasses: permission for a vehicle to go out, with when it left and when it is expected back

  const outpassTime = (v) => String(v ?? '').trim();
  const asOf = () => `${today()} ${localNow().slice(11)}`; // today's date (as the service sees it) and the time now
  const outpassFields = (input) => {
    const out_date = String(input.out_date ?? '').trim();
    const out_time = outpassTime(input.out_time);
    const return_date = String(input.return_date ?? '').trim();
    const return_time = outpassTime(input.return_time);
    if (!isDate(out_date)) throw new UserError('Choose the date of the outpass.');
    if (!HHMM.test(out_time)) throw new UserError('Enter the departure time, like 16:30.');
    if (!isDate(return_date)) throw new UserError('Choose the expected return date.');
    if (return_time && !HHMM.test(return_time)) throw new UserError('Enter the expected return time, like 18:00.');
    if (`${return_date} ${return_time || '23:59'}` < `${out_date} ${out_time}`) throw new UserError('The expected return cannot be before the departure.');
    const bus_no = String(input.bus_no ?? '').trim();
    const other_vehicle = String(input.other_vehicle ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
    if (bus_no && other_vehicle) throw new UserError('Choose a school vehicle or type another vehicle\'s registration, not both.');
    const reason = String(input.reason ?? '').trim().replace(/[ \t]+/g, ' ');
    if (reason.length < 3) throw new UserError('Write the reason for the outpass.');
    if (reason.length > 500) throw new UserError('Keep the reason to 500 characters or less.');
    return { out_date, out_time, bus_no, other_vehicle, return_date, return_time, reason };
  };
  // A pass still out after its expected return is overdue.
  const publicOutpass = (r, now) => ({
    outpass_id: r.outpass_id, pass_no: r.pass_no, out_date: r.out_date, out_time: r.out_time || '', bus_no: r.bus_no || '', other_vehicle: r.other_vehicle || '',
    vehicle: r.bus_no ? `Bus ${r.bus_no}` : r.other_vehicle || '', return_date: r.return_date, return_time: r.return_time || '', reason: r.reason || '',
    status: r.status === 'Returned' ? 'Returned' : 'Out', returned_at: r.returned_at || '',
    overdue: r.status !== 'Returned' && `${r.return_date} ${r.return_time || '23:59'}` < now,
  });
  const liveOutpass = (tx, id) => tx.read('Outpasses').find((r) => r.outpass_id === id && r.record_status !== 'Removed');
  const checkOutpassBus = (tx, bus_no) => {
    if (bus_no && !tx.read('Buses').some((b) => b.bus_no === bus_no && b.active !== false)) throw new UserError('Choose an active school vehicle.');
  };

  async function listOutpasses() {
    const now = asOf();
    const rows = (await storage.read('Outpasses')).filter((r) => r.outpass_id && r.record_status !== 'Removed');
    return rows.map((r) => publicOutpass(r, now)).sort((a, b) => `${b.out_date} ${b.out_time}`.localeCompare(`${a.out_date} ${a.out_time}`) || b.pass_no.localeCompare(a.pass_no));
  }

  async function addOutpass(input) {
    const f = outpassFields(input || {});
    const now = localNow();
    return storage.transact((tx) => {
      checkOutpassBus(tx, f.bus_no);
      const pass_no = `OP-${String(tx.read('Outpasses').length + 1).padStart(4, '0')}`; // every pass ever made counts, so numbers are never reused
      const row = { outpass_id: `O-${randomUUID().slice(0, 8)}`, pass_no, ...f, status: 'Out', returned_at: '', record_status: 'Active', entered_by: user, entered_at: now };
      tx.append('Outpasses', [row]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Outpasses', record_id: pass_no, field: '', old_value: '', new_value: `${f.out_date} ${f.out_time}${f.bus_no ? `, Bus ${f.bus_no}` : f.other_vehicle ? `, ${f.other_vehicle}` : ''}: ${f.reason.slice(0, 60)}` }]);
      return publicOutpass(row, asOf());
    });
  }

  async function updateOutpass(id, input) {
    const f = outpassFields(input || {});
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveOutpass(tx, id);
      if (!cur) throw new UserError('That outpass was not found.', 404);
      checkOutpassBus(tx, f.bus_no);
      const changed = Object.keys(f).filter((k) => String(cur[k] ?? '') !== String(f[k] ?? ''));
      if (changed.length) tx.update('Outpasses', (r) => r.outpass_id === id, f);
      for (const k of changed) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Outpasses', record_id: cur.pass_no, field: k, old_value: String(cur[k] ?? ''), new_value: String(f[k] ?? '') }]);
      return { ...publicOutpass({ ...cur, ...f }, asOf()), changed: changed.length > 0 };
    });
  }

  // The vehicle is back: records when (now, unless a time is given).
  async function returnOutpass(id, input = {}) {
    const now = localNow();
    const at = String(input?.returned_at ?? '').trim() || asOf();
    if (!/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/.test(at) || !isDate(at.slice(0, 10))) throw new UserError('Enter the return as a date and time.');
    return storage.transact((tx) => {
      const cur = liveOutpass(tx, id);
      if (!cur) throw new UserError('That outpass was not found.', 404);
      if (cur.status === 'Returned') throw new UserError(`${cur.pass_no} is already marked as returned.`);
      if (at < `${cur.out_date} ${cur.out_time}`) throw new UserError('The return cannot be before the departure.');
      tx.update('Outpasses', (r) => r.outpass_id === id, { status: 'Returned', returned_at: at });
      tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Outpasses', record_id: cur.pass_no, field: 'status', old_value: 'Out', new_value: `Returned ${at}` }]);
      return publicOutpass({ ...cur, status: 'Returned', returned_at: at }, asOf());
    });
  }

  async function removeOutpass(id) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveOutpass(tx, id);
      if (!cur) throw new UserError('That outpass was not found.', 404);
      tx.update('Outpasses', (r) => r.outpass_id === id, { record_status: 'Removed' });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Outpasses', record_id: cur.pass_no, field: '', old_value: `${cur.out_date} ${cur.out_time}: ${String(cur.reason || '').slice(0, 60)}`, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // ---------- Students: who rides which bus (the roster the attendance page shows). A student with no bus yet is "not on a bus".
  // "Outbus" is a choice of its own for students who come by other public or private transport: it is kept in the bus_no column but is no bus.
  const OUTBUS = 'Outbus';
  const HOSTEL = 'Hostel'; // like Outbus: kept in the bus_no column, but the student stays in the school hostel and rides no bus
  const noBus = (v) => v === OUTBUS || v === HOSTEL;
  const SETTING_DEFAULTS = Object.fromEntries(DEFAULT_SETTINGS);
  const settingsOf = (rows) => ({ ...SETTING_DEFAULTS, ...L.settingsMap(rows || []) });

  const publicStudent = (r) => ({ student_id: r.student_id, name: r.name, admission_no: r.admission_no, class_sec: r.class_sec, village: r.village || '', bus_no: r.bus_no || '', stop: r.stop || '', evening_bus_no: r.evening_bus_no || '', evening_stop: r.evening_stop || '' });
  const liveStudents = (rows) => rows.filter((r) => r.student_id && r.record_status !== 'Removed');
  // a village is written the same way everywhere: the first letter of each word in capitals, the rest small (MAVILANGAI > Mavilangai, M.R.PALAYAM > M.R.Palayam)
  const titleCase = (v) => String(v ?? '').toLowerCase().replace(/(^|[\s.\-/(])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  // a bus's stop names in route order (a stop used by two trips is listed once)
  // the late evening trips of a bus (extra evening-only trips for some classes): their stops are not stops of the usual placement
  const lateTripNumbers = (tripRows, busNo) => new Set(liveTrips(tripRows || [], busNo).filter((r) => r.trip_kind === LATE).map((r) => Number(r.trip_number)));
  const lateStopsOf = (stopRows, tripRows, busNo) => { const late = lateTripNumbers(tripRows, busNo); return liveStops(stopRows, busNo).filter((r) => late.has(tripOf(r))).sort((a, b) => (tripOf(a) - tripOf(b)) || ((Number(a.stop_order) || 0) - (Number(b.stop_order) || 0))).map((r) => r.stop); };
  const stopNamesOf = (stopRows, busNo, tripRows = []) => {
    const seen = new Set();
    const late = lateTripNumbers(tripRows, busNo);
    return liveStops(stopRows, busNo).filter((r) => !late.has(tripOf(r)))
      .sort((a, b) => (tripOf(a) - tripOf(b)) || ((Number(a.stop_order) || 0) - (Number(b.stop_order) || 0)))
      .map((s) => s.stop).filter((n) => { const k = n.toLowerCase(); if (k === 'school' || seen.has(k)) return false; seen.add(k); return true; });
  };

  // The roster: every student, the buses with their stops (in route order), and how many students are not on a bus.
  // busNo limits it to one bus (a driver gets only their own).
  async function getStudents(busNo = '') {
    const [studentRows, stopRows, busRows, tripRows, settingRows] = await (storage.readMany ? storage.readMany(['Students', 'Bus stops', 'Buses', 'Bus trips', 'Settings']) : Promise.all(['Students', 'Bus stops', 'Buses', 'Bus trips', 'Settings'].map((t) => storage.read(t)))); // one round trip
    const all = liveStudents(studentRows).map(publicStudent);
    const buses = busRows.filter((b) => b.bus_no && b.active !== false && b.school_trips !== false && (!busNo || b.bus_no === String(busNo)));
    const students = busNo ? all.filter((s) => s.bus_no === String(busNo)) : all;
    return {
      students,
      buses: buses.map((b) => {
        const late = liveTrips(tripRows, b.bus_no).find((r) => r.trip_kind === LATE);
        return { bus_no: b.bus_no, make_model: b.make_model || '', stops: stopNamesOf(stopRows, b.bus_no, tripRows), count: all.filter((s) => s.bus_no === b.bus_no).length,
          late_stops: lateStopsOf(stopRows, tripRows, b.bus_no), late_time: late ? late.late_time || '' : '', has_late_trip: Boolean(late) };
      }),
      late_classes: lateClassesOf(settingsOf(settingRows)),
      unassigned: busNo ? 0 : all.filter((s) => !s.bus_no).length,
      outbus: busNo ? 0 : all.filter((s) => s.bus_no === OUTBUS).length,
      hostel: busNo ? 0 : all.filter((s) => s.bus_no === HOSTEL).length,
      kg: busNo ? 0 : all.filter((s) => isKg(s.class_sec)).length,
    };
  }

  const text = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  // Checks a bus and stop against the timetable: the bus must be active and the stop one of its stops (case ignored).
  function placement(tx, busIn, stopIn) {
    const bus_no = text(busIn, 10);
    const stop = text(stopIn, 80);
    if (bus_no.toLowerCase() === OUTBUS.toLowerCase()) return { bus_no: OUTBUS, stop: '' }; // no stop: they do not use a school bus
    if (bus_no.toLowerCase() === HOSTEL.toLowerCase()) return { bus_no: HOSTEL, stop: '' };
    if (!bus_no) { if (stop) throw new UserError('Choose a bus before choosing a stop.'); return { bus_no: '', stop: '' }; }
    const bus = tx.read('Buses').find((b) => b.bus_no === bus_no && b.active !== false);
    if (!bus) throw new UserError(`Bus ${bus_no} is not active or does not exist.`);
    if (!stop) return { bus_no, stop: '' };
    const known = stopNamesOf(tx.read('Bus stops'), bus_no, tx.read('Bus trips')).find((n) => n.toLowerCase() === stop.toLowerCase());
    if (!known) throw new UserError(`"${stop}" is not a stop of Bus ${bus_no}. Add it on the Timetable page first.`);
    return { bus_no, stop: known };
  }
  // The evening bus and stop of a student of a late-evening class (the classes are a setting): the bus's late evening trip and one of its stops.
  function eveningPlacement(tx, busIn, stopIn, classSec) {
    const bus_no = text(busIn, 10);
    const stop = text(stopIn, 80);
    if (!bus_no) { if (stop) throw new UserError('Choose the evening bus before choosing its stop.'); return { evening_bus_no: '', evening_stop: '' }; }
    const classes = lateClassesOf(settingsOf(tx.read('Settings')));
    if (!classes.includes(classOf(classSec))) throw new UserError(`An evening bus can be set only for ${classes.length ? `classes ${classes.join(', ')}` : 'the classes chosen in Settings (none yet)'}. Change that under Settings, or leave the evening bus blank.`);
    const bus = tx.read('Buses').find((b) => b.bus_no === bus_no && b.active !== false);
    if (!bus) throw new UserError(`Bus ${bus_no} is not active or does not exist.`);
    const stops = lateStopsOf(tx.read('Bus stops'), tx.read('Bus trips'), bus_no);
    if (!liveTrips(tx.read('Bus trips'), bus_no).some((r) => r.trip_kind === LATE)) throw new UserError(`Bus ${bus_no} has no late evening trip. Add it on the Timetable page first.`);
    if (!stop) return { evening_bus_no: bus_no, evening_stop: '' };
    const known = stops.find((n) => n.toLowerCase() === stop.toLowerCase());
    if (!known) throw new UserError(`"${stop}" is not a stop of Bus ${bus_no}'s late evening trip. Add it on the Timetable page first.`);
    return { evening_bus_no: bus_no, evening_stop: known };
  }
  const studentFields = (input) => {
    const name = text(input.name, 80);
    const admission_no = text(input.admission_no, 20);
    if (name.length < 2) throw new UserError('Enter the name of the student.');
    if (!admission_no) throw new UserError('Enter the admission number.');
    return { name, admission_no, class_sec: text(input.class_sec, 20), village: titleCase(text(input.village, 60)) };
  };

  async function addStudent(input = {}) {
    const f = studentFields(input);
    const now = localNow();
    return storage.transact((tx) => {
      const taken = liveStudents(tx.read('Students')).find((s) => s.admission_no.toLowerCase() === f.admission_no.toLowerCase());
      if (taken) throw new UserError(`Admission number ${f.admission_no} already belongs to ${taken.name}.`);
      const place = { ...placement(tx, input.bus_no, input.stop), ...eveningPlacement(tx, input.evening_bus_no, input.evening_stop, f.class_sec) };
      const student_id = `ST-${randomUUID().slice(0, 8)}`;
      tx.append('Students', [{ student_id, ...f, ...place, record_status: 'Active', entered_by: user, entered_at: now }]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Students', record_id: f.admission_no, field: '', old_value: '', new_value: `${f.name}${place.bus_no ? `, Bus ${place.bus_no}` : ', no bus yet'}` }]);
      return publicStudent({ student_id, ...f, ...place });
    });
  }

  async function updateStudent(studentId, input = {}) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveStudents(tx.read('Students')).find((s) => s.student_id === studentId);
      if (!cur) throw new UserError('That student was not found.', 404);
      const f = studentFields({ name: 'name' in input ? input.name : cur.name, admission_no: 'admission_no' in input ? input.admission_no : cur.admission_no, class_sec: 'class_sec' in input ? input.class_sec : cur.class_sec, village: 'village' in input ? input.village : cur.village });
      const clash = liveStudents(tx.read('Students')).find((s) => s.student_id !== studentId && s.admission_no.toLowerCase() === f.admission_no.toLowerCase());
      if (clash) throw new UserError(`Admission number ${f.admission_no} already belongs to ${clash.name}.`);
      // changing the bus without naming a stop clears the stop (it belonged to the old bus)
      const busIn = 'bus_no' in input ? input.bus_no : cur.bus_no;
      const stopIn = 'stop' in input ? input.stop : (text(busIn, 10) === cur.bus_no ? cur.stop : '');
      const place = placement(tx, busIn, stopIn);
      // the evening bus and stop: as sent; left as they are when not sent; cleared when the class is no longer one that has them
      const classes = lateClassesOf(settingsOf(tx.read('Settings')));
      let evening;
      if ('evening_bus_no' in input || 'evening_stop' in input) evening = eveningPlacement(tx, 'evening_bus_no' in input ? input.evening_bus_no : cur.evening_bus_no, 'evening_stop' in input ? input.evening_stop : (text(input.evening_bus_no, 10) === (cur.evening_bus_no || '') ? cur.evening_stop : ''), f.class_sec);
      else if (cur.evening_bus_no && classOf(f.class_sec) !== classOf(cur.class_sec) && !classes.includes(classOf(f.class_sec))) evening = { evening_bus_no: '', evening_stop: '' };
      else evening = { evening_bus_no: cur.evening_bus_no || '', evening_stop: cur.evening_stop || '' };
      const next = { ...f, ...place, ...evening };
      const changed = Object.keys(next).filter((k) => String(cur[k] ?? '') !== String(next[k] ?? ''));
      if (changed.length) {
        tx.update('Students', (r) => r.student_id === studentId, next);
        for (const k of changed) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Students', record_id: cur.admission_no, field: k, old_value: String(cur[k] ?? ''), new_value: String(next[k] ?? '') }]);
      }
      return { ...publicStudent({ ...cur, ...next }), changed: changed.length > 0 };
    });
  }

  // Students who left the school (from the left-students file): kept as removed records with the date, the academic year and the reason, so they are in no list or count
  // any more but the detailed student report still shows them (and what they paid). list: [{ admission_no, left_date, reason }]
  async function markStudentsLeft(list = []) {
    if (!Array.isArray(list) || !list.length) throw new UserError('There are no students to mark as left.');
    const now = localNow();
    return storage.transact((tx) => {
      const by = new Map(liveStudents(tx.read('Students')).map((s) => [String(s.admission_no).trim().toLowerCase(), s]));
      let marked = 0;
      const skipped = [];
      for (const it of list) {
        const k = String(it.admission_no ?? '').trim().toLowerCase();
        const s = by.get(k);
        if (!s) { skipped.push(String(it.admission_no ?? '')); continue; }
        const date = isDate(String(it.left_date ?? '')) && it.left_date <= today() ? it.left_date : today();
        tx.update('Students', (r) => r.student_id === s.student_id, { record_status: 'Removed', left_date: date, left_year: academicYearOf(date), left_reason: text(it.reason, 120) });
        tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Students', record_id: s.admission_no, field: 'left', old_value: `${s.name}${s.bus_no ? `, Bus ${s.bus_no}` : ''}`, new_value: `Left on ${date}${it.reason ? `: ${text(it.reason, 120)}` : ''}` }]);
        by.delete(k);
        marked++;
      }
      return { marked, skipped };
    });
  }

  async function getLeftStudents() {
    const rows = (await storage.read('Students')).filter((r) => r.student_id && r.record_status === 'Removed' && r.left_date);
    return rows.map((r) => ({ student_id: r.student_id, name: r.name, admission_no: r.admission_no, class_sec: r.class_sec || '', village: titleCase(r.village || ''), bus_no: r.bus_no || '', left_date: String(r.left_date).slice(0, 10), left_year: r.left_year || '', reason: r.left_reason || '' }))
      .sort((a, b) => b.left_date.localeCompare(a.left_date) || a.name.localeCompare(b.name));
  }

  async function removeStudent(studentId) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveStudents(tx.read('Students')).find((s) => s.student_id === studentId);
      if (!cur) throw new UserError('That student was not found.', 404);
      tx.update('Students', (r) => r.student_id === studentId, { record_status: 'Removed' });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Students', record_id: cur.admission_no, field: '', old_value: `${cur.name}${cur.bus_no ? `, Bus ${cur.bus_no}` : ''}`, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // ---------- Settings (management): the few numbers and choices that are the school's own
  const CLASS_ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  async function getSettings() {
    const [settingRows, studentRows] = await (storage.readMany ? storage.readMany(['Settings', 'Students']) : Promise.all([storage.read('Settings'), storage.read('Students')]));
    const set = settingsOf(settingRows);
    const students = liveStudents(studentRows);
    const classes = lateClassesOf(set);
    return {
      late_evening_classes: classes,
      bus_change_days: Number(set.bus_change_days) || 15,
      repeat_window_days: Number(set.repeat_window_days) || 180,
      ai_enabled: String(set.ai_enabled).toUpperCase() !== 'FALSE',
      academic_year: String(set.academic_year || ''),
      current_academic_year: academicYearOf(today()),
      fee_terms_due: Math.min(3, Math.max(1, Number(set.fee_terms_due) || 1)),
      reminders: reminderConfig(settingRows),
      kg_fee_years: [academicYearOf(today()), nextYearOf(academicYearOf(today()))].map((y) => ({ year: y, percent: kgPercentOf(set, y) })),
      all_classes: CLASS_ORDER.map((c) => ({ class: c, students: students.filter((x) => classOf(x.class_sec) === c).length, with_evening_bus: students.filter((x) => classOf(x.class_sec) === c && x.evening_bus_no).length })),
    };
  }

  async function saveSettings(input = {}) {
    const next = {};
    if ('late_evening_classes' in input) {
      const raw = Array.isArray(input.late_evening_classes) ? input.late_evening_classes.join(',') : String(input.late_evening_classes ?? '');
      const classes = parseClasses(raw);
      if (raw.trim() && !classes.length) throw new UserError('Choose classes from I to XII.');
      next.late_evening_classes = CLASS_ORDER.filter((c) => classes.includes(c)).join(',');
    }
    const whole = (v, label, lo, hi) => { const n = Number(String(v).trim()); if (!Number.isInteger(n) || n < lo || n > hi) throw new UserError(`${label} must be a whole number from ${lo} to ${hi}.`); return String(n); };
    if ('bus_change_days' in input) next.bus_change_days = whole(input.bus_change_days, 'Days before the bus change reminder', 1, 365);
    if ('repeat_window_days' in input) next.repeat_window_days = whole(input.repeat_window_days, 'The repeat repair window', 7, 1000);
    if ('fee_terms_due' in input) next.fee_terms_due = whole(input.fee_terms_due, 'Bus fee terms due', 1, 3);
    if ('kg_fee_percent' in input && input.kg_fee_percent && typeof input.kg_fee_percent === 'object') {
      const cur = academicYearOf(today());
      for (const [y, v] of Object.entries(input.kg_fee_percent)) {
        if (y !== cur && y !== nextYearOf(cur)) throw new UserError('The KG fee can be set for this academic year and the next one.');
        next[`kg_fee_percent_${y}`] = whole(v === '' ? 0 : v, 'The KG share of the bus fee', 0, 100);
      }
    }
    if (input.reminders && typeof input.reminders === 'object') {
      const r = input.reminders;
      const now0 = reminderConfig(await storage.read('Settings'));
      const before = whole(r.daily_before ?? now0.daily_before, 'Daily reminders from (days before)', 0, 90);
      if ('on' in r) next.reminders_on = r.on === false || String(r.on).toUpperCase() === 'FALSE' ? 'FALSE' : 'TRUE';
      if ('first_days' in r) { next.reminder_first_days = whole(r.first_days, 'The first reminder (days before)', 1, 365); if (Number(next.reminder_first_days) < Number(before)) throw new UserError('The first reminder must come at least as many days before as the daily reminders start.'); }
      if ('daily_before' in r) next.reminder_daily_before = before;
      if ('daily_after' in r) next.reminder_daily_after = whole(r.daily_after, 'Daily reminders until (days after)', 0, 90);
      if ('service_first_days' in r || 'service_second_days' in r || 'service_daily_before' in r) {
        const first = whole(r.service_first_days ?? now0.service_first_days, 'The first service reminder (days before)', 1, 365);
        const second = whole(r.service_second_days ?? now0.service_second_days, 'The second service reminder (days before)', 0, 365);
        const daily = whole(r.service_daily_before ?? now0.service_daily_before, 'Daily service reminders from (days before)', 0, 90);
        if (!(Number(first) >= Number(second) && Number(second) >= Number(daily))) throw new UserError('For the service reminders: the first must come earliest, then the second, then the daily ones.');
        next.service_first_days = first; next.service_second_days = second; next.service_daily_before = daily;
      }
      if ('weekly' in r) next.reminder_weekly = r.weekly === false || String(r.weekly).toUpperCase() === 'FALSE' ? 'FALSE' : 'TRUE';
    }
    if ('ai_enabled' in input) next.ai_enabled = input.ai_enabled === false || String(input.ai_enabled).toUpperCase() === 'FALSE' ? 'FALSE' : 'TRUE';
    const now = localNow();
    await storage.transact((tx) => {
      const cur = settingsOf(tx.read('Settings'));
      const has = new Set(tx.read('Settings').map((r) => r.key));
      for (const [key, value] of Object.entries(next)) {
        if (String(cur[key] ?? '') === value) continue;
        if (has.has(key)) tx.update('Settings', (r) => r.key === key, { value }); else tx.append('Settings', [{ key, value }]);
        tx.append('Change log', [{ timestamp: now, user, action: 'Changed', tab: 'Settings', record_id: key, field: key, old_value: String(cur[key] ?? ''), new_value: value }]);
      }
    });
    return getSettings();
  }

  // ---------- The Admission report: students of each class in each village, for an academic year, compared with another year.
  // "now" is today's students; a year like 2026-27 is a saved snapshot (taken by hand, and automatically when the next academic year is started).
  const villageKey = (v) => text(v, 60).toLowerCase().replace(/[^a-z0-9]/g, '');
  const strengthOf = (students) => {
    const m = new Map(); // key|class -> { village, class, students }
    for (const s of students) {
      const cls = rungOf(s.class_sec) || 'Other';
      const k = `${villageKey(s.village)}|${cls}`;
      const e = m.get(k) || { village: titleCase(text(s.village, 60)), key: villageKey(s.village), class: cls, students: 0 };
      e.students++;
      m.set(k, e);
    }
    return [...m.values()];
  };
  const YEAR = /^(\d{4})-(\d{2})$/;
  const checkYear = (year) => { const m = String(year || '').match(YEAR); if (!m || (Number(m[1]) + 1) % 100 !== Number(m[2])) throw new UserError('Write the academic year like 2026-27.'); return String(year); };
  // the academic year runs from April to March: today's date says which one it is (April 2026 to March 2027 is 2026-27)
  const academicYearOf = (date) => { const [y, m] = String(date).split('-').map(Number); const start = m >= 4 ? y : y - 1; return `${start}-${String(start + 1).slice(2)}`; };
  const previousYear = (year) => { const y = Number(year.slice(0, 4)) - 1; return `${y}-${String(y + 1).slice(2)}`; };
  const saveStrengthRows = (tx, year, students, now) => {
    tx.update('Student strength', (r) => r.academic_year === year && r.record_status !== 'Removed', { record_status: 'Removed' }); // a year saved again replaces the earlier figures
    const rows = strengthOf(students).map((e) => ({ academic_year: year, village: e.village, village_key: e.key, class: e.class, students: e.students, record_status: 'Active', saved_by: user, saved_at: now }));
    if (rows.length) tx.append('Student strength', rows);
    tx.update('Student roll', (r) => r.academic_year === year && r.record_status !== 'Removed', { record_status: 'Removed' });
    const roll = students.map((s) => ({ academic_year: year, admission_no: s.admission_no, name: s.name, class_sec: s.class_sec || '', class: rungOf(s.class_sec) || 'Other', village: titleCase(text(s.village, 60)), village_key: villageKey(s.village), bus_no: s.bus_no || '', record_status: 'Active', saved_by: user, saved_at: now }));
    if (roll.length) tx.append('Student roll', roll);
    tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Student strength', record_id: year, field: '', old_value: '', new_value: `${students.length} students saved for ${year}` }]);
    return rows.length;
  };
  async function saveStrength(input = {}) {
    const year = checkYear(input.year);
    const now = localNow();
    return storage.transact((tx) => ({ year, students: liveStudents(tx.read('Students')).length, rows: saveStrengthRows(tx, year, liveStudents(tx.read('Students')), now) }));
  }
  async function getAdmissionReport(input = {}) {
    const [studentRows, strengthRows, settingRows] = await (storage.readMany ? storage.readMany(['Students', 'Student strength', 'Settings']) : Promise.all([storage.read('Students'), storage.read('Student strength'), storage.read('Settings')]));
    const saved = strengthRows.filter((r) => r.record_status !== 'Removed');
    const years = [...new Set(saved.map((r) => r.academic_year))].sort().reverse();
    const current = academicYearOf(today());
    const earlier = years.filter((y) => y < current); // saved years before this one
    const defaultCompare = earlier.includes(previousYear(current)) ? previousYear(current) : '';
    const load = (which) => {
      if (!which) return null;
      if (which === 'now') return strengthOf(liveStudents(studentRows));
      if (!years.includes(which)) throw new UserError(`There are no saved numbers for ${which}.`, 404);
      return saved.filter((r) => r.academic_year === which).map((r) => ({ village: titleCase(r.village || ''), key: r.village_key, class: r.class, students: Number(r.students) || 0 }));
    };
    const a = input.year && String(input.year) !== current ? String(input.year) : 'now'; // this year's own numbers are "now"
    const asked = input.compare && String(input.compare) !== current && String(input.compare) !== a ? String(input.compare) : ''; // a year cannot be compared with itself (an old link may say so)
    const b = input.compare === 'none' ? '' : asked || (defaultCompare && defaultCompare !== a ? defaultCompare : ''); // blank = the year before this one, when saved; 'none' = no comparison
    const A = load(a);
    const B = load(b);
    const names = new Map();
    const cells = new Map(); // key -> class -> { a, b }
    const put = (list, side) => { for (const e of list || []) { if (e.village) names.set(e.key, names.get(e.key) || e.village); const row = cells.get(e.key) || cells.set(e.key, {}).get(e.key); (row[e.class] || (row[e.class] = { a: 0, b: 0 }))[side] += e.students; } };
    put(A, 'a');
    put(B, 'b');
    const used = new Set();
    for (const row of cells.values()) for (const [c, v] of Object.entries(row)) if (v.a || v.b) used.add(c);
    const classes = [...LADDER, 'Other'].filter((c) => used.has(c));
    const villages = [...cells].map(([key, row]) => {
      const total = { a: 0, b: 0 };
      for (const v of Object.values(row)) { total.a += v.a; total.b += v.b; }
      return { key, village: names.get(key) || '', classes: row, total };
    }).sort((x, z) => (x.village === '') - (z.village === '') || z.total.a - x.total.a || x.village.localeCompare(z.village));
    const totals = { classes: {}, total: { a: 0, b: 0 } };
    for (const v of villages) {
      for (const [c, x] of Object.entries(v.classes)) { const t = totals.classes[c] || (totals.classes[c] = { a: 0, b: 0 }); t.a += x.a; t.b += x.b; }
      totals.total.a += v.total.a; totals.total.b += v.total.b;
    }
    return { years: ['now', ...years.filter((y) => y !== current)], saved_years: years, current_year: current, previous_year: previousYear(current), default_compare: defaultCompare, year: a, compare: b, classes, villages, totals };
  }

  // The Movement report: who was newly enrolled, who left and who continued between two years, for each village and class (see movement.js).
  async function getMovementReport(input = {}) {
    const [studentRows, rollRows, settingRows] = await (storage.readMany ? storage.readMany(['Students', 'Student roll', 'Settings']) : Promise.all([storage.read('Students'), storage.read('Student roll'), storage.read('Settings')]));
    const roll = rollRows.filter((r) => r.record_status !== 'Removed');
    const years = [...new Set(roll.map((r) => r.academic_year))].sort().reverse();
    const group = ['village', 'class'].includes(input.group) ? input.group : 'village-class';
    const liveList = () => liveStudents(studentRows).map((s) => ({ admission_no: s.admission_no, name: s.name, class: rungOf(s.class_sec) || 'Other', village: titleCase(text(s.village, 60)), key: villageKey(s.village), bus_no: s.bus_no || '' }));
    const load = (which) => {
      if (which === 'now') return liveList();
      if (!years.includes(which)) throw new UserError(`There is no student list saved for ${which}.`, 404);
      return roll.filter((r) => r.academic_year === which).map((r) => ({ admission_no: r.admission_no, name: r.name, class: r.class || 'Other', village: titleCase(r.village || ''), key: r.village_key || villageKey(r.village), bus_no: r.bus_no || '' }));
    };
    const year = input.year && String(input.year) !== academicYearOf(today()) ? String(input.year) : 'now'; // this year's own list is "now"
    const currentYear = academicYearOf(today());
    const defaultCompare = years.includes(previousYear(currentYear)) ? previousYear(currentYear) : ''; // the year before this one, when its student list is saved
    const asked = input.compare && String(input.compare) !== currentYear && String(input.compare) !== year ? String(input.compare) : ''; // never the year itself
    const compare = asked || (defaultCompare && defaultCompare !== year ? defaultCompare : '');
    const village = String(input.village || '');
    const cls = String(input.class || '');
    const out = { years: ['now', ...years.filter((y) => y !== currentYear)], saved_years: years, current_year: currentYear, previous_year: previousYear(currentYear), default_compare: defaultCompare, year, compare, group, village, class: cls, village_options: [], class_options: [] };
    const now = load(year);
    const before = compare ? load(compare) : []; // no earlier list: the figures of the earlier year are shown as dashes
    out.no_compare = !compare;
    const names = new Map();
    for (const s of [...now, ...before]) if (s.key && s.village) names.set(s.key, names.get(s.key) || s.village);
    out.village_options = [...names].map(([key, name]) => ({ key, village: name })).sort((a, z) => a.village.localeCompare(z.village));
    out.class_options = [...LADDER, 'Other'].filter((c) => [...now, ...before].some((s) => s.class === c));
    return { ...out, ...computeMovement(now, before, group, { village, class: cls }) };
  }

  // ---------- The new academic year: every student moves up a class (LKG > UKG > I ... XII), and class XII leaves.
  // Without commit it only shows the plan. The year (like 2027-28) is kept in Settings, so the same year cannot be started twice.
  async function startAcademicYear(input = {}) {
    const year = String(input.year ?? '').trim();
    if (year) {
      const m = year.match(/^(\d{4})-(\d{2})$/);
      if (!m || (Number(m[1]) + 1) % 100 !== Number(m[2])) throw new UserError('Write the academic year like 2027-28.');
    }
    const commit = input.commit === true || input.commit === '1' || input.commit === 'true';
    if (commit && !year) throw new UserError('Write the new academic year, like 2027-28.');
    const describe = (settingRows, studentRows) => {
      const set = settingsOf(settingRows);
      const plan = planPromotion(liveStudents(studentRows), lateClassesOf(set));
      if (year && String(set.academic_year || '') === year) throw new UserError(`The academic year ${year} has already been started. Students move up only once an academic year.`);
      return { plan, current_year: String(set.academic_year || ''), late_classes: lateClassesOf(set) };
    };
    const brief = (s) => ({ student_id: s.student_id, name: s.name, admission_no: s.admission_no, class_sec: s.class_sec, bus_no: s.bus_no || '' });
    const shape = (d, extra = {}) => ({
      current_year: d.current_year, year, students: d.plan.items.length + d.plan.unreadable.length,
      steps: d.plan.steps, leaving: d.plan.leaving,
      unreadable: d.plan.unreadable.map(brief),
      entering_late: d.plan.entering_late.map((i) => ({ ...brief(i.student), to: i.to })),
      losing_late: d.plan.losing_late.map((i) => ({ ...brief(i.student), to: i.to })),
      ...extra,
    });
    if (!commit) {
      const [settingRows, studentRows] = await (storage.readMany ? storage.readMany(['Settings', 'Students']) : Promise.all([storage.read('Settings'), storage.read('Students')]));
      return shape(describe(settingRows, studentRows), { done: false });
    }
    const now = localNow();
    return storage.transact((tx) => {
      const d = describe(tx.read('Settings'), tx.read('Students'));
      const late = d.late_classes;
      saveStrengthRows(tx, previousYear(year), liveStudents(tx.read('Students')), now); // the year that ends: its numbers are kept for the Admission report
      let moved = 0;
      for (const i of d.plan.items) {
        const s = i.student;
        if (!i.to) {
          tx.update('Students', (r) => r.student_id === s.student_id, { record_status: 'Removed' });
          tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Students', record_id: s.admission_no, field: '', old_value: `${s.name}, ${s.class_sec}`, new_value: `Left the school after class XII (academic year ${year})` }]);
          continue;
        }
        const patch = { class_sec: i.class_sec };
        if (s.evening_bus_no && !late.includes(i.to)) { patch.evening_bus_no = ''; patch.evening_stop = ''; } // no longer a late evening class
        tx.update('Students', (r) => r.student_id === s.student_id, patch);
        tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Students', record_id: s.admission_no, field: 'class_sec', old_value: s.class_sec, new_value: i.class_sec }]);
        moved++;
      }
      if (tx.read('Settings').some((r) => r.key === 'academic_year')) tx.update('Settings', (r) => r.key === 'academic_year', { value: year }); else tx.append('Settings', [{ key: 'academic_year', value: year }]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Changed', tab: 'Settings', record_id: 'academic_year', field: 'academic_year', old_value: d.current_year, new_value: `${year}: ${moved} students moved up a class, ${d.plan.leaving} left after class XII, ${d.plan.unreadable.length} not changed` }]);
      return shape(d, { done: true, moved });
    });
  }

  // ---------- Bus changes: a student rides another bus for some days (both morning and evening). From the change's first day to its last day,
  // both counted; one that lasts the number of days in Settings (15) or more reminds the office to collect the extra bus fee.
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00`));
  const liveChanges = (rows) => rows.filter((c) => c.change_id && c.record_status !== 'Removed');
  const liveMoves = (rows) => rows.filter((m) => m.move_id && m.record_status !== 'Removed');
  const publicMove = (m, student) => ({
    move_id: m.move_id, permanent: true, student_id: m.student_id, name: student?.name || '(student removed)', admission_no: student?.admission_no || '', class_sec: student?.class_sec || '',
    move_date: m.move_date, from_bus_no: m.from_bus_no || '', from_stop: m.from_stop || '', from_village: titleCase(m.from_village || ''), to_bus_no: m.to_bus_no || '', to_stop: m.to_stop || '', to_village: titleCase(m.to_village || ''),
    state: isPending(m) ? 'Scheduled' : 'Done', applied_on: m.applied_on || '', fee_term: Number(m.fee_term) || 1, term_fee_amount: m.term_fee_amount === '' || m.term_fee_amount == null ? '' : Number(m.term_fee_amount), reason: m.reason || '', informed_by: m.informed_by || '', entered_by: m.entered_by || '',
  });
  const publicChange = (c, student, t, limit) => ({
    change_id: c.change_id, student_id: c.student_id, name: student?.name || '(student removed)', admission_no: student?.admission_no || '', class_sec: student?.class_sec || '',
    usual_bus_no: student?.bus_no || '', to_bus_no: c.to_bus_no, to_stop: c.to_stop || '', from_date: c.from_date, to_date: c.to_date || '', reason: c.reason || '', informed_by: c.informed_by || '',
    days: changeDays(c, t), fee_due: feeDue(c, t, limit), fee_noted_at: c.fee_noted_at || '', fee_noted_by: c.fee_noted_by || '',
    state: c.to_date && c.to_date < t ? 'Ended' : c.from_date > t ? 'Coming' : 'Now',
  });
  async function listBusChanges() {
    const [changeRows, studentRows, settingRows, moveRows] = await (storage.readMany ? storage.readMany(['Bus changes', 'Students', 'Settings', 'Bus moves']) : Promise.all(['Bus changes', 'Students', 'Settings', 'Bus moves'].map((x) => storage.read(x))));
    const t = today();
    const limit = Number(settingsOf(settingRows).bus_change_days) || 15;
    const byId = new Map(liveStudents(studentRows).map((x) => [x.student_id, x]));
    const start = yearStartOf(t);
    const historyOf = (studentId) => { const s = byId.get(studentId); return s ? historyText(busPeriods(s, movesInYear(moveRows, studentId, start), changeRows, start, t)) : ''; };
    const rows = liveChanges(changeRows).map((c) => ({ ...publicChange(c, byId.get(c.student_id), t, limit), history: historyOf(c.student_id) }))
      .sort((a, b) => (b.fee_due - a.fee_due) || b.from_date.localeCompare(a.from_date));
    const moves = liveMoves(moveRows).map((m) => ({ ...publicMove(m, byId.get(m.student_id)), history: historyOf(m.student_id) }))
      .sort((a, b) => b.move_date.localeCompare(a.move_date));
    return { changes: rows, moves, limit, due: rows.filter((x) => x.fee_due).length, fee_terms_due: Math.min(3, Math.max(1, Number(settingsOf(settingRows).fee_terms_due) || 1)) };
  }
  function changeFields(tx, input, cur = null) {
    const get = (k) => (k in input ? input[k] : cur?.[k]);
    const student_id = String(cur ? cur.student_id : input.student_id || '').trim();
    const student = liveStudents(tx.read('Students')).find((x) => x.student_id === student_id);
    if (!student) throw new UserError('Choose a student.');
    if (!student.bus_no || noBus(student.bus_no)) throw new UserError(`${student.name} is not on a school bus, so there is no bus to change.`);
    const place = placement(tx, get('to_bus_no'), get('to_stop'));
    if (!place.bus_no || noBus(place.bus_no)) throw new UserError('Choose the bus the student will come by.');
    if (place.bus_no === student.bus_no) throw new UserError(`${student.name} is already on Bus ${place.bus_no}. Choose a different bus.`);
    const from_date = String(get('from_date') ?? '').trim();
    const to_date = String(get('to_date') ?? '').trim();
    if (!isDay(from_date)) throw new UserError('Enter the first day of the change.');
    if (to_date && !isDay(to_date)) throw new UserError('Enter the last day as a date, or leave it blank while it is not known.');
    if (to_date && to_date < from_date) throw new UserError('The last day cannot be before the first day.');
    const clash = liveChanges(tx.read('Bus changes')).find((c) => c.student_id === student_id && (!cur || c.change_id !== cur.change_id) && c.from_date <= (to_date || '9999-12-31') && (!c.to_date || c.to_date >= from_date));
    if (clash) throw new UserError(`${student.name} already has a bus change from ${clash.from_date}${clash.to_date ? ` to ${clash.to_date}` : ' with no last day'}. Change that one instead.`);
    return { student, fields: { student_id, to_bus_no: place.bus_no, to_stop: place.stop, from_date, to_date, reason: text(get('reason'), 200), informed_by: text(get('informed_by'), 80) } };
  }
  // A permanent move: the student's usual bus, stop and village change from the move date; the old place stays in the history.
  const currentTerm = (settingRows) => Math.min(3, Math.max(1, Number(settingsOf(settingRows).fee_terms_due) || 1));
  const termAmount = (v) => { const raw = String(v ?? '').trim(); if (raw === '') return ''; const n = Number(raw); if (!Number.isFinite(n) || n <= 0 || n > 1000000) throw new UserError('The fee for that term must be an amount in rupees, or blank.'); return Math.round(n * 100) / 100; };
  const feeTermOf = (v, fallback) => { if (v === undefined || v === null || v === '') return fallback; const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 3) throw new UserError('Choose Term 1, 2 or 3 for the move.'); return n; };
  // Puts a move into force: the student's usual bus, stop and village change, and the move keeps the place the student came from.
  function applyMoveTx(tx, row, now) {
    const student = liveStudents(tx.read('Students')).find((x) => x.student_id === row.student_id);
    if (!student) return false;
    const log = (field, oldValue, newValue) => tx.append('Change log', [{ timestamp: now, user, action: 'Changed', tab: 'Students', record_id: student.admission_no, field, old_value: oldValue, new_value: newValue }]);
    const from = { from_bus_no: student.bus_no || '', from_stop: student.stop || '', from_village: student.village || '' }; // where the student is on the day, which may differ from when the move was planned
    tx.update('Students', (r) => r.student_id === row.student_id, { bus_no: row.to_bus_no, stop: row.to_stop, village: row.to_village, evening_bus_no: '', evening_stop: '' });
    tx.update('Bus moves', (m) => m.move_id === row.move_id, { ...from, applied_on: today() });
    Object.assign(row, from, { applied_on: today() });
    if ((student.bus_no || '') !== row.to_bus_no) log('bus_no', student.bus_no || '', row.to_bus_no);
    if ((student.stop || '') !== row.to_stop) log('stop', student.stop || '', row.to_stop);
    if ((student.village || '') !== row.to_village) log('village', student.village || '', row.to_village);
    return true;
  }
  // Applies the moves whose day has come (the server calls this once a day for each school).
  async function applyDueBusMoves() {
    const now = localNow();
    return storage.transact((tx) => {
      const due = liveMoves(tx.read('Bus moves')).filter((m) => isPending(m) && m.move_date <= today()).sort((a, b) => a.move_date.localeCompare(b.move_date));
      let applied = 0;
      for (const m of due) if (applyMoveTx(tx, { ...m }, now)) applied++;
      return { applied };
    });
  }
  async function addBusMove(input = {}) {
    const now = localNow();
    return storage.transact((tx) => {
      const student_id = String(input.student_id || '').trim();
      const student = liveStudents(tx.read('Students')).find((x) => x.student_id === student_id);
      if (!student) throw new UserError('Choose a student.');
      if (!student.bus_no || noBus(student.bus_no)) throw new UserError(`${student.name} is not on a school bus, so there is no bus to move from.`);
      if (liveMoves(tx.read('Bus moves')).some((m) => m.student_id === student_id && isPending(m))) throw new UserError(`${student.name} already has a move waiting for its day. Cancel that one first.`);
      const place = placement(tx, input.to_bus_no, input.to_stop);
      if (!place.bus_no || noBus(place.bus_no)) throw new UserError('Choose the bus the student moves to.');
      if (place.bus_no === student.bus_no) throw new UserError(`${student.name} is already on Bus ${place.bus_no}. Choose a different bus.`);
      const village = titleCase(text(input.village, 60));
      if (!village) throw new UserError('Enter the village the student moves to: the bus fee follows the village.');
      const move_date = String(input.move_date ?? input.from_date ?? '').trim();
      if (!isDay(move_date)) throw new UserError('Enter the day the student moves.');
      const fee_term = feeTermOf(input.fee_term, currentTerm(tx.read('Settings')));
      const term_fee_amount = termAmount(input.term_fee_amount);
      const row = {
        move_id: `BM-${randomUUID().slice(0, 8)}`, student_id, move_date, from_bus_no: student.bus_no, from_stop: student.stop || '', from_village: student.village || '', to_bus_no: place.bus_no, to_stop: place.stop, to_village: village,
        fee_term, term_fee_amount, reason: text(input.reason, 200), informed_by: text(input.informed_by, 80), record_status: 'Active', entered_by: user, entered_at: now,
      };
      row.applied_on = '';
      // turning an existing temporary change into a permanent move: the temporary change is replaced by the move
      const convert = String(input.convert_change_id || '').trim();
      if (convert) {
        const old = liveChanges(tx.read('Bus changes')).find((c) => c.change_id === convert && c.student_id === student_id);
        if (!old) throw new UserError('That bus change was not found.', 404);
        tx.update('Bus changes', (c) => c.change_id === convert, { record_status: 'Removed' });
        tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Bus changes', record_id: student.admission_no, field: 'bus change', old_value: `Bus ${old.to_bus_no} from ${old.from_date}${old.to_date ? ` to ${old.to_date}` : ''}`, new_value: 'made a permanent move' }]);
      }
      tx.append('Bus moves', [row]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus moves', record_id: student.admission_no, field: move_date > today() ? 'permanent move (scheduled)' : 'permanent move', old_value: `Bus ${student.bus_no}${student.village ? `, ${titleCase(student.village)}` : ''}`, new_value: `Bus ${place.bus_no}, ${village} from ${move_date}` }]);
      if (move_date <= today()) applyMoveTx(tx, row, now); // a move for today or an earlier day is applied at once; one for a later day waits for its day
      return publicMove(row, { ...student, bus_no: move_date <= today() ? place.bus_no : student.bus_no });
    });
  }
  async function updateBusMove(moveId, input = {}) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveMoves(tx.read('Bus moves')).find((m) => m.move_id === moveId);
      if (!cur) throw new UserError('That move was not found.', 404);
      const student = liveStudents(tx.read('Students')).find((x) => x.student_id === cur.student_id);
      const fields = {
        fee_term: 'fee_term' in input ? feeTermOf(input.fee_term, Number(cur.fee_term) || 1) : Number(cur.fee_term) || 1,
        term_fee_amount: 'term_fee_amount' in input ? termAmount(input.term_fee_amount) : (cur.term_fee_amount ?? ''),
        reason: 'reason' in input ? text(input.reason, 200) : cur.reason || '',
        informed_by: 'informed_by' in input ? text(input.informed_by, 80) : cur.informed_by || '',
      };
      const changed = Object.keys(fields).filter((k) => String(cur[k] ?? '') !== String(fields[k] ?? ''));
      if (changed.length) tx.update('Bus moves', (m) => m.move_id === moveId, fields);
      for (const k of changed) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Bus moves', record_id: student?.admission_no || cur.student_id, field: k, old_value: String(cur[k] ?? ''), new_value: String(fields[k] ?? '') }]);
      return { ...publicMove({ ...cur, ...fields }, student), changed: changed.length > 0 };
    });
  }
  async function addBusChange(input = {}) {
    if (input.permanent === true || String(input.permanent).toLowerCase() === 'true') return addBusMove(input);
    const now = localNow();
    return storage.transact((tx) => {
      const { student, fields } = changeFields(tx, input);
      const row = { change_id: `BC-${randomUUID().slice(0, 8)}`, ...fields, fee_noted_at: '', fee_noted_by: '', record_status: 'Active', entered_by: user, entered_at: now };
      tx.append('Bus changes', [row]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus changes', record_id: student.admission_no, field: 'bus change', old_value: `Bus ${student.bus_no}`, new_value: `Bus ${row.to_bus_no} from ${row.from_date}${row.to_date ? ` to ${row.to_date}` : ''}` }]);
      const limit = Number(settingsOf(tx.read('Settings')).bus_change_days) || 15;
      return publicChange(row, student, today(), limit);
    });
  }
  // change the bus, the dates (extending the last day works out the days again) or the notes
  async function updateBusChange(changeId, input = {}) {
    if (String(changeId).startsWith('BM-')) return updateBusMove(changeId, input);
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveChanges(tx.read('Bus changes')).find((c) => c.change_id === changeId);
      if (!cur) throw new UserError('That bus change was not found.', 404);
      const { student, fields } = changeFields(tx, input, cur);
      const changed = Object.keys(fields).filter((k) => String(cur[k] ?? '') !== String(fields[k] ?? ''));
      if (changed.length) tx.update('Bus changes', (c) => c.change_id === changeId, fields);
      for (const k of changed) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Bus changes', record_id: student.admission_no, field: k, old_value: String(cur[k] ?? ''), new_value: String(fields[k] ?? '') }]);
      const limit = Number(settingsOf(tx.read('Settings')).bus_change_days) || 15;
      return { ...publicChange({ ...cur, ...fields }, student, today(), limit), changed: changed.length > 0 };
    });
  }
  // the office has seen the extra-fee reminder (the fee itself is collected under Fees collected and shows in the income report)
  async function noteBusChangeFee(changeId) {
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveChanges(tx.read('Bus changes')).find((c) => c.change_id === changeId);
      if (!cur) throw new UserError('That bus change was not found.', 404);
      tx.update('Bus changes', (c) => c.change_id === changeId, { fee_noted_at: now, fee_noted_by: user });
      const student = liveStudents(tx.read('Students')).find((x) => x.student_id === cur.student_id);
      tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Bus changes', record_id: student?.admission_no || cur.student_id, field: 'extra bus fee', old_value: 'reminder', new_value: 'seen' }]);
      return { change_id: changeId, fee_noted_at: now, fee_noted_by: user };
    });
  }
  async function removeBusChange(changeId) {
    if (String(changeId).startsWith('BM-')) { // a move that has not happened yet can be cancelled; one that has is part of the student's history
      const nowM = localNow();
      return storage.transact((tx) => {
        const m = liveMoves(tx.read('Bus moves')).find((x) => x.move_id === changeId);
        if (!m) throw new UserError('That move was not found.', 404);
        if (!isPending(m)) throw new UserError('A permanent move that has happened is part of the student\'s history and cannot be removed. If it was a mistake, move the student back.');
        tx.update('Bus moves', (x) => x.move_id === changeId, { record_status: 'Removed' });
        const st = liveStudents(tx.read('Students')).find((x) => x.student_id === m.student_id);
        tx.append('Change log', [{ timestamp: nowM, user, action: 'Removed', tab: 'Bus moves', record_id: st?.admission_no || m.student_id, field: 'permanent move (scheduled)', old_value: `Bus ${m.to_bus_no} from ${m.move_date}`, new_value: '' }]);
        return { removed: 1 };
      });
    }
    const now = localNow();
    return storage.transact((tx) => {
      const cur = liveChanges(tx.read('Bus changes')).find((c) => c.change_id === changeId);
      if (!cur) throw new UserError('That bus change was not found.', 404);
      tx.update('Bus changes', (c) => c.change_id === changeId, { record_status: 'Removed' });
      const student = liveStudents(tx.read('Students')).find((x) => x.student_id === cur.student_id);
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Bus changes', record_id: student?.admission_no || cur.student_id, field: '', old_value: `Bus ${cur.to_bus_no} from ${cur.from_date}`, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // ---------- Late evening trip: an extra evening-only trip of a bus for the students of some classes. It is a trip of the timetable
  // (with its own stops, in the order the bus visits them) marked trip_kind "Late evening"; late_time is when it leaves school.
  async function addLateTrip(busNo, input = {}) {
    const late_time = String(input.late_time ?? '').trim();
    if (late_time && !TIME_OF_DAY.test(late_time)) throw new UserError('The time must be like 18:30.');
    const evening = tripKm(input.evening_km, 'Evening km');
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      if (liveTrips(tx.read('Bus trips'), bus.bus_no).some((r) => r.trip_kind === LATE)) throw new UserError(`Bus ${bus.bus_no} already has a late evening trip.`);
      const trip = (tripNumbers(tx.read('Bus stops'), tx.read('Bus trips'), bus.bus_no).at(-1) || 0) + 1;
      tx.append('Bus trips', [{ bus_no: bus.bus_no, trip_number: trip, morning_km: '', evening_km: evening, trip_kind: LATE, late_time, record_status: '', entered_by: user, entered_at: now }]);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus trips', record_id: bus.bus_no, field: 'late evening trip', old_value: '', new_value: `Trip ${trip}${late_time ? ` at ${late_time}` : ''}` }]);
      return { trip_number: trip, trip_kind: LATE, late_time, evening_km: evening };
    });
  }

  // The bus fee of each village for one term (and the special fee of classes X and XII). A student is linked to it by their village.
  // the fee of each of the 3 terms (a village saved before the terms had their own fee has the same fee for all three)
  const rateTerms = (r) => [1, 2, 3].map((i) => Number(r[`term${i}_fee`]) || Number(r.term_fee) || 0);
  // Fees are kept for each academic year (April to March). What was saved before the years were kept belongs to the year the fees were first entered.
  const FIRST_FEE_YEAR = '2026-27';
  const yearOfRow = (r) => r.academic_year || FIRST_FEE_YEAR;
  // the special fee of classes X and XII for each term (a village saved with one special fee has it for all three terms)
  const specialTerms = (r) => [1, 2, 3].map((i) => Number(r[`special${i}_fee`]) || Number(r.special_fee) || 0);
  const villageRates = (rows, year) => new Map(rows.filter((r) => r.record_status !== 'Removed' && r.village_key && yearOfRow(r) === year).map((r) => [r.village_key, { terms: rateTerms(r), special: specialTerms(r) }]));
  // KG students pay no bus fee unless the school sets a share for an academic year (Settings: 0 = no fee, 50 = half the village fee, 100 = the full fee)
  const kgPercentOf = (set, year) => Math.min(100, Math.max(0, Number(set[`kg_fee_percent_${year}`]) || 0));
  const nextYearOf = (year) => { const a = Number(String(year).slice(0, 4)) + 1; return `${a}-${String(a + 1).slice(2)}`; };
  // the share of the fee a student pays in a year: 1 for every class but KG, the KG share (0 to 1) for KG
  const feeShareOf = (classSec, set, year) => (isKg(classSec) ? kgPercentOf(set, year) / 100 : 1);
  const termFeesOf = (rate, cls, share = 1) => {
    if (!rate || !rate.terms.some(Boolean)) return null;
    const r = (cls === 'X' || cls === 'XII') && rate.special.every((x) => x > 0) ? { terms: rate.special, source: 'Special fee' } : { terms: rate.terms, source: 'Village fee' };
    return share === 1 ? r : { terms: r.terms.map((t) => Math.round(t * share * 100) / 100), source: `${r.source}, KG ${Math.round(share * 100)}%` };
  };
  const termFeeFor = (s, rates, share = 1) => termFeesOf(rates.get(villageKey(s.village)), rungOf(s.class_sec), share);
  const feeYearOf = (input) => (input.fee_year ? checkYear(input.fee_year) : academicYearOf(today()));
  async function getVillageFees(opts = {}) {
    const [studentRows, rateRows, settingRows, rollRows] = await (storage.readMany ? storage.readMany(['Students', 'Village fees', 'Settings', 'Student roll']) : Promise.all([storage.read('Students'), storage.read('Village fees'), storage.read('Settings'), storage.read('Student roll')]));
    const current = academicYearOf(today());
    const live = rateRows.filter((r) => r.record_status !== 'Removed' && r.village_key);
    const rollYears = [...new Set(rollRows.filter((r) => r.record_status !== 'Removed').map((r) => r.academic_year))];
    const years = [...new Set([current, ...live.map(yearOfRow), ...rollYears])].sort().reverse();
    const year = opts.year && years.includes(String(opts.year)) ? String(opts.year) : current;
    const byKey = new Map(live.filter((r) => yearOfRow(r) === year).map((r) => [r.village_key, r]));
    // the students of the year: today's list for this year, the saved list of the year for an earlier one
    const people = year === current || !rollYears.includes(year) ? liveStudents(studentRows) : rollRows.filter((r) => r.record_status !== 'Removed' && r.academic_year === year);
    const setOf = settingsOf(settingRows);
    const groups = new Map();
    for (const s of people) {
      const k = villageKey(s.village);
      const g = groups.get(k) || { names: new Map(), students: 0, special: 0 };
      const name = titleCase(text(s.village, 60));
      if (name) g.names.set(name, (g.names.get(name) || 0) + 1);
      const payer = s.bus_no && s.bus_no !== OUTBUS && s.bus_no !== HOSTEL && feeShareOf(s.class_sec, setOf, year) > 0;
      if (payer) { g.students++; if (['X', 'XII'].includes(rungOf(s.class_sec))) g.special++; }
      groups.set(k, g);
    }
    for (const k of byKey.keys()) if (!groups.has(k)) groups.set(k, { names: new Map([[titleCase(text(byKey.get(k).village, 60)), 1]]), students: 0, special: 0 }); // a village with a fee but no student of the year
    const villages = [...groups].filter(([k]) => k).map(([k, g]) => {
      const r = byKey.get(k);
      return { key: k, village: [...g.names].sort((a, z) => z[1] - a[1] || a[0].localeCompare(z[0]))[0]?.[0] || '', students: g.students, special_students: g.special, term_fee: r && rateTerms(r)[0] ? rateTerms(r)[0] : '', term1_fee: r ? rateTerms(r)[0] || '' : '', term2_fee: r ? rateTerms(r)[1] || '' : '', term3_fee: r ? rateTerms(r)[2] || '' : '', special_fee: r && specialTerms(r)[0] ? specialTerms(r)[0] : '', special1_fee: r ? specialTerms(r)[0] || '' : '', special2_fee: r ? specialTerms(r)[1] || '' : '', special3_fee: r ? specialTerms(r)[2] || '' : '', entered_by: r?.entered_by || '', entered_at: r?.entered_at || '' };
    }).sort((a, z) => a.village.localeCompare(z.village));
    return { villages, year, years, current_year: current, fee_terms_due: Math.min(3, Math.max(1, Number(settingsOf(settingRows).fee_terms_due) || 1)) };
  }
  // Sets (or, with all the amounts blank, clears) the fee of one village for an academic year (this year when none is named).
  async function setVillageFee(input = {}) {
    const key = String(input.village_key || '').trim();
    const year = feeYearOf({ fee_year: input.year });
    const money = (v, label) => { const raw = String(v ?? '').trim(); if (raw === '') return ''; const n = Number(raw); if (!Number.isFinite(n) || n <= 0 || n > 1000000) throw new UserError(`${label} must be an amount in rupees.`); return Math.round(n * 100) / 100; };
    const terms = [1, 2, 3].map((i) => money(input[`term${i}_fee`] ?? input.term_fee, `The term ${i} fee`)); // term_fee alone: the same fee for every term
    const term = terms[0];
    if (terms.some((x) => x === '') && terms.some((x) => x !== '')) throw new UserError('Enter the fee of all three terms (or leave all three blank to clear the village).');
    const specials = [1, 2, 3].map((i) => money(input[`special${i}_fee`] ?? input.special_fee, `The special fee of term ${i}`)); // special_fee alone: the same for every term
    const special = specials[0];
    if (specials.some((x) => x === '') && specials.some((x) => x !== '')) throw new UserError('Enter the special fee of all three terms (or leave all three blank).');
    if (special !== '' && term === '') throw new UserError('Enter the term fee of the village too: the special fee is for classes X and XII only.');
    const now = localNow();
    return storage.transact((tx) => {
      const named = liveStudents(tx.read('Students')).filter((s) => villageKey(s.village) === key);
      const rolled = tx.read('Student roll').filter((r) => r.record_status !== 'Removed' && r.village_key === key);
      const cur = tx.read('Village fees').find((r) => r.village_key === key && r.record_status !== 'Removed' && yearOfRow(r) === year);
      if (!key || !(named.length || rolled.length || cur)) throw new UserError('That village was not found.', 404);
      const village = titleCase(text((named[0] || rolled[0] || cur).village, 60));
      const was = cur ? `${rateTerms(cur).join(' / ')}${specialTerms(cur).some(Boolean) ? `, special ₹${specialTerms(cur).join(' / ')}` : ''}` : '';
      const mine = (r) => r.village_key === key && r.record_status !== 'Removed' && yearOfRow(r) === year;
      if (term === '') {
        if (cur) { tx.update('Village fees', mine, { record_status: 'Removed' }); tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Village fees', record_id: village, field: `fee ${year}`, old_value: was, new_value: '' }]); }
        return { village, year, term_fee: '', term1_fee: '', term2_fee: '', term3_fee: '', special_fee: '', special1_fee: '', special2_fee: '', special3_fee: '' };
      }
      const next = { village, term_fee: term, term1_fee: terms[0], term2_fee: terms[1], term3_fee: terms[2], special_fee: special === '' ? '' : special, special1_fee: specials[0], special2_fee: specials[1], special3_fee: specials[2], academic_year: year, record_status: 'Active', entered_by: user, entered_at: now };
      if (cur) tx.update('Village fees', mine, next); else tx.append('Village fees', [{ village_key: key, ...next }]);
      const text2 = `${terms.join(' / ')}${special !== '' ? `, special ₹${specials.join(' / ')}` : ''}`;
      if (was !== text2) tx.append('Change log', [{ timestamp: now, user, action: cur ? 'Edited' : 'Added', tab: 'Village fees', record_id: village, field: `fee ${year}`, old_value: was, new_value: text2 }]);
      return { village, year, term_fee: term, term1_fee: terms[0], term2_fee: terms[1], term3_fee: terms[2], special_fee: special, special1_fee: specials[0], special2_fee: specials[1], special3_fee: specials[2] };
    });
  }
  // Copies the fees of one academic year to another for the villages that have no fee there yet (a new year usually starts with last year's fees).
  async function copyVillageFees(input = {}) {
    const from = checkYear(input.from);
    const to = checkYear(input.to);
    if (from === to) throw new UserError('Choose two different academic years.');
    const now = localNow();
    return storage.transact((tx) => {
      const rows = tx.read('Village fees').filter((r) => r.record_status !== 'Removed' && r.village_key);
      const have = new Set(rows.filter((r) => yearOfRow(r) === to).map((r) => r.village_key));
      const add = rows.filter((r) => yearOfRow(r) === from && !have.has(r.village_key)).map((r) => ({ village_key: r.village_key, village: r.village, term_fee: r.term_fee, term1_fee: rateTerms(r)[0], term2_fee: rateTerms(r)[1], term3_fee: rateTerms(r)[2], special_fee: r.special_fee, special1_fee: specialTerms(r)[0] || '', special2_fee: specialTerms(r)[1] || '', special3_fee: specialTerms(r)[2] || '', academic_year: to, record_status: 'Active', entered_by: user, entered_at: now }));
      if (add.length) {
        tx.append('Village fees', add);
        tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Village fees', record_id: to, field: 'fees copied', old_value: from, new_value: `${add.length} villages` }]);
      }
      return { copied: add.length, from, to };
    });
  }

  // Student-wise payments loaded from the school's fee files: [{ admission_no, term: 'Term 1', kind, amount, paid_date, receipt_no }].
  // They do not touch the income figures. A payment already there (same student, kind, term, amount and date) is skipped.
  async function loadStudentFees(list = [], source = 'fee file') {
    const now = localNow();
    return storage.transact((tx) => {
      const key = (p) => [String(p.admission_no).toLowerCase(), p.kind, p.term, Number(p.amount), p.paid_date].join('|');
      const have = new Set(tx.read('Student fees').filter((r) => r.record_status !== 'Removed').map(key));
      const add = [];
      let skipped = 0;
      for (const p of list) {
        if (!p.admission_no || !STUDENT_TERMS.includes(p.term) || !(Number(p.amount) > 0) || !isDate(p.paid_date)) { skipped++; continue; }
        const row = { payment_id: `SF-${randomUUID().slice(0, 8)}`, admission_no: String(p.admission_no).trim(), term: p.term, kind: p.kind || 'Bus fee', amount: Number(p.amount), paid_date: p.paid_date, receipt_no: p.receipt_no || '', fee_id: '', source, academic_year: p.academic_year ? checkYear(p.academic_year) : academicYearOf(today()), record_status: 'Active', entered_by: user, entered_at: now };
        if (have.has(key(row))) { skipped++; continue; }
        have.add(key(row));
        add.push(row);
      }
      if (add.length) {
        tx.append('Student fees', add);
        tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Student fees', record_id: source, field: '', old_value: '', new_value: `${add.length} student payments` }]);
      }
      return { added: add.length, skipped };
    });
  }

  // Moves the money of the special bus fee between buses (see special-fees.js): the plan says what comes off a bus's day of fee income and what is
  // added to another bus (as a fee entry). It is done once; the date is kept in Settings.
  async function applySpecialSplit(plan) {
    const now = localNow();
    return storage.transact((tx) => {
      if (tx.read('Settings').some((r) => r.key === 'special_fee_split' && r.value)) throw new UserError('The special bus fee has already been split between the morning and the evening bus.');
      for (const x of plan.reduce) {
        let left = x.amount;
        const rows = tx.read('Daily reports').filter((d) => d.bus_no === x.bus && String(d.report_date).slice(0, 10) === x.date && /^Bus fees:/i.test(d.notes || '') && Number(d.income_collected) > 0);
        for (const d of rows) {
          if (left <= 0.004) break;
          const take = Math.min(left, Number(d.income_collected));
          tx.update('Daily reports', (r) => r.report_id === d.report_id, { income_collected: Math.round((Number(d.income_collected) - take) * 100) / 100 });
          left = Math.round((left - take) * 100) / 100;
        }
        if (left > 0.004) throw new UserError(`Bus ${x.bus} has ₹${left} less fee income than expected on ${x.date}.`);
        tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Daily reports', record_id: x.bus, field: 'income_collected', old_value: '', new_value: `₹${x.amount} fee income moved off ${x.date} (special bus fee split)` }]);
      }
      for (const a of plan.add) {
        const row = { fee_id: `E-${a.date}-${a.bus}-${randomUUID().slice(0, 6)}`, bus_no: a.bus, collected_date: a.date, term: a.term, amount: a.amount, note: a.note.slice(0, 120), record_status: 'Active', entered_by: user, entered_at: now };
        tx.append('Fee collections', [row]);
        tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Fee collections', record_id: a.bus, field: a.term || 'fees', old_value: '', new_value: `₹${a.amount} collected on ${a.date} (special bus fee share)` }]);
      }
      tx.append('Settings', [{ key: 'special_fee_split', value: now.slice(0, 10) }]);
      return { reduced: plan.reduce.length, added: plan.add.length };
    });
  }

  // The students report: for each village, how many students there are, how many come by school bus, by outbus (their own transport),
  // and how many have not been placed yet. Villages are matched ignoring capitals, spaces and dots.
  // Fees: a student on a bus (not KG) is "paid" when every term due so far (a setting) has a bus fee payment, else "pending"; the list of students
  // carries who is pending which term.
  async function getStudentReport(opts = {}) {
    const [studentRows, settingRows, allFeeRows, allRateRows, stopRows, tripRows, rollRows, moveRows, changeRowsAll] = await (storage.readMany ? storage.readMany(['Students', 'Settings', 'Student fees', 'Village fees', 'Bus stops', 'Bus trips', 'Student roll', 'Bus moves', 'Bus changes']) : Promise.all([storage.read('Students'), storage.read('Settings'), storage.read('Student fees'), storage.read('Village fees'), storage.read('Bus stops'), storage.read('Bus trips'), storage.read('Student roll'), storage.read('Bus moves'), storage.read('Bus changes')]));
    const thisYear = academicYearOf(today());
    const startYear = Number(thisYear.slice(0, 4));
    const feeRows = allFeeRows.filter((f) => yearOfRow(f) === thisYear); // the payments of this academic year; the earlier years are the arrears below
    const rateRows = allRateRows;
    const rows = liveStudents(studentRows);
    const set = settingsOf(settingRows);
    const rates = villageRates(rateRows, thisYear);
    const lateClasses = lateClassesOf(set);
    const termsDue = Math.min(3, Math.max(1, Number(set.fee_terms_due) || 1));
    const due = STUDENT_TERMS.slice(0, termsDue);
    // admission number -> { 'Term 1': { fee: bus fee paid, extra: extra bus fee paid } }. The extra bus fee is part of the student's bus fee amount, but only the bus fee
    // (or the special bus fee) settles a term.
    const paidBy = new Map();
    for (const f of feeRows) {
      if (f.record_status === 'Removed' || !f.admission_no || !STUDENT_TERMS.includes(f.term)) continue;
      const m = paidBy.get(String(f.admission_no).toLowerCase()) || {};
      const t = m[f.term] || (m[f.term] = { fee: 0, extra: 0 });
      t[f.kind === 'Extra bus fee' ? 'extra' : 'fee'] += Number(f.amount) || 0;
      paidBy.set(String(f.admission_no).toLowerCase(), m);
    }
    const money = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
    // What is still owed from the earlier academic years, by the fee of each of those years: for every year with a saved list of students, a student on a bus (not KG)
    // owes the three terms of the fee of that year (village and class of that year) less what was paid for that year.
    const arrears = new Map(); // admission number (lower case) -> { total, parts: [{ year, due, paid, pending }] }
    const rollYears = [...new Set(rollRows.filter((r) => r.record_status !== 'Removed' && r.academic_year < thisYear).map((r) => r.academic_year))].sort();
    for (const y of rollYears) {
      const ratesY = villageRates(rateRows, y);
      const paidY = new Map();
      for (const f of allFeeRows) if (f.record_status !== 'Removed' && f.admission_no && STUDENT_TERMS.includes(f.term) && f.kind !== 'Extra bus fee' && yearOfRow(f) === y) paidY.set(String(f.admission_no).toLowerCase(), (paidY.get(String(f.admission_no).toLowerCase()) || 0) + (Number(f.amount) || 0));
      for (const r of rollRows) {
        if (r.record_status === 'Removed' || r.academic_year !== y || !r.admission_no || !r.bus_no || r.bus_no === OUTBUS || r.bus_no === HOSTEL) continue;
        const share = feeShareOf(r.class_sec, set, y);
        if (!share) continue;
        const rate = termFeesOf(ratesY.get(r.village_key), rungOf(r.class_sec), share);
        if (!rate) continue;
        const k = String(r.admission_no).toLowerCase();
        const dueY = rate.terms.reduce((a, x) => a + x, 0);
        const paid = paidY.get(k) || 0;
        const pending = Math.max(0, Math.round((dueY - paid) * 100) / 100);
        if (pending <= 0) continue;
        const a = arrears.get(k) || { total: 0, parts: [] };
        a.total += pending;
        a.parts.push({ year: y, due: dueY, paid, pending });
        arrears.set(k, a);
      }
    }
    const feeNow = (s) => {
      const none = { fee_rate: null, fee_terms: null, rate_source: '', fee_due: null, fee_paid: null, fee_pending: null };
      if (!s.bus_no) return { fee: 'No bus', comment: 'Not on a bus yet', ...none };
      if (s.bus_no === OUTBUS) return { fee: 'No fee', comment: 'Outbus: no bus fee', ...none };
      if (s.bus_no === HOSTEL) return { fee: 'No fee', comment: 'Hostel: no bus fee', ...none };
      const share = feeShareOf(s.class_sec, set, thisYear);
      if (!share) return { fee: 'No fee', comment: 'KG: no bus fee', ...none };
      const paid = paidBy.get(String(s.admission_no).toLowerCase()) || {};
      // a student who moved to another village this academic year: the fee of each term comes from the village of that term (the term of the move is for management to decide)
      const mv = movesInYear(moveRows, s.student_id, startYear);
      let rate;
      if (mv.length) {
        const tv = termVillages(s, mv);
        const rung = rungOf(s.class_sec);
        const terms = [0, 1, 2].map((i) => tv.overrides[i] || termFeesOf(rates.get(villageKey(tv.villages[i])), rung, share)?.terms[i] || 0);
        rate = terms.some(Boolean) ? { terms, source: 'Village fee (moved)' } : null;
      } else rate = termFeeFor(s, rates, share); // the village's fee for this student, when it has been set
      const paidTotal = STUDENT_TERMS.reduce((a, t) => a + (paid[t]?.fee || 0), 0);
      if (rate) {
        const dueAmount = rate.terms.slice(0, termsDue).reduce((a, x) => a + x, 0);
        const owing = Math.max(0, Math.round((dueAmount - paidTotal) * 100) / 100);
        const late = due.filter((t) => !paid[t]?.fee);
        const detail = `due ${money(dueAmount)}, paid ${money(paidTotal)}`;
        const extras = STUDENT_TERMS.filter((t) => paid[t]?.extra).map((t) => `${t} ${money(paid[t].extra)}`).join(', ');
        return { fee: owing > 0 ? 'Pending' : 'Paid', comment: owing > 0 ? `${money(owing)} pending (${detail})${late.length ? ` · ${late.join(', ')} not paid` : ''}` : `Paid (${detail})`, fee_rate: rate.terms[0], fee_terms: rate.terms, rate_source: rate.source, fee_due: dueAmount, fee_paid: paidTotal, fee_pending: owing, extra_fee_paid: extras };
      }
      const pending = due.filter((t) => !paid[t]?.fee);
      const paidText = STUDENT_TERMS.filter((t) => paid[t]).map((t) => `${t} ${money(paid[t].fee + paid[t].extra)}${paid[t].extra ? (paid[t].fee ? ` (with ${money(paid[t].extra)} extra bus fee)` : ' (extra bus fee only)') : ''}`).join(', ');
      const unset = { fee_rate: null, fee_terms: null, rate_source: 'Not set', fee_due: null, fee_paid: paidTotal, fee_pending: null };
      if (!pending.length) return { fee: 'Paid', comment: `${paidText ? `Paid: ${paidText}` : ''} · the village fee is not set`.replace(/^ · /, ''), ...unset };
      return { fee: 'Pending', comment: `${pending.join(', ')} pending${paidText ? ` · paid: ${paidText}` : ' · nothing paid yet'} · the village fee is not set`, ...unset };
    };
    // what to say about a student who moved to another village this academic year
    const movedInfo = (s) => {
      const mv = movesInYear(moveRows, s.student_id, startYear);
      if (!mv.length) return null;
      const tv = termVillages(s, mv);
      const note = mv.map((m) => `Moved from ${titleCase(m.from_village || '')} (Bus ${m.from_bus_no}) to ${titleCase(m.to_village || '')} (Bus ${m.to_bus_no}) on ${m.move_date}: Term ${m.fee_term} ${Number(m.term_fee_amount) > 0 ? `fee set by management at ${money(m.term_fee_amount)}` : 'fee for management to decide (the old village\'s fee until then)'}; the next terms use the new village`).join('; ');
      return { villages: tv.villages.map((v) => titleCase(v || '')).join(' / '), note };
    };
    const feeOf = (s) => {
      const f = feeOf0(s);
      const mi = movedInfo(s);
      return mi ? { ...f, fee_villages: mi.villages, comment: `${f.comment ? `${f.comment} · ` : ''}${mi.note}` } : { ...f, fee_villages: '' };
    };
    const feeOf0 = (s) => {
      const f = feeNow(s);
      const a = arrears.get(String(s.admission_no).toLowerCase());
      const prev = a ? Math.round(a.total * 100) / 100 : 0;
      const prevText = a ? a.parts.map((p) => `${p.year}: ${money(p.pending)} (due ${money(p.due)}, paid ${money(p.paid)})`).join('; ') : '';
      const total = f.fee_pending != null || prev ? Math.round(((f.fee_pending || 0) + prev) * 100) / 100 : null;
      if (!prev) return { ...f, fee_prev_pending: 0, fee_prev_detail: '', fee_total_pending: total };
      return { ...f, fee: 'Pending', comment: `${f.comment ? `${f.comment} · ` : ''}${money(prev)} pending from earlier years (${prevText})`, fee_prev_pending: prev, fee_prev_detail: prevText, fee_total_pending: total };
    };
    const key = (v) => text(v, 60).toLowerCase().replace(/[^a-z0-9]/g, '');
    // when the bus picks up at each stop in the morning (the earliest time of the stop in an ordinary trip, not the late evening trip)
    const pickup = new Map();
    const lateOf = new Map();
    for (const r of stopRows) {
      if (!r.stop_id || r.record_status === 'Removed' || !r.stop || !r.pickup_time) continue;
      if (!lateOf.has(r.bus_no)) lateOf.set(r.bus_no, lateTripNumbers(tripRows, r.bus_no));
      if (lateOf.get(r.bus_no).has(tripOf(r))) continue;
      const k2 = `${r.bus_no}|${key(r.stop)}`;
      if (!pickup.has(k2) || r.pickup_time < pickup.get(k2)) pickup.set(k2, r.pickup_time);
    }
    const boarding = new Map(); // village key -> Map('bus|time' -> { bus_no, time })
    const addBoarding = (k, bus_no, time) => { if (!time) return; const m = boarding.get(k) || boarding.set(k, new Map()).get(k); if (!m.has(bus_no) || time < m.get(bus_no).time) m.set(bus_no, { bus_no, time }); }; // one time for each bus: its earliest
    for (const s of rows) if (s.bus_no && s.bus_no !== OUTBUS && s.bus_no !== HOSTEL && s.stop) addBoarding(key(s.village), s.bus_no, pickup.get(`${s.bus_no}|${key(s.stop)}`)); // the stop the students of the village use
    const groups = new Map();
    const list = [];
    for (const s of rows) {
      const k = key(s.village);
      const g = groups.get(k) || { names: new Map(), total: 0, bus: 0, outbus: 0, hostel: 0, kg: 0, pending: 0, late: 0, paid: 0, unpaid: 0, owing: 0, unset: 0 };
      const name = titleCase(text(s.village, 60));
      if (name) g.names.set(name, (g.names.get(name) || 0) + 1);
      g.total++;
      if (isKg(s.class_sec)) g.kg++; // KG students also count under their bus below (they ride it)
      if (s.bus_no === OUTBUS) g.outbus++; else if (s.bus_no === HOSTEL) g.hostel++; else if (s.bus_no) g.bus++; else g.pending++;
      if (hasLateEvening(s, lateClasses)) g.late++; // on the late evening trip in the evening (they still ride the usual bus in the morning)
      const fee = feeOf(s);
      if (fee.fee === 'Paid') g.paid++; else if (fee.fee === 'Pending') g.unpaid++;
      g.owing += fee.fee_total_pending || 0;
      if (fee.rate_source === 'Not set') g.unset++;
      groups.set(k, g);
      list.push({ village_key: k, name: s.name, admission_no: s.admission_no, class_sec: s.class_sec || '', bus_no: s.bus_no || '', village: titleCase(s.village || ''), stop: s.stop || '', ...fee });
    }
    for (const [k2, time] of pickup) { // and the stops named after the village (Chettikulam Bus Stand for Chettikulam), whoever the students' own stop is
      const [bus_no, stopKey] = k2.split('|');
      for (const k of groups.keys()) if (k.length >= 4 && stopKey.startsWith(k)) addBoarding(k, bus_no, time);
    }
    const villages = [...groups].map(([k, g]) => ({
      key: k,
      boarding: [...(boarding.get(k)?.values() || [])].sort((a, z) => a.time.localeCompare(z.time) || a.bus_no.localeCompare(z.bus_no)),
      village: [...g.names].sort((a, z) => z[1] - a[1] || a[0].localeCompare(z[0]))[0]?.[0] || '',
      total: g.total, bus: g.bus, outbus: g.outbus, hostel: g.hostel, kg: g.kg, pending: g.pending, late_evening: g.late, fee_paid: g.paid, fee_unpaid: g.unpaid, amount_pending: Math.round(g.owing * 100) / 100, fee_not_set: g.unset,
    })).sort((a, z) => (a.village === '') - (z.village === '') || z.total - a.total || a.village.localeCompare(z.village));
    const sum = (f) => villages.reduce((n, v) => n + v[f], 0);
    let detail = null;
    if (opts.detail) { // the detailed student report: every student with all the details, and the students who left
      const LEVEL = { LKG: 'KG', UKG: 'KG', I: 'Primary (I-V)', II: 'Primary (I-V)', III: 'Primary (I-V)', IV: 'Primary (I-V)', V: 'Primary (I-V)', VI: 'Middle (VI-VIII)', VII: 'Middle (VI-VIII)', VIII: 'Middle (VI-VIII)', IX: 'Secondary (IX-X)', X: 'Secondary (IX-X)', XI: 'Senior secondary (XI-XII)', XII: 'Senior secondary (XI-XII)' };
      const stopAt = new Map(); // bus|stop -> the trip and morning time of the stop in an ordinary trip
      for (const r of stopRows) {
        if (!r.stop_id || r.record_status === 'Removed' || !r.stop || !r.bus_no) continue;
        if (!lateOf.has(r.bus_no)) lateOf.set(r.bus_no, lateTripNumbers(tripRows, r.bus_no));
        if (lateOf.get(r.bus_no).has(tripOf(r))) continue;
        const k2 = `${r.bus_no}|${key(r.stop)}`;
        const cur = stopAt.get(k2);
        if (!cur || (r.pickup_time && (!cur.time || r.pickup_time < cur.time))) stopAt.set(k2, { trip: tripOf(r), time: r.pickup_time || '' });
      }
      const lastPay = new Map();
      const special = new Map();
      for (const f of allFeeRows) {
        if (f.record_status === 'Removed' || !f.admission_no) continue;
        const k = String(f.admission_no).toLowerCase();
        const d = String(f.paid_date || '').slice(0, 10);
        if (d && (!lastPay.has(k) || d >= lastPay.get(k).date)) lastPay.set(k, { date: d, receipt: f.receipt_no || '' });
        if (f.kind === 'Special bus fee' && yearOfRow(f) === thisYear) special.set(k, (special.get(k) || 0) + (Number(f.amount) || 0));
      }
      const ordinary = new Map(); // a bus with one ordinary trip: its students ride that trip even when their stop is not in the timetable
      const onlyTrip = (bus) => { if (!ordinary.has(bus)) { const nums = [...new Set(liveTrips(tripRows, bus).filter((r) => r.trip_kind !== LATE).map((r) => Number(r.trip_number)))]; ordinary.set(bus, nums.length === 1 ? nums[0] : ''); } return ordinary.get(bus); };
      const lateTrip = (bus) => [...(lateOf.get(bus) || lateTripNumbers(tripRows, bus))][0] || '';
      const one = (s, left) => {
        const fee = feeOf(s);
        const k = String(s.admission_no).toLowerCase();
        const paid = paidBy.get(k) || {};
        const rung = rungOf(s.class_sec) || '';
        const at = s.bus_no && s.bus_no !== OUTBUS && s.bus_no !== HOSTEL ? stopAt.get(`${s.bus_no}|${key(s.stop)}`) : null;
        const late = !left && hasLateEvening(s, lateClasses);
        const onBus = s.bus_no && s.bus_no !== OUTBUS && s.bus_no !== HOSTEL;
        const eveBus = onBus ? (late ? s.evening_bus_no : s.bus_no) : '';
        const lp = lastPay.get(k);
        const termPaid = (t) => (paid[t]?.fee ? paid[t].fee : '');
        return {
          student_id: s.student_id, admission_no: s.admission_no, name: s.name, class: rung, class_sec: s.class_sec || '', section: String(s.class_sec || '').split(/[-–]/)[1]?.trim() || '', level: LEVEL[rung] || '',
          status: left ? 'Left' : 'Studying', transport: s.bus_no === HOSTEL ? 'Hostel' : s.bus_no === OUTBUS ? 'Outbus' : s.bus_no ? 'School bus' : 'Not placed yet',
          bus_no: onBus ? s.bus_no : '', trip_no: at ? at.trip : onBus ? onlyTrip(s.bus_no) : '', boarding_stop: onBus ? s.stop || '' : '', boarding_time: at ? at.time : '',
          evening_bus_no: eveBus || '', evening_stop: eveBus ? (late ? s.evening_stop : s.stop) || '' : '', late_evening: late, late_trip_no: late && eveBus ? lateTrip(eveBus) : '',
          village: titleCase(s.village || ''), term_fee: fee.fee_rate, term1_fee: fee.fee_terms?.[0] ?? null, term2_fee: fee.fee_terms?.[1] ?? null, term3_fee: fee.fee_terms?.[2] ?? null, term1: termPaid('Term 1'), term2: termPaid('Term 2'), term3: termPaid('Term 3'),
          special_paid: special.get(k) || '', extra_paid: STUDENT_TERMS.reduce((a, t) => a + (paid[t]?.extra || 0), 0) || '',
          fee_due: fee.fee_due, fee_paid: STUDENT_TERMS.reduce((a, t) => a + (paid[t]?.fee || 0), 0), fee_pending: left ? null : fee.fee_pending, fee_prev_pending: left ? arrears.get(k)?.total || 0 : fee.fee_prev_pending, fee_prev_detail: left ? arrears.get(k)?.parts.map((p) => `${p.year}: ${money(p.pending)}`).join('; ') || '' : fee.fee_prev_detail, fee_total_pending: left ? arrears.get(k)?.total || 0 : fee.fee_total_pending, fee_status: left ? 'Left' : fee.fee, fee_comment: left ? `Left the school${arrears.get(k) ? ` · ${money(arrears.get(k).total)} pending from earlier years` : ''}` : fee.comment,
          last_payment_date: lp?.date || '', last_receipt_no: lp?.receipt || '', left_date: left ? String(s.left_date).slice(0, 10) : '', left_year: left ? s.left_year || '' : '', left_reason: left ? s.left_reason || '' : '',
          added_on: String(s.entered_at || '').slice(0, 10),
          fee_villages: fee.fee_villages || '',
          bus_history: onBus && !left ? (() => { const mv = movesInYear(moveRows, s.student_id, startYear); const has = mv.length || liveChanges(changeRowsAll).some((c) => c.student_id === s.student_id); return has ? historyText(busPeriods(s, mv, changeRowsAll, startYear, today())) : ''; })() : '',
        };
      };
      const gone = studentRows.filter((r) => r.student_id && r.record_status === 'Removed' && r.left_date);
      const ladder = (c) => { const i = LADDER.indexOf(c.class); return i < 0 ? 99 : i; };
      detail = [...rows.map((s) => one(s, false)), ...gone.map((s) => one(s, true))].sort((a, z) => (a.status === 'Left') - (z.status === 'Left') || ladder(a) - ladder(z) || a.section.localeCompare(z.section) || a.name.localeCompare(z.name));
    }
    const order = { Pending: 0, Paid: 1, 'No fee': 2, 'No bus': 3 };
    list.sort((a, z) => (order[a.fee] - order[z.fee]) || a.name.localeCompare(z.name));
    return { ...(detail ? { detail } : {}), villages, students: list, fee_terms_due: termsDue, totals: { villages: villages.filter((v) => v.village).length, total: sum('total'), bus: sum('bus'), outbus: sum('outbus'), hostel: sum('hostel'), kg: sum('kg'), pending: sum('pending'), late_evening: sum('late_evening'), fee_paid: sum('fee_paid'), fee_unpaid: sum('fee_unpaid'), amount_pending: Math.round(sum('amount_pending') * 100) / 100, fee_not_set: sum('fee_not_set') } };
  }

  // Puts every student who is not yet on a bus and whose village is `village` on one bus and stop: the office does a village at a time.
  async function assignVillage(input = {}) {
    const key = (v) => text(v, 60).toLowerCase().replace(/[^a-z0-9]/g, '');
    const village = text(input.village, 60);
    if (!key(village)) throw new UserError('Choose the village.');
    const now = localNow();
    return storage.transact((tx) => {
      const place = placement(tx, input.bus_no, input.stop);
      if (!place.bus_no) throw new UserError('Choose the bus.');
      const hit = liveStudents(tx.read('Students')).filter((s) => !s.bus_no && key(s.village) === key(village));
      if (!hit.length) throw new UserError(`There are no students from ${village} waiting for a bus.`, 404);
      const ids = new Set(hit.map((s) => s.student_id));
      tx.update('Students', (r) => ids.has(r.student_id), place);
      tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Students', record_id: village, field: 'bus_no', old_value: '', new_value: `${hit.length} students from ${village} put on Bus ${place.bus_no}${place.stop ? `, ${place.stop}` : ''}` }]);
      return { assigned: hit.length, bus_no: place.bus_no, stop: place.stop };
    });
  }

  // A whole list at once (the one-time import). Rows with no name or admission number, or an admission number already there, are skipped and reported.
  async function addStudents(list = []) {
    if (!Array.isArray(list) || !list.length) throw new UserError('There are no students to add.');
    const now = localNow();
    return storage.transact((tx) => {
      const have = new Set(liveStudents(tx.read('Students')).map((s) => s.admission_no.toLowerCase()));
      const added = [];
      const skipped = [];
      const placed = new Map(); // one check per bus and stop
      for (const [i, input] of list.entries()) {
        let f;
        try { f = studentFields(input); } catch (err) { skipped.push({ row: i + 1, reason: err.message }); continue; }
        if (have.has(f.admission_no.toLowerCase())) { skipped.push({ row: i + 1, admission_no: f.admission_no, reason: 'already there' }); continue; }
        const key = `${input.bus_no || ''}|${input.stop || ''}`;
        if (!placed.has(key)) placed.set(key, placement(tx, input.bus_no, input.stop));
        have.add(f.admission_no.toLowerCase());
        added.push({ student_id: `ST-${randomUUID().slice(0, 8)}`, ...f, ...placed.get(key), record_status: 'Active', entered_by: user, entered_at: now });
      }
      if (added.length) {
        tx.append('Students', added);
        tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Students', record_id: 'import', field: '', old_value: '', new_value: `${added.length} students (${added.filter((s) => s.bus_no).length} on a bus, ${added.filter((s) => !s.bus_no).length} not yet)` }]);
      }
      return { added: added.length, on_a_bus: added.filter((s) => s.bus_no).length, not_on_a_bus: added.filter((s) => !s.bus_no).length, skipped };
    });
  }

  // ---------- Timetable: a bus's trips, each with its stops (pickup time, drop time, students) and its morning and evening km

  const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
  const stopFields = (input) => {
    const stop = String(input.stop ?? '').trim().replace(/\s+/g, ' ');
    if (!stop || stop.length > 80) throw new UserError('Enter the stop name (up to 80 characters).');
    const time = (value, label) => {
      const text = String(value ?? '').trim();
      if (text && !TIME_OF_DAY.test(text)) throw new UserError(`${label} must be a time like 07:40.`);
      return text;
    };
    const raw = String(input.students ?? '').trim();
    let students = '';
    if (raw !== '') {
      students = Number(raw);
      if (!Number.isInteger(students) || students < 0 || students > 500) throw new UserError('Students must be a whole number from 0 to 500.');
    }
    const fields = { stop, pickup_time: time(input.pickup_time, 'Pickup time'), drop_time: time(input.drop_time, 'Drop time'), students };
    // the village the stop is in: only when the form sends it, so callers that do not know it leave it alone
    if ('village' in input) fields.village = String(input.village ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    // the stop's place on the map: only when the form sends it, so older callers leave it alone
    if ('latitude' in input || 'longitude' in input || 'radius_m' in input) {
      const num = (v, label, lo, hi) => {
        const raw = String(v ?? '').trim();
        if (raw === '') return '';
        const n = Number(raw);
        if (!Number.isFinite(n) || n < lo || n > hi) throw new UserError(`${label} must be a number from ${lo} to ${hi}.`);
        return n;
      };
      const latitude = num(input.latitude, 'Latitude', -90, 90);
      const longitude = num(input.longitude, 'Longitude', -180, 180);
      if ((latitude === '') !== (longitude === '')) throw new UserError('Give both the latitude and the longitude, or neither.');
      const radius = num(input.radius_m, 'The radius', 20, 1000);
      Object.assign(fields, { latitude: latitude === '' ? '' : Math.round(latitude * 1e6) / 1e6, longitude: longitude === '' ? '' : Math.round(longitude * 1e6) / 1e6, radius_m: latitude === '' ? '' : (radius === '' ? 100 : Math.round(radius)) });
    }
    return fields;
  };
  const tripKm = (value, label) => {
    const raw = String(value ?? '').trim();
    if (raw === '') return '';
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 1000) throw new UserError(`${label} must be a number of km from 0 to 1000.`);
    return Math.round(n * 10) / 10;
  };
  // A stop saved without a trip (before trips existed) belongs to trip 1.
  const tripOf = (r) => Number(r.trip_number) || 1;
  const liveStops = (rows, busNo) => rows.filter((r) => r.stop_id && r.bus_no === busNo && r.record_status !== 'Removed');
  const liveTrips = (rows, busNo) => rows.filter((r) => r.bus_no === busNo && Number(r.trip_number) && r.record_status !== 'Removed');
  const stopsInTrip = (rows, busNo, trip) => liveStops(rows, busNo).filter((r) => tripOf(r) === trip).sort((a, b) => (Number(a.stop_order) || 0) - (Number(b.stop_order) || 0));
  // Trip numbers of a bus: those that have a km record or at least one stop.
  const tripNumbers = (stopRows, tripRows, busNo) => [...new Set([...liveTrips(tripRows, busNo).map((r) => Number(r.trip_number)), ...liveStops(stopRows, busNo).map(tripOf)])].sort((a, b) => a - b);
  const numOrBlank = (v) => (v === '' || v === null || v === undefined ? '' : Number(v));
  const publicStop = (r) => ({ stop_id: r.stop_id, bus_no: r.bus_no, trip_number: tripOf(r), stop_order: Number(r.stop_order) || 0, stop: r.stop, village: r.village || '', pickup_time: r.pickup_time || '', drop_time: r.drop_time || '', students: r.students === '' || r.students === null || r.students === undefined ? '' : Number(r.students), latitude: numOrBlank(r.latitude), longitude: numOrBlank(r.longitude), radius_m: numOrBlank(r.radius_m) });
  // Give stops the order 1, 2, 3... in the order of the ids given.
  const renumber = (tx, ids) => ids.forEach((id, i) => tx.update('Bus stops', (r) => r.stop_id === id && Number(r.stop_order) !== i + 1, { stop_order: i + 1 }));
  const position = (wanted, count) => {
    const n = Math.floor(Number(wanted));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, count) : count;
  };
  // The trip a stop is saved to: its number, or a new trip when it is beyond the last one ("new" or blank on a bus without trips counts as the next trip / trip 1).
  const chooseTrip = (tx, busNo, wanted, fallback) => {
    const existing = tripNumbers(tx.read('Bus stops'), tx.read('Bus trips'), busNo);
    const next = (existing.at(-1) || 0) + 1;
    if (wanted === 'new') return { trip: next, created: true };
    const n = Math.floor(Number(wanted));
    const trip = Number.isFinite(n) && n >= 1 ? n : fallback ?? existing.at(-1) ?? 1;
    return { trip: Math.min(trip, next), created: !existing.includes(Math.min(trip, next)) };
  };
  const ensureTripRow = (tx, busNo, trip, now) => {
    if (!liveTrips(tx.read('Bus trips'), busNo).some((r) => Number(r.trip_number) === trip)) {
      tx.append('Bus trips', [{ bus_no: busNo, trip_number: trip, morning_km: '', evening_km: '', record_status: '', entered_by: user, entered_at: now }]);
    }
  };

  // Load a whole timetable for a bus that has none, in one go (used by the import): trips = [{ stops: [...], morning_km, evening_km }].
  async function loadTimetable(busNo, trips) {
    if (!Array.isArray(trips) || !trips.length) throw new UserError('There are no trips to load.');
    const checked = trips.map((t) => ({ stops: (t.stops || []).map((s) => stopFields(s)), morning: tripKm(t.morning_km, 'Morning km'), evening: tripKm(t.evening_km, 'Evening km') }));
    if (checked.some((t) => !t.stops.length)) throw new UserError('Every trip needs at least one stop.');
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      if (tripNumbers(tx.read('Bus stops'), tx.read('Bus trips'), bus.bus_no).length) throw new UserError(`Bus ${bus.bus_no} already has a timetable.`);
      checked.forEach((t, i) => {
        tx.append('Bus trips', [{ bus_no: bus.bus_no, trip_number: i + 1, morning_km: t.morning, evening_km: t.evening, record_status: '', entered_by: user, entered_at: now }]);
        tx.append('Bus stops', t.stops.map((f, j) => ({ stop_id: `S-${randomUUID().slice(0, 8)}`, bus_no: bus.bus_no, trip_number: i + 1, stop_order: j + 1, ...f, record_status: '', entered_by: user, entered_at: now })));
      });
      const stopCount = checked.reduce((a, t) => a + t.stops.length, 0);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus stops', record_id: bus.bus_no, field: 'timetable', old_value: '', new_value: `${checked.length} trip${checked.length === 1 ? '' : 's'}, ${stopCount} stops` }]);
      return { trips: checked.length, stops: stopCount };
    });
  }

  async function getTimetable(busNo) {
    const d = await load(['Buses']);
    const bus = activeBuses(d).find((b) => b.bus_no === String(busNo));
    if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
    const [stopRows, tripRows] = await (storage.readMany ? storage.readMany(['Bus stops', 'Bus trips']) : Promise.all([storage.read('Bus stops'), storage.read('Bus trips')]));
    const trips = tripNumbers(stopRows, tripRows, bus.bus_no).map((n) => {
      const row = liveTrips(tripRows, bus.bus_no).find((r) => Number(r.trip_number) === n) || {};
      const stops = stopsInTrip(stopRows, bus.bus_no, n).map(publicStop);
      return {
        trip_number: n,
        trip_kind: row.trip_kind || '',
        late_time: row.late_time || '',
        morning_km: row.morning_km === '' || row.morning_km === undefined || row.morning_km === null ? '' : Number(row.morning_km),
        evening_km: row.evening_km === '' || row.evening_km === undefined || row.evening_km === null ? '' : Number(row.evening_km),
        students: stops.reduce((a, x) => a + (Number(x.students) || 0), 0),
        stops,
      };
    });
    return { bus_no: bus.bus_no, label: busLabel(d, bus), driver_name: bus.driver_name || '', cleaner_name: bus.cleaner_name || '', incharge_name: bus.incharge_name || '', trips, stop_count: trips.reduce((a, t) => a + t.stops.length, 0), total_students: trips.reduce((a, t) => a + t.students, 0) };
  }

  async function addStop(busNo, input) {
    const fields = stopFields(input || {});
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      const { trip } = chooseTrip(tx, bus.bus_no, input?.trip_number);
      ensureTripRow(tx, bus.bus_no, trip, now);
      const existing = stopsInTrip(tx.read('Bus stops'), bus.bus_no, trip);
      const row = { stop_id: `S-${randomUUID().slice(0, 8)}`, bus_no: bus.bus_no, trip_number: trip, stop_order: existing.length + 1, ...fields, record_status: '', entered_by: user, entered_at: now };
      tx.append('Bus stops', [row]);
      const ids = existing.map((r) => r.stop_id);
      ids.splice(position(input?.stop_order, ids.length + 1) - 1, 0, row.stop_id);
      renumber(tx, ids);
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Bus stops', record_id: bus.bus_no, field: '', old_value: '', new_value: `Trip ${trip}: ${fields.stop} ${fields.pickup_time} / ${fields.drop_time}`.trim() }]);
      return publicStop({ ...row, stop_order: ids.indexOf(row.stop_id) + 1 });
    });
  }

  // The location of a stop and nothing else (what a staff in charge may change): the name, times and students stay as they are.
  async function updateStopLocation(stopId, input = {}) {
    const current = (await storage.read('Bus stops')).find((r) => r.stop_id === stopId && r.record_status !== 'Removed');
    if (!current) throw new UserError('That stop was not found.', 404);
    return updateStop(stopId, { stop: current.stop, pickup_time: current.pickup_time, drop_time: current.drop_time, students: current.students, latitude: input.latitude ?? '', longitude: input.longitude ?? '', radius_m: input.radius_m ?? '' });
  }

  async function updateStop(stopId, input) {
    const fields = stopFields(input || {});
    const now = localNow();
    return storage.transact((tx) => {
      const all = tx.read('Bus stops');
      const current = all.find((r) => r.stop_id === stopId && r.record_status !== 'Removed');
      if (!current) throw new UserError('That stop was not found.', 404);
      const log = [];
      const changed = {};
      for (const [k, v] of Object.entries(fields)) {
        if (String(current[k] ?? '') === String(v ?? '')) continue;
        changed[k] = v;
        log.push({ field: k, old_value: String(current[k] ?? ''), new_value: String(v ?? '') });
      }
      const fromTrip = tripOf(current);
      const { trip: toTrip } = chooseTrip(tx, current.bus_no, input?.trip_number === undefined || input.trip_number === '' ? fromTrip : input.trip_number, fromTrip);
      if (toTrip !== fromTrip) {
        changed.trip_number = toTrip;
        log.push({ field: 'trip', old_value: String(fromTrip), new_value: String(toTrip) });
        ensureTripRow(tx, current.bus_no, toTrip, now);
      }
      if (Object.keys(changed).length) tx.update('Bus stops', (r) => r.stop_id === stopId, changed);
      const others = stopsInTrip(all, current.bus_no, toTrip).map((r) => r.stop_id).filter((id) => id !== stopId);
      const wanted = input?.stop_order === undefined || input.stop_order === '' ? current.stop_order : input.stop_order; // blank keeps its place
      const to = toTrip !== fromTrip && (input?.stop_order === undefined || input.stop_order === '') ? others.length + 1 : position(wanted, others.length + 1);
      if (toTrip === fromTrip && to !== Number(current.stop_order)) log.push({ field: 'stop_order', old_value: String(current.stop_order), new_value: String(to) });
      others.splice(to - 1, 0, stopId);
      renumber(tx, others);
      if (toTrip !== fromTrip) renumber(tx, stopsInTrip(all, current.bus_no, fromTrip).map((r) => r.stop_id).filter((id) => id !== stopId)); // close the gap it left
      for (const l of log) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Bus stops', record_id: current.bus_no, ...l }]);
      return { ...publicStop({ ...current, ...changed, stop_order: to }), changed: log.length > 0 };
    });
  }

  async function removeStop(stopId) {
    const now = localNow();
    return storage.transact((tx) => {
      const all = tx.read('Bus stops');
      const current = all.find((r) => r.stop_id === stopId && r.record_status !== 'Removed');
      if (!current) throw new UserError('That stop was not found.', 404);
      tx.update('Bus stops', (r) => r.stop_id === stopId, { record_status: 'Removed' });
      renumber(tx, stopsInTrip(all, current.bus_no, tripOf(current)).map((r) => r.stop_id).filter((id) => id !== stopId));
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Bus stops', record_id: current.bus_no, field: '', old_value: `Trip ${tripOf(current)}: ${current.stop} ${current.pickup_time || ''} / ${current.drop_time || ''}`.trim(), new_value: '' }]);
      return { removed: 1 };
    });
  }

  // The km of a whole trip: what the bus covers on the morning run and on the evening run.
  async function setTripKm(busNo, tripNumber, input) {
    const morning = tripKm(input?.morning_km, 'Morning km');
    const evening = tripKm(input?.evening_km, 'Evening km');
    const trip = Math.floor(Number(tripNumber));
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      if (!tripNumbers(tx.read('Bus stops'), tx.read('Bus trips'), bus.bus_no).includes(trip)) throw new UserError(`Bus ${bus.bus_no} has no trip ${tripNumber}.`, 404);
      ensureTripRow(tx, bus.bus_no, trip, now);
      const row = liveTrips(tx.read('Bus trips'), bus.bus_no).find((r) => Number(r.trip_number) === trip);
      const isLate = row.trip_kind === LATE;
      const lateTime = isLate && 'late_time' in (input || {}) ? String(input.late_time ?? '').trim() : row.late_time || '';
      if (lateTime && !TIME_OF_DAY.test(lateTime)) throw new UserError('The time must be like 18:30.');
      const changes = [['morning_km', row.morning_km, isLate ? '' : morning], ['evening_km', row.evening_km, evening], ...(isLate ? [['late_time', row.late_time || '', lateTime]] : [])].filter(([, before, after]) => String(before ?? '') !== String(after ?? ''));
      if (changes.length) tx.update('Bus trips', (r) => r.bus_no === bus.bus_no && Number(r.trip_number) === trip && r.record_status !== 'Removed', { morning_km: isLate ? '' : morning, evening_km: evening, ...(isLate ? { late_time: lateTime } : {}) });
      for (const [field, before, after] of changes) tx.append('Change log', [{ timestamp: now, user, action: 'Edited', tab: 'Bus stops', record_id: bus.bus_no, field: `trip ${trip} ${field}`, old_value: String(before ?? ''), new_value: String(after ?? '') }]);
      return { trip_number: trip, morning_km: morning, evening_km: evening, changed: changes.length > 0 };
    });
  }

  // Take a whole trip (and its stops) off the timetable; the later trips move up so the numbers stay 1, 2, 3...
  async function removeTrip(busNo, tripNumber) {
    const trip = Math.floor(Number(tripNumber));
    const now = localNow();
    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === String(busNo) && b.active !== false);
      if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
      const numbers = tripNumbers(tx.read('Bus stops'), tx.read('Bus trips'), bus.bus_no);
      if (!numbers.includes(trip)) throw new UserError(`Bus ${bus.bus_no} has no trip ${tripNumber}.`, 404);
      const stops = stopsInTrip(tx.read('Bus stops'), bus.bus_no, trip);
      tx.update('Bus stops', (r) => r.stop_id && r.bus_no === bus.bus_no && r.record_status !== 'Removed' && tripOf(r) === trip, { record_status: 'Removed' });
      tx.update('Bus trips', (r) => r.bus_no === bus.bus_no && Number(r.trip_number) === trip && r.record_status !== 'Removed', { record_status: 'Removed' });
      numbers.filter((n) => n !== trip).forEach((n, i) => {
        if (n === i + 1) return;
        tx.update('Bus stops', (r) => r.stop_id && r.bus_no === bus.bus_no && r.record_status !== 'Removed' && tripOf(r) === n, { trip_number: i + 1 });
        tx.update('Bus trips', (r) => r.bus_no === bus.bus_no && Number(r.trip_number) === n && r.record_status !== 'Removed', { trip_number: i + 1 });
      });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Bus stops', record_id: bus.bus_no, field: `trip ${trip}`, old_value: `${stops.length} stop${stops.length === 1 ? '' : 's'}`, new_value: '' }]);
      return { removed_stops: stops.length };
    });
  }

  // The chassis number and the engine number identify one vehicle: no two buses may carry the same one (capitals, spaces and dashes are ignored)
  const idKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  function checkUniqueIds(buses, busNo, next) {
    for (const [field, label] of [['chassis_no', 'chassis number'], ['engine_no', 'engine number']]) {
      const key = idKey(next[field]);
      if (!key) continue;
      const other = buses.find((x) => x.bus_no !== busNo && idKey(x[field]) === key);
      if (other) throw new UserError(`That ${label} is already on bus ${other.bus_no}. Each bus has its own.`);
    }
  }

  async function addBus(input) {
    const b = {
      bus_no: String(input.bus_no || '').trim(),
      reg_no: String(input.reg_no || '').trim(),
      chassis_no: String(input.chassis_no || '').trim().toUpperCase(),
      engine_no: String(input.engine_no || '').trim().toUpperCase(),
      make_model: String(input.make_model || '').trim(),
      year: input.year ? Number(input.year) : '',
      seats: input.seats ? Number(input.seats) : '',
      driver_name: String(input.driver_name || '').trim(),
      cleaner_name: String(input.cleaner_name || '').trim(),
      incharge_name: String(input.incharge_name || '').trim(),
      status: STATUS.ON_ROUTE,
      service_every_km: input.service_every_km ? Number(input.service_every_km) : '',
      service_every_days: input.service_every_days ? Number(input.service_every_days) : '',
      active: true,
    };
    const routeNameIn = String(input.route_name || '').trim();
    if (!/^[A-Za-z0-9-]{1,10}$/.test(b.bus_no)) throw new UserError('Bus number should be short, like 04 or 11A.');
    if (b.year && !(b.year > 1980 && b.year <= Number(today().slice(0, 4)) + 1)) throw new UserError('Check the model year.');
    const now = localNow();
    return storage.transact((tx) => {
      if (tx.read('Buses').some((x) => x.bus_no === b.bus_no)) throw new UserError(`Bus ${b.bus_no} already exists.`);
      checkUniqueIds(tx.read('Buses'), b.bus_no, b);
      tx.append('Buses', [b]);
      if (routeNameIn) {
        const routes = tx.read('Routes');
        let route = routes.find((r) => r.route_name.toLowerCase() === routeNameIn.toLowerCase());
        if (!route) {
          route = { route_id: `R${String(routes.length + 1).padStart(2, '0')}`, route_name: routeNameIn, notes: '' };
          tx.append('Routes', [route]);
        }
        tx.append('Route assignments', [{ bus_no: b.bus_no, route_id: route.route_id, from_date: today(), to_date: '' }]);
      }
      tx.append('Change log', [{ timestamp: now, user, action: 'Added', tab: 'Buses', record_id: b.bus_no, field: '', old_value: '', new_value: `${b.make_model} ${b.reg_no}`.trim() }]);
      return { bus_no: b.bus_no };
    });
  }

  // Just each bus's number, whether it is active and its route (the Users and Approvals pages, and checks that a bus exists).
  async function listBusRoutes() {
    const d = await load(['Buses', 'Routes', 'Route assignments']);
    return d.buses.map((b) => ({ bus_no: b.bus_no, active: b.active, route: currentRoute(d, b.bus_no) }));
  }

  async function listBuses() {
    const d = await load();
    const t = today();
    const mileageOf = mileageAt(await storage.read('Fuel records'), t);
    return d.buses.map((b) => {
      const svc = L.serviceStatus(b, d.entries.filter((e) => e.bus_no === b.bus_no), d.settings, t); // the same service figures the fleet page used to show
      // the latest valid-until date of each document the office watches
      const until = (type) => d.docs.filter((x) => x.bus_no === b.bus_no && x.doc_type === type && x.valid_until).map((x) => x.valid_until).sort().pop() || '';
      const m = mileageOf(b.bus_no, lowestMileage(b));
      return { ...b, mileage: m.mileage, mileage_estimated: m.estimated, mileage_band: m.band, mileage_date: m.date, min_mileage: lowestMileage(b) || '', route: currentRoute(d, b.bus_no), fc_until: until('Fitness certificate'), puc_until: until('Pollution (PUC)'), insurance_until: until('Insurance'), tax_until: until('Road tax'), permit_until: until('Permit'), last_service: svc.last ? svc.last.date_in : '', service: { state: svc.state, progress: svc.progress, kmLeft: svc.kmLeft ?? null, daysLeft: svc.daysLeft ?? null, kmSince: svc.kmSince ?? null, daysSince: svc.daysSince ?? null } };
    });
  }

  // Removes a visit from the books without deleting it: it stops counting in costs and repeat checks,
  // stays stored with who removed it, when and why, and is listed under "Removed entries" on the bus page.
  async function voidEntry(entryId, reason) {
    const why = String(reason || '').trim();
    if (why.length < 5) throw new UserError('Write a short reason for removing this entry (at least 5 characters).');
    const now = localNow();
    return storage.transact((tx) => {
      const e = tx.read('Entries').find((r) => r.entry_id === entryId && L.isActive(r));
      if (!e) throw new UserError(`Entry ${entryId} was not found, or it has already been corrected or removed.`, 404);
      tx.update('Entries', (r) => r.entry_id === entryId, { record_status: 'Voided', voided_reason: why, voided_by: user, voided_at: now });
      tx.update('Parts changed', (p) => p.entry_id === entryId, { record_status: 'Voided' });
      tx.update('Bill lines', (p) => p.entry_id === entryId, { record_status: 'Voided' });
      tx.append('Change log', [{ timestamp: now, user, action: 'Removed', tab: 'Entries', record_id: entryId, field: 'reason', old_value: `${e.kind}, Bus ${e.bus_no}, ₹${e.total_cost}`, new_value: why }]);
      syncBusStatus(tx, e.bus_no, now);
      return { entry_id: entryId, bus_no: e.bus_no };
    });
  }

  // Changes a bus's details. The bus number never changes, because visits refer to it.
  // A new route starts today and the old assignment ends yesterday, so past visits keep the route they had.
  async function updateBus(busNo, input) {
    const text = (v) => String(v ?? '').trim();
    const whole = (v, label, min, max) => {
      if (v === '' || v === null || v === undefined) return '';
      const n = Number(String(v).replace(/[,\s]/g, ''));
      if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`${label} must be a whole number from ${min} to ${max}.`);
      return n;
    };
    const next = {};
    if ('reg_no' in input) next.reg_no = text(input.reg_no);
    if ('chassis_no' in input) next.chassis_no = text(input.chassis_no).toUpperCase();
    if ('engine_no' in input) next.engine_no = text(input.engine_no).toUpperCase();
    if ('make_model' in input) next.make_model = text(input.make_model);
    if ('driver_name' in input) next.driver_name = text(input.driver_name);
    if ('cleaner_name' in input) next.cleaner_name = text(input.cleaner_name);
    if ('incharge_name' in input) next.incharge_name = text(input.incharge_name);
    if ('year' in input) next.year = whole(input.year, 'The year', 1980, Number(today().slice(0, 4)) + 1);
    if ('seats' in input) next.seats = whole(input.seats, 'Seats', 1, 200);
    if ('service_every_km' in input) next.service_every_km = whole(input.service_every_km, 'Service every (km)', 100, 200000);
    if ('service_every_days' in input) next.service_every_days = whole(input.service_every_days, 'Service every (days)', 1, 1000);
    if ('min_mileage' in input) {
      const raw = String(input.min_mileage ?? '').trim();
      const n = Number(raw);
      if (raw !== '' && (!Number.isFinite(n) || n <= 0 || n > 100)) throw new UserError('The lowest mileage must be a number of km per litre, more than 0.');
      next.min_mileage = raw === '' ? '' : Math.round(n * 100) / 100;
    }
    if ('active' in input) next.active = Boolean(input.active);
    if ('school_trips' in input) next.school_trips = Boolean(input.school_trips);
    const routeIn = 'route_name' in input ? text(input.route_name) : null;
    const now = localNow();

    return storage.transact((tx) => {
      const bus = tx.read('Buses').find((b) => b.bus_no === busNo);
      if (!bus) throw new UserError(`There is no bus "${busNo}".`, 404);
      checkUniqueIds(tx.read('Buses'), busNo, next);
      const log = [];
      const changed = {};
      for (const [k, v] of Object.entries(next)) {
        const before = k === 'active' || k === 'school_trips' ? bus[k] !== false : bus[k];
        if (String(before ?? '') === String(v ?? '')) continue;
        changed[k] = v;
        log.push({ field: k, old_value: String(before ?? ''), new_value: String(v ?? '') });
      }
      if (Object.keys(changed).length) tx.update('Buses', (b) => b.bus_no === busNo, changed);

      if (routeIn !== null) {
        const assignments = tx.read('Route assignments');
        const routes = tx.read('Routes');
        const currentId = L.routeAt(assignments, busNo, today());
        const currentName = (routes.find((r) => r.route_id === currentId) || {}).route_name || '';
        const tripsToday = assignments.filter((a) => a.bus_no === busNo && a.from_date && a.from_date <= today() && (!a.to_date || a.to_date >= today())).length;
        if (tripsToday > 1) {
          // several trips: their routes are not changed here (the shown text joins them all)
          const joined = assignments.filter((a) => a.bus_no === busNo && a.from_date && a.from_date <= today() && (!a.to_date || a.to_date >= today())).map((a) => (routes.find((r) => r.route_id === a.route_id) || {}).route_name || a.route_id).join(' + ');
          if (routeIn !== joined) throw new UserError('This bus runs several trips, so its route cannot be changed here. Change its trip times below instead.');
        } else if (routeIn.toLowerCase() !== currentName.toLowerCase()) {
          const open = (a) => a.bus_no === busNo && !a.to_date;
          const startedBefore = (a) => open(a) && a.from_date && a.from_date < today();
          const startedToday = (a) => open(a) && (!a.from_date || a.from_date >= today());
          let route = routes.find((r) => r.route_name.toLowerCase() === routeIn.toLowerCase());
          if (routeIn && !route) {
            route = { route_id: `R${String(routes.length + 1).padStart(2, '0')}`, route_name: routeIn, notes: '' };
            tx.append('Routes', [route]);
          }
          // an earlier assignment ends yesterday, so past visits keep their route; one that began today is just changed
          tx.update('Route assignments', startedBefore, { to_date: L.addDays(today(), -1) });
          if (!route) tx.update('Route assignments', startedToday, { from_date: '' }); // set and cleared on the same day: it never applied
          else if (assignments.some(startedToday)) tx.update('Route assignments', startedToday, { route_id: route.route_id });
          else tx.append('Route assignments', [{ bus_no: busNo, route_id: route.route_id, from_date: today(), to_date: '' }]);
          log.push({ field: 'route', old_value: currentName, new_value: routeIn });
        }
      }

      if (!log.length) return { bus_no: busNo, changed: 0 };
      tx.append('Change log', log.map((l) => ({ timestamp: now, user, action: 'Updated', tab: 'Buses', record_id: busNo, ...l })));
      return { bus_no: busNo, changed: log.length };
    });
  }

  // The change log, newest first. Rows written together (one correction touching several fields) are shown as one event.
  const CHANGELOG_PAGE = 50;

  async function getChangeLog({ action = '', q = '', page = 1 } = {}) {
    const rows = (await storage.read('Change log')).map((r, i) => ({ ...r, _i: i })).filter((r) => r.timestamp);
    rows.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : b._i - a._i));

    const groups = new Map();
    for (const r of rows) {
      const key = [r.timestamp, r.user, r.action, r.tab, r.record_id].join('\u0001');
      if (!groups.has(key)) groups.set(key, { timestamp: r.timestamp, user: r.user, action: r.action, tab: r.tab, record_id: r.record_id, changes: [] });
      groups.get(key).changes.push({ field: r.field, old_value: r.old_value, new_value: r.new_value });
    }
    const events = [...groups.values()].map((e) => ({ ...e, changes: e.changes.reverse() })); // back to the order they were written

    const actions = [...new Set(events.map((e) => e.action).filter(Boolean))].sort();
    const needle = String(q || '').trim().toLowerCase().slice(0, 100);
    const wanted = String(action || '').toLowerCase();
    const shown = events.filter((e) => (!wanted || String(e.action).toLowerCase() === wanted)
      && (!needle || [e.user, e.action, e.tab, e.record_id, ...e.changes.flatMap((c) => [c.field, c.old_value, c.new_value])].some((v) => String(v ?? '').toLowerCase().includes(needle))));

    const pages = Math.max(1, Math.ceil(shown.length / CHANGELOG_PAGE));
    const current = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages);
    return { total: shown.length, page: current, pages, pageSize: CHANGELOG_PAGE, actions, events: shown.slice((current - 1) * CHANGELOG_PAGE, current * CHANGELOG_PAGE) };
  }

  // ---------- import from Excel

  const IMPORT_READS = ['Buses', 'Entries', 'Parts changed', 'Bus documents', 'Workshops', 'Route assignments', 'Lists'];

  function planFrom(parsed, existing) {
    const lists = { ...DEFAULT_LISTS, ...L.listsFrom(existing.Lists) };
    return I.planImport(parsed, existing, { today: today(), now: localNow(), user, kinds: lists.entry_kinds, systems: lists.systems });
  }

  // Without commit it only reports what would happen. With commit it saves the rows that passed.
  async function importWorkbook(file, { commit = false } = {}) {
    if (!file) throw new UserError('Choose an Excel file (.xlsx) to import.');
    const parsed = await I.parseWorkbook(file.buffer);
    const report = (plan, committed) => ({ committed, file: file.originalname, tabs: plan.tabs, notes: plan.notes, ignoredSheets: plan.ignoredSheets, totals: plan.totals });

    if (!commit) {
      const existing = {};
      for (const tab of IMPORT_READS) existing[tab] = await storage.read(tab);
      return report(planFrom(parsed, existing), false);
    }
    return storage.transact((tx) => {
      const existing = Object.fromEntries(IMPORT_READS.map((tab) => [tab, tx.read(tab)]));
      const plan = planFrom(parsed, existing);
      for (const [tab, rows] of Object.entries(plan.append)) if (rows.length) tx.append(tab, rows);
      if (plan.inWorkshop.length) {
        tx.update('Buses', (b) => plan.inWorkshop.includes(b.bus_no) && b.status !== STATUS.IN_WORKSHOP, { status: STATUS.IN_WORKSHOP });
      }
      if (plan.totals.add) {
        const counts = Object.entries(plan.append).filter(([, rows]) => rows.length).map(([tab, rows]) => `${rows.length} ${tab.toLowerCase()}`).join(', ');
        tx.append('Change log', [{ timestamp: localNow(), user, action: 'Imported', tab: 'Import', record_id: '', field: '', old_value: '', new_value: `${file.originalname}: ${counts}` }]);
      }
      return report(plan, true);
    });
  }

  async function importTemplate() {
    const lists = await getLists();
    return I.buildTemplate({ kinds: lists.entry_kinds, systems: lists.systems });
  }

  return { applyDueBusMoves, markStudentsLeft, getLeftStudents, getLists, getFleet, getBus, getBusBasic, getEntry, getRepeats, getDailyReport, getMonthlyExpenses, getExpenseDetail, getFees, addFee, updateFee, removeFee, listOutpasses, addOutpass, updateOutpass, returnOutpass, removeOutpass, getFuel, getFuelReport, addFuel, updateFuel, removeFuel, addDieselPrice, removeDieselPrice, getStudents, getStudentReport, getSettings, saveSettings, listBusChanges, addBusChange, updateBusChange, noteBusChangeFee, removeBusChange, addLateTrip, addStudent, updateStudent, removeStudent, addStudents, startAcademicYear, saveStrength, getAdmissionReport, getMovementReport, getVillageFees, setVillageFee, copyVillageFees, loadStudentFees, applySpecialSplit, assignVillage, getTimetable, loadTimetable, addStop, updateStop, updateStopLocation, removeStop, setTripKm, removeTrip, saveDailyReport, saveExpense, addExpenseCategory, setTripTimes, updateTrip, getTyres, addTyres, moveTyres, returnRetread, updateTyreCosts, getTripPlans, checkRepeat, readBillFields, addBusDocument, removeBusDocument, saveEntry, voidEntry, addBus, updateBus, listBuses, listBusRoutes, getChangeLog, importWorkbook, importTemplate };
}
