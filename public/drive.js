// The driver's trip screen: start a trip, the phone records where the bus is and the server notes the stops it reaches
// (arrived and left). The driver can also press Arrived / Left by hand. Used in the Android app and in any browser.

import { startTracking, inApp } from './tracker.js';

const KEEP_EVERY_MS = 10 * 1000; // one position every 10 seconds is enough to see the bus and the stops
const SEND_EVERY_MS = 15 * 1000;
const MAX_QUEUE = 2000;

// What is going on, kept between pages so tracking carries on when the driver opens another page of the app.
const state = { busNo: '', run: null, stops: [], events: [], tracker: null, queue: [], lastKept: 0, lastSent: 0, sentAt: '', lastFix: null, problem: '', sending: false, timer: null, render: null };

const clock12 = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})/); if (!m) return ''; const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'pm' : 'am'}`; };
const hhmm = (iso) => (iso ? new Date(iso).toTimeString().slice(0, 5) : '');
const localDate = () => new Date().toLocaleDateString('en-CA');
const queueKey = () => `buslogbook-queue-${state.run?.run_id}`;
const saveQueue = () => { try { localStorage.setItem(queueKey(), JSON.stringify(state.queue)); } catch { /* storage may be unavailable */ } };
const loadQueue = () => { try { return JSON.parse(localStorage.getItem(queueKey()) || '[]'); } catch { return []; } };
const clearQueue = () => { try { localStorage.removeItem(queueKey()); } catch { /* ignore */ } };

export async function viewDrive(ctx) {
  const { api, postJSON, main, esc, toast, getLists, role, bus: ownBus } = ctx;
  const lists = await getLists(true);
  const buses = lists.buses.filter((b) => b.school_trips !== false || b.bus_no === ownBus); // cars, autos and vans with no route are left out
  if (!buses.length || (role === 'driver' && !ownBus)) {
    main.innerHTML = '<div class="topbar"><h1>Drive</h1></div><div class="panel empty"><b>No bus is linked to this login</b><span>Ask management to link your bus on the Users page.</span></div>';
    return;
  }
  const busNo = state.run ? state.busNo : (role === 'driver' ? ownBus : (state.busNo && buses.some((b) => b.bus_no === state.busNo) ? state.busNo : buses[0].bus_no));

  // pick up a trip that is already running (the app was closed, or the phone restarted)
  if (!state.run) {
    const current = await api(`/api/buses/${encodeURIComponent(busNo)}/run`);
    if (current.run) await adopt(busNo, current);
  }

  // the screen is redrawn at most every 5 seconds by the phone's own updates, so a button is not replaced under the driver's finger
  let painted = 0;
  const repaint = (force = false) => { if (state.run && document.body.contains($('#drive-root')) && (force || Date.now() - painted > 5000)) { painted = Date.now(); paint(); } };
  state.render = () => repaint();
  if (state.run) paint(); else await paintStart(busNo);

  function $(sel) { return document.querySelector(sel); }

  async function adopt(bus, { run, stops, events }) {
    state.busNo = bus;
    state.run = run;
    state.stops = stops;
    state.events = events;
    state.queue = loadQueue();
    await beginTracking();
  }

  async function beginTracking() {
    state.tracker?.stop();
    state.problem = '';
    state.tracker = await startTracking({
      onFix: (fix) => {
        state.lastFix = fix;
        state.problem = '';
        const now = Date.now();
        if (now - state.lastKept >= KEEP_EVERY_MS) {
          state.lastKept = now;
          state.queue.push({ at: fix.at, latitude: fix.latitude, longitude: fix.longitude, accuracy_m: fix.accuracy_m, speed_kmh: fix.speed_kmh });
          if (state.queue.length > MAX_QUEUE) state.queue.splice(0, state.queue.length - MAX_QUEUE);
          saveQueue();
        }
        if (now - state.lastSent >= SEND_EVERY_MS) flush();
        state.render?.();
      },
      onProblem: (text) => { state.problem = text; state.render?.(); },
    });
    clearInterval(state.timer);
    state.timer = setInterval(flush, SEND_EVERY_MS);
  }

  // Send the positions waiting. They stay in the queue until the server has them, so a weak signal loses nothing.
  async function flush() {
    if (!state.run || state.sending || !state.queue.length) return;
    state.sending = true;
    state.lastSent = Date.now();
    const batch = state.queue.slice(0, 200);
    try {
      const res = await postJSON(`/api/runs/${encodeURIComponent(state.run.run_id)}/positions`, { points: batch });
      state.queue.splice(0, batch.length);
      saveQueue();
      state.sentAt = new Date().toISOString();
      for (const e of res.events || []) merge(e, true);
    } catch { /* offline: try again at the next tick */ }
    state.sending = false;
    repaint(true);
  }

  function merge(event, announce) {
    const i = state.events.findIndex((x) => x.stop_id === event.stop_id);
    const before = i >= 0 ? state.events[i] : {};
    if (i >= 0) state.events[i] = event; else state.events.push(event);
    if (announce) {
      if (event.arrived_at && !before.arrived_at) toast(`Arrived at ${event.stop}`);
      else if (event.left_at && !before.left_at) toast(`Left ${event.stop}`);
    }
  }

  async function paintStart(bus) {
    const tt = await api(`/api/buses/${encodeURIComponent(bus)}/timetable`);
    const lateTrip = tt.trips.find((t) => t.trip_kind === 'Late evening');
    const morning = new Date().getHours() < 12;
    main.innerHTML = `<div class="topbar"><div><h1>Drive</h1><p class="sub">Start a trip. The phone then records the stops this bus reaches.</p></div></div>
      <div class="panel drive-start" id="drive-root">
        ${role === 'driver' ? `<p><b>Bus ${esc(bus)}</b></p>` : `<div class="field"><label for="dr-bus">Bus</label><select id="dr-bus">${buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === bus ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select></div>`}
        ${tt.trips.length ? `<div class="field"><label for="dr-trip">Trip</label><select id="dr-trip">${tt.trips.map((t) => `<option value="${t.trip_number}">Trip ${t.trip_number}${t.trip_kind === 'Late evening' ? ` (late evening${t.late_time ? `, ${clock12(t.late_time)}` : ''})` : ''} · ${t.stops.length} stops${t.stops[0] ? ` · from ${esc(t.stops[0].stop)}` : ''}</option>`).join('')}</select></div>
        <div class="field"><label>This trip is</label><div class="drive-dir"><label><input type="radio" name="dr-dir" value="morning" ${morning ? 'checked' : ''}> Morning (to school)</label><label><input type="radio" name="dr-dir" value="evening" ${morning ? '' : 'checked'}> Evening (home)</label>${lateTrip ? `<label><input type="radio" name="dr-dir" value="late"> Late evening${lateTrip.late_time ? ` (${clock12(lateTrip.late_time)})` : ''}</label>` : '<label class="muted" title="Add this bus\'s late evening trip on the Timetable page"><input type="radio" name="dr-dir" value="late" disabled> Late evening <span class="hint">(this bus has no late evening trip yet)</span></label>'}</div></div>
        <div class="error" id="dr-error" hidden></div>
        <button class="btn drive-big" type="button" id="dr-start">Start trip</button>
        <p class="hint">${inApp() ? 'Keep location on. The phone records the trip even with the screen off.' : 'In a browser the trip is recorded only while this page stays open and the screen is on. The Android app records with the screen off.'}</p>`
    : '<p class="hint">This bus has no timetable yet. Ask the office to add its stops on the Timetable page.</p>'}
      </div>`;
    $('#dr-bus')?.addEventListener('change', (e) => { state.busNo = e.target.value; paintStart(e.target.value); });
    // the late evening trip goes with its own trip number: choosing one picks the other
    const dirs = () => [...document.querySelectorAll('input[name="dr-dir"]')];
    const pickDir = (v) => { const r = dirs().find((x) => x.value === v); if (r) r.checked = true; };
    const regular = tt.trips.find((t) => t.trip_kind !== 'Late evening');
    dirs().forEach((r) => r.addEventListener('change', () => {
      if (r.value === 'late' && lateTrip) $('#dr-trip').value = String(lateTrip.trip_number);
      else if (regular && lateTrip && $('#dr-trip').value === String(lateTrip.trip_number)) $('#dr-trip').value = String(regular.trip_number);
    }));
    $('#dr-trip')?.addEventListener('change', (e) => {
      const isLate = lateTrip && e.target.value === String(lateTrip.trip_number);
      if (isLate) pickDir('late'); else if (document.querySelector('input[name="dr-dir"]:checked')?.value === 'late') pickDir('evening');
    });
    $('#dr-start')?.addEventListener('click', async () => {
      const button = $('#dr-start');
      button.disabled = true;
      try {
        const started = await postJSON(`/api/buses/${encodeURIComponent(bus)}/runs`, { trip_number: Number($('#dr-trip').value), direction: document.querySelector('input[name="dr-dir"]:checked').value === 'morning' ? 'morning' : 'evening', run_date: localDate() });
        state.queue = [];
        state.lastKept = 0;
        state.lastSent = 0;
        await adopt(bus, started);
        paint();
      } catch (err) {
        button.disabled = false;
        $('#dr-error').textContent = err.message;
        $('#dr-error').hidden = false;
      }
    });
  }

  function paint() {
    painted = Date.now();
    const { run, stops, events } = state;
    const byStop = new Map(events.map((e) => [e.stop_id, e]));
    const nextIndex = stops.findIndex((s) => !byStop.get(s.stop_id)?.arrived_at);
    const placed = stops.some((s) => s.latitude !== '');
    const fix = state.lastFix;
    const gps = state.problem ? `<span class="pill crit"><i></i>${esc(state.problem)}</span>`
      : !fix ? '<span class="pill warn"><i></i>Waiting for GPS…</span>'
        : `<span class="pill ${fix.accuracy_m !== '' && fix.accuracy_m > 60 ? 'warn' : 'ok'}"><i></i>GPS ${fix.accuracy_m === '' ? 'on' : `±${fix.accuracy_m} m`}</span>`;
    const rows = stops.map((s, i) => {
      const e = byStop.get(s.stop_id) || {};
      const where = e.arrived_at && !e.left_at ? 'here' : i === nextIndex ? 'next' : '';
      return `<li class="drive-stop ${where}">
        <div class="drive-stop-h"><span class="drive-n">${s.stop_order}</span><b>${esc(s.stop)}</b><span class="hint">${s.planned_time ? `planned ${esc(s.planned_time)}` : ''}</span></div>
        <div class="drive-times">${e.arrived_at ? `<span>Arrived <b>${hhmm(e.arrived_at)}</b>${e.arrived_source === 'manual' ? ' (by hand)' : ''}</span>` : ''}${e.left_at ? `<span>Left <b>${hhmm(e.left_at)}</b>${e.left_source === 'manual' ? ' (by hand)' : ''}</span>` : ''}</div>
        <div class="drive-acts">${!e.arrived_at ? `<button type="button" class="btn ghost" data-arr="${esc(s.stop_id)}">Arrived</button>` : ''}${e.arrived_at && !e.left_at ? `<button type="button" class="btn ghost" data-left="${esc(s.stop_id)}">Left</button>` : ''}</div>
      </li>`;
    }).join('');
    main.innerHTML = `<div class="topbar"><div><h1>Trip in progress</h1><p class="sub">Bus ${esc(run.bus_no)} · Trip ${run.trip_number} · ${run.direction === 'morning' ? 'Morning' : 'Evening'} · started ${hhmm(run.started_at)}</p></div></div>
      <div class="panel drive-bar" id="drive-root">
        <div>${gps} <span class="hint" id="drive-status">${state.queue.length ? `${state.queue.length} positions waiting to send` : state.sentAt ? `Sent ${hhmm(state.sentAt)}` : ''}</span></div>
        ${placed ? '' : '<div class="notice-warn">The stops of this trip have no location yet, so arrivals are not noticed. Use the Arrived and Left buttons, and ask the office to set the stop locations on the Timetable page.</div>'}
        <button class="btn ghost danger" type="button" id="dr-end">End trip</button>
      </div>
      <ol class="drive-stops">${rows}</ol>`;
    $('#dr-end').addEventListener('click', async () => {
      if (!confirm('End this trip?')) return;
      await flush();
      try { await postJSON(`/api/runs/${encodeURIComponent(run.run_id)}/end`, {}); } catch (err) { toast(err.message); return; }
      state.tracker?.stop();
      clearInterval(state.timer);
      if (!state.queue.length) clearQueue();
      Object.assign(state, { run: null, stops: [], events: [], tracker: null, queue: [], lastFix: null, sentAt: '' });
      toast('Trip ended.');
      paintStart(busNo);
    });
    const tap = (kind, stopId) => async () => {
      try {
        const e = await postJSON(`/api/runs/${encodeURIComponent(run.run_id)}/events`, { kind, stop_id: stopId, source: 'manual', at: new Date().toISOString(), ...(state.lastFix ? { latitude: state.lastFix.latitude, longitude: state.lastFix.longitude, accuracy_m: state.lastFix.accuracy_m } : {}) });
        merge(e, false);
        paint();
      } catch (err) { toast(err.message); }
    };
    document.querySelectorAll('[data-arr]').forEach((b) => b.addEventListener('click', tap('arrived', b.dataset.arr)));
    document.querySelectorAll('[data-left]').forEach((b) => b.addEventListener('click', tap('left', b.dataset.left)));
  }
}
