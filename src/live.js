// The driver's phone app: a driver starts a trip (a "run"), the phone sends where the bus is every few seconds, and arriving at and
// leaving each stop is recorded. Management sees the running buses on a map and later reads the arrival and leaving times.
//
// Kept for good: Trip runs and Stop events (the arrived and left times). Kept POSITION_DAYS days: Bus positions.
// These tables are used one query at a time through storage.live, not loaded with every transaction (see storage/postgres.js).

import { randomUUID } from 'node:crypto';
import { POSITION_DAYS } from './schema.js';
import { UserError } from './ai.js';
import { detect } from './geofence.js';

const MAX_POINTS_PER_CALL = 200;
const DETECT_WINDOW_MS = 15 * 60 * 1000; // arrival and leaving are looked for in the last 15 minutes of positions
const MAX_RUN_HOURS = 18; // a run still open after this long is treated as forgotten
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const lastPrune = new Map(); // per organisation, so old positions are cleared about once an hour

const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const num = (v) => (v === '' || v === null || v === undefined ? '' : Number(v));

export function createLive(storage, { user = '', now = () => new Date(), today = () => now().toLocaleDateString('en-CA') } = {}) {
  const live = storage.live;
  if (!live) throw new Error('This storage cannot keep live positions.');

  // A time sent by the phone (it may have been saved offline for a while): an ISO time, not in the future and at most a day old.
  const timeFrom = (value, label = 'The time') => {
    if (value === undefined || value === null || value === '') return iso(now());
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new UserError(`${label} is not a valid time.`);
    if (d.getTime() > now().getTime() + 5 * 60 * 1000) throw new UserError(`${label} is in the future. Check the phone's clock.`);
    if (d.getTime() < now().getTime() - 24 * 60 * 60 * 1000) throw new UserError(`${label} is more than a day old.`);
    return iso(d);
  };
  const coordinates = (input) => {
    const lat = Number(input?.latitude);
    const lng = Number(input?.longitude);
    if (input?.latitude === '' || input?.latitude == null || input?.longitude === '' || input?.longitude == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { latitude: Math.round(lat * 1e6) / 1e6, longitude: Math.round(lng * 1e6) / 1e6 };
  };
  const accuracy = (v) => {
    const n = Number(v);
    return v === '' || v == null || !Number.isFinite(n) || n < 0 ? '' : Math.round(n);
  };

  const publicRun = (r) => ({ run_id: r.run_id, bus_no: r.bus_no, trip_number: Number(r.trip_number) || 1, direction: r.direction, run_date: r.run_date, started_at: r.started_at, ended_at: r.ended_at || '', status: r.status, driver: r.driver || '' });
  const publicEvent = (e) => ({ event_id: e.event_id, run_id: e.run_id, stop_id: e.stop_id, stop: e.stop, stop_order: Number(e.stop_order) || 0, planned_time: e.planned_time || '', arrived_at: e.arrived_at || '', left_at: e.left_at || '', arrived_source: e.arrived_source || '', left_source: e.left_source || '', latitude: num(e.latitude), longitude: num(e.longitude), accuracy_m: num(e.accuracy_m) });

  // The stops of the trip a run is driving, in order, with the time planned for this direction.
  async function stopsOf(run) {
    const rows = await storage.read('Bus stops');
    return rows
      .filter((r) => r.stop_id && r.bus_no === run.bus_no && (Number(r.trip_number) || 1) === Number(run.trip_number) && r.record_status !== 'Removed')
      .sort((a, b) => (Number(a.stop_order) || 0) - (Number(b.stop_order) || 0))
      .map((r) => ({
        stop_id: r.stop_id, stop: r.stop, stop_order: Number(r.stop_order) || 0,
        planned_time: (run.direction === 'morning' ? r.pickup_time : r.drop_time) || '',
        latitude: num(r.latitude), longitude: num(r.longitude), radius_m: num(r.radius_m) || 100,
      }));
  }

  const isOpen = (run) => run.status === 'Running' && new Date(run.started_at).getTime() > now().getTime() - MAX_RUN_HOURS * 3600 * 1000;

  async function getRun(runId) {
    const [run] = await live.find('Trip runs', { equals: { run_id: String(runId) }, limit: 1 });
    if (!run) throw new UserError('That trip was not found.', 404);
    return run;
  }

  async function detail(run) {
    const [stops, events] = await Promise.all([stopsOf(run), live.find('Stop events', { equals: { run_id: run.run_id } })]);
    return { run: publicRun(run), stops, events: events.map(publicEvent) };
  }

  // The driver starts a trip. A trip of the same bus that was left open is closed.
  async function startRun(busNo, input = {}) {
    const bus = (await storage.read('Buses')).find((b) => b.bus_no === String(busNo) && b.active !== false);
    if (!bus) throw new UserError(`Bus ${busNo} is not active or does not exist.`, 404);
    const direction = String(input.direction || '').toLowerCase();
    if (!['morning', 'evening'].includes(direction)) throw new UserError('Choose morning or evening.');
    const trip = Math.floor(Number(input.trip_number));
    if (!Number.isFinite(trip) || trip < 1) throw new UserError('Choose the trip.');
    const date = String(input.run_date || '').trim();
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError('The date must look like 2026-12-02.');
    const run = { run_id: `R-${randomUUID().slice(0, 8)}`, bus_no: bus.bus_no, trip_number: trip, direction, run_date: date || today(), started_at: timeFrom(input.started_at, 'The start time'), ended_at: '', status: 'Running', driver: user };
    if (!(await stopsOf(run)).length) throw new UserError(`Bus ${bus.bus_no} has no stops in trip ${trip}. Add them on the Timetable page first.`);
    await live.patch('Trip runs', { bus_no: bus.bus_no, status: 'Running' }, { status: 'Ended', ended_at: iso(now()) });
    await live.append('Trip runs', [run]);
    return detail(run);
  }

  // The trip the bus is driving now (so the app can carry on after it was closed), or nothing.
  async function currentRun(busNo) {
    const runs = await live.find('Trip runs', { equals: { bus_no: String(busNo), status: 'Running' }, newestFirst: true, limit: 1 });
    return runs[0] && isOpen(runs[0]) ? detail(runs[0]) : null;
  }

  async function endRun(runId) {
    const run = await getRun(runId);
    if (run.status === 'Running') await live.patch('Trip runs', { run_id: run.run_id }, { status: 'Ended', ended_at: timeFrom(null) });
    return { ok: true };
  }

  // The bus arrived at or left a stop. Sending the same one again (the phone retries after a bad signal) changes nothing.
  async function recordEvent(runId, input = {}) {
    const run = await getRun(runId);
    const kind = String(input.kind || '');
    if (!['arrived', 'left'].includes(kind)) throw new UserError('The event must be arrived or left.');
    const stop = (await stopsOf(run)).find((s) => s.stop_id === String(input.stop_id));
    if (!stop) throw new UserError('That stop is not on this trip.', 404);
    const at = timeFrom(input.at, kind === 'arrived' ? 'The arrival time' : 'The leaving time');
    const source = input.source === 'manual' ? 'manual' : 'auto';
    const [existing] = await live.find('Stop events', { equals: { run_id: run.run_id, stop_id: stop.stop_id }, limit: 1 });
    if (existing) {
      if (kind === 'arrived' && !existing.arrived_at) {
        const c = coordinates(input);
        await live.patch('Stop events', { event_id: existing.event_id }, { arrived_at: at, arrived_source: source, ...(c || {}), accuracy_m: c ? accuracy(input.accuracy_m) : '' });
      } else if (kind === 'left' && !existing.left_at) {
        await live.patch('Stop events', { event_id: existing.event_id }, { left_at: at, left_source: source });
      }
    } else {
      const c = kind === 'arrived' ? coordinates(input) : null;
      await live.append('Stop events', [{
        event_id: `V-${randomUUID().slice(0, 8)}`, run_id: run.run_id, bus_no: run.bus_no, trip_number: run.trip_number, direction: run.direction, run_date: run.run_date,
        stop_id: stop.stop_id, stop: stop.stop, stop_order: stop.stop_order, planned_time: stop.planned_time,
        arrived_at: kind === 'arrived' ? at : '', left_at: kind === 'left' ? at : '', arrived_source: kind === 'arrived' ? source : '', left_source: kind === 'left' ? source : '',
        ...(c || {}), accuracy_m: c ? accuracy(input.accuracy_m) : '', recorded_by: user,
      }]);
    }
    const [event] = await live.find('Stop events', { equals: { run_id: run.run_id, stop_id: stop.stop_id }, limit: 1 });
    return publicEvent(event);
  }

  // Where the bus has been: points the phone collected, sent in a batch. Points that make no sense are skipped.
  async function addPositions(runId, points) {
    const run = await getRun(runId);
    if (!Array.isArray(points)) throw new UserError('Send a list of positions.');
    const rows = [];
    for (const p of points.slice(0, MAX_POINTS_PER_CALL)) {
      const c = coordinates(p);
      if (!c) continue;
      let at;
      try { at = timeFrom(p.at); } catch { continue; }
      const speed = Number(p.speed_kmh);
      rows.push({ run_id: run.run_id, bus_no: run.bus_no, recorded_at: at, ...c, accuracy_m: accuracy(p.accuracy_m), speed_kmh: p.speed_kmh === '' || p.speed_kmh == null || !Number.isFinite(speed) || speed < 0 ? '' : Math.round(speed * 10) / 10 });
    }
    await live.append('Bus positions', rows);
    await pruneOldPositions();
    const events = run.status === 'Running' && rows.length ? await detectEvents(run) : [];
    return { saved: rows.length, skipped: Math.min(points.length, MAX_POINTS_PER_CALL) - rows.length, events };
  }

  // Looks at the latest positions of a running trip and records the stops the bus has arrived at or left (see geofence.js).
  async function detectEvents(run) {
    const stops = await stopsOf(run);
    if (!stops.some((s) => s.latitude !== '' && s.longitude !== '')) return []; // no stop has a place yet
    const since = iso(new Date(Math.max(new Date(run.started_at).getTime(), now().getTime() - DETECT_WINDOW_MS)));
    const [rows, known] = await Promise.all([
      live.find('Bus positions', { equals: { run_id: run.run_id }, after: ['recorded_at', since], orderBy: 'recorded_at' }),
      live.find('Stop events', { equals: { run_id: run.run_id } }),
    ]);
    const ms = (t) => (t ? new Date(t).getTime() : null);
    const found = detect({
      stops,
      positions: rows.map((p) => ({ at: ms(p.recorded_at), latitude: Number(p.latitude), longitude: Number(p.longitude), accuracy_m: num(p.accuracy_m), speed_kmh: num(p.speed_kmh) })),
      events: known.map((e) => ({ stop_id: e.stop_id, stop_order: Number(e.stop_order), arrived_at: ms(e.arrived_at), left_at: ms(e.left_at) })),
    });
    const saved = [];
    for (const f of found) {
      saved.push(await recordEvent(run.run_id, { kind: f.kind, stop_id: f.stop_id, at: iso(new Date(f.at)), source: 'auto', latitude: f.latitude, longitude: f.longitude, accuracy_m: f.accuracy_m }));
    }
    return saved;
  }

  // Positions older than POSITION_DAYS days are removed, checked about once an hour.
  async function pruneOldPositions({ force = false } = {}) {
    const key = storage.schoolId || '';
    if (!force && now().getTime() - (lastPrune.get(key) || 0) < PRUNE_EVERY_MS) return 0;
    lastPrune.set(key, now().getTime());
    return live.prune('Bus positions', 'recorded_at', iso(new Date(now().getTime() - POSITION_DAYS * 24 * 3600 * 1000)));
  }

  // Management: every bus on a trip now, where it is and how far along the stops it is.
  async function getLive() {
    const open = (await live.find('Trip runs', { equals: { status: 'Running' } })).filter(isOpen);
    const buses = await storage.read('Buses');
    const out = [];
    for (const run of open) {
      const { stops, events } = await detail(run);
      const [pos] = await live.find('Bus positions', { equals: { run_id: run.run_id }, newestFirst: true, orderBy: 'recorded_at', limit: 1 });
      const bus = buses.find((b) => b.bus_no === run.bus_no) || {};
      const byStop = new Map(events.map((e) => [e.stop_id, e]));
      const rows = stops.map((s) => ({ ...s, arrived_at: byStop.get(s.stop_id)?.arrived_at || '', left_at: byStop.get(s.stop_id)?.left_at || '' }));
      const last = [...rows].reverse().find((s) => s.arrived_at || s.left_at);
      out.push({
        ...publicRun(run), driver_name: bus.driver_name || '',
        position: pos ? { latitude: Number(pos.latitude), longitude: Number(pos.longitude), at: pos.recorded_at, accuracy_m: num(pos.accuracy_m), speed_kmh: num(pos.speed_kmh), age_seconds: Math.max(0, Math.round((now().getTime() - new Date(pos.recorded_at).getTime()) / 1000)) } : null,
        stops: rows,
        last_stop: last ? { stop: last.stop, arrived_at: last.arrived_at, left_at: last.left_at } : null,
        next_stop: rows.find((s) => !s.arrived_at)?.stop || '',
      });
    }
    return out.sort((a, b) => a.bus_no.localeCompare(b.bus_no, undefined, { numeric: true }));
  }

  // Management: the trips driven on a date (or of one bus) with each stop's planned, arrived and left times.
  async function getRuns({ date = '', bus_no: busNo = '' } = {}) {
    const equals = {};
    if (date) equals.run_date = String(date);
    if (busNo) equals.bus_no = String(busNo);
    const runs = await live.find('Trip runs', { equals, newestFirst: true, orderBy: 'started_at', limit: 200 });
    const out = [];
    for (const run of runs) {
      const events = await live.find('Stop events', { equals: { run_id: run.run_id } });
      out.push({ ...publicRun(run), events: events.map(publicEvent).sort((a, b) => a.stop_order - b.stop_order) });
    }
    return out;
  }

  // What the GPS recorded for a bus on a date, as the times "Record a bus day" asks for: for each trip and leg (morning, evening) when it
  // started and when it ended, as HH:MM. The form is filled from these and the person can change them.
  //   morning: starts when the bus leaves the first stop, ends when it reaches the school (else when the driver ended the trip)
  //   evening: starts when it leaves the school (else when the driver started the trip), ends at the last stop (else when the trip was ended)
  // A trip still running has no end yet. If a trip was started twice, the later one counts.
  async function getGpsDay(busNo, date) {
    const day = String(date || '').trim() || today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new UserError('The date must look like 2026-12-02.');
    const runs = (await live.find('Trip runs', { equals: { bus_no: String(busNo), run_date: day }, orderBy: 'started_at' })).filter((r) => r.started_at);
    const hhmm = (t) => { const d = t ? new Date(t) : null; return d && !Number.isNaN(d.getTime()) ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''; };
    const latest = new Map(); // one run per trip and leg: the last one started
    for (const r of runs) latest.set(`${Number(r.trip_number) || 1}|${r.direction}`, r);
    const legs = [];
    for (const run of latest.values()) {
      const morning = run.direction === 'morning';
      const events = (await live.find('Stop events', { equals: { run_id: run.run_id } })).sort((a, b) => (Number(a.stop_order) || 0) - (Number(b.stop_order) || 0));
      const school = events.find((e) => /^school$/i.test(String(e.stop || '').trim()));
      const running = run.status === 'Running';
      const first = events[0];
      const last = [...events].reverse().find((e) => e.arrived_at && e !== school);
      const ended = running ? '' : run.ended_at;
      const start = morning ? (first?.left_at || first?.arrived_at || run.started_at) : (school?.left_at || run.started_at);
      const end = morning ? (school?.arrived_at || ended) : (last?.arrived_at || ended);
      legs.push({ trip_number: Number(run.trip_number) || 1, session: morning ? 'Morning' : 'Evening', actual_start: hhmm(start), actual_end: hhmm(end), run_id: run.run_id, running });
    }
    return { bus_no: String(busNo), date: day, legs: legs.sort((a, b) => a.trip_number - b.trip_number || (a.session === 'Morning' ? -1 : 1)) };
  }

  // Management: the path of one trip (kept POSITION_DAYS days).
  async function getTrail(runId) {
    const run = await getRun(runId);
    const rows = await live.find('Bus positions', { equals: { run_id: run.run_id }, orderBy: 'recorded_at' });
    return { run: publicRun(run), days_kept: POSITION_DAYS, points: rows.map((p) => ({ at: p.recorded_at, latitude: Number(p.latitude), longitude: Number(p.longitude), accuracy_m: num(p.accuracy_m), speed_kmh: num(p.speed_kmh) })) };
  }

  return { startRun, currentRun, endRun, recordEvent, addPositions, pruneOldPositions, getLive, getRuns, getGpsDay, getTrail, getRun };
}
