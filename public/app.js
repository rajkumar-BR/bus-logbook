// JourneyHub screens. Plain JavaScript, no build step.
// Each screen fetches from the local API and renders into <main>.

import { viewDrive } from './drive.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const main = $('#main');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The academic year runs from April to March. It is named by the year it starts in (2026 is the academic year 2026-27, 1 April 2026 to 31 March 2027).
const acadStart = (date) => { const y = Number(String(date).slice(0, 4)); return Number(String(date).slice(5, 7)) >= 4 ? y : y - 1; }; // the academic year a date is in
const acadLabel = (start) => `${Number(start)}-${String(Number(start) + 1).slice(2)}`;
const ACAD_MONTHS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3]; // April first, March last
const acadMonthYear = (start, month) => (Number(month) >= 4 ? Number(start) : Number(start) + 1); // the calendar year of a month of the academic year
const acadMonthOptions = () => ACAD_MONTHS.map((m) => [m, MONTH_FULL[m - 1]]);
const acadYearOptions = (current) => Array.from({ length: 6 }, (_, i) => [current - i, acadLabel(current - i)]);
// the first and last day of one month of an academic year, or of the whole academic year
const acadRange = (start, month, whole) => {
  const pad = (n) => String(n).padStart(2, '0');
  if (whole) return { from: `${start}-04-01`, to: `${Number(start) + 1}-03-31` };
  const y = acadMonthYear(start, month);
  return { from: `${y}-${pad(month)}-01`, to: `${y}-${pad(month)}-${pad(new Date(y, month, 0).getDate())}` };
};
const acadName = (start, month, whole) => (whole ? `Academic year ${acadLabel(start)}` : `${MONTH_FULL[month - 1]} ${acadMonthYear(start, month)}`);

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const kmText = (n) => (n === null || n === undefined || n === '' ? '—' : `${Number(n).toLocaleString('en-IN')} km`);
const fullDate = (d) => (d ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : '—');
const dayMonth = (d) => (d ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : '');
const kindKey = (k) => ({ Breakdown: 'breakdown', Repair: 'repair', 'Scheduled service': 'service', Inspection: 'inspection', 'Tyre retread': 'tyre', 'New tyre': 'tyre' }[k] || 'inspection');
const STATUS_PILL = { 'On route': 'ok', 'In workshop': 'crit', 'Out of service': 'warn' };
const pill = (status) => `<span class="pill ${STATUS_PILL[status] || 'warn'}"><i></i>${esc(status)}</span>`;
const REPEAT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/></svg>';

// Each time the user opens a page, navId goes up. A page load that was started before that and finishes
// after it is thrown away, so a slow page can never overwrite the one the user asked for last.
let navId = 0;
class StaleView extends Error {}

async function api(url, opts) {
  const startedAt = navId;
  const isRead = !opts || !opts.method || opts.method === 'GET'; // saves are never dropped
  let res;
  try {
    res = await fetch(url, { ...(opts || {}), credentials: 'same-origin' });
  } catch {
    throw new Error('Cannot reach the JourneyHub server. Check that its terminal window is still running.');
  }
  let body = {};
  try { body = await res.json(); } catch { /* empty body */ }
  if (isRead && startedAt !== navId) throw new StaleView();
  if (res.status === 401) {
    window.location.href = '/login.html';
    throw new Error(body.error || 'Please log in.');
  }
  if (res.status === 403 && body.code) { // account waiting for approval, or suspended
    window.location.href = '/pending.html';
    throw new Error(body.error);
  }
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status}).`);
  if (!isRead) listsAge = 0; // a save may have changed the buses, routes or categories: the lists are fetched again next time
  return body;
}
const putJSON = (url, data) => api(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const postJSON = (url, data) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3500);
}

let listsCache = null;
let listsAge = 0; // when the lists were fetched (0 = they must be fetched again)
const LISTS_FRESH_MS = 60 * 1000;
// What a vehicle is called on screen: "Bus 04" for a bus; a car, auto or van that runs no school trips goes by its model.
// the model and seat capacity of a bus (blank when not recorded), for the Model and Seat capacity columns of the bus reports
const busModel = (no) => ((listsCache?.buses || []).find((x) => x.bus_no === String(no))?.model || '');
const busSeats = (no) => ((listsCache?.buses || []).find((x) => x.bus_no === String(no))?.seats || '');
// "Tata · 40 seater" in small type under a bus heading ('' when the bus has neither)
const busSub = (no) => { const t = [busModel(no), busSeats(no) ? `${busSeats(no)} seater` : ''].filter(Boolean).join(' · '); return t ? `<small style="display:block;font-size:12px;font-weight:400;color:var(--muted,#667)">${esc(t)}</small>` : ''; };
const seatsCell = (no) => `<td class="num">${esc(busSeats(no) || '—')}</td>`;
const modelCell = (no) => `<td>${esc(busModel(no) || '—')}</td>${seatsCell(no)}`; // Model, then Seat capacity
function busName(no) {
  const b = (listsCache?.buses || []).find((x) => x.bus_no === String(no));
  if (no === 'Outbus' || no === 'Hostel') return no; // students who come by other transport, or stay in the hostel: not a bus
  return b && b.school_trips === false && b.model ? b.model : `Bus ${no}`;
}

// the short form for a badge: the number of a bus, the model of a car, auto or van
const busShort = (no) => { const n = busName(no); return n.startsWith('Bus ') ? String(no) : n; };

async function getLists(force = false) {
  // "force" used to fetch the lists on every page; now they are fetched again only after a save or when a minute old (the lists rarely change)
  if (!listsCache || (force && Date.now() - listsAge > LISTS_FRESH_MS)) { listsCache = await api('/api/lists'); listsAge = Date.now(); }
  return listsCache;
}

// Enter a bill has two tabs: a bus repair bill and a tyre repair bill.
const billTabs = (active) => `<nav class="rtabs" aria-label="Bills">${[['new', 'Bus repair bill'], ['tyrebill', 'Tyre repair bill']].map(([k, l]) => `<a href="#${k}" ${k === active ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;

// Daily report, Tyre report and Repeat repairs live under one "Reports" item in the menu; these tabs move between them.
// Two reports sections: the bus reports (all the earlier reports) and the students report. The bus reports have their own tabs underneath.
const reportTabs = (active) => { const students = ['studentreport', 'feestatus', 'studentdetail', 'admissionreport', 'movementreport'].includes(active); return `${isManager ? `<nav class="rtabs rtabs-main" aria-label="Report sections"><a href="#monthlyyearlyreport" ${!students ? 'aria-current="page"' : ''}>Bus reports</a><a href="#studentreport" ${students ? 'aria-current="page"' : ''}>Students report</a></nav>` : ''}${students ? `<nav class="rtabs" aria-label="Students reports"><a href="#studentreport" ${active === 'studentreport' ? 'aria-current="page"' : ''}>By village</a><a href="#feestatus" ${active === 'feestatus' ? 'aria-current="page"' : ''}>Fee status</a><a href="#studentdetail" ${active === 'studentdetail' ? 'aria-current="page"' : ''}>Detailed report</a>${isManager ? `<a href="#admissionreport" ${active === 'admissionreport' ? 'aria-current="page"' : ''}>Admission report</a><a href="#movementreport" ${active === 'movementreport' ? 'aria-current="page"' : ''}>Movement report</a>` : ''}</nav>` : `<nav class="rtabs" aria-label="Bus reports">${[['monthlyyearlyreport', 'Income / Expense report'], ['fuelreport', 'Fuel & mileage report'], ['latereport', 'Late & extra km report'], ['tyrereport', 'Tyre report'], ['repeats', 'Repeat repairs']].map(([k, l]) => `<a href="#${k}" ${k === active ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`}` };

// ---------- router

const views = { attendance: viewAttendance, drive: () => viewDrive({ api, postJSON, main, esc, toast, getLists, role: userRole, bus: userBus }), approvals: viewApprovals, settings: viewSettings, users: viewUsers, fleet: viewFleet, outpasses: viewOutpasses, outpassprint: viewOutpassPrint, timetable: viewTimetable, charts: viewCharts, studentreport: viewStudentReport, admissionreport: viewAdmissionReport, feestatus: viewFeeStatus, studentdetail: viewStudentDetail, villagefees: viewVillageFees, drivers: viewDrivers, villagestudents: (key) => viewFeeStatus(`${key || ''}!!`), movementreport: viewMovementReport, monthlyyearlyreport: viewMonthlyYearlyReport, fuelreport: viewFuelReport, expensedetail: viewExpenseDetail, incomereport: viewMonthlyYearlyReport, latereport: viewLateReport, bus: viewBus, repeats: viewRepeats, new: viewNew, correct: viewCorrect, buses: viewBuses, import: viewImport, editbus: viewEditBus, changelog: viewChangeLog, tyres: viewTyres, tyrereport: viewTyreReport, tyrebill: viewTyreBill };
// No form of this app posts to the server by itself: if a form is submitted and nothing handled it (for example Enter in a filter), do nothing instead of showing "Cannot POST /".
document.addEventListener('submit', (ev) => { if (!ev.defaultPrevented && !ev.target.getAttribute('action')) ev.preventDefault(); });
const NAV_FOR = { attendance: '#attendance', drive: '#drive', approvals: '#approvals', settings: '#settings', users: '#users', fleet: '#fleet', outpasses: '#outpasses', outpassprint: '#outpasses', timetable: '#timetable', charts: '#charts', studentreport: '#monthlyyearlyreport', admissionreport: '#monthlyyearlyreport', feestatus: '#monthlyyearlyreport', studentdetail: '#monthlyyearlyreport', villagefees: '#villagefees', drivers: '#drivers', villagestudents: '#monthlyyearlyreport', movementreport: '#monthlyyearlyreport', monthlyyearlyreport: '#monthlyyearlyreport', fuelreport: '#monthlyyearlyreport', expensedetail: '#monthlyyearlyreport', incomereport: '#monthlyyearlyreport', latereport: '#monthlyyearlyreport', bus: '#fleet', repeats: '#monthlyyearlyreport', new: '#new', correct: '#new', buses: '#buses', import: '#import', editbus: '#fleet', changelog: '#changelog', tyres: '#tyres', tyrereport: '#monthlyyearlyreport', tyrebill: '#new' };

// Who is logged in. Management sees and edits everything; staff add data; a driver sees only their own bus (see src/permissions.js).
// Until the account is known, assume the least access.
let isManager = false;
let userRole = 'driver';
let userBus = '';
const MANAGER_ONLY = new Set(['fleet', 'charts', 'admissionreport', 'movementreport', 'monthlyyearlyreport', 'fuelreport', 'expensedetail', 'incomereport', 'latereport', 'repeats', 'tyrereport', 'changelog', 'correct', 'editbus', 'approvals', 'settings']); // staff may open Users (see and add), drivers may not
const DRIVER_BLOCKED = new Set(['outpasses', 'outpassprint', 'tyres', 'tyrebill', 'new', 'users', 'villagefees', 'drivers']);
// security and staff in charge each have only their own page(s)
const ROLE_PAGES = { security: ['outpasses', 'outpassprint'], staff_in_charge: ['timetable', 'attendance'] };
const pageAllowed = (name) => Boolean(views[name]) && (ROLE_PAGES[userRole] ? ROLE_PAGES[userRole].includes(name) : isManager || (!MANAGER_ONLY.has(name) && !(userRole === 'driver' && DRIVER_BLOCKED.has(name)) && !(userRole === 'staff' && name === 'drive')));

async function router() {
  const [name, arg] = location.hash.slice(1).split('/');
  const home = isManager ? 'fleet' : ROLE_PAGES[userRole] ? ROLE_PAGES[userRole][0] : userRole === 'driver' ? 'drive' : 'buses'; // a driver starts on the trip screen
  const view = pageAllowed(name) ? name : home;
  if (view !== name && name) history.replaceState(null, '', `#${home}`); // a page this login may not open sends it to its own home
  const navTarget = view === 'bus' && !isManager ? '#buses' : !isManager && ['studentreport', 'feestatus', 'villagestudents', 'studentdetail'].includes(view) ? '#studentreport' : NAV_FOR[view];
  $$('.nav button').forEach((b) => b.toggleAttribute('aria-current', b.dataset.go === navTarget));
  $$('.nav button[aria-current]').forEach((b) => b.setAttribute('aria-current', 'page'));
  const thisNav = ++navId;
  $('#tip').hidden = true; // the page under the pointer is replaced, so its mouseleave never fires
  main.innerHTML = '<p class="loading">Loading…</p>';
  try {
    if (!listsCache) await getLists().catch(() => {}); // the names of the vehicles, for busName()
    await views[view](arg ? decodeURIComponent(arg) : undefined);
  } catch (err) {
    if (err instanceof StaleView || thisNav !== navId) return; // the user has already moved on
    main.innerHTML = `<div class="topbar"><h1>Something went wrong</h1></div><div class="error">${esc(err.message)}</div>`;
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', router);

// Show whose logbook this is: the organisation in the sidebar and the tab title, the signed-in user and a Log out link.
// (Plain fetch, not api(): this runs once at start and must not be dropped when the first page loads.)
async function showAccount() {
  try {
    const res = await fetch('/api/account', { credentials: 'same-origin' });
    if (!res.ok) return;
    const account = await res.json();
    userRole = account.role || 'driver';
    isManager = userRole === 'management';
    userBus = account.bus_no || '';
    document.body.classList.toggle('is-manager', isManager);
    document.body.classList.toggle('is-staff', userRole === 'staff');
    document.body.classList.toggle('is-security', userRole === 'security');
    document.body.classList.toggle('is-incharge', userRole === 'staff_in_charge');
    // the sidebar shows only the pages this login may open
    $$('.nav button').forEach((b) => {
      const name = (b.dataset.go || '').slice(1);
      b.style.display = (b.dataset.only === 'staff' ? userRole === 'staff' : name === 'approvals' ? isManager : pageAllowed(name)) ? '' : 'none';
    });
    $$('.nav-group').forEach((g) => { g.hidden = !$$('button', g).some((b) => b.style.display !== 'none'); }); // a heading with nothing under it is hidden
    if (isManager) setApprovalBadge(account.pending_approvals || 0);
    $('.brand span').textContent = account.organisation || 'Transport office';
    if (account.organisation) document.title = `${account.organisation} · JourneyHub`;
    const foot = $('#foot');
    foot.textContent = '';
    const who = document.createElement('div');
    who.textContent = account.name || account.identifier || account.email;
    const roleLine = document.createElement('div');
    roleLine.className = 'hint';
    roleLine.textContent = { management: 'Management', staff: 'Admin staff', security: 'Security', staff_in_charge: 'Staff in charge', driver: 'Driver' }[userRole] || '';
    const out = document.createElement('a');
    out.href = '#';
    out.textContent = 'Log out';
    const logOut = async (e) => {
      e.preventDefault();
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
      window.location.href = '/login.html';
    };
    out.addEventListener('click', logOut);
    // on a phone the top bar is one row (menu, name, Log out) and who is logged in is the first line of the menu
    $('#mlogout').addEventListener('click', logOut);
    $('#nav-user').textContent = `${who.textContent} · ${roleLine.textContent}`;
    const info = document.createElement('div'); // the name with the role under it
    info.className = 'who';
    info.append(who, roleLine);
    foot.append(info, out);
  } catch {
    $('.brand span').textContent = 'Transport office';
  } finally {
    document.body.classList.toggle('booting', false); // the sidebar can show now that it is known what to show
  }
}
const accountReady = showAccount();
// The phone menu: the burger button opens the list of pages; choosing a page, tapping outside it or pressing Escape closes it.
{
  const setNav = (open) => { document.body.classList.toggle('nav-open', open); $('#burger').setAttribute('aria-expanded', String(open)); };
  $('#burger').addEventListener('click', () => setNav(!document.body.classList.contains('nav-open')));
  $('#nav').addEventListener('click', (e) => { if (e.target.closest('button')) setNav(false); });
  document.addEventListener('click', (e) => { if (document.body.classList.contains('nav-open') && !e.target.closest('.side')) setNav(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNav(false); });
}
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) { location.hash = go.dataset.go; }
});

// ---------- Fleet

function serviceCell(s, status) {
  if (s.state === 'unknown') return '<div class="svc"><div class="bar"><span style="width:0"></span></div><small>No service recorded yet</small></div>';
  const pct = Math.min(100, Math.round((s.progress || 0) * 100));
  const cls = status === 'In workshop' || s.state === 'overdue' ? 'crit' : s.state === 'due' ? 'warn' : '';
  const parts = [];
  if (s.kmLeft !== null) parts.push(`${s.kmLeft.toLocaleString('en-IN')} km`);
  parts.push(`${s.daysLeft} days`);
  let text;
  if (s.state === 'overdue') {
    const over = [];
    if (s.kmLeft !== null && s.kmLeft < 0) over.push(`${(-s.kmLeft).toLocaleString('en-IN')} km`);
    if (s.daysLeft < 0) over.push(`${-s.daysLeft} day${s.daysLeft === -1 ? '' : 's'}`);
    text = `Overdue by ${over.join(' and ') || '0 days'}`;
  } else text = s.state === 'due' ? `Due in ${parts.join(' or ')}` : `${parts.join(' or ')} to go`;
  return `<div class="svc"><div class="bar"><span class="${cls}" style="width:${pct}%"></span></div><small>${esc(text)}</small></div>`;
}

async function viewFleet() {
  const d = await api('/api/fleet');
  const head = `<div class="topbar"><div><h1>Fleet today</h1><p class="sub">${fullDate(d.today)} · click a bus to open its full history</p></div>
    <div class="head-actions"><a class="btn" href="#new">Enter a bill</a></div></div>`;
  if (!d.buses.length) {
    main.innerHTML = `${head}<div class="panel empty"><b>No buses yet</b><span>Add your buses first, then enter bills against them.</span><a class="btn" href="#buses">Add buses</a></div>`;
    return;
  }
  const s = d.summary;
  main.innerHTML = `${head}
    <div class="strip">
      <div><div class="n">${s.onRoute}</div><div class="d">On route</div></div>
      <div><div class="n" style="color:var(--crit)">${s.inWorkshop}</div><div class="d">In workshop</div></div>
      <div><div class="n" style="color:var(--warn)">${s.dueSoon}</div><div class="d">Service due or overdue</div></div>
      <div><div class="n">${s.repairs12}</div><div class="d">Repairs in last 12 months</div></div>
      <div><div class="n">${inr(s.spendYear)}</div><div class="d" title="Academic year ${esc(s.year)}: 1 April to 31 March">Total spent this academic year, all expenses</div></div>
    </div>
    <div class="panel">
      <div class="panel-h"><h2>All buses</h2><span class="hint" title="Academic year ${esc(s.year)}: 1 April to 31 March">This academic year's spending: Fuel = diesel and petrol · Driver = driver and cleaner salary and beta · Bus = everything else · Mileage = km per litre at the last full-tank fill (red below the bus's lowest mileage) · last and next service are on the Buses page</span></div>
      <div class="tbl-wrap"><table class="fleet">
        <thead><tr><th>Bus</th><th>Route</th><th>Tyre changes</th><th title="Diesel and petrol bought in the academic year ${esc(s.year)} (1 April to 31 March)">Fuel expense</th><th title="Kilometres per litre at the bus's last full-tank fill (the km since the previous full tank ÷ the litres put in), from the odometer readings on the fuel records. Green: ${esc(d.mileage_bands.good)} or more · orange: ${esc(d.mileage_bands.average)} to ${esc(d.mileage_bands.good)} · red: under ${esc(d.mileage_bands.average)}">Mileage</th><th title="Everything else spent on the bus in the academic year ${esc(s.year)} (1 April to 31 March): repairs, services, tyres, insurance, tax, tolls and other costs">Bus expense</th><th title="Driver and cleaner salary and beta in the academic year ${esc(s.year)} (1 April to 31 March)">Driver expense</th><th title="Academic year: everything spent on the bus in the academic year ${esc(s.year)} (1 April to 31 March) ÷ the students on the bus (from its timetable)">Cost / student · current academic year</th><th>Repairs · 12 mo</th><th>Watch</th></tr></thead>
        <tbody>${d.buses.map((b) => `
          <tr data-go="#bus/${encodeURIComponent(b.bus_no)}" tabindex="0">
            <td><span class="busno">${esc(busShort(b.bus_no))}</span></td>
            <td>${esc(b.route || '—')}<div class="route">${esc([b.make_model, b.year, b.seats ? `${b.seats} seater` : ''].filter(Boolean).join(' · '))}</div><div class="route-status">${pill(b.status)}</div></td>
            <td class="mono">${b.tyre_changes}</td>
            <td class="mono">${inr(b.fuel_expense)}</td>
            <td>${mileagePill(b)}</td>
            <td class="mono">${inr(b.bus_expense)}</td>
            <td class="mono">${inr(b.driver_expense)}</td>
            <td class="mono">${b.cost_per_student === '' ? '<span class="hint">—</span>' : inr(b.cost_per_student)}<div class="hint">${b.students ? `${inr(b.spent_year)} ÷ ${b.students} students` : 'no students in the timetable'}</div></td>
            <td class="mono">${b.repairs12}</td>
            <td>${b.watch.length ? `<span class="flag">${REPEAT_ICON}${esc(b.watch[0])}</span>` : '<span class="hint">—</span>'}</td>
          </tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  $$('tbody tr[data-go]', main).forEach((tr) => tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') location.hash = tr.dataset.go; }));
}

// Fleet page: a bus's mileage as a green / orange / red pill (≈ when it is an estimate), or a dash with no odometer readings
const MILEAGE_PILL = { good: ['ok', 'Good'], average: ['warn', 'Average'], bad: ['crit', 'Poor'] };
const mileagePill = (b) => {
  if (b.mileage === '' || !b.mileage_band) return '<span class="hint" title="Needs odometer readings on the fuel records">—</span>';
  const [cls, label] = MILEAGE_PILL[b.mileage_band];
  return `<span class="pill ${cls}" title="${label}: ${b.mileage} km per litre at the last full-tank fill${b.min_mileage ? ` · this bus's lowest is ${b.min_mileage}` : ''}${b.mileage_date ? ` (${b.mileage_date})` : ''}${b.mileage_estimated ? ' (an estimate: the tank was not marked full at both readings)' : ''}"><i></i>${b.mileage_estimated ? '≈ ' : ''}${b.mileage} km/L</span>${b.mileage_date ? `<div class="hint">${monthLabel(b.mileage_date.slice(0, 7))}</div>` : ''}`; // the month of the fill the figure comes from
};

// ---------- Outpasses: permission for a vehicle to go out; print one or save it as a PDF with the browser

const outpassStatus = (p) => (p.status === 'Returned' ? ['ok', 'Returned'] : p.overdue ? ['crit', 'Overdue'] : ['warn', 'Out']);

async function viewOutpasses() {
  const [passes, lists] = await Promise.all([api('/api/outpasses'), getLists(true)]);
  const rowHtml = (p) => {
    const [cls, label] = outpassStatus(p);
    return `<tr>
      <td>${fullDate(p.out_date)}<div class="hint">${esc(p.out_time)} · ${esc(p.pass_no)}</div></td>
      <td>${esc(p.vehicle || '—')}</td>
      <td>${fullDate(p.return_date)}<div class="hint">${p.return_time ? esc(p.return_time) : 'time not set'}</div></td>
      <td class="op-reason">${esc(p.reason)}</td>
      <td><span class="pill ${cls}"><i></i>${label}</span>${p.status === 'Returned' && p.returned_at ? `<div class="hint">back ${esc(p.returned_at.slice(0, 10) === p.out_date ? p.returned_at.slice(11) : `${fullDate(p.returned_at.slice(0, 10))} ${p.returned_at.slice(11)}`)}</div>` : ''}</td>
      <td class="tt-acts"><button type="button" class="btn ghost" data-print="${esc(p.outpass_id)}">Print</button>${p.status === 'Out' ? ` <button type="button" class="btn ghost op-return" data-return="${esc(p.outpass_id)}">Mark returned</button>` : ''}
        <button type="button" class="icon-btn mgr-only" data-edit="${esc(p.outpass_id)}" aria-label="Edit ${esc(p.pass_no)}" title="Edit">${ICON_EDIT}</button><button type="button" class="icon-btn danger mgr-only" data-del="${esc(p.outpass_id)}" aria-label="Delete ${esc(p.pass_no)}" title="Delete">${ICON_TRASH}</button></td>
    </tr>`;
  };
  const stillOut = passes.filter((p) => p.status === 'Out').length;
  main.innerHTML = `
    <div class="topbar"><div><h1>Outpasses</h1><p class="sub">Manage your transport outpasses</p></div></div>
    <div class="panel report-panel">
      <div class="op-bar"><button class="btn" type="button" id="op-add">Add outpass</button>
        <span class="hint">Create an outpass for a vehicle going out, then print it or save it as a PDF using your browser.${stillOut ? ` · ${stillOut} still out` : ''}</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date / out</th><th>Vehicle</th><th>Expected return</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>${passes.map(rowHtml).join('') || '<tr><td colspan="6" class="hint">No outpasses yet. Press “Add outpass” to create the first one.</td></tr>'}</tbody></table></div>
    </div>`;

  const openDialog = (p = null) => {
    const now = new Date();
    const today = now.toLocaleDateString('en-CA');
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    dlg.innerHTML = `<form id="op-form" novalidate><h2>${p ? `Edit outpass ${esc(p.pass_no)}` : 'Add outpass'}</h2>
      <div class="error" id="op-error" hidden></div>
      <div class="dlg-grid">
        <div class="field"><label for="op-date">Date</label><input id="op-date" type="date" value="${esc(p?.out_date || today)}" required></div>
        <div class="field"><label for="op-out">Departure time</label><input id="op-out" type="time" value="${esc(p?.out_time || now.toTimeString().slice(0, 5))}" required></div>
        <div class="field"><label for="op-bus">School vehicle (optional)</label><select id="op-bus"><option value="">No school vehicle / other vehicle</option>${lists.buses.map((b) => `<option value="${esc(b.bus_no)}" ${p?.bus_no === b.bus_no ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select></div>
        <div class="field"><label for="op-other">Other vehicle registration (optional)</label><input id="op-other" maxlength="30" autocomplete="off" value="${esc(p?.other_vehicle || '')}"></div>
        <div class="field"><label for="op-rdate">Expected return date</label><input id="op-rdate" type="date" value="${esc(p?.return_date || today)}" required></div>
        <div class="field"><label for="op-rtime">Expected return time</label><input id="op-rtime" type="time" value="${esc(p?.return_time || '')}"></div>
        <div class="field full"><label for="op-reason">Reason</label><textarea id="op-reason" rows="4" maxlength="500" required>${esc(p?.reason || '')}</textarea></div>
      </div>
      <div class="btns"><button class="btn ghost" type="button" id="op-close">Close</button><button class="btn" type="submit" id="op-save">Save</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    $('#op-close', dlg).addEventListener('click', () => dlg.close());
    // choosing a school vehicle clears the other-vehicle box and the other way round: a pass has one vehicle
    $('#op-bus', dlg).addEventListener('change', (e) => { if (e.target.value) $('#op-other', dlg).value = ''; });
    $('#op-other', dlg).addEventListener('input', (e) => { if (e.target.value) $('#op-bus', dlg).value = ''; });
    $('#op-form', dlg).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const body = { out_date: $('#op-date', dlg).value, out_time: $('#op-out', dlg).value, bus_no: $('#op-bus', dlg).value, other_vehicle: $('#op-other', dlg).value, return_date: $('#op-rdate', dlg).value, return_time: $('#op-rtime', dlg).value, reason: $('#op-reason', dlg).value };
      $('#op-save', dlg).disabled = true;
      try {
        if (p) { const r = await putJSON(`/api/outpasses/${encodeURIComponent(p.outpass_id)}`, body); toast(r.changed ? 'Outpass saved.' : 'Nothing was changed.'); }
        else { const r = await postJSON('/api/outpasses', body); toast(`Outpass ${r.pass_no} saved.`); }
        dlg.close();
        router();
      } catch (err) {
        $('#op-error', dlg).textContent = err.message;
        $('#op-error', dlg).hidden = false;
        $('#op-save', dlg).disabled = false;
      }
    });
    dlg.showModal();
    $(p ? '#op-reason' : '#op-bus', dlg).focus();
  };
  const find = (id) => passes.find((x) => x.outpass_id === id);
  $('#op-add').addEventListener('click', () => openDialog());
  $$('[data-edit]').forEach((b) => b.addEventListener('click', () => openDialog(find(b.dataset.edit))));
  $$('[data-print]').forEach((b) => b.addEventListener('click', () => { location.hash = `#outpassprint/${encodeURIComponent(b.dataset.print)}`; }));
  $$('[data-return]').forEach((b) => b.addEventListener('click', async () => {
    const p = find(b.dataset.return);
    if (!confirm(`Mark ${p.pass_no} as returned now?`)) return;
    try {
      await postJSON(`/api/outpasses/${encodeURIComponent(p.outpass_id)}/return`, {});
      toast(`${p.pass_no} marked as returned.`);
      router();
    } catch (err) {
      toast(err.message);
    }
  }));
  $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const p = find(b.dataset.del);
    if (!confirm(`Delete outpass ${p.pass_no} (${fullDate(p.out_date)})?`)) return;
    try {
      await api(`/api/outpasses/${encodeURIComponent(p.outpass_id)}`, { method: 'DELETE' });
      toast('Outpass deleted.');
      router();
    } catch (err) {
      toast(err.message);
    }
  }));
}

// The page that is printed (or saved as a PDF from the browser's print window): one outpass on its own.
async function viewOutpassPrint(id = '') {
  const [passes, account] = await Promise.all([api('/api/outpasses'), api('/api/account')]);
  const p = passes.find((x) => x.outpass_id === id);
  if (!p) { main.innerHTML = '<div class="topbar"><h1>Outpass not found</h1></div><p><a href="#outpasses">← Back to the outpasses</a></p>'; return; }
  const [, label] = outpassStatus(p);
  const row = (k, v) => `<div class="slip-row"><span>${k}</span><b>${v}</b></div>`;
  main.innerHTML = `
    <div class="topbar no-print"><div><h1>Print outpass ${esc(p.pass_no)}</h1><p class="sub"><a href="#outpasses">← Back to the outpasses</a></p></div>
      <button class="btn" type="button" id="op-print">Print / Save as PDF</button></div>
    <p class="hint no-print">In the print window choose “Save as PDF” as the destination to keep a copy.</p>
    <div class="slip">
      <div class="slip-head"><div><div class="slip-org">${esc(account.organisation || 'Transport office')}</div><h2>OUTPASS</h2></div><div class="slip-no">${esc(p.pass_no)}<small>${esc(label)}</small></div></div>
      ${row('Date', esc(fullDate(p.out_date)))}
      ${row('Departure time', esc(p.out_time))}
      ${row('Vehicle', esc(p.vehicle || 'Not specified'))}
      ${row('Expected return', `${esc(fullDate(p.return_date))}${p.return_time ? `, ${esc(p.return_time)}` : ''}`)}
      ${p.status === 'Returned' && p.returned_at ? row('Returned', `${esc(fullDate(p.returned_at.slice(0, 10)))}, ${esc(p.returned_at.slice(11))}`) : ''}
      <div class="slip-reason"><span>Reason</span><p>${esc(p.reason)}</p></div>
      <div class="slip-sign"><div><i></i>Issued by</div><div><i></i>Approved by</div><div><i></i>Gate / security</div></div>
    </div>`;
  $('#op-print').addEventListener('click', () => window.print());
}

// ---------- Timetable: each bus's stops with pickup time, drop time and students

const ICON_EDIT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 4l6 6L9 21H3v-6z"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';

async function viewTimetable(busNo = '') {
  const lists = await getLists(true);
  if (!lists.buses.length) { main.innerHTML = userRole === 'driver' ? noBusHtml() : '<div class="topbar"><h1>Timetable</h1></div><p class="hint">Add a bus first.</p>'; return; }
  const buses = lists.buses.filter((b) => b.school_trips !== false); // cars, autos and vans with no route are left out
  if (!buses.length) { main.innerHTML = '<div class="topbar"><h1>Timetable</h1></div><p class="hint">No bus runs school trips yet.</p>'; return; }
  const bus = buses.some((b) => b.bus_no === busNo) ? busNo : buses[0].bus_no;
  const tt = await api(`/api/buses/${encodeURIComponent(bus)}/timetable`);
  const kmLabel = (v) => (v === '' ? '—' : `${Number(v).toLocaleString('en-IN')} km`);
  const rowHtml = (x) => `<tr data-stop="${esc(x.stop_id)}" data-text="${esc(`${x.stop} ${x.village || ''}`.toLowerCase())}">
        <td>${x.stop_order}</td><td>${esc(x.stop)}</td><td>${esc(x.village || '—')}</td><td class="mono"><b>${esc(x.pickup_time || '—')}</b></td><td class="mono"><b>${esc(x.drop_time || '—')}</b></td><td class="mono">${x.students === '' ? '—' : x.students}</td>
        <td>${x.latitude === '' ? '<span class="hint">not set</span>' : `<a href="https://www.google.com/maps?q=${x.latitude},${x.longitude}" target="_blank" rel="noopener" title="${x.latitude}, ${x.longitude} · ${x.radius_m} m">On map</a>`}</td>
        <td class="tt-acts tt-loc"><button type="button" class="icon-btn" data-edit="${esc(x.stop_id)}" aria-label="Edit ${esc(x.stop)}" title="Edit">${ICON_EDIT}</button><button type="button" class="icon-btn danger mgr-only" data-del="${esc(x.stop_id)}" aria-label="Delete ${esc(x.stop)}" title="Delete">${ICON_TRASH}</button></td>
      </tr>`;
  const isLate = (t) => t.trip_kind === 'Late evening';
  const tripTitle = (t) => (isLate(t) ? `Late evening trip${t.late_time ? ` (${clock12(t.late_time)})` : ''}` : `Trip ${t.trip_number}`);
  const tripHtml = (t) => `<div class="panel report-panel tt-trip" data-trip="${t.trip_number}">
      <div class="panel-h"><div><h2>${esc(tripTitle(t))}</h2>
        <p class="hint tt-km">${isLate(t) ? 'For the students of the late evening classes: the stops are in the order the bus visits them · ' : `Morning trip total: <b>${kmLabel(t.morning_km)}</b> · `}Evening trip total: <b>${kmLabel(t.evening_km)}</b> · ${t.stops.length} stop${t.stops.length === 1 ? '' : 's'} · ${t.students.toLocaleString('en-IN')} students</p></div>
        <span class="tt-trip-acts tt-edit"><button type="button" class="btn ghost" data-km="${t.trip_number}">${isLate(t) ? 'Edit km and time' : 'Edit km'}</button> <button type="button" class="btn ghost" data-add-to="${t.trip_number}">+ Add stop</button> <button type="button" class="btn ghost danger mgr-only" data-del-trip="${t.trip_number}">Delete trip</button></span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Order</th><th>Stop</th><th>Village</th><th>Morning pickup time</th><th>Evening drop time</th><th>Students</th><th>Location</th><th class="tt-loc">Actions</th></tr></thead>
      <tbody>${t.stops.map(rowHtml).join('') || '<tr><td colspan="8" class="hint">No stops in this trip yet.</td></tr>'}</tbody></table></div>
    </div>`;

  main.innerHTML = `
    <div class="topbar"><div><h1>Timetable</h1><p class="sub">The trips of each bus: their stops with morning pickup time, evening drop time and students, and the km of each trip</p></div></div>
    <div class="panel tt-head"><div class="fgroup"><label for="tt-bus">Bus</label><select id="tt-bus">${buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === bus ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select></div>
      <span class="hint">${[['Driver', tt.driver_name], ['Cleaner', tt.cleaner_name], ['In-charge', tt.incharge_name]].filter(([, n]) => n).map(([l, n]) => `${l}: <b>${esc(n)}</b> · `).join('')}${tt.trips.length} trip${tt.trips.length === 1 ? '' : 's'} · ${tt.stop_count} stop${tt.stop_count === 1 ? '' : 's'} · ${tt.total_students.toLocaleString('en-IN')} students</span></div>
    <div class="tt-bar"><input type="search" id="tt-search" placeholder="Search stops…" aria-label="Search stops"><button class="btn tt-edit" type="button" id="tt-add">+ Add stop</button>${tt.trips.some(isLate) ? '' : ' <button class="btn ghost tt-edit" type="button" id="tt-late">+ Late evening trip</button>'}</div>
    <div id="tt-form-slot"></div>
    ${tt.trips.map(tripHtml).join('') || '<div class="panel report-panel"><p class="hint" style="padding:14px">No stops yet. Press “+ Add stop” to start this bus\'s timetable.</p></div>'}`;

  $('#tt-bus').addEventListener('change', (e) => { location.hash = `#timetable/${encodeURIComponent(e.target.value)}`; });
  $('#tt-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$('.tt-trip tr[data-stop]').forEach((tr) => { tr.hidden = Boolean(q) && !tr.dataset.text.includes(q); });
  });

  const slot = $('#tt-form-slot');
  const tripOptions = (selected) => [...tt.trips.map((t) => [t.trip_number, tripTitle(t)]), ['new', 'New trip']]
    .map(([v, l]) => `<option value="${v}" ${String(v) === String(selected) ? 'selected' : ''}>${l}</option>`).join('');
  const nextOrderIn = (trip) => (tt.trips.find((t) => t.trip_number === Number(trip))?.stops.length || 0) + 1;
  const openForm = (x = null, trip = null) => {
    const chosen = x ? x.trip_number : (trip ?? tt.trips.at(-1)?.trip_number ?? 'new');
    slot.innerHTML = `<form class="panel trip-form" id="tt-form" novalidate style="padding:14px;margin-bottom:14px">
      <div class="full"><b>${x ? `Edit stop · ${esc(x.stop)}` : 'Add a stop'}</b></div>
      <div class="error full" id="tt-error" hidden></div>
      <div class="field"><label for="tt-trip">Trip</label><select id="tt-trip">${tripOptions(chosen)}</select></div>
      <div class="field"><label for="tt-order">Order in the trip</label><input id="tt-order" type="number" min="1" step="1" value="${x ? x.stop_order : nextOrderIn(chosen)}"></div>
      <div class="field"><label for="tt-stop">Stop<span class="req">*</span></label><input id="tt-stop" maxlength="80" value="${esc(x?.stop || '')}" required></div>
      <div class="field"><label for="tt-village">Village</label><input id="tt-village" maxlength="80" value="${esc(x?.village || '')}"></div>
      <div class="field"><label for="tt-pick">Morning pickup time</label><input id="tt-pick" type="time" value="${esc(x?.pickup_time || '')}"></div>
      <div class="field"><label for="tt-drop">Evening drop time</label><input id="tt-drop" type="time" value="${esc(x?.drop_time || '')}"></div>
      <div class="field"><label for="tt-students">Students</label><input id="tt-students" type="number" min="0" max="500" step="1" value="${esc(x?.students ?? '')}"></div>
      <div class="full tt-loc"><b>Location of the stop</b> <span class="hint">Stand at the stop and press the button. The driver's app uses it to know when the bus arrives and leaves.</span>
        <div class="tt-loc-row">
          <div class="field"><label for="tt-lat">Latitude</label><input id="tt-lat" inputmode="decimal" value="${esc(x?.latitude ?? '')}"></div>
          <div class="field"><label for="tt-lng">Longitude</label><input id="tt-lng" inputmode="decimal" value="${esc(x?.longitude ?? '')}"></div>
          <div class="field"><label for="tt-rad">Radius (metres)</label><input id="tt-rad" type="number" min="20" max="1000" step="10" value="${esc(x?.radius_m || 100)}"></div>
          <div class="field"><label>&nbsp;</label><button class="btn ghost" type="button" id="tt-here">Use my current location</button></div>
        </div>
        <p class="hint" id="tt-loc-note" aria-live="polite"></p></div>
      <div class="btns full"><button class="btn" type="submit">${x ? 'Save stop' : 'Add stop'}</button> <button class="btn ghost" type="button" id="tt-cancel">Cancel</button></div>
    </form>`;
    // a staff in charge changes only the location: the other boxes are shown but locked
    const onlyLocation = userRole === 'staff_in_charge';
    if (onlyLocation) {
      $$('#tt-form input, #tt-form select').forEach((el) => { if (!['tt-lat', 'tt-lng', 'tt-rad'].includes(el.id)) el.disabled = true; });
      $('#tt-error').insertAdjacentHTML('beforebegin', '<div class="hint full">You can change only the location of the stop.</div>');
      $('#tt-lat').focus();
    } else $('#tt-stop').focus();
    if (!x) $('#tt-trip').addEventListener('change', (e) => { $('#tt-order').value = nextOrderIn(e.target.value); });
    $('#tt-cancel').addEventListener('click', () => { slot.innerHTML = ''; });
    $('#tt-here').addEventListener('click', () => {
      const note = $('#tt-loc-note');
      if (!navigator.geolocation) { note.textContent = 'This browser cannot give a location. Type the latitude and longitude instead.'; return; }
      note.textContent = 'Finding your location…';
      navigator.geolocation.getCurrentPosition((pos) => {
        $('#tt-lat').value = pos.coords.latitude.toFixed(6);
        $('#tt-lng').value = pos.coords.longitude.toFixed(6);
        note.textContent = `Location set (accurate to about ${Math.round(pos.coords.accuracy)} m).${pos.coords.accuracy > 50 ? ' That is rough. Move into the open and press the button again for a better reading.' : ''}`;
      }, (err) => { note.textContent = err.code === 1 ? 'Location is blocked. Allow location for this site in the browser settings.' : 'The location could not be read. Try again in the open.'; }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
    $('#tt-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const body = { trip_number: $('#tt-trip').value, stop: $('#tt-stop').value, village: $('#tt-village').value, stop_order: $('#tt-order').value, pickup_time: $('#tt-pick').value, drop_time: $('#tt-drop').value, students: $('#tt-students').value, latitude: $('#tt-lat').value, longitude: $('#tt-lng').value, radius_m: $('#tt-rad').value };
      try {
        if (x) { const r = onlyLocation ? await putJSON(`/api/stops/${encodeURIComponent(x.stop_id)}/location`, { latitude: body.latitude, longitude: body.longitude, radius_m: body.radius_m }) : await putJSON(`/api/stops/${encodeURIComponent(x.stop_id)}`, body); toast(r.changed ? 'Stop saved.' : 'Nothing was changed.'); }
        else { await postJSON(`/api/buses/${encodeURIComponent(tt.bus_no)}/stops`, body); toast('Stop added.'); }
        router();
      } catch (err) {
        $('#tt-error').textContent = err.message;
        $('#tt-error').hidden = false;
      }
    });
    window.scrollTo(0, 0);
  };
  const openKmForm = (t) => {
    slot.innerHTML = `<form class="panel trip-form" id="km-form" novalidate style="padding:14px;margin-bottom:14px">
      <div class="full"><b>Km of Trip ${t.trip_number}</b> <span class="hint">The total km of the whole trip, not of one stop</span></div>
      <div class="error full" id="km-error" hidden></div>
      ${isLate(t) ? `<div class="field"><label for="km-late">Leaves school at</label><input id="km-late" type="time" value="${esc(t.late_time)}"></div>` : `<div class="field"><label for="km-morning">Morning trip total (km)</label><input id="km-morning" type="number" min="0" max="1000" step="0.1" value="${esc(t.morning_km)}"></div>`}
      <div class="field"><label for="km-evening">Evening trip total (km)</label><input id="km-evening" type="number" min="0" max="1000" step="0.1" value="${esc(t.evening_km)}"></div>
      <div class="btns full"><button class="btn" type="submit">Save km</button> <button class="btn ghost" type="button" id="km-cancel">Cancel</button></div>
    </form>`;
    ($('#km-morning') || $('#km-late')).focus();
    $('#km-cancel').addEventListener('click', () => { slot.innerHTML = ''; });
    $('#km-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const r = await putJSON(`/api/buses/${encodeURIComponent(tt.bus_no)}/trips/${t.trip_number}/km`, { morning_km: $('#km-morning')?.value ?? '', evening_km: $('#km-evening').value, ...($('#km-late') ? { late_time: $('#km-late').value } : {}) });
        toast(r.changed ? 'Km saved.' : 'Nothing was changed.');
        router();
      } catch (err) {
        $('#km-error').textContent = err.message;
        $('#km-error').hidden = false;
      }
    });
    window.scrollTo(0, 0);
  };
  const tripOf = (n) => tt.trips.find((t) => t.trip_number === Number(n));
  $('#tt-add').addEventListener('click', () => openForm());
  // the late evening trip: an extra evening-only trip for the students of the late evening classes (Settings), with its own stops
  $('#tt-late')?.addEventListener('click', () => {
    slot.innerHTML = `<form class="panel trip-form" id="late-form" novalidate style="padding:14px;margin-bottom:14px">
      <div class="full"><b>Add the late evening trip of this bus</b> <span class="hint">An extra trip home for some classes. Add its stops afterwards with + Add stop on its card.</span></div>
      <div class="error full" id="late-error" hidden></div>
      <div class="field"><label for="late-time">Leaves school at</label><input id="late-time" type="time" value="18:30"></div>
      <div class="field"><label for="late-km">Trip total (km)</label><input id="late-km" type="number" min="0" max="1000" step="0.1"></div>
      <div class="btns full"><button class="btn" type="submit">Add trip</button> <button class="btn ghost" type="button" id="late-cancel">Cancel</button></div>
    </form>`;
    $('#late-time').focus();
    $('#late-cancel').addEventListener('click', () => { slot.innerHTML = ''; });
    $('#late-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try { await postJSON(`/api/buses/${encodeURIComponent(tt.bus_no)}/late-trip`, { late_time: $('#late-time').value, evening_km: $('#late-km').value }); toast('Late evening trip added. Add its stops with + Add stop.'); router(); }
      catch (err) { $('#late-error').textContent = err.message; $('#late-error').hidden = false; }
    });
  });
  $$('[data-add-to]').forEach((b) => b.addEventListener('click', () => openForm(null, Number(b.dataset.addTo))));
  $$('[data-km]').forEach((b) => b.addEventListener('click', () => openKmForm(tripOf(b.dataset.km))));
  $$('[data-edit]').forEach((b) => b.addEventListener('click', () => openForm(tt.trips.flatMap((t) => t.stops).find((x) => x.stop_id === b.dataset.edit))));
  $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const x = tt.trips.flatMap((t) => t.stops).find((y) => y.stop_id === b.dataset.del);
    if (!confirm(`Delete the stop "${x.stop}" from Trip ${x.trip_number} of ${busName(tt.bus_no)}?`)) return;
    try {
      await api(`/api/stops/${encodeURIComponent(x.stop_id)}`, { method: 'DELETE' });
      toast('Stop deleted.');
      router();
    } catch (err) {
      toast(err.message);
    }
  }));
  $$('[data-del-trip]').forEach((b) => b.addEventListener('click', async () => {
    const t = tripOf(b.dataset.delTrip);
    if (!confirm(`Delete Trip ${t.trip_number} of ${busName(tt.bus_no)} with its ${t.stops.length} stop${t.stops.length === 1 ? '' : 's'} and km? The later trips move up one number.`)) return;
    try {
      await api(`/api/buses/${encodeURIComponent(tt.bus_no)}/trips/${t.trip_number}`, { method: 'DELETE' });
      toast(`Trip ${t.trip_number} deleted.`);
      router();
    } catch (err) {
      toast(err.message);
    }
  }));
}

// ---------- Charts: monthly expenses per bus, and one bus's expenses by category

const CHART_COLORS = ['#2F6FDE', '#E8743B', '#1F9D6B', '#B5469B', '#D9A400', '#17A2B8', '#8A5A2B', '#6C7A89', '#C0392B', '#5B4FCF'];
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function pieSvg(slices) {
  const total = slices.reduce((a, x) => a + x.value, 0);
  const r = 90;
  const point = (angle) => [100 + r * Math.sin(angle), 100 - r * Math.cos(angle)];
  if (slices.length === 1) return `<svg viewBox="0 0 200 200" class="pie" role="img"><circle cx="100" cy="100" r="${r}" fill="${slices[0].color}"><title>${esc(slices[0].label)} ${inr(slices[0].value)} (100%)</title></circle></svg>`;
  let start = 0;
  const paths = slices.map((x) => {
    const end = start + (x.value / total) * 2 * Math.PI;
    const [x1, y1] = point(start);
    const [x2, y2] = point(end);
    const d = `M100 100 L${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${end - start > Math.PI ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
    start = end;
    return `<path d="${d}" fill="${x.color}" stroke="var(--surface)" stroke-width="1.5"><title>${esc(x.label)} ${inr(x.value)} (${Math.round((x.value / total) * 100)}%)</title></path>`;
  });
  return `<svg viewBox="0 0 200 200" class="pie" role="img" aria-label="Expenses by category">${paths.join('')}</svg>`;
}

async function viewCharts(arg = '') {
  // hash: view ! year ! month ! bus ! kind ! metric   (view is "monthly" or "yearly"; year and month default to today's; kind "fuel" shows the fuel charts)
  const parts = arg ? arg.split('!') : [];
  if (parts[4] === 'fuel') return viewFuelChart(parts);
  const [viewPart = '', yearPart = '', monthPart = '', busPart = ''] = parts;
  const yearlyView = viewPart === 'yearly';
  const todayDate = new Date().toLocaleDateString('en-CA');
  const month = /^(0?[1-9]|1[0-2])$/.test(monthPart) ? Number(monthPart) : Number(todayDate.slice(5, 7));
  const data = await api(`/api/reports/monthly-expenses?year=${encodeURIComponent(yearPart || acadStart(todayDate))}`);
  const busNos = data.buses.map((b) => b.bus_no);
  const colorOf = (busNo) => CHART_COLORS[busNos.indexOf(busNo) % CHART_COLORS.length];
  const selBus = busNos.includes(busPart) ? busPart : '';
  const periodBuses = yearlyView ? (data.yearly.find((y) => y.year === data.year)?.buses || {}) : (data.months.find((m) => Number(m.month.slice(5, 7)) === month)?.buses || {});
  const periodName = acadName(data.year, month, yearlyView);
  const go = (over = {}) => {
    const v = { view: yearlyView ? 'yearly' : 'monthly', year: data.year, month, bus: '', ...over };
    location.hash = `#charts/${encodeURIComponent(`${v.view}!${v.year}!${v.month}!${v.bus}`)}`;
  };

  // bar chart: buses along the bottom, one bar each
  const W = 960, H = 340, L = 64, T = 22, B = 34;
  const max = Math.max(1, ...busNos.map((n) => periodBuses[n]?.total || 0));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const ticks = [0, 1, 2, 3, 4].map((i) => (top / 4) * i);
  const yOf = (v) => T + (H - T - B) * (1 - v / top);
  const groupW = (W - L - 8) / Math.max(busNos.length, 1);
  const barW = Math.min(56, groupW - 14);
  const short = (v) => (v >= 100000 ? `${+(v / 100000).toFixed(2)}L` : v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(v));
  const bars = busNos.map((n, i) => {
    const v = periodBuses[n]?.total || 0;
    const x = L + i * groupW + (groupW - barW) / 2;
    const dim = selBus && selBus !== n ? 0.3 : 1;
    return `<g class="barwrap" data-bus="${esc(n)}">
      <rect x="${(L + i * groupW).toFixed(1)}" y="${T}" width="${groupW.toFixed(1)}" height="${H - T - B}" fill="transparent"/>
      ${v ? `<rect class="bar" data-bus="${esc(n)}" x="${x.toFixed(1)}" y="${yOf(v).toFixed(1)}" width="${barW.toFixed(1)}" height="${(H - B - yOf(v)).toFixed(1)}" rx="3" fill="${colorOf(n)}" opacity="${dim}" ${selBus === n ? 'stroke="var(--ink)" stroke-width="2"' : ''} tabindex="0" role="button" aria-label="${esc(busName(n))}, ${esc(periodName)}: ${inr(v)}"><title>${esc(busName(n))} · ${esc(periodName)} · ${inr(v)}</title></rect>
      <text x="${(x + barW / 2).toFixed(1)}" y="${(yOf(v) - 5).toFixed(1)}" text-anchor="middle" class="ax val" opacity="${dim}">${short(v)}</text>` : ''}
    </g>`;
  }).join('');
  const axis = ticks.map((t) => `<line x1="${L}" x2="${W - 8}" y1="${yOf(t)}" y2="${yOf(t)}" stroke="var(--line)"/><text x="${L - 8}" y="${yOf(t) + 4}" text-anchor="end" class="ax">${short(t)}</text>`).join('')
    + busNos.map((n, i) => `<text x="${L + i * groupW + groupW / 2}" y="${H - 12}" text-anchor="middle" class="ax" ${selBus === n ? 'font-weight="700"' : ''}>${esc(busName(n))}</text>`).join('');
  const grand = busNos.reduce((a, n) => a + (periodBuses[n]?.total || 0), 0);

  // pie: the clicked bus's expenses by category for the chosen month / year
  let pie = '<p class="hint" style="padding:14px">Click a bus\'s bar to see its expenses by category.</p>';
  if (selBus) {
    const entries = Object.entries(periodBuses[selBus]?.by_category || {}).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((a, [, v]) => a + v, 0);
    const slices = entries.map(([label, value], i) => ({ label, value, color: CHART_COLORS[i % CHART_COLORS.length] }));
    pie = `<div class="panel-h"><h2>${esc(busName(selBus))} · expenses by category · ${esc(periodName)}</h2><span class="hint"><button class="text-link" id="chart-clear">Clear</button></span></div>
      ${total ? `<div class="pie-wrap">${pieSvg(slices)}<table class="pie-legend"><tbody>${slices.map((x) => `<tr><td><span class="sw" style="background:${x.color}"></span>${esc(x.label)}</td><td class="mono">${inr(x.value)}</td><td class="mono hint">${Math.round((x.value / total) * 100)}%</td></tr>`).join('')}<tr><td><b>Total</b></td><td class="mono"><b>${inr(total)}</b></td><td></td></tr></tbody></table></div>` : '<p class="hint" style="padding:14px">No expenses for this bus in that period.</p>'}`;
  }

  const sel = (id, label, options, current) => `<div class="fgroup"><label for="${id}">${label}</label><select id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  main.innerHTML = `
    <div class="topbar"><div><h1>Charts</h1><p class="sub">Expenses of every bus, bills included · click a bar to see that bus's expenses by category</p></div></div>
    <form class="report-filter" id="chart-filter">
      ${sel('chart-kind', 'Chart', [['expenses', 'Expenses'], ['fuel', 'Fuel & mileage']], 'expenses')}
      ${sel('chart-view', 'View', [['monthly', 'Monthly'], ['yearly', 'Academic year']], yearlyView ? 'yearly' : 'monthly')}
      ${yearlyView ? '' : sel('chart-month', 'Month', acadMonthOptions(), month)}
      ${sel('chart-year', 'Academic year', data.years.map((y) => [y, acadLabel(y)]), data.year)}
    </form>
    <div class="panel report-panel">
      <div class="panel-h"><h2>${yearlyView ? 'Academic year' : 'Monthly'} expenses by bus · ${esc(periodName)}</h2><span class="hint">All buses together: ${inr(grand)}</span></div>
      <div class="chart-scroll"><svg viewBox="0 0 ${W} ${H}" class="barchart" role="group" aria-label="${yearlyView ? 'Academic year' : 'Monthly'} expenses of each bus">${axis}${bars}</svg></div>
    </div>
    <div class="panel report-panel" id="pie-panel">${pie}</div>`;

  $('#chart-kind').addEventListener('change', (e) => { if (e.target.value === 'fuel') location.hash = `#charts/${encodeURIComponent(`${yearlyView ? 'yearly' : 'monthly'}!${data.year}!${month}!!fuel!mileage`)}`; });
  $('#chart-view').addEventListener('change', (e) => go({ view: e.target.value }));
  $('#chart-month')?.addEventListener('change', (e) => go({ month: e.target.value }));
  $('#chart-year').addEventListener('change', (e) => go({ year: e.target.value }));
  document.querySelectorAll('.barwrap').forEach((g) => {
    g.addEventListener('click', () => go({ bus: g.dataset.bus }));
    g.querySelector('.bar')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go({ bus: g.dataset.bus }); } });
  });
  $('#chart-clear')?.addEventListener('click', () => go());
}

// Charts, fuel side: a bar per bus for mileage, diesel bought or fuel cost, for a month or a year. Click a bar for that bus's figures.
async function viewFuelChart(parts) {
  const [viewPart = '', yearPart = '', monthPart = '', busPart = '', , metricPart = ''] = parts;
  const yearly = viewPart === 'yearly';
  const todayDate = new Date().toLocaleDateString('en-CA');
  const thisYear = acadStart(todayDate);
  const year = /^\d{4}$/.test(yearPart) ? Number(yearPart) : thisYear;
  const month = /^(0?[1-9]|1[0-2])$/.test(monthPart) ? Number(monthPart) : Number(todayDate.slice(5, 7));
  const METRICS = { mileage: { label: 'Mileage (km per litre)', short: 'Mileage', unit: 'km/L' }, litres: { label: 'Diesel / petrol bought (litres)', short: 'Diesel / petrol bought', unit: 'L' }, cost: { label: 'Fuel cost (₹)', short: 'Fuel cost', unit: '₹' } };
  const metric = METRICS[metricPart] ? metricPart : 'mileage';
  const { from, to } = acadRange(year, month, yearly);
  const report = await api(`/api/reports/fuel?start_date=${from}&end_date=${to}`);
  const rows = report.buses;
  const busNos = rows.map((b) => b.bus_no);
  const colorOf = (busNo) => CHART_COLORS[busNos.indexOf(busNo) % CHART_COLORS.length];
  const selBus = busNos.includes(busPart) ? busPart : '';
  const periodName = acadName(year, month, yearly);
  const valueOf = (b) => (metric === 'mileage' ? Number(b.mileage) || 0 : metric === 'litres' ? b.litres : b.amount);
  const go = (over = {}) => {
    const v = { view: yearly ? 'yearly' : 'monthly', year, month, bus: '', metric, ...over };
    location.hash = `#charts/${encodeURIComponent(`${v.view}!${v.year}!${v.month}!${v.bus}!fuel!${v.metric}`)}`;
  };
  const short = (v) => (v >= 100000 ? `${+(v / 100000).toFixed(2)}L` : v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(+Number(v).toFixed(2)));
  const text = (v, b) => (metric === 'cost' ? `₹${short(v)}` : metric === 'mileage' && b?.estimated ? `≈${v}` : short(v));

  const W = 960, H = 340, L = 64, T = 22, B = 34;
  const max = Math.max(0.0001, ...rows.map(valueOf));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step || 1;
  const ticks = [0, 1, 2, 3, 4].map((i) => (top / 4) * i);
  const yOf = (v) => T + (H - T - B) * (1 - v / top);
  const groupW = (W - L - 8) / Math.max(rows.length, 1);
  const barW = Math.min(56, groupW - 14);
  const bars = rows.map((b, i) => {
    const v = valueOf(b);
    const x = L + i * groupW + (groupW - barW) / 2;
    const dim = selBus && selBus !== b.bus_no ? 0.3 : 1;
    return `<g class="barwrap" data-bus="${esc(b.bus_no)}">
      <rect x="${(L + i * groupW).toFixed(1)}" y="${T}" width="${groupW.toFixed(1)}" height="${H - T - B}" fill="transparent"/>
      ${v ? `<rect class="bar" x="${x.toFixed(1)}" y="${yOf(v).toFixed(1)}" width="${barW.toFixed(1)}" height="${(H - B - yOf(v)).toFixed(1)}" rx="3" fill="${colorOf(b.bus_no)}" opacity="${dim}" ${selBus === b.bus_no ? 'stroke="var(--ink)" stroke-width="2"' : ''} tabindex="0" role="button" aria-label="${esc(busName(b.bus_no))}, ${esc(periodName)}: ${text(v, b)} ${esc(METRICS[metric].unit)}"><title>${esc(busName(b.bus_no))} · ${esc(periodName)} · ${text(v, b)} ${esc(METRICS[metric].unit)}</title></rect>
      <text x="${(x + barW / 2).toFixed(1)}" y="${(yOf(v) - 5).toFixed(1)}" text-anchor="middle" class="ax val" opacity="${dim}">${text(v, b)}</text>` : ''}
    </g>`;
  }).join('');
  const axis = ticks.map((t) => `<line x1="${L}" x2="${W - 8}" y1="${yOf(t)}" y2="${yOf(t)}" stroke="var(--line)"/><text x="${L - 8}" y="${yOf(t) + 4}" text-anchor="end" class="ax">${short(t)}</text>`).join('')
    + busNos.map((n, i) => `<text x="${L + i * groupW + groupW / 2}" y="${H - 12}" text-anchor="middle" class="ax" ${selBus === n ? 'font-weight="700"' : ''}>${esc(busName(n))}</text>`).join('');
  const hasData = rows.some((b) => valueOf(b) > 0);

  const rupee = (v) => (v === '' ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
  const picked = rows.find((b) => b.bus_no === selBus);
  const detail = picked
    ? `<div class="panel-h"><h2>${esc(busName(picked.bus_no))} · fuel &amp; mileage · ${esc(periodName)}</h2><span class="hint"><button class="text-link" data-go="#bus/${encodeURIComponent(picked.bus_no)}">Open the bus to see its fuel records</button> · <button class="text-link" id="fchart-clear">Clear</button></span></div>
      <div class="strip">
        <div><div class="n">${picked.fills}</div><div class="d">Fills</div></div>
        <div><div class="n">${Number(picked.litres).toLocaleString('en-IN')} L</div><div class="d">Diesel / petrol bought</div></div>
        <div><div class="n">${inr(picked.amount)}</div><div class="d">Fuel cost · ${rupee(picked.avg_price)} per litre</div></div>
        <div><div class="n">${picked.km ? `${Number(picked.km).toLocaleString('en-IN')} km` : '—'}</div><div class="d">Km covered</div></div>
        <div><div class="n">${picked.mileage === '' ? '—' : `${picked.estimated ? '≈ ' : ''}${picked.mileage} km/L`}</div><div class="d">Mileage${picked.cost_per_km !== '' ? ` · ${rupee(picked.cost_per_km)} per km` : ''}</div></div>
      </div>`
    : '<p class="hint" style="padding:14px">Click a bar to see that bus\'s fuel and mileage figures.</p>';

  const sel = (id, label, options, current) => `<div class="fgroup"><label for="${id}">${label}</label><select id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  main.innerHTML = `
    <div class="topbar"><div><h1>Charts</h1><p class="sub">Fuel and mileage of every bus · click a bar for that bus's figures · the full table is under Reports → Fuel &amp; mileage report</p></div></div>
    <form class="report-filter" id="chart-filter">
      ${sel('chart-kind', 'Chart', [['expenses', 'Expenses'], ['fuel', 'Fuel & mileage']], 'fuel')}
      ${sel('chart-metric', 'Show', Object.entries(METRICS).map(([k, m]) => [k, m.label]), metric)}
      ${sel('chart-view', 'View', [['monthly', 'Monthly'], ['yearly', 'Academic year']], yearly ? 'yearly' : 'monthly')}
      ${yearly ? '' : sel('chart-month', 'Month', acadMonthOptions(), month)}
      ${sel('chart-year', 'Academic year', acadYearOptions(thisYear), year)}
    </form>
    <div class="panel report-panel">
      <div class="panel-h"><h2>${esc(METRICS[metric].short)} by bus · ${esc(periodName)}</h2><span class="hint">${metric === 'mileage' ? 'km per litre, higher is better · ≈ is an estimate (tank not marked full)' : 'All buses together: ' + (metric === 'cost' ? inr(report.totals.amount) : `${Number(report.totals.litres).toLocaleString('en-IN')} L`)}</span></div>
      ${hasData ? `<div class="chart-scroll"><svg viewBox="0 0 ${W} ${H}" class="barchart" role="group" aria-label="${esc(METRICS[metric].label)} of each bus">${axis}${bars}</svg></div>` : '<p class="hint" style="padding:14px">No fuel records with this figure for the period. Record fuel on each bus\'s Fuel expense tab.</p>'}
    </div>
    <div class="panel report-panel" id="pie-panel">${detail}</div>`;

  $('#chart-kind').addEventListener('change', (e) => { if (e.target.value === 'expenses') location.hash = `#charts/${encodeURIComponent(`${yearly ? 'yearly' : 'monthly'}!${year}!${month}!`)}`; });
  $('#chart-metric').addEventListener('change', (e) => go({ metric: e.target.value }));
  $('#chart-view').addEventListener('change', (e) => go({ view: e.target.value }));
  $('#chart-month')?.addEventListener('change', (e) => go({ month: e.target.value }));
  $('#chart-year').addEventListener('change', (e) => go({ year: e.target.value }));
  document.querySelectorAll('.barwrap').forEach((g) => {
    g.addEventListener('click', () => go({ bus: g.dataset.bus }));
    g.querySelector('.bar')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go({ bus: g.dataset.bus }); } });
  });
  $('#fchart-clear')?.addEventListener('click', () => go());
}


// Running costs and Insurance & compliance are the costs added under the Driver expense and Insurance / tax tabs; Repair & maintenance is everything else, i.e. the bill categories.
const GROUPS = [
  { key: 'running', name: 'Running costs', cats: ['Daily running', 'Diesel / petrol', 'Engine oil', 'Brake oil', 'Distilled water', 'Acid', 'AdBlue', 'Driver weekly salary', 'Driver beta', 'Cleaner weekly salary', 'Cleaner beta'] },
  { key: 'compliance', name: 'Insurance & compliance', cats: ['Insurance', 'F.C - expense', 'Road tax', 'Green tax', 'Permit', 'Tax', 'Broker expense'] },
  { key: 'repair', name: 'Repair & maintenance', cats: null },
];
// a name a bus added for itself (Add a category) counts with its kind: insurance / tax is compliance, driver and fuel are running costs
const groupOf = (cat) => {
  const own = (listsCache?.custom_expense_categories || []).find((c) => c.name === cat);
  if (own && !GROUPS.some((g) => g.cats?.includes(cat))) return own.kind === 'insurance_tax' ? 'compliance' : 'running';
  return (GROUPS.find((g) => g.cats?.includes(cat)) || GROUPS[2]).key;
};
const groupName = (cat) => GROUPS.find((g) => g.key === groupOf(cat)).name;

// ---------- Between months: the Income / Expense report and the Fuel & mileage report with one row per month, and the change from the month before
const ymOf = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return ymOf(d.getUTCFullYear(), d.getUTCMonth() + 1); };
const monthEnd = (ym) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`; };
const monthLabel = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTH_FULL[m - 1].slice(0, 3)} ${y}`; };
// from and to as "YYYY-MM" (anything else: the last 6 months); at most 12 months, so the whole range is a year or less
function betweenRange(fromPart, toPart) {
  const ok = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
  const today = new Date().toLocaleDateString('en-CA').slice(0, 7);
  let to = ok(toPart) ? toPart : today;
  let from = ok(fromPart) ? fromPart : addMonths(to, -5);
  if (from > to) [from, to] = [to, from];
  if (addMonths(from, 11) < to) from = addMonths(to, -11);
  const months = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) months.push(m);
  return { from, to, months };
}
// the change from the month before, shown under a figure. good: true when a rise is good news (income, mileage), false for a cost, null when neither
function deltaHtml(cur, prev, { good = false, money = true, unit = '', title = 'Compared with the month before' } = {}) {
  if (cur === '' || prev === '' || cur == null || prev == null) return '';
  const d = Math.round((Number(cur) - Number(prev)) * 100) / 100;
  if (d === 0) return Number(cur) === 0 ? '' : '<div class="delta">no change</div>';
  const size = money ? inr(Math.abs(d)) : `${Math.abs(d).toLocaleString('en-IN')}${unit}`;
  const pct = Number(prev) ? ` (${d > 0 ? '+' : '−'}${Math.abs((d / Number(prev)) * 100).toFixed(0)}%)` : '';
  const tone = good === null ? '' : (d > 0) === good ? ' good' : ' bad';
  return `<div class="delta${tone}" title="${esc(title)}">${d > 0 ? '▲' : '▼'} ${size}${pct}</div>`;
}
function rangeFilterHtml(p, view, range, lists, selectedBus) {
  const thisYear = acadStart(new Date().toLocaleDateString('en-CA'));
  const one = (id, label, ym) => {
    const [y, m] = ym.split('-').map(Number);
    const start = m >= 4 ? y : y - 1; // the academic year of this month
    const years = [...new Set([...Array.from({ length: 6 }, (_, i) => thisYear - i), start])].sort((a, b) => b - a);
    return `<div class="fgroup"><label for="${id}-m">${label}</label><select id="${id}-m">${ACAD_MONTHS.map((mm) => `<option value="${mm}" ${mm === m ? 'selected' : ''}>${MONTH_FULL[mm - 1]}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="${id}-y">${label} academic year</label><select id="${id}-y">${years.map((yy) => `<option value="${yy}" ${yy === start ? 'selected' : ''}>${acadLabel(yy)}</option>`).join('')}</select></div>`;
  };
  return `<form class="report-filter" id="${p}-filter">
    <div class="fgroup"><label for="${p}-view">View</label><select id="${p}-view"><option value="monthly">Monthly</option><option value="yearly">Academic year</option><option value="between" selected>Between months</option></select></div>
    ${one(`${p}-from`, 'From', range.from)}${one(`${p}-to`, 'To', range.to)}
    <div class="fgroup"><label for="${p}-bus">Bus</label><select id="${p}-bus"><option value="">All buses</option>${lists.buses.map((bus) => `<option value="${esc(bus.bus_no)}" ${bus.bus_no === selectedBus ? 'selected' : ''}>${esc(bus.label)}</option>`).join('')}</select></div>
  </form>`;
}
function wireRangeFilter(p, base) {
  const ym = (id) => ymOf(acadMonthYear($(`#${id}-y`).value, $(`#${id}-m`).value), $(`#${id}-m`).value); // the academic year and the month give the calendar year
  const go = () => { location.hash = `#${base}/${encodeURIComponent(`between!${ym(`${p}-from`)}!${ym(`${p}-to`)}!${$(`#${p}-bus`).value}`)}`; };
  for (const id of ['from-m', 'from-y', 'to-m', 'to-y', 'bus']) $(`#${p}-${id}`).addEventListener('change', go);
  $(`#${p}-view`).addEventListener('change', (e) => { location.hash = `#${base}/${encodeURIComponent(`${e.target.value}!!!${$(`#${p}-bus`).value}`)}`; });
}

async function viewIncomeBetween(fromPart, toPart, busPart) {
  const lists = await getLists(true);
  const selectedBus = lists.buses.some((b) => b.bus_no === busPart) ? busPart : '';
  const range = betweenRange(fromPart, toPart);
  const all = [addMonths(range.from, -1), ...range.months]; // the month before the first one is only there to show its change
  const reports = await Promise.all(all.map((ym) => api(`/api/reports/daily?start_date=${ym}-01&end_date=${monthEnd(ym)}&bus_no=${encodeURIComponent(selectedBus)}`)));
  const figures = reports.map((r) => {
    const t = { income: 0, running: 0, compliance: 0, repair: 0 };
    for (const day of r.buses) { t.income += day.income_collected; for (const [k, v] of Object.entries(day.category_expenses || {})) t[groupOf(k)] += v; }
    t.expenses = t.running + t.compliance + t.repair;
    t.net = t.income - t.expenses;
    return t;
  });
  const rows = range.months.map((ym, i) => ({ ym, cur: figures[i + 1], prev: figures[i] }));
  const sum = rows.reduce((t, { cur }) => ({ income: t.income + cur.income, running: t.running + cur.running, compliance: t.compliance + cur.compliance, repair: t.repair + cur.repair, expenses: t.expenses + cur.expenses, net: t.net + cur.net }), { income: 0, running: 0, compliance: 0, repair: 0, expenses: 0, net: 0 });
  const cell = (cur, prev, key, good) => `<td class="mono">${inr(cur[key])}${deltaHtml(cur[key], prev[key], { good })}</td>`;
  main.innerHTML = `
    ${reportTabs('monthlyyearlyreport')}<div class="topbar"><div><h1>Income / Expense report</h1><p class="sub">Income and expenses per month, from one month to another · under each figure, how much it changed from the month before · click a month for its expense details</p></div></div>
    ${rangeFilterHtml('myb', 'between', range, lists, selectedBus)}
    <div class="strip">
      <div><div class="n">${inr(sum.income)}</div><div class="d">Income collected</div></div>
      ${GROUPS.map((g) => `<div><div class="n">${inr(sum[g.key])}</div><div class="d">${g.name}</div></div>`).join('')}
      <div><div class="n">${inr(sum.expenses)}</div><div class="d">Total expenses</div></div>
      <div><div class="n" style="color:${sum.net < 0 ? 'var(--crit)' : 'inherit'}">${inr(sum.net)}</div><div class="d">Net (income − expenses)</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>${selectedBus ? esc(busName(selectedBus)) : 'All buses'} · ${monthLabel(range.from)} to ${monthLabel(range.to)}${selectedBus ? busSub(selectedBus) : ''}</h2><span class="hint">▲ ▼ = change from the month before · for expenses red is a rise, green a fall; for income and net it is the other way round</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Month</th><th>Income</th>${GROUPS.map((g) => `<th>${g.name}</th>`).join('')}<th>Total expenses</th><th>Net</th></tr></thead>
      <tbody>${rows.map(({ ym, cur, prev }) => `<tr class="rowlink" data-ym="${ym}" tabindex="0" title="Click for the expense details of ${esc(monthLabel(ym))}"><td><b>${esc(monthLabel(ym))}</b></td>${cell(cur, prev, 'income', true)}${GROUPS.map((g) => cell(cur, prev, g.key, false)).join('')}${cell(cur, prev, 'expenses', false)}${cell(cur, prev, 'net', true)}</tr>`).join('')}
      <tr><td><b>Whole period</b></td><td class="mono"><b>${inr(sum.income)}</b></td>${GROUPS.map((g) => `<td class="mono"><b>${inr(sum[g.key])}</b></td>`).join('')}<td class="mono"><b>${inr(sum.expenses)}</b></td><td class="mono"><b>${inr(sum.net)}</b></td></tr>
      </tbody></table></div>
    </div>`;
  wireRangeFilter('myb', 'monthlyyearlyreport');
  document.querySelectorAll('.rowlink').forEach((tr) => {
    const open = () => { const [y, m] = tr.dataset.ym.split('-'); location.hash = `#expensedetail/${encodeURIComponent(`monthly!${y}!${Number(m)}!${selectedBus}`)}`; };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
}

async function viewFuelBetween(fromPart, toPart, busPart) {
  const lists = await getLists(true);
  const selectedBus = lists.buses.some((b) => b.bus_no === busPart) ? busPart : '';
  const range = betweenRange(fromPart, toPart);
  const all = [addMonths(range.from, -1), ...range.months];
  const bus = encodeURIComponent(selectedBus);
  const [reports, whole] = await Promise.all([
    Promise.all(all.map((ym) => api(`/api/reports/fuel?start_date=${ym}-01&end_date=${monthEnd(ym)}&bus_no=${bus}`))),
    api(`/api/reports/fuel?start_date=${range.from}-01&end_date=${monthEnd(range.to)}&bus_no=${bus}`),
  ]);
  const km = (v) => (v === '' || !v ? '—' : `${Number(v).toLocaleString('en-IN')} km`);
  const kmpl = (v, est) => (v === '' ? '—' : `${est ? '≈ ' : ''}${v} km/L`);
  const rupee = (v) => (v === '' ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
  const rows = range.months.map((ym, i) => ({ ym, cur: reports[i + 1].totals, prev: reports[i].totals }));
  const t = whole.totals;
  const row = (label, c, p, bold) => {
    const b = (x) => (bold ? `<b>${x}</b>` : x);
    return `<td>${b(label)}</td><td class="mono">${b(c.fills)}${p ? deltaHtml(c.fills, p.fills, { good: null, money: false }) : ''}</td>
      <td class="mono">${b(Number(c.litres).toLocaleString('en-IN'))}${p ? deltaHtml(c.litres, p.litres, { good: null, money: false, unit: ' L' }) : ''}</td>
      <td class="mono">${b(inr(c.amount))}${p ? deltaHtml(c.amount, p.amount, { good: false }) : ''}</td>
      <td class="mono">${b(rupee(c.avg_price))}${p ? deltaHtml(c.avg_price, p.avg_price, { good: false }) : ''}</td>
      <td class="mono">${b(km(c.km))}${p ? deltaHtml(c.km, p.km, { good: null, money: false, unit: ' km' }) : ''}</td>
      <td class="mono">${b(kmpl(c.mileage, c.estimated))}${p ? deltaHtml(c.mileage, p.mileage, { good: true, money: false, unit: ' km/L' }) : ''}</td>
      <td class="mono">${b(rupee(c.cost_per_km))}${p ? deltaHtml(c.cost_per_km, p.cost_per_km, { good: false }) : ''}</td>`;
  };
  main.innerHTML = `
    ${reportTabs('fuelreport')}<div class="topbar"><div><h1>Fuel &amp; mileage report</h1><p class="sub">Diesel / petrol bought and spent, and mileage, per month from one month to another · under each figure, how much it changed from the month before</p></div></div>
    ${rangeFilterHtml('frb', 'between', range, lists, selectedBus)}
    <div class="strip">
      <div><div class="n">${Number(t.litres).toLocaleString('en-IN')} L</div><div class="d">Diesel / petrol bought · ${t.fills} fill${t.fills === 1 ? '' : 's'}</div></div>
      <div><div class="n">${inr(t.amount)}</div><div class="d">Fuel cost</div></div>
      <div><div class="n">${rupee(t.avg_price)}</div><div class="d">Average price per litre</div></div>
      <div><div class="n">${km(t.km)}</div><div class="d">Km covered (from odometer readings)</div></div>
      <div><div class="n">${kmpl(t.mileage, t.estimated)}</div><div class="d">Mileage${t.cost_per_km !== '' ? ` · ${rupee(t.cost_per_km)} per km` : ''}</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>${selectedBus ? esc(busName(selectedBus)) : 'All buses'} · ${monthLabel(range.from)} to ${monthLabel(range.to)}${selectedBus ? busSub(selectedBus) : ''}</h2><span class="hint">▲ ▼ = change from the month before · for cost and price red is a rise; for mileage green is a rise · ≈ means an estimate</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Month</th><th>Fills</th><th>Litres</th><th>Fuel cost</th><th>Avg ₹ / L</th><th>Km covered</th><th>Mileage</th><th>₹ per km</th></tr></thead>
      <tbody>${rows.map(({ ym, cur, prev }) => `<tr>${row(monthLabel(ym), cur, prev, false)}</tr>`).join('')}
      <tr>${row('Whole period', t, null, true)}</tr></tbody></table></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2 id="frb-chart-title">Mileage and fuel cost</h2></div>
      <div id="frb-chart"></div>
    </div>
    ${selectedBus ? '' : `<div class="panel report-panel">
      <div class="panel-h"><h2>Mileage of each bus, month by month</h2><span class="hint">km per litre · under each figure, the change from the month before (green = better) · ≈ means an estimate</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Bus / registration</th><th>Model</th><th>Seat capacity</th>${range.months.map((ym) => `<th>${esc(monthLabel(ym))}</th>`).join('')}</tr></thead>
      <tbody>${lists.buses.map((b) => {
        const at = (i) => reports[i].buses.find((x) => x.bus_no === b.bus_no);
        return `<tr><td><b>${esc(busName(b.bus_no))}</b><div class="hint">${esc(at(0)?.reg_no || '')}</div></td>${modelCell(b.bus_no)}${range.months.map((ym, i) => { const c = at(i + 1); return `<td class="mono">${c && c.mileage !== '' ? kmpl(c.mileage, c.estimated) : '<span class="hint">—</span>'}${c ? deltaHtml(c.mileage, at(i)?.mileage ?? '', { good: true, money: false, unit: ' km/L' }) : ''}</td>`; }).join('')}</tr>`;
      }).join('') || '<tr><td colspan="2" class="hint">No buses.</td></tr>'}</tbody></table></div>
    </div>`}`;
  wireRangeFilter('frb', 'fuelreport');

  // line chart under the table: for one bus, mileage (left scale) and fuel cost (right scale) in the same graph, month by month
  const niceTop = (max) => { const step = 10 ** Math.floor(Math.log10(max / 4 || 1)) * ([1, 2, 5, 10].find((m) => max / (m * 10 ** Math.floor(Math.log10(max / 4 || 1))) <= 5) || 10); return { step, top: Math.ceil(max / step) * step || step }; };
  const drawLines = (busNo) => { // the bus chosen at the top of the page; with All buses, the whole fleet together
    const at = (i) => (busNo ? reports[i + 1].buses.find((x) => x.bus_no === busNo) : reports[i + 1].totals);
    const num = (v) => (v === '' || v == null || !Number(v) ? null : Number(v));
    const mile = range.months.map((_, i) => num(at(i)?.mileage));
    const cost = range.months.map((_, i) => num(at(i)?.amount));
    $('#frb-chart-title').textContent = `${busNo ? busName(busNo) : 'All buses'} · mileage and fuel cost · ${monthLabel(range.from)} to ${monthLabel(range.to)}`;
    if (!mile.some((v) => v !== null) && !cost.some((v) => v !== null)) { $('#frb-chart').innerHTML = '<p class="hint" style="padding:14px">No fuel bills or mileage readings in these months.</p>'; return; }
    const W = 720; const H = 300; const L = 56; const R = 72; const T = 14; const B = 34;
    const x = (i) => L + (range.months.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (range.months.length - 1));
    const minM = busNo ? Number(at(0)?.min_mileage ?? reports[reports.length - 1].buses.find((x) => x.bus_no === busNo)?.min_mileage) || 0 : 0; // the bus's own lowest mileage, drawn as a dotted line
    const m = niceTop(Math.max(1, minM, ...mile.filter((v) => v !== null)));
    const c = niceTop(Math.max(1, ...cost.filter((v) => v !== null)));
    const ym = (v, top) => T + (1 - v / top) * (H - T - B);
    const ticks = (sc) => Array.from({ length: Math.round(sc.top / sc.step) + 1 }, (_, k) => k * sc.step);
    const MC = CHART_COLORS[0]; const CC = CHART_COLORS[1];
    const grid = ticks(m).map((v) => `<line x1="${L}" x2="${W - R}" y1="${ym(v, m.top)}" y2="${ym(v, m.top)}" stroke="currentColor" opacity=".12"/><text class="ax" x="${L - 6}" y="${ym(v, m.top) + 4}" text-anchor="end" fill="${MC}">${Math.round(v * 100) / 100}</text>`).join('')
      + ticks(c).map((v) => `<text class="ax" x="${W - R + 6}" y="${ym(v, c.top) + 4}" fill="${CC}">${inr(v)}</text>`).join('');
    const labels = range.months.map((mo, i) => `<text class="ax" x="${x(i)}" y="${H - 10}" text-anchor="middle">${esc(monthLabel(mo))}</text>`).join('');
    const line = (vals, sc, color, name, show) => {
      let d = ''; let pen = false;
      vals.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${ym(v, sc.top).toFixed(1)} `; pen = true; });
      const dots = vals.map((v, i) => (v === null ? '' : `<circle cx="${x(i).toFixed(1)}" cy="${ym(v, sc.top).toFixed(1)}" r="4" fill="${color}"><title>${esc(name)} · ${esc(monthLabel(range.months[i]))}: ${show(v)}</title></circle>`)).join('');
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>${dots}`;
    };
    $('#frb-chart').innerHTML = `<div class="chart-scroll"><svg viewBox="0 0 ${W} ${H}" class="barchart linechart" role="img" aria-label="Mileage and fuel cost of ${busNo ? esc(busName(busNo)) : 'all buses'} by month">${grid}${labels}${minM ? `<line x1="${L}" x2="${W - R}" y1="${ym(minM, m.top)}" y2="${ym(minM, m.top)}" stroke="${MC}" stroke-width="1.6" stroke-dasharray="2 5" stroke-linecap="round"><title>Lowest mileage for this bus: ${minM} km/L</title></line>` : ''}${line(mile, m, MC, 'Mileage', (v) => `${v} km/L`)}${line(cost, c, CC, 'Fuel cost', inr)}</svg></div>
      <div class="legend" style="padding:0 14px 12px"><span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px"><i style="background:${MC};height:4px"></i>Mileage, km per litre (left scale)</span>${minM ? `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px"><i style="height:0;border-top:3px dotted ${MC};background:none"></i>This bus's lowest mileage (${minM} km/L)</span>` : ''}<span style="display:inline-flex;align-items:center;gap:5px"><i style="background:${CC};height:4px"></i>Fuel cost, ₹ (right scale)</span></div>`;
  };
  drawLines(selectedBus);
}

// ---------- Income / Expense report: income and expenses per bus for one month or one year

async function viewMonthlyYearlyReport(arg = '') {
  // hash: view ! year ! month ! bus   (view is "monthly", "yearly" or "between"; year and month default to today's; between: view ! from YYYY-MM ! to YYYY-MM ! bus)
  const [viewPart = '', yearPart = '', monthPart = '', busPart = ''] = arg ? arg.split('!') : [];
  if (viewPart === 'between') return viewIncomeBetween(yearPart, monthPart, busPart);
  const yearly = viewPart === 'yearly';
  const todayDate = new Date().toLocaleDateString('en-CA');
  const thisYear = acadStart(todayDate);
  const year = /^\d{4}$/.test(yearPart) ? Number(yearPart) : thisYear;
  const month = /^(0?[1-9]|1[0-2])$/.test(monthPart) ? Number(monthPart) : Number(todayDate.slice(5, 7));
  const { from, to } = acadRange(year, month, yearly);
  const lists = await getLists(true);
  const selectedBus = lists.buses.some((b) => b.bus_no === busPart) ? busPart : '';
  const report = await api(`/api/reports/daily?start_date=${from}&end_date=${to}&bus_no=${encodeURIComponent(selectedBus)}`);
  const periodName = acadName(year, month, yearly);

  const split = (cats) => Object.entries(cats).reduce((acc, [k, v]) => { acc[groupOf(k)] += v; return acc; }, { running: 0, compliance: 0, repair: 0 });
  // one row per bus: add up that bus's days
  const byBus = new Map();
  for (const day of report.buses) {
    const row = byBus.get(day.bus_no) || { bus_no: day.bus_no, driver_name: day.driver_name, income: 0, cats: {} };
    row.income += day.income_collected;
    for (const [k, v] of Object.entries(day.category_expenses || {})) row.cats[k] = (row.cats[k] || 0) + v;
    byBus.set(day.bus_no, row);
  }
  const rows = [...byBus.values()].map((r) => ({ ...r, ...split(r.cats), expenses: Object.values(r.cats).reduce((a, b) => a + b, 0) }));
  const totals = rows.reduce((t, r) => ({ income: t.income + r.income, running: t.running + r.running, compliance: t.compliance + r.compliance, repair: t.repair + r.repair }), { income: 0, running: 0, compliance: 0, repair: 0 });
  totals.expenses = totals.running + totals.compliance + totals.repair;
  const byCategory = report.summary.by_category || {};
  const catRows = (key) => Object.entries(byCategory).filter(([k]) => groupOf(k) === key).sort((a, b) => b[1] - a[1]);
  const catGroup = (name, items, sum) => `<tr class="grp"><td><b>${name}</b></td><td class="mono"><b>${inr(sum)}</b></td></tr>${items.map(([k, v]) => `<tr><td class="indent">${esc(k)}</td><td class="mono">${inr(v)}</td></tr>`).join('')}`;
  const detail = (cats, key) => Object.entries(cats).filter(([k]) => groupOf(k) === key).map(([k, v]) => `${k} ${inr(v)}`).join('\n');
  const net = (r) => r.income - r.expenses;
  const sel = (id, label, options, current) => `<div class="fgroup"><label for="${id}">${label}</label><select id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;

  main.innerHTML = `
    ${reportTabs('monthlyyearlyreport')}<div class="topbar"><div><h1>Income / Expense report</h1><p class="sub">Income and expenses per bus for one month or one academic year (April to March), in three expense groups · to record a bus day or add an expense, open the bus</p></div></div>
    <form class="report-filter" id="myreport-filter">
      ${sel('my-view', 'View', [['monthly', 'Monthly'], ['yearly', 'Academic year'], ['between', 'Between months']], yearly ? 'yearly' : 'monthly')}
      ${yearly ? '' : sel('my-month', 'Month', acadMonthOptions(), month)}
      ${sel('my-year', 'Academic year', acadYearOptions(thisYear), year)}
      <div class="fgroup"><label for="my-bus">Bus</label><select id="my-bus"><option value="">All buses</option>${lists.buses.map((bus) => `<option value="${esc(bus.bus_no)}" ${bus.bus_no === selectedBus ? 'selected' : ''}>${esc(bus.label)}</option>`).join('')}</select></div>
    </form>
    <div class="strip">
      <div><div class="n">${inr(totals.income)}</div><div class="d">Income collected</div></div>
      ${GROUPS.map((g) => `<div><div class="n">${inr(totals[g.key])}</div><div class="d">${g.name}</div></div>`).join('')}
      <div><div class="n">${inr(totals.expenses)}</div><div class="d">Total expenses</div></div>
      <div><div class="n" style="color:${totals.income - totals.expenses < 0 ? 'var(--crit)' : 'inherit'}">${inr(totals.income - totals.expenses)}</div><div class="d">Net (income − expenses)</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>${selectedBus ? `${esc(busName(selectedBus))}` : 'Buses'} · ${esc(periodName)}${selectedBus ? busSub(selectedBus) : ''}</h2><span class="hint">Income = fees collected (each bus's Fees collected tab), plus any income entered earlier in Record a bus day · Running costs = daily running, diesel, salary, beta · Insurance &amp; compliance = insurance, F.C, tax, broker · Repair &amp; maintenance = bills · hover a figure for its split · click a row for the actual expenses</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Bus / driver</th><th>Model</th><th>Seat capacity</th><th>Income</th>${GROUPS.map((g) => `<th>${g.name}</th>`).join('')}<th>Total expenses</th><th>Net</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="rowlink" data-bus="${esc(r.bus_no)}" tabindex="0" title="Click for the expense details">
        <td><b>${esc(busName(r.bus_no))}</b><div class="hint">${esc(r.driver_name || 'Driver not recorded')}</div></td>${modelCell(r.bus_no)}
        <td class="mono">${inr(r.income)}</td>${GROUPS.map((g) => `<td class="mono" title="${esc(detail(r.cats, g.key))}">${inr(r[g.key])}</td>`).join('')}<td class="mono">${inr(r.expenses)}</td><td class="mono">${inr(net(r))}</td>
      </tr>`).join('') || '<tr><td colspan="9" class="hint">Nothing to show for this period.</td></tr>'}
      ${rows.length > 1 ? `<tr class="rowlink" data-bus="" tabindex="0" title="Click for the expense details"><td><b>All buses</b></td><td></td><td class="mono"><b>${inr(totals.income)}</b></td>${GROUPS.map((g) => `<td class="mono"><b>${inr(totals[g.key])}</b></td>`).join('')}<td class="mono"><b>${inr(totals.expenses)}</b></td><td class="mono"><b>${inr(totals.income - totals.expenses)}</b></td></tr>` : ''}
      </tbody></table></div>
    </div>
    ${Object.keys(byCategory).length ? `<div class="panel report-panel"><div class="panel-h"><h2>Expenses by category</h2><span class="hint">${esc(periodName)}${selectedBus ? ` · ${esc(busName(selectedBus))}` : ' · all buses'}</span></div><div class="tbl-wrap"><table><thead><tr><th>Category</th><th>Amount</th></tr></thead><tbody>${GROUPS.map((g) => catGroup(g.name, catRows(g.key), totals[g.key])).join('')}<tr><td><b>Total</b></td><td class="mono"><b>${inr(totals.expenses)}</b></td></tr></tbody></table></div></div>` : ''}`;

  const go = (over = {}) => {
    const v = { view: yearly ? 'yearly' : 'monthly', year, month, bus: selectedBus, ...over };
    location.hash = `#monthlyyearlyreport/${encodeURIComponent(`${v.view}!${v.year}!${v.month}!${v.bus}`)}`;
  };
  $('#my-view').addEventListener('change', (e) => go({ view: e.target.value }));
  $('#my-month')?.addEventListener('change', (e) => go({ month: e.target.value }));
  $('#my-year').addEventListener('change', (e) => go({ year: e.target.value }));
  $('#my-bus').addEventListener('change', (e) => go({ bus: e.target.value }));
  document.querySelectorAll('.rowlink').forEach((tr) => {
    const open = () => { location.hash = `#expensedetail/${encodeURIComponent(`${yearly ? 'yearly' : 'monthly'}!${year}!${month}!${tr.dataset.bus}`)}`; };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
}

// ---------- Expense details: every actual expense behind one row of the Income / Expense report

async function viewExpenseDetail(arg = '') {
  await getLists(true);
  const [viewPart = '', yearPart = '', monthPart = '', busPart = ''] = arg ? arg.split('!') : [];
  const yearly = viewPart === 'yearly';
  const todayDate = new Date().toLocaleDateString('en-CA');
  const year = /^\d{4}$/.test(yearPart) ? Number(yearPart) : acadStart(todayDate);
  const month = /^(0?[1-9]|1[0-2])$/.test(monthPart) ? Number(monthPart) : Number(todayDate.slice(5, 7));
  const { from, to } = acadRange(year, month, yearly);
  const data = await api(`/api/reports/expense-detail?bus_no=${encodeURIComponent(busPart)}&start_date=${from}&end_date=${to}`);
  const periodName = acadName(year, month, yearly);
  const who = data.bus_no ? `${busName(data.bus_no)}` : 'All buses';
  const totals = Object.fromEntries(GROUPS.map((g) => [g.key, data.items.filter((i) => groupOf(i.category) === g.key).reduce((a, i) => a + i.amount, 0)]));
  const back = `#monthlyyearlyreport/${encodeURIComponent(`${yearly ? 'yearly' : 'monthly'}!${year}!${month}!${data.bus_no}`)}`;
  main.innerHTML = `
    ${reportTabs('monthlyyearlyreport')}<div class="topbar"><div><h1>Expense details · ${esc(who)} · ${esc(periodName)}</h1><p class="sub"><a href="${back}">← Back to the Income / Expense report</a>${data.bus_no ? ` · <a href="#bus/${encodeURIComponent(data.bus_no)}">Open ${esc(busName(data.bus_no))}</a>` : ''}</p></div></div>
    <div class="strip">
      ${GROUPS.map((g) => `<div><div class="n">${inr(totals[g.key])}</div><div class="d">${g.name}</div></div>`).join('')}
      <div><div class="n">${inr(data.total)}</div><div class="d">Total expenses</div></div>
      <div><div class="n">${data.items.length}</div><div class="d">Expense entries</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>Every expense, by date</h2><span class="hint">Bills are listed by their category lines</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date</th>${data.bus_no ? '' : '<th>Bus</th><th>Model</th><th>Seat capacity</th>'}<th>Group</th><th>Category</th><th>Details</th><th>Source</th><th>Amount</th></tr></thead>
      <tbody>${data.items.map((i) => `<tr>
        <td>${fullDate(i.date)}</td>${data.bus_no ? '' : `<td>${esc(busName(i.bus_no))}</td>${modelCell(i.bus_no)}`}<td>${esc(groupName(i.category))}</td><td>${esc(i.category)}</td>
        <td>${esc(i.detail || '—')}${i.workshop || i.bill_no ? `<div class="hint">${esc([i.workshop, i.bill_no && `Bill ${i.bill_no}`].filter(Boolean).join(' · '))}</div>` : ''}</td>
        <td>${esc(i.source)}${i.bill_url ? ` · <a href="${esc(i.bill_url)}" target="_blank" rel="noopener">View bill</a>` : ''}</td><td class="mono">${inr(i.amount)}</td>
      </tr>`).join('') || `<tr><td colspan="${data.bus_no ? 6 : 8}" class="hint">No expenses in this period.</td></tr>`}
      ${data.items.length ? `<tr><td colspan="${data.bus_no ? 5 : 7}"><b>Total</b></td><td class="mono"><b>${inr(data.total)}</b></td></tr>` : ''}
      </tbody></table></div>
    </div>`;
}

// ---------- Detailed student report: every student with all the details (class, transport, bus and trip, village, stop, fee paid and pending, when and why a student left…)

async function viewStudentDetail(arg = '') {
  const [statusArg = ''] = arg.split('!');
  const r = await api('/api/reports/students/detail');
  const all = r.students;
  const cols = r.columns;
  const n = (x) => Number(x).toLocaleString('en-IN');
  const uniq = (f) => [...new Set(all.map(f).filter((v) => v !== '' && v != null))];
  const ladder = ['LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  const classes = uniq((x) => x.class).sort((a, z) => (ladder.indexOf(a) < 0 ? 99 : ladder.indexOf(a)) - (ladder.indexOf(z) < 0 ? 99 : ladder.indexOf(z)));
  const buses = uniq((x) => x.bus_no).sort();
  const villages = uniq((x) => x.village).sort();
  const sel = (id, label, options, cur = '') => `<div class="fgroup"><label for="${id}">${label}</label><select id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  const show = (c, x) => {
    const v = x[c.key];
    if (v === '' || v == null) return '—';
    if (c.kind === 'money') return inr(v);
    if (c.kind === 'date') return fullDate(v);
    if (c.kind === 'bus') return esc(busName(v));
    if (c.key === 'status') return `<span class="pill ${v === 'Left' ? 'warn' : 'ok'}">${esc(v)}</span>`;
    if (c.key === 'fee_status') return `<span class="pill ${{ Paid: 'ok', Pending: 'warn' }[v] || ''}">${esc(v)}</span>`;
    return esc(v);
  };
  const numCol = (c) => c.kind === 'money' || c.type === 'number';
  main.innerHTML = `
    ${reportTabs('studentdetail')}<div class="topbar"><div><h1>Detailed student report</h1><p class="sub">Every student with all the details: class, transport (school bus, hostel, outbus), bus and trip, village, bus stop, fee paid and pending, and the students who left (when and why) · terms due so far: ${r.fee_terms_due} (set under Settings) · a student who left shows what was paid, with no pending amount</p></div></div>
    <div class="strip" id="sd-strip"></div>
    <div class="panel tt-head">
      ${sel('sd-status', 'Status', [['', 'All'], ['Studying', 'Studying'], ['Left', 'Left']], statusArg)}
      ${sel('sd-transport', 'Transport', [['', 'All'], ['School bus', 'School bus'], ['Hostel', 'Hostel'], ['Outbus', 'Outbus'], ['Not placed yet', 'Not placed yet']])}
      ${sel('sd-class', 'Class', [['', 'All classes'], ...classes.map((c) => [c, c])])}
      ${sel('sd-bus', 'Bus', [['', 'All buses'], ...buses.map((b) => [b, busName(b)])])}
      ${sel('sd-village', 'Village', [['', 'All villages'], ...villages.map((v) => [v, v])])}
      ${sel('sd-fee', 'Bus fee', [['', 'All'], ['Pending', 'Pending'], ['Paid', 'Paid'], ['No fee', 'No fee (KG, hostel, outbus)'], ['No bus', 'Not on a bus yet'], ['Left', 'Left']])}
      <div class="fgroup"><label for="sd-find">Search</label><input id="sd-find" type="search" placeholder="Name, admission no, village or stop" autocomplete="off"></div>
      <div class="fgroup"><label>&nbsp;</label><a class="btn" id="sd-dl" href="/api/reports/students/detail.xlsx" download>Download Excel</a></div></div>
    <div class="panel cf-panel" id="sd-cf"></div>
    <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr>${cols.map((c) => `<th${numCol(c) ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${all.map((x, i) => `<tr data-i="${i}">${cols.map((c) => `<td${numCol(c) ? ' class="num mono"' : ''}>${c.key === 'name' ? `<b>${esc(x.name)}</b>` : show(c, x)}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr id="sd-total"></tr></tfoot></table></div></div>`;
  let cf = null;
  const filter = () => {
    const v = (id) => $(`#${id}`).value;
    const q = v('sd-find').trim().toLowerCase();
    const shown = [];
    $$('tbody tr[data-i]').forEach((tr) => {
      const x = all[Number(tr.dataset.i)];
      tr.hidden = (v('sd-status') && x.status !== v('sd-status')) || (v('sd-transport') && x.transport !== v('sd-transport')) || (v('sd-class') && x.class !== v('sd-class'))
        || (v('sd-bus') && x.bus_no !== v('sd-bus') && x.evening_bus_no !== v('sd-bus')) || (v('sd-village') && x.village !== v('sd-village')) || (v('sd-fee') && x.fee_status !== v('sd-fee'))
        || (Boolean(q) && !`${x.name} ${x.admission_no} ${x.village} ${x.boarding_stop}`.toLowerCase().includes(q)) || (cf && !cf.test(x));
      if (!tr.hidden) shown.push(x);
    });
    const sum = (k) => shown.reduce((a, x) => a + (Number(x[k]) || 0), 0);
    const count = (f) => shown.filter(f).length;
    $('#sd-strip').innerHTML = `<div><div class="n">${n(shown.length)}</div><div class="d">Students shown</div></div><div><div class="n">${n(count((x) => x.status === 'Studying'))}</div><div class="d">Studying</div></div><div><div class="n">${n(count((x) => x.status === 'Left'))}</div><div class="d">Left</div></div>
      <div><div class="n">${n(count((x) => x.transport === 'School bus'))} · ${n(count((x) => x.transport === 'Hostel'))} · ${n(count((x) => x.transport === 'Outbus'))}</div><div class="d">School bus · Hostel · Outbus</div></div><div><div class="n">${inr(sum('fee_paid'))}</div><div class="d">Fee paid</div></div><div><div class="n" style="color:var(--crit)">${inr(sum('fee_pending'))}</div><div class="d">Fee pending</div></div>`;
    $('#sd-total').innerHTML = cols.map((c, i) => `<th${numCol(c) ? ' class="num mono"' : ''}>${i === 1 ? 'Total' : c.kind === 'money' && !/^term\d_fee$/.test(c.key) ? inr(sum(c.key)) : ''}</th>`).join('');
    $('#sd-dl').href = `/api/reports/students/detail.xlsx?status=${encodeURIComponent(v('sd-status'))}&transport=${encodeURIComponent(v('sd-transport'))}&class=${encodeURIComponent(v('sd-class'))}&bus=${encodeURIComponent(v('sd-bus'))}&village=${encodeURIComponent(v('sd-village'))}&fee=${encodeURIComponent(v('sd-fee'))}&q=${encodeURIComponent(q)}&filters=${encodeURIComponent(cf ? cf.json() : '[]')}`; // the file has what is shown
  };
  ['sd-status', 'sd-transport', 'sd-class', 'sd-bus', 'sd-village', 'sd-fee'].forEach((id) => $(`#${id}`).addEventListener('change', filter));
  $('#sd-find').addEventListener('input', filter);
  const optsOf = (c) => (c.key === 'bus_no' || c.key === 'evening_bus_no' ? buses.map((b) => ({ value: b, label: busName(b) })) : uniq((x) => x[c.key]).sort().map((v) => ({ value: v, label: v })));
  cf = await columnFilterBar($('#sd-cf'), {
    report: 'studentdetail', onChange: () => filter(),
    columns: cols.map((c) => ({ key: c.key, label: c.label, type: c.type, get: (x) => x[c.key], ...(c.type === 'select' ? { options: optsOf(c) } : {}) })),
  });
  filter();
}

// ---------- Fuel & mileage report: what each bus bought, spent and its mileage, for a month or a year

async function viewFuelReport(arg = '') {
  // hash: view ! year ! month ! bus   (view is "monthly", "yearly" or "between"; year and month default to today's; between: view ! from YYYY-MM ! to YYYY-MM ! bus)
  const [viewPart = '', yearPart = '', monthPart = '', busPart = ''] = arg ? arg.split('!') : [];
  if (viewPart === 'between') return viewFuelBetween(yearPart, monthPart, busPart);
  const yearly = viewPart === 'yearly';
  const todayDate = new Date().toLocaleDateString('en-CA');
  const thisYear = acadStart(todayDate);
  const year = /^\d{4}$/.test(yearPart) ? Number(yearPart) : thisYear;
  const month = /^(0?[1-9]|1[0-2])$/.test(monthPart) ? Number(monthPart) : Number(todayDate.slice(5, 7));
  const { from, to } = acadRange(year, month, yearly);
  const lists = await getLists(true);
  const selectedBus = lists.buses.some((b) => b.bus_no === busPart) ? busPart : '';
  // the period before (the month before, or the year before), to show how the mileage changed
  const prevMonth = addMonths(ymOf(acadMonthYear(year, month), month), -1);
  const prevFrom = yearly ? acadRange(year - 1, 4, true).from : `${prevMonth}-01`;
  const prevTo = yearly ? acadRange(year - 1, 4, true).to : monthEnd(prevMonth);
  const [report, prevReport] = await Promise.all([
    api(`/api/reports/fuel?start_date=${from}&end_date=${to}&bus_no=${encodeURIComponent(selectedBus)}`),
    api(`/api/reports/fuel?start_date=${prevFrom}&end_date=${prevTo}&bus_no=${encodeURIComponent(selectedBus)}`),
  ]);
  const prevOf = new Map(prevReport.buses.map((b) => [b.bus_no, b]));
  const mileChange = (cur, prev) => deltaHtml(cur, prev, { good: true, money: false, unit: ' km/L' }) || '<span class="hint">—</span>';
  const periodName = acadName(year, month, yearly);
  const km = (v) => (v === '' ? '—' : `${Number(v).toLocaleString('en-IN')} km`);
  const kmpl = (v, est) => (v === '' ? '—' : `${est ? '≈ ' : ''}${v} km/L`);
  const rupee = (v) => (v === '' ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
  const t = report.totals;
  const withMileage = report.buses.filter((b) => b.mileage !== '');
  const best = Math.max(1, ...withMileage.map((b) => b.mileage));
  const sel = (id, label, options, current) => `<div class="fgroup"><label for="${id}">${label}</label><select id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  const busNos = lists.buses.map((b) => b.bus_no);

  main.innerHTML = `
    ${reportTabs('fuelreport')}<div class="topbar"><div><h1>Fuel &amp; mileage report</h1><p class="sub">Diesel and petrol bought and spent, and the mileage worked out from the odometer readings, for one month or one academic year · record fuel on each bus's Fuel expense tab</p></div></div>
    <form class="report-filter" id="fuelreport-filter">
      ${sel('fr-view', 'View', [['monthly', 'Monthly'], ['yearly', 'Academic year'], ['between', 'Between months']], yearly ? 'yearly' : 'monthly')}
      ${yearly ? '' : sel('fr-month', 'Month', acadMonthOptions(), month)}
      ${sel('fr-year', 'Academic year', acadYearOptions(thisYear), year)}
      <div class="fgroup"><label for="fr-bus">Bus</label><select id="fr-bus"><option value="">All buses</option>${lists.buses.map((bus) => `<option value="${esc(bus.bus_no)}" ${bus.bus_no === selectedBus ? 'selected' : ''}>${esc(bus.label)}</option>`).join('')}</select></div>
    </form>
    <div class="strip">
      <div><div class="n">${Number(t.litres).toLocaleString('en-IN')} L</div><div class="d">Diesel / petrol bought · ${t.fills} fill${t.fills === 1 ? '' : 's'}</div></div>
      <div><div class="n">${inr(t.amount)}</div><div class="d">Fuel cost</div></div>
      <div><div class="n">${rupee(t.avg_price)}</div><div class="d">Average price per litre</div></div>
      <div><div class="n">${km(t.km)}</div><div class="d">Km covered (from odometer readings)</div></div>
      <div><div class="n">${kmpl(t.mileage, t.estimated)}</div><div class="d">Mileage${t.cost_per_km !== '' ? ` · ${rupee(t.cost_per_km)} per km` : ''}</div></div>
    </div>
    ${withMileage.length > 1 ? `<div class="panel report-panel"><div class="panel-h"><h2>Mileage by bus · ${esc(periodName)}</h2><span class="hint">km per litre: higher is better</span></div>
      <div class="mbars">${withMileage.map((b) => `<div class="mbar"><span class="mlabel">${esc(busName(b.bus_no))}</span><div class="mtrack"><div class="mfill" style="width:${((b.mileage / best) * 100).toFixed(1)}%;background:${CHART_COLORS[busNos.indexOf(b.bus_no) % CHART_COLORS.length]}"></div></div><span class="mval">${kmpl(b.mileage, b.estimated)}</span></div>`).join('')}</div></div>` : ''}
    <div class="panel report-panel">
      <div class="panel-h"><h2>${selectedBus ? `${esc(busName(selectedBus))}` : 'Buses'} · ${esc(periodName)}${selectedBus ? busSub(selectedBus) : ''}</h2><span class="hint">Mileage = km between odometer readings ÷ litres put in · ≈ means an estimate, because the tank was not marked full at both readings</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Bus / registration</th><th>Model</th><th>Seat capacity</th><th>Fills</th><th>Litres</th><th>Fuel cost</th><th>Avg ₹ / L</th><th>Km covered</th><th>Mileage</th><th title="Compared with the ${yearly ? 'year' : 'month'} before">Mileage change</th><th>₹ per km</th></tr></thead>
      <tbody>${report.buses.map((b) => `<tr>
        <td><button class="text-link" data-go="#bus/${encodeURIComponent(b.bus_no)}">${esc(busName(b.bus_no))}</button><div class="hint">${esc(b.reg_no || 'Registration not recorded')}</div></td>${modelCell(b.bus_no)}
        <td class="mono">${b.fills}</td><td class="mono">${b.litres ? Number(b.litres).toLocaleString('en-IN') : '—'}</td><td class="mono">${b.amount ? inr(b.amount) : '—'}</td><td class="mono">${rupee(b.avg_price)}${(b.avg_by_fuel || []).length > 1 ? b.avg_by_fuel.map((x) => `<div class="hint">${esc(x.fuel)} ${rupee(x.avg_price)}</div>`).join('') : ''}</td>
        <td class="mono">${b.km ? km(b.km) : '—'}</td><td class="mono">${b.mileage === '' ? '<span class="hint">no readings</span>' : `<b>${kmpl(b.mileage, b.estimated)}</b>`}</td><td class="mono">${mileChange(b.mileage, prevOf.get(b.bus_no)?.mileage ?? '')}</td><td class="mono">${rupee(b.cost_per_km)}</td>
      </tr>`).join('') || '<tr><td colspan="11" class="hint">No buses.</td></tr>'}
      ${report.buses.length > 1 ? `<tr><td><b>All buses</b></td><td></td><td class="mono"><b>${t.fills}</b></td><td class="mono"><b>${Number(t.litres).toLocaleString('en-IN')}</b></td><td class="mono"><b>${inr(t.amount)}</b></td><td class="mono"><b>${rupee(t.avg_price)}</b></td><td class="mono"><b>${km(t.km)}</b></td><td class="mono"><b>${kmpl(t.mileage, t.estimated)}</b></td><td class="mono">${mileChange(t.mileage, prevReport.totals.mileage)}</td><td class="mono"><b>${rupee(t.cost_per_km)}</b></td></tr>` : ''}
      </tbody></table></div>
    </div>`;

  const go = (over = {}) => {
    const v = { view: yearly ? 'yearly' : 'monthly', year, month, bus: selectedBus, ...over };
    location.hash = `#fuelreport/${encodeURIComponent(`${v.view}!${v.year}!${v.month}!${v.bus}`)}`;
  };
  $('#fr-view').addEventListener('change', (e) => go({ view: e.target.value }));
  $('#fr-month')?.addEventListener('change', (e) => go({ month: e.target.value }));
  $('#fr-year').addEventListener('change', (e) => go({ year: e.target.value }));
  $('#fr-bus').addEventListener('change', (e) => go({ bus: e.target.value }));
}

// ---------- Late & extra km report

// Students report: for each village, the students there and how they come to school.
async function viewStudentReport() {
  const r = await api('/api/reports/students');
  const t = r.totals;
  const n = (v) => Number(v).toLocaleString('en-IN');
  main.innerHTML = `
    ${reportTabs('studentreport')}<div class="topbar"><div><h1>Students report</h1><p class="sub">Each village: its students, how many come in a school bus, how many by outbus (other public or private transport), how many stay in the hostel, how many have paid the bus fee terms due so far (set under Settings) and how many have not, and how many are not placed yet · choose the bus or Outbus on the <a href="#attendance">Attendance page</a></p></div></div>
    <div class="strip">
      <div><div class="n">${n(t.total)}</div><div class="d">Students</div></div>
      <div><div class="n">${n(t.villages)}</div><div class="d">Villages</div></div>
      <div><div class="n">${n(t.bus)}</div><div class="d">In a school bus</div></div>
      <div><div class="n">${n(t.outbus)}</div><div class="d">By outbus</div></div>
      <div><div class="n">${n(t.hostel)}</div><div class="d">In the hostel</div></div>
      <div><div class="n">${n(t.kg)}</div><div class="d">KG</div></div>
      ${t.late_evening ? `<div><div class="n">${n(t.late_evening)}</div><div class="d">On the late evening trip</div></div>` : ''}
      <div><div class="n">${n(t.pending)}</div><div class="d">Not placed yet</div></div>
    </div>
    <div class="panel cf-panel" id="sr-cf"></div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>By village</h2><input type="search" id="sr-search" placeholder="Search villages…" aria-label="Search villages"><select id="sr-fee" aria-label="Bus fee status"><option value="">All villages</option><option value="Pending">With fees pending</option><option value="Paid">Fees all paid</option></select><a class="btn ghost" id="sr-dl" href="/api/reports/students.xlsx" download>Download Excel</a></div>
      <div class="tbl-wrap"><table id="sr-table"><thead><tr><th>Village</th><th title="When the bus picks up in the morning at the stop of this village">Boarding time</th><th class="num">Students</th><th class="num">School bus</th><th class="num">Outbus</th><th class="num">Hostel</th><th class="num" title="KG students ride a bus and pay the KG share of the fee set in Settings (none by default); they are also counted in School bus">KG</th><th class="num" title="Students on a bus who have paid every term due so far">Fees paid</th><th class="num" title="Students on a bus with a term due that is not paid yet">Fees pending</th><th class="num" title="The money still to be paid by those students, from the fee of each village (Village fees page)">Amount pending</th><th class="num">Not placed yet</th></tr></thead>
      <tbody>${r.villages.map((v, i) => `<tr class="sr-row" data-i="${i}" data-text="${esc(v.village.toLowerCase())}" data-unpaid="${v.fee_unpaid}" data-paid="${v.fee_paid}" data-key="${esc(v.key)}" tabindex="0" title="Open the Fee status report for this village"><td><b>${esc(v.village || 'No village')}</b></td><td>${(v.boarding || []).map((b) => `<div class="mono">${clock12(b.time)}${v.boarding.length > 1 ? ` <span class="hint">${esc(busName(b.bus_no))}</span>` : ''}</div>`).join('') || '<span class="hint">—</span>'}</td><td class="num mono">${n(v.total)}</td><td class="num mono">${n(v.bus)}</td><td class="num mono">${n(v.outbus)}</td><td class="num mono">${n(v.hostel)}</td><td class="num mono">${n(v.kg)}</td><td class="num mono">${n(v.fee_paid)}</td><td class="num mono">${v.fee_unpaid ? `<span class="pill warn"><i></i>${n(v.fee_unpaid)}</span>` : '0'}</td><td class="num mono" ${v.fee_not_set ? `title="The fee of this village is not set for ${v.fee_not_set} students"` : ''}>${v.amount_pending ? inr(v.amount_pending) : '—'}${v.fee_not_set ? ' <span class="hint">*</span>' : ''}</td><td class="num mono">${v.pending ? `<span class="pill warn"><i></i>${n(v.pending)}</span>` : '0'}</td></tr>`).join('') || '<tr><td colspan="11" class="hint">No students yet.</td></tr>'}</tbody>
      <tfoot><tr><th>Total</th><th></th><th class="num mono">${n(t.total)}</th><th class="num mono">${n(t.bus)}</th><th class="num mono">${n(t.outbus)}</th><th class="num mono">${n(t.hostel)}</th><th class="num mono">${n(t.kg)}</th><th class="num mono">${n(t.fee_paid)}</th><th class="num mono">${n(t.fee_unpaid)}</th><th class="num mono">${inr(t.amount_pending)}</th><th class="num mono">${n(t.pending)}</th></tr></tfoot></table></div>
    </div>`;
  const srFilter = () => {
    const q = $('#sr-search').value.trim().toLowerCase();
    const fee = $('#sr-fee').value;
    $$('tr.sr-row').forEach((tr) => { tr.hidden = (Boolean(q) && !tr.dataset.text.includes(q)) || (fee === 'Pending' && Number(tr.dataset.unpaid) === 0) || (fee === 'Paid' && (Number(tr.dataset.unpaid) > 0 || Number(tr.dataset.paid) === 0)) || (srCf && !srCf.test(r.villages[Number(tr.dataset.i)])); });
    $('#sr-dl').href = `/api/reports/students.xlsx?filters=${encodeURIComponent(srCf ? srCf.json() : '[]')}${fee ? `&fee=${fee}` : ''}`; // the file has the same villages as the table
  };
  let srCf = null;
  $('#sr-search').addEventListener('input', srFilter);
  $('#sr-fee').addEventListener('change', srFilter);
  srCf = await columnFilterBar($('#sr-cf'), {
    report: 'byvillage', onChange: () => srFilter(),
    columns: [{ key: 'village', label: 'Village', type: 'text', get: (v) => v.village },
      { key: 'boarding', label: 'Boarding time', type: 'text', get: (v) => (v.boarding || []).map((b) => `${b.time} bus ${b.bus_no}`).join(' ') },
      ...[['total', 'Students'], ['bus', 'School bus'], ['outbus', 'Outbus'], ['hostel', 'Hostel'], ['kg', 'KG'], ['fee_paid', 'Fees paid'], ['fee_unpaid', 'Fees pending'], ['amount_pending', 'Amount pending'], ['pending', 'Not placed yet']].map(([key, label]) => ({ key, label, type: 'number', get: (v) => v[key] }))],
  });
  // a village's row opens the Fee status report with that village chosen
  const open = (tr) => { location.hash = `#feestatus/${encodeURIComponent(`${tr.dataset.key}!!`)}`; };
  $$('tr.sr-row').forEach((tr) => {
    tr.addEventListener('click', () => open(tr));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(tr); } });
  });
}

// Drivers and cleaners: the people (bus, salary, beta, joining and leaving), their attendance by week, and the beta to pay each week. arg: "tab!week"
async function viewDrivers(arg = '') {
  const [tab = 'people', weekArg = ''] = arg.split('!');
  const tabs = `<nav class="rtabs rtabs-main" aria-label="Drivers and cleaners">${[['people', 'People'], ['attendance', 'Attendance'], ['beta', 'Weekly beta'], ['salary', 'Monthly salary']].map(([k, l]) => `<a href="#drivers/${k}${weekArg ? `!${weekArg}` : ''}" ${tab === k ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
  const n = (x) => Number(x).toLocaleString('en-IN');
  const shortDay = (d) => `${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7]} ${d.slice(8)}`;
  const weekNav = (w, tabName) => `<div class="panel tt-head"><div class="fgroup"><label>Week</label><div class="btns" style="margin:0"><a class="btn ghost" href="#drivers/${tabName}!${shiftDay(w.week_start, -7)}">← Earlier</a> <b style="padding:0 10px;align-self:center">${fullDate(w.week_start)} to ${fullDate(w.week_end)}</b> <a class="btn ghost" href="#drivers/${tabName}!${shiftDay(w.week_start, 7)}">Later →</a> <a class="btn ghost" href="#drivers/${tabName}">This week</a></div></div>`;
  const shiftDay = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10);

  if (tab === 'salary') {
    const s = await api(`/api/staff/salary?year=${encodeURIComponent(weekArg)}`);
    main.innerHTML = `${tabs}<div class="topbar"><div><h1>Monthly salary</h1><p class="sub">What each driver and cleaner was paid every month, from the salary file (load or update it under <a href="#import">Import</a> → Driver and cleaner salary) · each bus's month is also in the Income / Expense report</p></div></div>
      <div class="panel tt-head"><div class="fgroup"><label for="sal-year">Academic year</label><select id="sal-year">${(s.years.length ? s.years : [s.year]).map((y) => `<option value="${y}" ${y === s.year ? 'selected' : ''}>${y}-${String(y + 1).slice(2)} (April to March)</option>`).join('')}</select></div></div>
      <div class="strip"><div><div class="n">${inr(s.total)}</div><div class="d">Paid in ${s.year}-${String(s.year + 1).slice(2)}</div></div><div><div class="n">${s.rows.length}</div><div class="d">People</div></div></div>
      <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Role</th><th>Name</th><th>Bus</th>${s.months.map((m) => `<th class="num">${esc(m.label.split(' ')[0].slice(0, 3))}</th>`).join('')}<th class="num">Total</th></tr></thead>
        <tbody>${s.rows.map((r) => `<tr><td>${esc(r.role)}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.buses.map((b) => busName(b)).join(', ') || '—')}</td>${s.months.map((m) => `<td class="num mono">${r.months[m.key] ? inr(r.months[m.key]) : '—'}</td>`).join('')}<td class="num mono"><b>${inr(r.total)}</b></td></tr>`).join('') || `<tr><td colspan="${4 + s.months.length}" class="hint">No salary loaded for this academic year yet. Use Import → Driver and cleaner salary.</td></tr>`}</tbody>
        ${s.rows.length ? `<tfoot><tr><th colspan="3">Total</th>${s.months.map((m) => `<th class="num mono">${s.month_totals[m.key] ? inr(s.month_totals[m.key]) : '—'}</th>`).join('')}<th class="num mono">${inr(s.total)}</th></tr></tfoot>` : ''}</table></div></div>`;
    $('#sal-year').addEventListener('change', (e) => { location.hash = `#drivers/salary!${e.target.value}`; });
    return;
  }

  if (tab === 'attendance' || tab === 'beta') {
    const w = await api(`/api/staff/${tab === 'beta' ? 'beta' : 'attendance'}?week=${encodeURIComponent(weekArg)}`);
    if (tab === 'beta') {
      const cols = 3 + w.days.length + 8;
      main.innerHTML = `${tabs}<div class="topbar"><div><h1>Weekly beta</h1><p class="sub">Days present × the beta per day, plus any extra pay, for every driver and cleaner · a half day counts 0.5 · change the marks under Attendance · what is marked paid is booked to the bus as an expense (Driver beta or Cleaner beta)</p></div></div>
        ${weekNav(w, 'beta')}<div class="fgroup"><label>&nbsp;</label><button class="btn" type="button" id="wb-paid-all" title="Marks everyone who has not been marked paid as paid what they are due for this week">Mark all paid</button> <a class="btn ghost" href="/api/staff/beta.xlsx?week=${encodeURIComponent(w.week_start)}" download>Download Excel</a></div></div>
        ${w.total.no_beta ? `<p class="hint" style="color:var(--warn)">${w.total.no_beta} ${w.total.no_beta === 1 ? 'person has' : 'people have'} days present but no beta per day: set it under People.</p>` : ''}
        <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Role</th><th>Name</th><th>Bus</th>${w.days.map((d) => `<th class="num">${shortDay(d)}</th>`).join('')}<th class="num">Days present</th><th class="num">Beta per day</th><th class="num">Days × beta</th><th class="num" title="Extra pay for this week, for example work on a holiday">Extra pay</th><th class="num">Total to pay</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead>
        <tbody>${w.rows.map((r) => `<tr data-staff="${esc(r.staff_id)}"><td>${esc(r.role)}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.buses.map((b) => busName(b)).join(', ') || '—')}</td>${r.marks.map((m) => `<td class="num mono">${{ Present: 'P', 'Half day': 'H', Absent: 'A' }[m] || '·'}</td>`).join('')}<td class="num mono">${n(r.days_present)}</td><td class="num mono">${r.beta === '' ? '—' : inr(r.beta)}</td><td class="num mono">${r.amount === '' ? '—' : inr(r.amount)}</td>
          <td class="num mono"><button type="button" class="text-link wb-extra" title="${esc(r.extra_comment || 'Add or change the extra pay of this week')}">${r.extra ? inr(r.extra) : '+ add'}</button>${r.extra_comment ? `<div class="hint">${esc(r.extra_comment)}</div>` : ''}</td>
          <td class="num mono"><b>${r.total === '' ? '—' : inr(r.total)}</b></td>
          <td class="num mono">${r.paid === '' ? (r.total > 0 ? '<button type="button" class="btn ghost wb-pay">Mark paid</button>' : '—') : `${r.paid_source === 'sheet' ? `${inr(r.paid)}<div class="hint">from the sheet</div>` : `<button type="button" class="text-link wb-pay">${inr(r.paid)}</button><div class="hint">${r.paid_date ? fullDate(r.paid_date) : ''}</div>`}`}</td>
          <td class="num mono">${r.balance === '' ? '—' : r.balance === 0 ? '<span class="hint">0</span>' : `<b>${inr(r.balance)}</b>`}</td></tr>`).join('') || `<tr><td colspan="${cols}" class="hint">Nobody is working in this week.</td></tr>`}</tbody>
        <tfoot><tr><th colspan="3">Total</th>${w.days.map(() => '<th></th>').join('')}<th class="num mono">${n(w.total.days_present)}</th><th></th><th class="num mono">${inr(w.total.amount)}</th><th class="num mono">${inr(w.total.extra)}</th><th class="num mono">${inr(w.total.total)}</th><th class="num mono">${inr(w.total.paid)}</th><th class="num mono">${inr(w.total.balance)}</th></tr></tfoot></table></div></div>`;
      const row = (el) => w.rows.find((x) => x.staff_id === el.closest('tr').dataset.staff);
      const reload = () => viewDrivers(`beta!${w.week_start}`);
      const dialog = (title, bodyHtml, onSave, onRemove) => {
        const dlg = document.createElement('dialog');
        dlg.className = 'dlg';
        dlg.innerHTML = `<form novalidate><h2>${esc(title)}</h2><div class="error" id="wd-error" hidden></div><div class="dlg-grid">${bodyHtml}</div><div class="btns"><button class="btn ghost" type="button" id="wd-close">Close</button>${onRemove ? '<button class="btn ghost danger" type="button" id="wd-remove">Take it away</button>' : ''}<button class="btn" type="submit">Save</button></div></form>`;
        document.body.append(dlg);
        dlg.addEventListener('close', () => dlg.remove());
        const fail = (err) => { $('#wd-error', dlg).textContent = err.message; $('#wd-error', dlg).hidden = false; };
        $('#wd-close', dlg).addEventListener('click', () => dlg.close());
        $('#wd-remove', dlg)?.addEventListener('click', async () => { try { await onRemove(); dlg.close(); await reload(); } catch (err) { fail(err); } });
        $('form', dlg).addEventListener('submit', async (ev) => { ev.preventDefault(); try { await onSave(dlg); dlg.close(); await reload(); } catch (err) { fail(err); } });
        dlg.showModal();
      };
      $$('.wb-extra').forEach((btn) => btn.addEventListener('click', () => {
        const r = row(btn);
        dialog(`Extra pay of ${r.name}`, `<p class="hint full">For the week of ${fullDate(w.week_start)}, for example work on a holiday. It is added to the total to pay.</p>
          <div class="field"><label for="wx-amount">Extra amount (₹)</label><input id="wx-amount" type="number" min="0" step="1" value="${esc(r.extra)}"></div>
          <div class="field full"><label for="wx-comment">Comment</label><input id="wx-comment" maxlength="200" value="${esc(r.extra_comment)}" placeholder="What the extra work was"></div>`,
        (dlg) => postJSON('/api/staff/extra-pay', { staff_id: r.staff_id, week: w.week_start, amount: $('#wx-amount', dlg).value, comment: $('#wx-comment', dlg).value }),
        r.extra ? () => postJSON('/api/staff/extra-pay', { staff_id: r.staff_id, week: w.week_start, amount: '' }) : null);
      }));
      $$('.wb-pay').forEach((btn) => btn.addEventListener('click', () => {
        const r = row(btn);
        dialog(`Paid to ${r.name}`, `<p class="hint full">For the week of ${fullDate(w.week_start)}: total to pay ${r.total === '' ? '—' : inr(r.total)}. The amount paid is booked to the bus as a ${r.role === 'Cleaner' ? 'Cleaner' : 'Driver'} beta expense.</p>
          <div class="field"><label for="wp-amount">Amount paid (₹)</label><input id="wp-amount" type="number" min="0" step="1" value="${esc(r.paid === '' ? r.total : r.paid)}"></div>
          <div class="field"><label for="wp-date">Date paid</label><input id="wp-date" type="date" max="${esc(w.today)}" value="${esc(r.paid_date || w.today)}"></div>`,
        (dlg) => postJSON('/api/staff/paid', { staff_id: r.staff_id, week: w.week_start, amount: $('#wp-amount', dlg).value, paid_date: $('#wp-date', dlg).value }),
        r.paid !== '' ? () => postJSON('/api/staff/paid', { staff_id: r.staff_id, week: w.week_start, amount: '' }) : null);
      }));
      $('#wb-paid-all').addEventListener('click', async () => {
        if (!confirm(`Mark everyone who is not paid yet as paid what they are due for this week? It is booked to the buses as expenses.`)) return;
        try { const r = await postJSON('/api/staff/paid/all', { week: w.week_start }); toast(`${r.paid} marked paid.${r.skipped.length ? ` ${r.skipped.length} could not be: ${r.skipped.slice(0, 2).join('; ')}` : ''}`); await reload(); } catch (err) { toast(err.message); }
      });
      return;
    }
    main.innerHTML = `${tabs}<div class="topbar"><div><h1>Attendance of drivers and cleaners</h1><p class="sub">A driver is marked present by itself when they press START in the Drive page (App update). Everything can be changed by hand (Manual update).</p></div></div>
      ${weekNav(w, 'attendance')}<div class="fgroup"><label>&nbsp;</label><button class="btn" type="button" id="sa-all-week" title="Marks everyone who has no mark yet as present, Monday to Saturday (up to today). Then change the ones who were absent.">Mark all present (Mon to Sat)</button> <button class="btn ghost" type="button" id="sa-clear-week" title="Takes away every mark of this week, so it can be done again">Clear all</button></div></div>
      <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Role</th><th>Name</th><th>Bus</th>${w.days.map((d) => `<th class="num">${shortDay(d)}${d <= w.today ? `<div><button type="button" class="text-link sa-all-day" data-date="${d}" title="Mark everyone who has no mark on this day as present">all present</button> · <button type="button" class="text-link sa-clear-day" data-date="${d}" title="Take away every mark of this day">clear</button></div>` : ''}</th>`).join('')}<th class="num">Days</th></tr></thead>
      <tbody>${w.rows.map((r) => `<tr data-staff="${esc(r.staff_id)}"><td>${esc(r.role)}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.buses.map((b) => busName(b)).join(', ') || '—')}</td>${w.days.map((d) => {
        const c = r.cells[d];
        const off = d > w.today || (r.joined_date && d < r.joined_date) || (r.left_date && d > r.left_date);
        return `<td class="num">${off ? '<span class="hint">·</span>' : `<select class="sa-mark" data-date="${d}" aria-label="${esc(r.name)} ${d}"><option value=""></option>${['Present', 'Half day', 'Absent'].map((st) => `<option ${c?.status === st ? 'selected' : ''}>${st}</option>`).join('')}</select>${c ? `<div class="hint">${c.source === 'App start' ? 'App update' : 'Manual update'}</div>` : ''}`}</td>`;
      }).join('')}<td class="num mono sa-days">${n(r.days_present)}</td></tr>`).join('') || '<tr><td colspan="11" class="hint">Nobody is working in this week. Add people under People.</td></tr>'}</tbody></table></div></div>`;
    const markAll = async (dates) => {
      if (!dates.length) { toast('There is no day to mark yet.'); return; }
      try { const r = await postJSON('/api/staff/attendance/all', { dates }); toast(r.marked ? `${r.marked} marked present. Change the ones who were absent.` : 'Everyone already has a mark.'); await viewDrivers(`attendance!${w.week_start}`); } catch (err) { toast(err.message); }
    };
    const clearMarks = async (dates, what) => {
      if (!confirm(`Clear all the marks of ${what}? This takes away the marks made by hand and the ones from the app.`)) return;
      try { const r = await postJSON('/api/staff/attendance/clear', { dates }); toast(r.cleared ? `${r.cleared} marks cleared.` : 'There was nothing to clear.'); await viewDrivers(`attendance!${w.week_start}`); } catch (err) { toast(err.message); }
    };
    $('#sa-clear-week').addEventListener('click', () => clearMarks(w.days, 'this week'));
    $$('.sa-clear-day').forEach((b) => b.addEventListener('click', () => clearMarks([b.dataset.date], fullDate(b.dataset.date))));
    $('#sa-all-week').addEventListener('click', () => markAll(w.days.slice(0, 6).filter((d) => d <= w.today)));
    $$('.sa-all-day').forEach((b) => b.addEventListener('click', () => markAll([b.dataset.date])));
    $$('.sa-mark').forEach((sel) => sel.addEventListener('change', async () => {
      const tr = sel.closest('tr');
      sel.disabled = true;
      try { await postJSON('/api/staff/attendance', { staff_id: tr.dataset.staff, date: sel.dataset.date, status: sel.value }); await viewDrivers(`attendance!${w.week_start}`); } catch (err) { toast(err.message); sel.disabled = false; }
    }));
    return;
  }

  const [d, users] = await Promise.all([api('/api/staff'), api('/api/users').catch(() => ({ users: [] }))]);
  const logins = (users.users || []).filter((u) => u.role === 'driver' && u.status === 'active');
  const loginName = (id) => { const u = logins.find((x) => String(x.user_id) === String(id)); return u ? u.name || u.email || u.phone : ''; };
  main.innerHTML = `${tabs}<div class="topbar"><div><h1>Drivers and cleaners</h1><p class="sub">Who drives or cleans which bus, their salary and beta, joining and leaving dates, and substitutes for a bus</p></div><button class="btn" type="button" id="dr-add">+ Add a driver or cleaner</button></div>
    <div class="panel tt-head"><div class="fgroup"><label for="dr-find">Search</label><input id="dr-find" type="search" placeholder="Name" autocomplete="off"></div>
      <div class="fgroup"><label for="dr-role">Role</label><select id="dr-role"><option value="">All</option><option>Driver</option><option>Cleaner</option><option>Casual leave driver</option></select></div>
      <div class="fgroup"><label for="dr-status">Status</label><select id="dr-status"><option value="Working">Working</option><option value="Left">Left</option><option value="">All</option></select></div>
      <div class="fgroup"><label for="dr-bus">Bus</label><select id="dr-bus"><option value="">All buses</option>${d.buses.map((b) => `<option value="${esc(b)}">${esc(busName(b))}</option>`).join('')}</select></div>
      <div class="fgroup"><label>&nbsp;</label><a class="btn ghost" href="/api/staff.xlsx" download>Download Excel</a></div></div>
    <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Bus now</th><th>Substitute now</th><th class="num">Salary</th><th class="num">Beta per day</th><th>Phone</th><th>Joined</th><th>Left</th><th>App login</th><th></th></tr></thead>
    <tbody>${d.staff.map((s) => `<tr data-staff="${esc(s.staff_id)}" data-text="${esc(s.name.toLowerCase())}" data-role="${esc(s.role)}" data-status="${esc(s.status)}" data-buses="${esc(s.allocations.map((a) => a.bus_no).join(' '))}"><td><b>${esc(s.name)}</b>${s.licence_no ? `<div class="hint">Licence ${esc(s.licence_no)}${s.licence_valid_until ? ` · until ${fullDate(s.licence_valid_until)}` : ''}</div>` : ''}</td><td>${esc(s.role)}</td>
      <td>${s.buses_now.filter((b) => b.kind === 'Regular').map((b) => esc(busName(b.bus_no))).join(', ') || '<span class="hint">—</span>'}</td><td>${s.buses_now.filter((b) => b.kind === 'Substitute').map((b) => esc(busName(b.bus_no))).join(', ') || '<span class="hint">—</span>'}</td>
      <td class="num mono">${s.salary === '' ? '—' : inr(s.salary)}</td><td class="num mono">${s.beta === '' ? '—' : inr(s.beta)}</td><td>${esc(s.phone || '—')}</td><td>${s.joined_date ? fullDate(s.joined_date) : '—'}</td><td>${s.left_date ? fullDate(s.left_date) : '—'}</td><td>${esc(loginName(s.user_id) || (s.user_id ? 'linked' : '—'))}</td>
      <td class="tt-acts"><button type="button" class="btn ghost dr-bus">Buses</button> <button type="button" class="icon-btn dr-edit" aria-label="Edit ${esc(s.name)}" title="Edit">${ICON_EDIT}</button></td></tr>`).join('') || '<tr><td colspan="11" class="hint">No driver or cleaner has been added yet.</td></tr>'}</tbody></table></div></div>`;
  const filter = () => {
    const q = $('#dr-find').value.trim().toLowerCase();
    const role = $('#dr-role').value;
    const status = $('#dr-status').value;
    const bus = $('#dr-bus').value;
    $$('tbody tr[data-staff]').forEach((tr) => { tr.hidden = (Boolean(q) && !tr.dataset.text.includes(q)) || (Boolean(role) && tr.dataset.role !== role) || (Boolean(status) && tr.dataset.status !== status) || (Boolean(bus) && !tr.dataset.buses.split(' ').includes(bus)); });
  };
  ['dr-find', 'dr-role', 'dr-status', 'dr-bus'].forEach((id) => $(`#${id}`).addEventListener(id === 'dr-find' ? 'input' : 'change', filter));
  filter();
  const byId = (id) => d.staff.find((x) => x.staff_id === id);
  const again = () => viewDrivers('people');

  const personDialog = (s) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    const v = (k) => esc(s?.[k] ?? '');
    dlg.innerHTML = `<form id="dp-form" novalidate><h2>${s ? 'Edit' : 'Add'} a driver or cleaner</h2><div class="error" id="dp-error" hidden></div>
      <div class="dlg-grid">
        <div class="field full"><label for="dp-name">Name<span class="req">*</span></label><input id="dp-name" maxlength="80" value="${v('name')}" autocomplete="off"></div>
        <div class="field"><label for="dp-role">Role<span class="req">*</span></label><select id="dp-role"><option ${s?.role === 'Driver' || !s ? 'selected' : ''}>Driver</option><option ${s?.role === 'Cleaner' ? 'selected' : ''}>Cleaner</option><option ${s?.role === 'Casual leave driver' ? 'selected' : ''}>Casual leave driver</option></select></div>
        <div class="field"><label for="dp-phone">Phone</label><input id="dp-phone" value="${v('phone')}" inputmode="tel"></div>
        <div class="field"><label for="dp-salary">Salary (₹ a month)</label><input id="dp-salary" type="number" min="0" step="1" value="${v('salary')}"></div>
        <div class="field"><label for="dp-beta">Beta (₹ a day)</label><input id="dp-beta" type="number" min="0" step="1" value="${v('beta')}"></div>
        <div class="field"><label for="dp-joined">Date of joining</label><input id="dp-joined" type="date" value="${v('joined_date')}"></div>
        <div class="field"><label for="dp-left">Date of leaving</label><input id="dp-left" type="date" value="${v('left_date')}"></div>
        <div class="field"><label for="dp-licence">Licence no (drivers)</label><input id="dp-licence" value="${v('licence_no')}"></div>
        <div class="field"><label for="dp-licvalid">Licence valid until</label><input id="dp-licvalid" type="date" value="${v('licence_valid_until')}"></div>
        <div class="field full"><label for="dp-login">App login (a driver's attendance is marked when this login presses START)</label><select id="dp-login"><option value="">None</option>${logins.map((u) => `<option value="${esc(u.user_id)}" ${String(s?.user_id) === String(u.user_id) ? 'selected' : ''}>${esc(u.name || u.email || u.phone)}${u.bus_no ? ` · bus ${esc(u.bus_no)}` : ''}</option>`).join('')}</select></div>
        <div class="field full"><label for="dp-notes">Notes</label><input id="dp-notes" maxlength="200" value="${v('notes')}"></div>
      </div>
      <div class="btns"><button class="btn ghost" type="button" id="dp-close">Close</button>${s ? '<button class="btn ghost danger" type="button" id="dp-del">Delete</button>' : ''}<button class="btn" type="submit">Save</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    const q = (id) => $(`#${id}`, dlg);
    q('dp-close').addEventListener('click', () => dlg.close());
    q('dp-del')?.addEventListener('click', async () => {
      if (!confirm(`Delete ${s.name} with their bus lines? Their attendance marks stay. To keep the history, put a date of leaving instead.`)) return;
      try { await postJSON('/api/staff/remove', { staff_id: s.staff_id }); dlg.close(); await again(); } catch (err) { q('dp-error').textContent = err.message; q('dp-error').hidden = false; }
    });
    q('dp-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await postJSON('/api/staff', { staff_id: s?.staff_id || '', name: q('dp-name').value, role: q('dp-role').value, phone: q('dp-phone').value, salary: q('dp-salary').value, beta: q('dp-beta').value, joined_date: q('dp-joined').value, left_date: q('dp-left').value, licence_no: q('dp-licence').value, licence_valid_until: q('dp-licvalid').value, user_id: q('dp-login').value, notes: q('dp-notes').value });
        listsCache = null; listsAge = 0;
        dlg.close();
        toast('Saved.');
        await again();
      } catch (err) { q('dp-error').textContent = err.message; q('dp-error').hidden = false; }
    });
    dlg.showModal();
  };

  const busDialog = (s) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    const today = d.today;
    dlg.innerHTML = `<h2>Buses of ${esc(s.name)}</h2><div class="error" id="db-error" hidden></div>
      <div class="tbl-wrap"><table><thead><tr><th>Bus</th><th>Kind</th><th>From</th><th>To</th><th></th></tr></thead><tbody>${s.allocations.map((a) => `<tr><td>${esc(busName(a.bus_no))}</td><td>${esc(a.kind)}</td><td>${fullDate(a.from_date)}</td><td>${a.to_date ? fullDate(a.to_date) : '<span class="hint">open</span>'}</td><td><button type="button" class="icon-btn danger" data-rm="${esc(a.allocation_id)}" aria-label="Remove this line" title="Remove">${ICON_TRASH}</button></td></tr>`).join('') || '<tr><td colspan="5" class="hint">No bus yet.</td></tr>'}</tbody></table></div>
      <form id="db-form" novalidate><h3 style="margin:14px 0 6px">Put on a bus</h3><div class="dlg-grid">
        <div class="field"><label for="db-bus">Bus</label><select id="db-bus">${d.buses.map((b) => `<option value="${esc(b)}">${esc(busName(b))}</option>`).join('')}</select></div>
        <div class="field"><label for="db-kind">Kind</label><select id="db-kind">${s.role === 'Casual leave driver' ? '' : `<option value="Regular">Regular (the bus's own ${s.role.toLowerCase()})</option>`}<option value="Substitute">Substitute (for some days)</option></select></div>
        <div class="field"><label for="db-from">From</label><input id="db-from" type="date" value="${today}"></div>
        <div class="field"><label for="db-to">To <span class="hint" id="db-to-hint">(substitutes only)</span></label><input id="db-to" type="date"></div></div>
        <p class="hint">${s.role === 'Casual leave driver' ? 'A casual leave driver covers a bus for the days from and to, whenever its driver is away.' : `A regular ${esc(s.role.toLowerCase())} ${s.role === 'Driver' ? "replaces the bus's earlier regular driver from that day, and the bus's driver name follows" : 'is added to the bus (a bus can have more than one cleaner)'}. A substitute covers the days from and to.`}</p>
        <div class="btns"><button class="btn ghost" type="button" id="db-close">Close</button><button class="btn" type="submit">Add</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    const q = (id) => $(`#${id}`, dlg);
    q('db-close').addEventListener('click', () => { dlg.close(); again(); });
    $$('[data-rm]', dlg).forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Remove this line?')) return;
      try { await postJSON('/api/staff/allocations/remove', { allocation_id: b.dataset.rm }); dlg.close(); await again(); } catch (err) { q('db-error').textContent = err.message; q('db-error').hidden = false; }
    }));
    q('db-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await postJSON('/api/staff/allocations', { staff_id: s.staff_id, bus_no: q('db-bus').value, kind: q('db-kind').value, from_date: q('db-from').value, to_date: q('db-to').value });
        listsCache = null; listsAge = 0;
        dlg.close();
        toast('Saved.');
        await again();
      } catch (err) { q('db-error').textContent = err.message; q('db-error').hidden = false; }
    });
    dlg.showModal();
  };
  $('#dr-add').addEventListener('click', () => personDialog(null));
  $$('.dr-edit').forEach((b) => b.addEventListener('click', () => personDialog(byId(b.closest('tr').dataset.staff))));
  $$('.dr-bus').forEach((b) => b.addEventListener('click', () => busDialog(byId(b.closest('tr').dataset.staff))));
}

// Village fees: the bus fee of each village for one term (and a special fee for classes X and XII), and a list to check which fee each student is linked to.
// Open to admin staff and management. arg: "check" shows the list of students.
async function viewVillageFees(arg = '') {
  const checking = arg === 'check';
  const yearArg = /^\d{4}-\d{2}$/.test(arg) ? arg : '';
  const tabs = `<nav class="rtabs rtabs-main" aria-label="Village fees"><a href="#villagefees" ${checking ? '' : 'aria-current="page"'}>Fee amounts</a><a href="#villagefees/check" ${checking ? 'aria-current="page"' : ''}>Check by student</a></nav>`;
  const n = (x) => Number(x).toLocaleString('en-IN');
  if (!checking) {
    const d = await api(`/api/village-fees${yearArg ? `?year=${encodeURIComponent(yearArg)}` : ''}`);
    const past = d.year !== d.current_year;
    const nothingSet = d.villages.every((v) => v.term1_fee === '');
    const source = d.years.find((y) => y !== d.year && y < d.year);
    main.innerHTML = `${tabs}<div class="topbar"><div><h1>Village fees ${esc(d.year)}</h1><p class="sub">${past ? `The fees of the academic year ${esc(d.year)} (the current academic year is ${esc(d.current_year)}). Students who still owe this academic year's fee show it as pending from earlier academic years in the Students report. ` : ''}The bus fee of each village for each of the three terms. Classes X and XII can have a special fee (the same for every term): a village without one uses its term fees. A village with no fee set is left out of the amounts pending. KG, hostel and outbus students pay nothing.</p></div></div>
      <div class="panel tt-head"><div class="fgroup"><label for="vf-year">Academic year</label><select id="vf-year">${d.years.map((y) => `<option ${y === d.year ? 'selected' : ''}>${esc(y)}</option>`).join('')}</select></div>
        <div class="fgroup"><label for="vf-find">Search</label><input id="vf-find" type="search" placeholder="Village" autocomplete="off"></div>
        <div class="fgroup"><label for="vf-show">Show</label><select id="vf-show"><option value="">All villages</option><option value="missing">Fee not set</option><option value="set">Fee set</option></select></div>
        <div class="fgroup"><label>&nbsp;</label><a class="btn" id="vf-dl" href="/api/village-fees.xlsx?year=${encodeURIComponent(d.year)}" download>Download Excel</a>${nothingSet && source ? ` <button class="btn ghost" type="button" id="vf-copy" title="Fills this academic year with the fees of ${esc(source)}; you can then change them">Copy the fees of ${esc(source)}</button>` : ''}</div></div>
      <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Village</th><th class="num">Students paying</th><th class="num">in X and XII</th><th class="num">Term 1 fee (₹)</th><th class="num">Term 2 fee (₹)</th><th class="num">Term 3 fee (₹)</th><th class="num">Special term 1 (₹)</th><th class="num">Special term 2 (₹)</th><th class="num">Special term 3 (₹)</th><th>Last entered by</th><th></th></tr></thead>
      <tbody>${d.villages.map((v) => `<tr data-text="${esc(v.village.toLowerCase())}" data-set="${v.term_fee === '' ? 'missing' : 'set'}" data-key="${esc(v.key)}"><td><b>${esc(v.village)}</b></td><td class="num mono">${n(v.students)}</td><td class="num mono">${n(v.special_students)}</td>
        <td class="num"><input class="vf-t1" type="number" min="0" step="1" inputmode="numeric" value="${esc(v.term1_fee)}" aria-label="Term 1 fee for ${esc(v.village)}" style="width:90px"></td>
        <td class="num"><input class="vf-t2" type="number" min="0" step="1" inputmode="numeric" value="${esc(v.term2_fee)}" aria-label="Term 2 fee for ${esc(v.village)}" style="width:90px"></td>
        <td class="num"><input class="vf-t3" type="number" min="0" step="1" inputmode="numeric" value="${esc(v.term3_fee)}" aria-label="Term 3 fee for ${esc(v.village)}" style="width:90px"></td>
        <td class="num"><input class="vf-s1" type="number" min="0" step="1" inputmode="numeric" value="${esc(v.special1_fee)}" aria-label="Special term 1 fee for ${esc(v.village)}" style="width:90px" ${v.special_students ? '' : 'title="No student of X or XII pays from this village"'}></td>
        <td class="num"><input class="vf-s2" type="number" min="0" step="1" inputmode="numeric" value="${esc(v.special2_fee)}" aria-label="Special term 2 fee for ${esc(v.village)}" style="width:90px" ${v.special_students ? '' : 'title="No student of X or XII pays from this village"'}></td>
        <td class="num"><input class="vf-s3" type="number" min="0" step="1" inputmode="numeric" value="${esc(v.special3_fee)}" aria-label="Special term 3 fee for ${esc(v.village)}" style="width:90px" ${v.special_students ? '' : 'title="No student of X or XII pays from this village"'}></td>
        <td class="hint">${v.entered_by ? `${esc(v.entered_by)}<br>${esc(String(v.entered_at).slice(0, 10))}` : '—'}</td><td><button class="btn ghost vf-save" type="button">Save</button></td></tr>`).join('') || '<tr><td colspan="11" class="hint">No students yet.</td></tr>'}</tbody></table></div></div>`;
    const filter = () => { const q = $('#vf-find').value.trim().toLowerCase(); const show = $('#vf-show').value; $('#vf-dl').href = `/api/village-fees.xlsx?year=${encodeURIComponent(d.year)}&show=${encodeURIComponent(show)}&q=${encodeURIComponent(q)}`; $$('tbody tr[data-key]').forEach((tr) => { tr.hidden = (Boolean(q) && !tr.dataset.text.includes(q)) || (Boolean(show) && tr.dataset.set !== show); }); };
    $('#vf-year').addEventListener('change', () => viewVillageFees($('#vf-year').value === d.current_year ? '' : $('#vf-year').value));
    $('#vf-copy')?.addEventListener('click', async () => { try { const r = await postJSON('/api/village-fees/copy', { from: source, to: d.year }); toast(`Copied the fees of ${r.copied} villages from ${source}.`); await viewVillageFees(yearArg); } catch (err) { toast(err.message); } });
    $('#vf-find').addEventListener('input', filter);
    $('#vf-show').addEventListener('change', filter);
    $$('.vf-save').forEach((b) => b.addEventListener('click', async () => {
      const tr = b.closest('tr');
      b.disabled = true;
      try {
        const r = await postJSON('/api/village-fees', { village_key: tr.dataset.key, year: d.year, term1_fee: $('.vf-t1', tr).value, term2_fee: $('.vf-t2', tr).value, term3_fee: $('.vf-t3', tr).value, special1_fee: $('.vf-s1', tr).value, special2_fee: $('.vf-s2', tr).value, special3_fee: $('.vf-s3', tr).value });
        toast(r.term_fee === '' ? `Fee of ${r.village} cleared.` : `Saved the fee of ${r.village}.`);
        await viewVillageFees(yearArg);
      } catch (err) { toast(err.message); b.disabled = false; }
    }));
    return;
  }
  const r = await api('/api/village-fees/check');
  const classOf = (x) => x.class_sec.split(/[\s-]+/)[0];
  const ladder = ['LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  const classes = [...new Set(r.students.map(classOf).filter(Boolean))].sort((a, z) => (ladder.indexOf(a) < 0 ? 99 : ladder.indexOf(a)) - (ladder.indexOf(z) < 0 ? 99 : ladder.indexOf(z)));
  const villages = r.villages.filter((v) => v.village).sort((a, z) => a.village.localeCompare(z.village));
  const sourceOf = (x) => x.rate_source || 'No fee';
  main.innerHTML = `${tabs}<div class="topbar"><div><h1>Check by student</h1><p class="sub">Each student with the fee their village gives them, to check what was entered · download it as Excel</p></div></div>
    <div class="strip" id="vc-strip"></div>
    <div class="panel tt-head"><div class="fgroup"><label for="vc-village">Village</label><select id="vc-village"><option value="">All villages</option>${villages.map((v) => `<option value="${esc(v.key)}">${esc(v.village)}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="vc-class">Class</label><select id="vc-class"><option value="">All classes</option>${classes.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="vc-source">Fee from</label><select id="vc-source"><option value="">All</option><option>Village fee</option><option>Special fee</option><option>Not set</option><option>No fee</option></select></div>
      <div class="fgroup"><label for="vc-find">Search</label><input id="vc-find" type="search" placeholder="Name or admission no" autocomplete="off"></div>
      <div class="fgroup"><label>&nbsp;</label><a class="btn" id="vc-dl" href="/api/village-fees/check.xlsx" download>Download Excel</a></div></div>
    <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Student</th><th>Class</th><th>Village</th><th>Bus</th><th class="num">Term 1 fee</th><th class="num">Term 2 fee</th><th class="num">Term 3 fee</th><th>Fee from</th></tr></thead>
      <tbody>${r.students.slice().sort((a, z) => a.village.localeCompare(z.village) || a.name.localeCompare(z.name)).map((x) => `<tr data-village="${esc(x.village_key)}" data-class="${esc(classOf(x))}" data-source="${esc(sourceOf(x))}" data-text="${esc(`${x.name} ${x.admission_no}`.toLowerCase())}"><td>${esc(x.name)} <span class="hint">${esc(x.admission_no)}</span></td><td>${esc(x.class_sec || '—')}</td><td>${esc(x.village || '—')}</td><td>${x.bus_no ? esc(busName(x.bus_no)) : '—'}</td>${[0, 1, 2].map((i) => `<td class="num mono">${x.fee_terms ? inr(x.fee_terms[i]) : '—'}</td>`).join('')}<td><span class="pill ${x.rate_source === 'Not set' ? 'warn' : x.rate_source ? 'ok' : ''}"><i></i>${esc(sourceOf(x))}</span></td></tr>`).join('')}</tbody></table></div></div>`;
  const filter = () => {
    const village = $('#vc-village').value;
    const cls = $('#vc-class').value;
    const source = $('#vc-source').value;
    const q = $('#vc-find').value.trim().toLowerCase();
    const shown = [];
    $$('tbody tr[data-source]').forEach((tr) => {
      tr.hidden = (Boolean(village) && tr.dataset.village !== village) || (Boolean(cls) && tr.dataset.class !== cls) || (Boolean(source) && tr.dataset.source !== source) || (Boolean(q) && !tr.dataset.text.includes(q));
      if (!tr.hidden) shown.push(tr.dataset.source);
    });
    const c = (f) => shown.filter((x) => x === f).length;
    $('#vc-strip').innerHTML = `<div><div class="n">${n(shown.length)}</div><div class="d">Students shown</div></div><div><div class="n">${n(c('Village fee'))}</div><div class="d">On the village fee</div></div><div><div class="n">${n(c('Special fee'))}</div><div class="d">On the special fee (X, XII)</div></div><div><div class="n">${n(c('Not set'))}</div><div class="d">Village fee not set</div></div><div><div class="n">${n(c('No fee'))}</div><div class="d">No fee (KG, hostel, outbus, no bus)</div></div>`;
    $('#vc-dl').href = `/api/village-fees/check.xlsx?village=${encodeURIComponent(village)}&class=${encodeURIComponent(cls)}&source=${encodeURIComponent(source)}&q=${encodeURIComponent(q)}`;
  };
  ['vc-village', 'vc-class', 'vc-source'].forEach((id) => $(`#${id}`).addEventListener('change', filter));
  $('#vc-find').addEventListener('input', filter);
  filter();
}

// Filters chosen by column on a Students report: "Add a filter" lists the columns; a chosen one becomes a filter box (text contains, a choice, or a number from-to);
// the set can be saved by name and brought back. columns: [{ key, label, type: 'text' | 'select' | 'number', get(row), options?: [{ value, label }] }].
// The same rules run on the server for the Excel download (src/column-filters.js). Returns { test(row), json(), onChange }.
async function columnFilterBar(slot, { report, columns, onChange }) {
  let filters = [];
  let saved = [];
  try { saved = await api(`/api/saved-filters?report=${report}`); } catch { /* the bar works without saved filters */ }
  const col = (k) => columns.find((c) => c.key === k);
  const draw = () => {
    const free = columns.filter((c) => !filters.some((f) => f.key === c.key));
    slot.innerHTML = `<div class="cf"><div class="fgroup"><label>Add a filter</label><select class="cf-add"><option value="">Choose a column…</option>${free.map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('')}</select></div>
      ${filters.map((f) => { const c = col(f.key); return `<div class="cf-item" data-key="${esc(f.key)}"><label>${esc(c.label)}</label>${c.type === 'number'
        ? `<span class="cf-range"><input class="cf-min" type="number" step="any" placeholder="from" value="${esc(f.min ?? '')}"><input class="cf-max" type="number" step="any" placeholder="to" value="${esc(f.max ?? '')}"></span>`
        : c.type === 'select' ? `<select class="cf-val"><option value="">Any</option>${(c.options || []).map((o) => `<option value="${esc(o.value)}" ${String(f.value ?? '') === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
          : `<input class="cf-val" type="search" placeholder="contains…" value="${esc(f.value ?? '')}">`}<button type="button" class="icon-btn cf-rm" aria-label="Remove the ${esc(c.label)} filter" title="Remove">×</button></div>`; }).join('')}
      <div class="fgroup"><label>Saved filters</label><select class="cf-saved"><option value="">${saved.length ? 'Choose…' : 'None saved yet'}</option>${saved.map((x) => `<option value="${esc(x.filter_id)}">${esc(x.name)}</option>`).join('')}</select></div>
      <div class="cf-btns"><button type="button" class="btn ghost cf-save" ${filters.length ? '' : 'disabled'}>Save these filters</button><button type="button" class="btn ghost cf-del" disabled>Delete saved</button><button type="button" class="btn ghost cf-clear" ${filters.length ? '' : 'disabled'}>Clear</button></div></div>`;
    $('.cf-add', slot).addEventListener('change', (e) => { if (e.target.value) { filters.push({ key: e.target.value }); draw(); onChange(); } });
    $$('.cf-item', slot).forEach((box) => {
      const f = filters.find((x) => x.key === box.dataset.key);
      $('.cf-rm', box).addEventListener('click', () => { filters = filters.filter((x) => x !== f); draw(); onChange(); });
      $('.cf-val', box)?.addEventListener(col(f.key).type === 'select' ? 'change' : 'input', (e) => { f.value = e.target.value; onChange(); });
      $('.cf-min', box)?.addEventListener('input', (e) => { f.min = e.target.value; onChange(); });
      $('.cf-max', box)?.addEventListener('input', (e) => { f.max = e.target.value; onChange(); });
    });
    $('.cf-clear', slot).addEventListener('click', () => { filters = []; draw(); onChange(); });
    const pick = $('.cf-saved', slot);
    pick.addEventListener('change', () => {
      const x = saved.find((y) => y.filter_id === pick.value);
      filters = x ? x.filters.filter((f) => col(f.key)).map((f) => ({ ...f })) : filters;
      draw();
      if (x) { $('.cf-saved', slot).value = x.filter_id; $('.cf-del', slot).disabled = false; }
      onChange();
    });
    $('.cf-del', slot).addEventListener('click', async () => {
      const x = saved.find((y) => y.filter_id === $('.cf-saved', slot).value);
      if (!x || !confirm(`Delete the saved filters "${x.name}"?`)) return;
      await postJSON('/api/saved-filters/remove', { filter_id: x.filter_id });
      saved = saved.filter((y) => y !== x);
      draw();
    });
    $('.cf-save', slot).addEventListener('click', async () => {
      const name = prompt('A name for these filters (the same name replaces the earlier ones):');
      if (!name || !name.trim()) return;
      try {
        await postJSON('/api/saved-filters', { report, name, filters });
        saved = await api(`/api/saved-filters?report=${report}`);
        draw();
        toast('Saved.');
      } catch (err) { toast(err.message); }
    });
  };
  draw();
  const test = (row) => filters.every((f) => {
    const c = col(f.key);
    const v = c.get(row);
    if (c.type === 'number') {
      const lo = f.min === '' || f.min == null ? null : Number(f.min);
      const hi = f.max === '' || f.max == null ? null : Number(f.max);
      if (lo === null && hi === null) return true;
      if (v === '' || v == null) return false;
      return (lo === null || Number(v) >= lo) && (hi === null || Number(v) <= hi);
    }
    const want = String(f.value ?? '').trim().toLowerCase();
    if (!want) return true;
    return c.type === 'text' ? String(v ?? '').toLowerCase().includes(want) : String(v ?? '').toLowerCase() === want;
  });
  return { test, json: () => JSON.stringify(filters.filter((f) => f.value || f.min || f.max)), onChange };
}

// Fee status report: the students with class, bus, village, stop and which bus fee terms are pending, for all villages or one (arg: "village!fee!class").
// A village of the By village report opens it with that village chosen; the download has what is shown.
async function viewFeeStatus(arg = '') {
  const [villageArg = '', feeArg = '', classArg = ''] = arg.split('!');
  const r = await api('/api/reports/students');
  const n = (x) => Number(x).toLocaleString('en-IN');
  const feePill = { Paid: 'ok', Pending: 'warn', 'No fee': '', 'No bus': '' };
  const classOf = (x) => x.class_sec.split(/[\s-]+/)[0];
  const classes = [...new Set(r.students.map(classOf).filter(Boolean))];
  const ladder = ['LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  classes.sort((a, z) => (ladder.indexOf(a) < 0 ? 99 : ladder.indexOf(a)) - (ladder.indexOf(z) < 0 ? 99 : ladder.indexOf(z)));
  const villages = [...r.villages].filter((v) => v.village).sort((a, z) => a.village.localeCompare(z.village));
  main.innerHTML = `
    ${reportTabs('feestatus')}<div class="topbar"><div><h1>Fee status report</h1><p class="sub">The students and which bus fee terms are paid or pending (terms due so far: ${r.fee_terms_due}, set under Settings) · choose a village, bus fee status or class, then download the list</p></div></div>
    <div class="strip" id="fs-strip"></div>
    <div class="panel tt-head"><div class="fgroup"><label for="fs-village">Village</label><select id="fs-village"><option value="">All villages</option>${villages.map((v) => `<option value="${esc(v.key)}" ${v.key === villageArg ? 'selected' : ''}>${esc(v.village)}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="fs-fee">Bus fee</label><select id="fs-fee">${[['', 'All'], ['Pending', 'Pending'], ['Paid', 'Paid'], ['No fee', 'No fee (KG, hostel, outbus)'], ['No bus', 'Not on a bus yet']].map(([v, l]) => `<option value="${v}" ${v === feeArg ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="fs-class">Class</label><select id="fs-class"><option value="">All classes</option>${classes.map((c) => `<option ${c === classArg ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="fs-find">Search</label><input id="fs-find" type="search" placeholder="Name or admission no" autocomplete="off"></div>
      <div class="fgroup"><label>&nbsp;</label><a class="btn" id="fs-dl" href="/api/reports/students.xlsx?list=1" download>Download Excel</a></div></div>
    <div class="panel cf-panel" id="fs-cf"></div>
    <div class="panel report-panel"><div class="tbl-wrap"><table><thead><tr><th>Student</th><th>Class</th><th>Bus</th><th>Village</th><th>Stop</th><th title="The village the fee of Term 1 / Term 2 / Term 3 is taken from; it differs for a student who moved to another village">Village by term</th><th class="num">Due so far</th><th class="num">Paid</th><th class="num">Pending this academic year</th><th class="num" title="Still unpaid from the earlier academic years, by the fee of those years">From earlier academic years</th><th class="num">Total pending</th><th>Bus fee</th><th>Comments</th></tr></thead>
      <tbody>${r.students.map((x, i) => `<tr data-i="${i}" data-pending="${x.fee_total_pending ?? 0}" data-due="${x.fee_due ?? 0}" data-paid="${x.fee_paid ?? 0}" data-village="${esc(x.village_key)}" data-fee="${esc(x.fee)}" data-class="${esc(classOf(x))}" data-text="${esc(`${x.name} ${x.admission_no}`.toLowerCase())}"><td>${esc(x.name)} <span class="hint">${esc(x.admission_no)}</span></td><td>${esc(x.class_sec || '—')}</td><td>${x.bus_no ? esc(busName(x.bus_no)) : '—'}</td><td>${esc(x.village || '—')}</td><td>${esc(x.stop || '—')}</td><td>${x.fee_villages ? `<b>${esc(x.fee_villages)}</b>` : '<span class="hint">—</span>'}</td><td class="num mono">${x.fee_due == null ? '—' : inr(x.fee_due)}</td><td class="num mono">${x.fee_paid == null ? '—' : inr(x.fee_paid)}</td><td class="num mono">${x.fee_pending == null ? '—' : inr(x.fee_pending)}</td><td class="num mono">${x.fee_prev_pending ? `<b>${inr(x.fee_prev_pending)}</b>` : '—'}</td><td class="num mono">${x.fee_total_pending == null ? '—' : inr(x.fee_total_pending)}</td><td><span class="pill ${feePill[x.fee] || ''}"><i></i>${esc(x.fee)}</span></td><td class="hint">${esc(x.comment)}</td></tr>`).join('') || '<tr><td colspan="13" class="hint">No students.</td></tr>'}</tbody></table></div></div>`;
  const filter = () => {
    const village = $('#fs-village').value;
    const fee = $('#fs-fee').value;
    const cls = $('#fs-class').value;
    const q = $('#fs-find').value.trim().toLowerCase();
    const shown = [];
    let owing = 0;
    $$('tbody tr[data-fee]').forEach((tr) => {
      tr.hidden = (Boolean(village) && tr.dataset.village !== village) || (Boolean(fee) && tr.dataset.fee !== fee) || (Boolean(cls) && tr.dataset.class !== cls) || (Boolean(q) && !tr.dataset.text.includes(q));
      if (!tr.hidden && cf && !cf.test(r.students[Number(tr.dataset.i)])) tr.hidden = true;
      if (!tr.hidden) { shown.push(tr.dataset.fee); owing += Number(tr.dataset.pending) || 0; }
    });
    const c = (f) => shown.filter((x) => x === f).length;
    $('#fs-strip').innerHTML = `<div><div class="n">${n(shown.length)}</div><div class="d">Students shown</div></div><div><div class="n">${n(c('Paid'))}</div><div class="d">Fees paid</div></div><div><div class="n">${n(c('Pending'))}</div><div class="d">Fees pending</div></div><div><div class="n">${inr(owing)}</div><div class="d">Amount pending</div></div><div><div class="n">${n(c('No fee'))}</div><div class="d">No fee (KG, hostel, outbus)</div></div><div><div class="n">${n(c('No bus'))}</div><div class="d">Not on a bus yet</div></div>`;
    $('#fs-dl').href = `/api/reports/students.xlsx?list=1&village=${encodeURIComponent(village)}&fee=${encodeURIComponent(fee)}&class=${encodeURIComponent(cls)}&q=${encodeURIComponent(q)}&filters=${encodeURIComponent(cf ? cf.json() : '[]')}`; // the file has what is shown
  };
  ['fs-village', 'fs-fee', 'fs-class'].forEach((id) => $(`#${id}`).addEventListener('change', filter));
  $('#fs-find').addEventListener('input', filter);
  let cf = null;
  const opts = (f) => [...new Set(r.students.map(f).filter((v) => v !== '' && v != null))].sort().map((v) => ({ value: v, label: v }));
  cf = await columnFilterBar($('#fs-cf'), {
    report: 'feestatus', onChange: () => filter(),
    columns: [
      { key: 'name', label: 'Student', type: 'text', get: (x) => x.name },
      { key: 'admission_no', label: 'Admission no', type: 'text', get: (x) => x.admission_no },
      { key: 'class', label: 'Class', type: 'select', get: (x) => classOf(x), options: classes.map((c) => ({ value: c, label: c })) },
      { key: 'bus', label: 'Bus', type: 'select', get: (x) => x.bus_no || '', options: opts((x) => x.bus_no).map((o) => ({ value: o.value, label: busName(o.value) })) },
      { key: 'village', label: 'Village', type: 'select', get: (x) => x.village_key, options: villages.map((v) => ({ value: v.key, label: v.village })) },
      { key: 'stop', label: 'Stop', type: 'text', get: (x) => x.stop },
      { key: 'fee_due', label: 'Due so far', type: 'number', get: (x) => x.fee_due },
      { key: 'fee_paid', label: 'Paid', type: 'number', get: (x) => x.fee_paid },
      { key: 'fee_pending', label: 'Pending this academic year', type: 'number', get: (x) => x.fee_pending },
      { key: 'fee_prev_pending', label: 'Pending from earlier academic years', type: 'number', get: (x) => x.fee_prev_pending },
      { key: 'fee_total_pending', label: 'Total pending', type: 'number', get: (x) => x.fee_total_pending },
      { key: 'fee', label: 'Bus fee status', type: 'select', get: (x) => x.fee, options: ['Pending', 'Paid', 'No fee', 'No bus'].map((v) => ({ value: v, label: v })) },
      { key: 'rate_source', label: 'Fee from', type: 'select', get: (x) => x.rate_source || 'No fee', options: ['Village fee', 'Special fee', 'Not set', 'No fee'].map((v) => ({ value: v, label: v })) },
      { key: 'comment', label: 'Comments', type: 'text', get: (x) => x.comment },
    ],
  });
  filter();
}

// Admission report: the students of each class in each village for a year, compared with another year (arg: "year!compare", "now" = today's students).
async function viewAdmissionReport(arg = '') {
  const [yearArg = 'now', compareArg = ''] = arg.split('!');
  const r = await api(`/api/reports/admissions?year=${encodeURIComponent(yearArg)}&compare=${encodeURIComponent(compareArg)}`);
  const n = (v) => Number(v).toLocaleString('en-IN');
  const label = (y) => (y === 'now' ? `Now${r.current_year ? ` (${r.current_year})` : ' (today)'}` : y);
  const opt = (v, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(label(v))}</option>`;
  const cmp = Boolean(r.compare);
  const cell = (c) => (!c || (!c.a && !c.b) ? '<td class="num mono hint">·</td>' : `<td class="num mono">${n(c.a)}${cmp ? deltaHtml(c.a, c.b, { good: true, money: false, title: `Compared with ${label(r.compare)}: ${c.b}` }) : ''}</td>`);
  const head = `<tr><th>Village</th>${r.classes.map((c) => `<th class="num">${esc(c)}</th>`).join('')}<th class="num">Total</th></tr>`;
  const rows = r.villages.map((v) => `<tr class="sr-row" data-text="${esc(v.village.toLowerCase())}" data-key="${esc(v.key)}" tabindex="0" title="Open the Movement report for this village"><td><b>${esc(v.village || 'No village')}</b></td>${r.classes.map((c) => cell(v.classes[c])).join('')}${cell(v.total)}</tr>`).join('');
  const foot = `<tr><th>Total</th>${r.classes.map((c) => cell(r.totals.classes[c])).join('')}${cell(r.totals.total)}</tr>`;
  main.innerHTML = `
    ${reportTabs('admissionreport')}<div class="topbar"><div><h1>Admission report</h1><p class="sub">The students of each class in each village · choose an academic year and the academic academic year to compare it with, to see where the numbers went up or down</p></div></div>
    <div class="panel tt-head"><div class="fgroup"><label for="ad-year">Academic year</label><select id="ad-year">${r.years.map((y) => opt(y, r.year)).join('')}</select></div>
      <div class="fgroup"><label for="ad-cmp">Compare with</label><select id="ad-cmp"><option value="none" ${r.compare ? '' : 'selected'}>No comparison</option>${r.years.filter((y) => y !== r.year).map((y) => opt(y, r.compare)).join('')}</select></div></div>
    ${r.years.length > 1 ? '' : `<p class="hint">Only the numbers of ${esc(label('now'))} are here so far, and no earlier academic year (${esc(r.previous_year)}) has been saved. The numbers of this academic year are kept by themselves when the next academic year is started.</p>`}
    <div class="panel report-panel">
      <div class="panel-h"><h2>${esc(label(r.year))}${cmp ? ` compared with ${esc(label(r.compare))}` : ''}</h2><input type="search" id="ad-search" placeholder="Search villages…" aria-label="Search villages"></div>
      <div class="tbl-wrap"><table><thead>${head}</thead><tbody>${rows || `<tr><td colspan="${r.classes.length + 2}" class="hint">No students yet.</td></tr>`}</tbody><tfoot>${foot}</tfoot></table></div>
      ${cmp ? '<p class="hint" style="padding:0 16px 12px">The line under each number is the change since the academic year compared with (▲ more students, in green; ▼ fewer, in red). Hover a number to see the earlier figure. Click a village to open its Movement report. Students whose class is not LKG, UKG or I to XII are under Other.</p>' : ''}
    </div>
    <div class="panel set-form" style="padding:14px 16px">
      <h2>Save today's numbers</h2>
      <p class="hint">Keeps the numbers of today's students as the figures of an academic year. This is done by itself when you start a new academic year (under Settings), so use it only to save the current academic year now. Saving an academic year again replaces its earlier figures.</p>
      <div class="field" style="max-width:260px"><label for="ad-save-year">Academic year</label><input id="ad-save-year" placeholder="${esc(r.current_year || '2026-27')}" value="${esc(r.current_year)}" autocomplete="off"></div>
      <div class="btns"><button class="btn ghost" type="button" id="ad-save">Save today's numbers</button></div><div class="error" id="ad-error" hidden></div>
    </div>`;
  const go = () => { location.hash = `#admissionreport/${encodeURIComponent(`${$('#ad-year').value}!${$('#ad-cmp').value}`)}`; };
  $('#ad-year').addEventListener('change', go);
  $('#ad-cmp').addEventListener('change', go);
  // a village's row opens the Movement report for that village (the years chosen here, or the latest saved year to compare with)
  const openMovement = (tr) => { const cmpYear = r.compare || r.default_compare || ''; location.hash = `#movementreport/${encodeURIComponent(`${r.year}!${cmpYear}!village-class!${tr.dataset.key}!`)}`; };
  $$('tr.sr-row').forEach((tr) => {
    tr.addEventListener('click', () => openMovement(tr));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMovement(tr); } });
  });
  $('#ad-search').addEventListener('input', (e) => { const q = e.target.value.trim().toLowerCase(); $$('tbody tr[data-text]').forEach((tr) => { tr.hidden = Boolean(q) && !tr.dataset.text.includes(q); }); });
  $('#ad-save').addEventListener('click', async () => {
    $('#ad-error').hidden = true;
    try {
      const year = $('#ad-save-year').value.trim();
      if (r.saved_years.includes(year) && !confirm(`Numbers for ${year} are already saved. Replace them with today's?`)) return;
      await postJSON('/api/reports/admissions/snapshot', { year });
      toast(`Saved the numbers for ${year}.`);
      location.hash = `#admissionreport/${encodeURIComponent(`now!${year}`)}`;
      await viewAdmissionReport(`now!${year}`);
    } catch (err) { $('#ad-error').textContent = err.message; $('#ad-error').hidden = false; }
  });
}

// Movement report: between two years, who was newly enrolled, who left and who continued, for each village and class (arg: "year!compare!group").
async function viewMovementReport(arg = '') {
  const [yearArg = 'now', compareArg = '', groupArg = 'village-class', villageArg = '', classArg = ''] = arg.split('!');
  const q = `year=${encodeURIComponent(yearArg)}&compare=${encodeURIComponent(compareArg)}&group=${encodeURIComponent(groupArg)}&village=${encodeURIComponent(villageArg)}&class=${encodeURIComponent(classArg)}`;
  const r = await api(`/api/reports/movement?${q}`);
  const n = (v) => Number(v).toLocaleString('en-IN');
  const label = (y) => (y === 'now' ? `Now${r.current_year ? ` (${r.current_year})` : ' (today)'}` : y);
  const opt = (v, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(label(v))}</option>`;
  const byVillage = r.group !== 'class';
  const byClass = r.group !== 'village';
  const noCmp = Boolean(r.no_compare);
  const earlier = r.compare || r.previous_year; // the year shown as "last year"
  const LINKED = ['left', 'continued', 'added', 'last_bus', 'now_bus'];
  const shade = (k) => (k === 'last' || k === 'last_bus' ? ' mv-last' : '');
  const DASHED = ['last', 'last_bus', 'left', 'continued', 'added'];
  const num = (row, k) => (noCmp && DASHED.includes(k) ? `<td class="num mono hint${shade(k)}">-</td>` : row[k] && LINKED.includes(k) ? `<td class="num mono${shade(k)}"><button class="text-link mv-names" data-row="${row._i}" data-k="${k}" title="Show the students">${n(row[k])}</button></td>` : `<td class="num mono${shade(k)}">${n(row[k])}</td>`);
  const ORDER = ['last', 'last_bus', 'now', 'now_bus', 'left', 'continued', 'added'];
  r.rows.forEach((row, i) => { row._i = i; });
  const body = r.rows.map((row) => `<tr data-text="${esc(row.village.toLowerCase())}">${byClass ? `<td><b>${esc(row.class)}</b></td>` : ''}${byVillage ? `<td>${byClass ? esc(row.village || 'No village') : `<b>${esc(row.village || 'No village')}</b>`}</td>` : ''}${ORDER.map((k) => num(row, k)).join('')}</tr>`).join('');
  const lead = (byVillage ? 1 : 0) + (byClass ? 1 : 0);
  const t = r.total;
  const ready = true; // always shown: with no earlier list saved, the earlier year's figures are dashes
  main.innerHTML = `
    ${reportTabs('movementreport')}<div class="topbar"><div><h1>Movement report</h1><p class="sub">Between two years: the students newly enrolled, the students who left and the students who continued, for each village and class · download it as an Excel file</p></div></div>
    <div class="panel tt-head"><div class="fgroup"><label for="mv-year">Academic year</label><select id="mv-year">${r.years.map((y) => opt(y, r.year)).join('')}</select></div>
      <div class="fgroup"><label for="mv-cmp">Compare with</label><select id="mv-cmp"><option value="">Choose an academic year</option>${r.saved_years.filter((y) => y !== r.year && y !== r.current_year).map((y) => opt(y, r.compare)).join('')}</select></div>
      <div class="fgroup"><label for="mv-group">Group by</label><select id="mv-group">${[['village-class', 'Class and village'], ['village', 'Village'], ['class', 'Class']].map(([v, l]) => `<option value="${v}" ${v === r.group ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${ready ? `<div class="fgroup"><label for="mv-class">Class</label><select id="mv-class"><option value="">All classes</option>${r.class_options.map((c) => `<option value="${esc(c)}" ${c === r.class ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="fgroup"><label for="mv-village">Village</label><select id="mv-village"><option value="">All villages</option>${r.village_options.map((v) => `<option value="${esc(v.key)}" ${v.key === r.village ? 'selected' : ''}>${esc(v.village)}</option>`).join('')}</select></div>` : ''}
      <div class="fgroup"><label>&nbsp;</label>${ready ? `<a class="btn" href="/api/reports/movement.xlsx?${q}" download>Download Excel</a>` : '<button class="btn" type="button" disabled>Download Excel</button>'}</div></div>
    ${ready ? '' : `<div class="panel empty"><b>${r.years.length > 1 ? 'Choose the academic academic year to compare with' : `No earlier academic year is saved yet (the academic year before ${esc(r.current_year)} is ${esc(r.previous_year)})`}</b><span>${r.years.length > 1 ? '' : 'The list of students is saved by hand under Admission report (Save today\'s numbers) and by itself when a new academic year is started. Once an academic year is saved, choose it here.'}</span></div>`}
    ${ready ? `<div class="panel report-panel">
      <div class="panel-h"><h2>${esc(label(r.year))} compared with ${esc(earlier)}</h2>${byVillage ? '<input type="search" id="mv-search" placeholder="Search villages…" aria-label="Search villages">' : ''}</div>
      <div class="tbl-wrap"><table><thead><tr>${byClass ? '<th rowspan="2">Class</th>' : ''}${byVillage ? '<th rowspan="2">Village</th>' : ''}<th class="num mv-last" colspan="2">Last academic year (${esc(earlier)})</th><th class="num" colspan="2">Now (${esc(label(r.year))})</th><th class="num" rowspan="2" title="Of last academic year's students: no longer in the school">Left</th><th class="num" rowspan="2" title="Of last academic year's students: still here (counted under last academic year's class, even if they moved up)">Continued</th><th class="num" rowspan="2" title="Students with no record last academic year, in this academic year's village and class">Newly enrolled</th></tr>
      <tr><th class="num mv-last" title="Students of that village and class last academic year">Students</th><th class="num mv-last" title="Of last academic year's students, how many were on a school bus (not Outbus, hostel or without a bus)">Using bus</th><th class="num" title="Students of that village and class now">Students</th><th class="num" title="Of the students now, how many are on a school bus (not Outbus, hostel or without a bus)">Using bus</th></tr></thead>
      <tbody>${body || `<tr><td colspan="${lead + 7}" class="hint">No students.</td></tr>`}</tbody>
      <tfoot><tr><th colspan="${lead}">Total</th>${ORDER.map((k) => `<th class="num mono${shade(k)}">${noCmp && DASHED.includes(k) ? '-' : n(t[k])}</th>`).join('')}</tr></tfoot></table></div>
      <p class="hint" style="padding:0 16px 12px">${noCmp ? `<b>No student list is saved for ${esc(earlier)} yet,</b> so the figures that need it show "-". Now and Using bus (now) are today's. ` : ''}Last academic year = Left + Continued. "Using bus" counts the students on a school bus, not those on Outbus, in the hostel or with no bus. A student who moved up a class is counted as Continued under last academic year's class and in Now under this academic year's. A student who changed village counts as Continued in the old village and in Now in the new one. Click a Left, Continued, Newly enrolled or Using bus number to see the students. The Excel file has this table and a second sheet with every student.</p>
    </div>` : ''}`;
  const go = (keepFilters = true) => { location.hash = `#movementreport/${encodeURIComponent(`${$('#mv-year').value}!${$('#mv-cmp').value}!${$('#mv-group').value}!${keepFilters && $('#mv-village') ? $('#mv-village').value : ''}!${keepFilters && $('#mv-class') ? $('#mv-class').value : ''}`)}`; };
  ['mv-year', 'mv-cmp', 'mv-group', 'mv-village', 'mv-class'].forEach((id) => $(`#${id}`)?.addEventListener('change', () => go()));
  $('#mv-search')?.addEventListener('input', (e) => { const f = e.target.value.trim().toLowerCase(); $$('tbody tr[data-text]').forEach((tr) => { tr.hidden = Boolean(f) && !tr.dataset.text.includes(f); }); });
  $$('.mv-names').forEach((b) => b.addEventListener('click', () => {
    const row = r.rows[Number(b.dataset.row)];
    const names = row.names[b.dataset.k] || [];
    const what = { left: 'Left', continued: 'Continued', added: 'Newly enrolled', last_bus: `Using the bus last academic year (${earlier})`, now_bus: `Using the bus now (${label(r.year)})` }[b.dataset.k];
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    dlg.innerHTML = `<h2>${what}: ${esc([row.class && `class ${row.class}`, row.village].filter(Boolean).join(' · ') || 'all')}</h2><ol style="margin:8px 0 12px;padding-left:22px">${names.map((x) => `<li>${esc(x)}</li>`).join('')}</ol><div class="btns"><button class="btn ghost" type="button" id="mv-close">Close</button></div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    $('#mv-close', dlg).addEventListener('click', () => dlg.close());
    dlg.showModal();
  }));
}

async function viewLateReport(range = '') {
  const todayDate = new Date().toLocaleDateString('en-CA');
  const [rangePart = '', busPart = '', statusPart = '', latePart = '', extraPart = ''] = range ? range.split('!') : [];
  const [fromDate = todayDate, toDate = todayDate] = rangePart ? rangePart.split('~') : [];
  const selectedBus = busPart;
  const [report, lists] = await Promise.all([
    api(`/api/reports/daily?start_date=${encodeURIComponent(fromDate)}&end_date=${encodeURIComponent(toDate)}&bus_no=${encodeURIComponent(selectedBus)}&status=${encodeURIComponent(statusPart)}&late=${encodeURIComponent(latePart)}&extra=${encodeURIComponent(extraPart)}`),
    getLists(true),
  ]);
  main.innerHTML = `
    ${reportTabs('latereport')}<div class="topbar"><div><h1>Late &amp; extra km report</h1><p class="sub">Late trips and extra km over plan · one row per bus per calendar day · inclusive date range, up to 366 days · to record a bus day, open the bus</p></div></div>
    <form class="report-filter" id="latereport-filter"><div class="fgroup"><label for="report-bus">Bus</label><select id="report-bus"><option value="">All buses</option>${lists.buses.map((bus) => `<option value="${esc(bus.bus_no)}" ${bus.bus_no === selectedBus ? 'selected' : ''}>${esc(bus.label)}</option>`).join('')}</select></div><div class="fgroup"><label for="report-from">From</label><input id="report-from" type="date" max="${lists.today}" value="${esc(report.from)}" required></div><div class="fgroup"><label for="report-to">To</label><input id="report-to" type="date" max="${lists.today}" value="${esc(report.to)}" required></div><div class="fgroup"><label for="report-status">Report status</label><select id="report-status">${[['', 'All'], ['On time', 'On time'], ['Late', 'Late'], ['Not reported', 'Not reported']].map(([v, l]) => `<option value="${v}" ${v === statusPart ? 'selected' : ''}>${l}</option>`).join('')}</select></div><div class="fgroup"><label for="report-late">Morning late trips</label><select id="report-late">${[['', 'All'], ['with', 'With late morning trips'], ['none', 'No late morning trips']].map(([v, l]) => `<option value="${v}" ${v === latePart ? 'selected' : ''}>${l}</option>`).join('')}</select></div><div class="fgroup"><label for="report-extra">Extra km</label><select id="report-extra">${[['', 'All'], ['over', 'Over plan'], ['within', 'Within plan']].map(([v, l]) => `<option value="${v}" ${v === extraPart ? 'selected' : ''}>${l}</option>`).join('')}</select></div><button class="btn" type="submit">View report</button></form>
    <div class="strip">
      <div><div class="n">${report.summary.reported_bus_days}/${report.summary.total_bus_days}</div><div class="d">Bus-days reported</div></div>
      <div><div class="n" style="color:var(--crit)">${report.summary.late_buses}</div><div class="d">Buses late in the morning</div></div>
      <div><div class="n">${kmText(report.summary.extra_km)}</div><div class="d">Extra km over plan</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>${selectedBus ? `${esc(busName(selectedBus))} daily totals` : 'Daily totals by bus'} · ${fullDate(report.from)} to ${fullDate(report.to)}</h2><span class="hint">Missing reports include holidays; Sundays are not listed</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Bus / driver</th><th>Model</th><th>Seat capacity</th><th>Report status</th><th>Trips logged</th><th>Morning late trips</th><th>Extra km</th></tr></thead>
      <tbody>${report.buses.map((bus) => `<tr>
        <td>${fullDate(bus.report_date)}</td><td><button class="text-link" data-go="#bus/${encodeURIComponent(bus.bus_no)}">${esc(busName(bus.bus_no))}</button><div class="hint">${esc(bus.driver_name || 'Driver not recorded')}</div></td>${modelCell(bus.bus_no)}
        <td><span class="report-status ${bus.status === 'On time' ? 'ontime' : bus.status === 'Late' ? 'late' : 'missing'}">${esc(bus.status)}</span></td>
        <td>${bus.trip_count}/${bus.trips_expected}</td><td>${bus.late_trips}</td><td class="mono">${kmText(bus.extra_km)}</td>
      </tr>`).join('')}</tbody></table></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>Trip legs · ${fullDate(report.from)} to ${fullDate(report.to)}</h2><span class="hint">Each trip has a morning leg (first stop to school) and an evening leg (school to the drop-offs)</span></div>
      <div id="trip-edit-slot"></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Bus / driver</th><th>Model</th><th>Seat capacity</th><th>Trip</th><th>From → To</th><th>Start → End km</th><th>Actual / Planned</th><th>Extra km</th><th>Scheduled / Actual</th><th>Image</th><th></th></tr></thead><tbody>
      ${report.buses.flatMap((bus) => bus.trips.map((trip) => `<tr>
        <td>${fullDate(bus.report_date)}</td><td>${esc(busName(bus.bus_no))}<div class="hint">${esc(bus.driver_name)}</div></td>${modelCell(bus.bus_no)}<td>${trip.trip_number}<div class="hint">${esc(trip.session)}</div></td><td>${esc(trip.origin)} → ${esc(trip.destination)}</td>
        <td class="mono">${Number(trip.start_odometer_km).toLocaleString('en-IN')} → ${Number(trip.end_odometer_km).toLocaleString('en-IN')}</td>
        <td class="mono">${kmText(trip.actual_km)} / ${kmText(trip.planned_km)}</td><td class="mono">${trip.extra_km > 0 ? `+${Number(trip.extra_km).toLocaleString('en-IN')} km` : `${Number(trip.extra_km).toLocaleString('en-IN')} km`}</td>
        <td>${esc(trip.scheduled_start)}–${esc(trip.scheduled_end)}<div class="hint">${esc(trip.actual_start)}–${esc(trip.actual_end)} · ${esc(trip.timing_status)}</div></td>
        <td>${trip.photo_url ? `<a href="${esc(trip.photo_url)}" target="_blank" rel="noopener"><img class="trip-thumb" src="${esc(trip.photo_url)}" alt="${esc(busName(bus.bus_no))} trip ${trip.trip_number} ${esc(trip.session)}" loading="lazy"></a>` : '—'}</td>
        <td><button class="btn ghost trip-edit" type="button" data-trip="${esc(trip.trip_id)}">Edit</button></td>
      </tr>`)).join('') || '<tr><td colspan="11" class="hint">No trip legs have been reported for this date range.</td></tr>'}
      </tbody></table></div>
    </div>`;

  $('#latereport-filter').addEventListener('submit', (event) => {
    event.preventDefault();
    const bus = $('#report-bus').value;
    const start = $('#report-from').value;
    const end = $('#report-to').value;
    if (!start || !end || start > end) {
      toast('Choose a valid range: From must be on or before To.');
      return;
    }
    location.hash = `#latereport/${encodeURIComponent(`${start}~${end}!${bus}!${$('#report-status').value}!${$('#report-late').value}!${$('#report-extra').value}`)}`;
  });
  document.querySelectorAll('.trip-edit').forEach((btn) => btn.addEventListener('click', () => {
    const bus = report.buses.find((b) => b.trips.some((t) => t.trip_id === btn.dataset.trip));
    const t = bus.trips.find((x) => x.trip_id === btn.dataset.trip);
    const slot = $('#trip-edit-slot');
    slot.innerHTML = `<form class="trip-form" id="trip-edit-form" style="padding:14px;border-bottom:1px solid var(--line,#ddd)">
      <div class="full"><b>Edit ${esc(busName(bus.bus_no))} · Trip ${t.trip_number} ${esc(t.session)} · ${fullDate(bus.report_date)}</b> <span class="hint">Expected ${esc(t.scheduled_start)}–${esc(t.scheduled_end)} (set under Edit bus → Trip times)</span></div>
      <div class="error full" id="te-error" hidden></div>
      <div class="field"><label for="te-start">Actual pick-up</label><input id="te-start" type="time" value="${esc(t.actual_start)}" required></div>
      <div class="field"><label for="te-end">Actual drop-off</label><input id="te-end" type="time" value="${esc(t.actual_end)}" required></div>
      <div class="field"><label for="te-planned">Planned km</label><input id="te-planned" type="number" min="0" step="0.1" value="${esc(t.planned_km)}" ${t.planned_from_plan ? 'readonly title="Set under Edit bus → Trip times"' : ''} required></div>
      <div class="field"><label for="te-sodo">Start km</label><input id="te-sodo" type="number" min="0" step="0.1" value="${esc(t.start_odometer_km)}" required></div>
      <div class="field"><label for="te-eodo">End km</label><input id="te-eodo" type="number" min="0" step="0.1" value="${esc(t.end_odometer_km)}" required></div>
      <div class="btns full"><button class="btn" type="submit">Save trip</button> <button class="btn ghost" type="button" id="te-cancel">Cancel</button></div>
    </form>`;
    $('#te-cancel').addEventListener('click', () => { slot.innerHTML = ''; });
    $('#trip-edit-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        const r = await putJSON(`/api/trips/${encodeURIComponent(t.trip_id)}`, { actual_start: $('#te-start').value, actual_end: $('#te-end').value, planned_km: $('#te-planned').value, start_odometer_km: $('#te-sodo').value, end_odometer_km: $('#te-eodo').value });
        toast(r.changed ? 'Trip saved.' : 'Nothing was changed.');
        router();
      } catch (err) {
        $('#te-error').textContent = err.message;
        $('#te-error').hidden = false;
      }
    });
    slot.scrollIntoView({ block: 'nearest' });
  }));
}

// ---------- Bus history

function lifeChart(chart) {
  const life = chart.intervals;
  const avg = chart.fleetMedian;
  const W = 320, rowH = 34, top = 8, left = 82, right = 52, H = top + life.length * rowH + (avg ? 30 : 8);
  const max = Math.max(avg || 0, ...life.map((l) => l.km)) * 1.05 || 1;
  const x = (v) => left + ((W - left - right) * v) / max;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(chart.label)}">`;
  life.forEach((l, i) => {
    const y = top + i * rowH;
    s += `<text x="${left - 8}" y="${y + 15}" text-anchor="end">${esc(l.label)}</text>
      <rect x="${left}" y="${y + 4}" width="${Math.max(4, x(l.km) - left)}" height="16" rx="3" fill="var(--h3)"><title>${esc(l.label)}: ${l.km.toLocaleString('en-IN')} km</title></rect>
      <text class="val" x="${x(l.km) + 6}" y="${y + 16}">${l.km.toLocaleString('en-IN')}</text>`;
  });
  if (avg) {
    const ax = x(avg), bot = top + life.length * rowH;
    s += `<line x1="${ax}" x2="${ax}" y1="${top}" y2="${bot}" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="3 3"/>
      <text x="${Math.min(ax, W - 4)}" y="${bot + 16}" text-anchor="end">Fleet median ${avg.toLocaleString('en-IN')} km</text>`;
  }
  return s + '</svg>';
}

function eventItem(e) {
  const k = kindKey(e.kind);
  const parts = e.parts.length ? `<dt>What changed</dt><dd><ul class="parts">${e.parts.map((p) => `<li>${esc(p.part_name)}${p.position ? ` <span class="hint">(${esc(p.position)})</span>` : ''}
      ${p.removed_part_no ? `<span class="pn old">${esc(p.removed_part_no)}</span> →` : ''} ${p.fitted_part_no ? `<span class="pn">${esc(p.fitted_part_no)}</span>` : ''}
      ${p.part_cost !== '' ? `<span class="hint">${inr(p.part_cost)}</span>` : ''}</li>`).join('')}</ul></dd>` : '';
  const links = [
    e.bill_url ? `<a href="${esc(e.bill_url)}" target="_blank" rel="noopener">View bill</a>` : '<span class="hint">No bill attached</span>',
    ...e.photo_urls.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener">Photo ${i + 1}</a>`),
    ...(['Tyre retread', 'New tyre'].includes(e.kind) ? [] : [`<button type="button" data-go="#correct/${encodeURIComponent(e.entry_id)}">Correct this entry</button>`]),
    `<button type="button" class="danger" data-void="${esc(e.entry_id)}">Remove entry</button>`,
  ];
  return `<li class="ev" data-kind="${k}">
    <div class="when"><b>${dayMonth(e.date_in)}</b><span>${e.date_in.slice(0, 4)}</span></div>
    <div class="rail"><span class="dot t-${k}"></span></div>
    <div class="body">
      <div class="ev-top"><span class="tag t-${k}">${esc(e.kind)}</span><span class="ev-title">${esc(e.title)}</span>${e.is_repeat ? '<span class="repeat">↻ Repeat</span>' : ''}</div>
      <dl class="kv">
        <dt>Why it came in</dt><dd>${esc(e.problem_reported || '—')}</dd>
        ${parts}
        <dt>Finding</dt><dd>${esc(e.root_cause || '—')}</dd>
      </dl>
      ${e.between ? `<div class="between">Repairs since the previous service${e.between.since ? ` (${fullDate(e.between.since)})` : ''}: <b>${inr(e.between.total)}</b> across ${e.between.jobs} job${e.between.jobs === 1 ? '' : 's'}</div>` : ''}
      <div class="ev-meta"><span class="mono">${kmText(e.odometer_km)}</span>${e.workshop ? `<span>${esc(e.workshop)}${e.bill_no ? ` · bill ${esc(e.bill_no)}` : ''}</span>` : ''}<span>${inr(e.total_cost)}</span>
        ${['Tyre retread', 'New tyre'].includes(e.kind) ? '' : `<span>${e.date_out ? `Off road: ${e.days_off_road === 0 ? 'same day' : `${e.days_off_road} day${e.days_off_road === 1 ? '' : 's'}`}` : 'Still in workshop'}</span>`}
        ${e.route_name ? `<span>Route: ${esc(e.route_name)}</span>` : ''}<span class="mono">${esc(e.entry_id)}</span></div>
      <div class="ev-links">${links.join('')}</div>
    </div></li>`;
}

// The categories of one expense tab (driver, or insurance / tax): the built-in ones plus the names this bus added for itself (Add a category).
function expenseCategoryOptions(lists, busNo, groupKey) {
  const own = (lists.custom_expense_categories || []).filter((c) => c.bus_no === busNo && c.kind === groupKey).map((c) => c.name);
  const g = (lists.expense_groups || []).find((x) => x.key === groupKey) || { categories: ['Daily running'] };
  return [...g.categories, ...own].map((c) => `<option value="${esc(c)}">${esc(c === 'Daily running' ? 'Daily running (toll, other small costs…)' : c)}</option>`).join('');
}

// Add a category: a name of its own for this bus, under Driver expense, Fuel expense or Insurance / tax.
function addCategoryDialog(busNo) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  dlg.innerHTML = `<form id="ac-form" novalidate><h2>Add an Expense Category</h2>
    <div class="error" id="ac-error" hidden></div>
    <div class="dlg-grid">
      <div class="field"><label for="ac-bus">Bus number</label><select id="ac-bus" disabled><option>${esc(busNo)}</option></select></div>
      <div class="field"><label for="ac-kind">Category</label><select id="ac-kind"><option value="driver">Driver expense</option><option value="fuel">Fuel expense</option><option value="insurance_tax">Insurance / tax</option></select></div>
      <div class="field full"><label for="ac-name">Name of the expense</label><input id="ac-name" maxlength="40" autocomplete="off" placeholder="For example Toll, AdBlue, Permit"></div>
    </div>
    <p class="hint" id="ac-hint"></p>
    <div class="btns"><button class="btn ghost" type="button" id="ac-close">Close</button><button class="btn" type="submit">Add category</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const q = (id) => $(`#${id}`, dlg);
  const where = { driver: 'the Driver expense tab', fuel: 'the Fuel expense tab (as a box in Add a fuel record)', insurance_tax: 'the Insurance / tax tab' };
  const sync = () => { q('ac-hint').textContent = `The name will be offered in ${where[q('ac-kind').value]} of ${busName(busNo)}.`; };
  q('ac-kind').addEventListener('change', sync);
  sync();
  q('ac-close').addEventListener('click', () => dlg.close());
  q('ac-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const saved = await postJSON(`/api/buses/${encodeURIComponent(busNo)}/categories`, { kind: q('ac-kind').value, name: q('ac-name').value });
      dlg.close();
      await getLists(true);
      toast(`${saved.name} added to ${saved.kind_label} of ${busName(busNo)}.`);
      router();
    } catch (err) {
      q('ac-error').textContent = err.message;
      q('ac-error').hidden = false;
    }
  });
  dlg.showModal();
  q('ac-name').focus();
}

// The expense tabs, Record a bus day and the others live on each bus's own page. The bus is fixed to the page's bus.
// One form per expense tab: ids start with the prefix (exd = Driver expense, ext = Insurance / tax).
const EXPENSE_TABS = {
  driver: { prefix: 'exd', title: 'Driver expense', hint: "Driver and cleaner salary and beta, daily running costs (toll, parking…) and names added with Add an Expense Category: adds to that bus's expenses for the day" },
  tax: { prefix: 'ext', title: 'Insurance / tax', hint: "Insurance, F.C, road tax, broker costs and names added with Add an Expense Category: adds to that bus's expenses for the day. Insurance, F.C and tax set the document's new valid-until date" },
};
const GROUP_OF_TAB = { driver: 'driver', tax: 'insurance_tax' };
function expensePanel(lists, busNo, tab) {
  const { prefix: p, title, hint } = EXPENSE_TABS[tab];
  return `
    <div class="panel report-panel" id="${p}-entry">
      <div class="panel-h"><h2>${title}</h2><span class="hint">${hint}. Fuel goes under the Fuel expense tab</span></div>
      <form class="trip-form" id="${p}-form">
        <div class="error full" id="${p}-error" hidden></div>
        <div class="field"><label for="${p}-bus">Bus</label><select id="${p}-bus" required disabled><option value="${esc(busNo)}" selected>${esc(busName(busNo))}</option></select></div>
        <div class="field"><label for="${p}-date">Date</label><input id="${p}-date" type="date" max="${lists.today}" value="${esc(lists.today)}" required></div>
        <div class="field"><label for="${p}-category">Category</label><select id="${p}-category">${expenseCategoryOptions(lists, busNo, GROUP_OF_TAB[tab])}</select></div>
        <div class="field" id="${p}-renew" hidden><label for="${p}-valid">New valid-until date<span class="req" id="${p}-valid-req">*</span></label><input id="${p}-valid" type="date" min="${lists.today}"><span class="hint" id="${p}-renew-hint"></span></div>
        <div class="field" id="${p}-renew-no" hidden><label for="${p}-docno">Policy / certificate number</label><input id="${p}-docno" autocomplete="off"><span class="hint">Optional</span></div>
        <div class="field"><label for="${p}-amount">Amount (₹)</label><input id="${p}-amount" type="number" min="0" step="0.01" required></div>
        <div class="field" id="${p}-discount-box" hidden><label for="${p}-discount">Discount (if applicable)</label><input id="${p}-discount" type="number" min="0" step="0.01" inputmode="decimal"><span class="hint">In ₹ · the expense saved is the amount less this discount</span><div class="final-amount" id="${p}-final" aria-live="polite" hidden></div></div>
        <div class="field full" id="${p}-note-box" hidden><label for="${p}-note">Comment</label><input id="${p}-note" maxlength="200" autocomplete="off" placeholder="Whom the broker was paid for, and for what"></div>
        <div class="btns full"><button class="btn" type="submit" id="${p}-save">Save expense</button></div>
      </form>
    </div>
    <div class="panel report-panel" id="${p}-records"><div class="panel-h"><h2>${title} · ${esc(busName(busNo))}</h2><span class="hint">Every entry of this bus, newest first</span></div><div id="${p}-list"><p class="hint" style="padding:12px">Loading…</p></div></div>`;
}
function busEntryPanels(lists, busNo) {
  return {
    driver: expensePanel(lists, busNo, 'driver'),
    tax: expensePanel(lists, busNo, 'tax'),
    day: `
    <div class="panel report-panel" id="trip-entry">
      <div class="panel-h"><h2>Record a bus day</h2><span class="hint">Enter each trip's times (expenses go under Driver expense, Insurance / tax or Fuel expense, student fees under Fees collected). Trip images are optional</span></div>
      <form class="trip-form" id="trip-form">
        <div class="error full" id="trip-error" hidden></div>
        <div class="field"><label for="trip-bus">Bus</label><select id="trip-bus" required disabled><option value="${esc(busNo)}" selected>${esc(busName(busNo))}</option></select></div>
        <div class="field"><label for="trip-date">Date</label><input id="trip-date" type="date" max="${lists.today}" value="${esc(lists.today)}" required></div>
        <div class="field"><label for="trip-driver">Driver name</label><input id="trip-driver" required></div>
        <div class="field full"><label for="daily-notes">Daily notes</label><textarea id="daily-notes" placeholder="Delay reasons or other notes"></textarea></div>
        ${Array.from({ length: Math.max(1, ...lists.buses.map((bus) => bus.trips)) }, (_, i) => i + 1).flatMap((number) => [['m', 'Morning'], ['e', 'Evening']].map(([k, session]) => { const id = `trip-${number}-${k}`; return `<fieldset class="trip-leg full" data-trip="${number}" data-session="${session}" style="display:none" disabled><legend>Trip ${number} · ${session}</legend><div class="trip-leg-grid">
          <div class="field"><label for="${id}-origin">From <span class="hint">(from Trip times)</span></label><input id="${id}-origin" placeholder="${session === 'Morning' ? 'First stop' : 'School'}" required></div>
          <div class="field"><label for="${id}-destination">To <span class="hint">(from Trip times)</span></label><input id="${id}-destination" placeholder="${session === 'Morning' ? 'School' : 'Last stop'}" required></div>
          <div class="field"><label for="${id}-planned">Planned km <span class="hint">(from Trip times)</span></label><input id="${id}-planned" type="number" min="0.1" step="0.1" required></div>
          <div class="field"><label for="${id}-start-odo">Start km</label><input id="${id}-start-odo" type="number" min="0" step="0.1" required></div>
          <div class="field"><label for="${id}-end-odo">End km</label><input id="${id}-end-odo" type="number" min="0" step="0.1" required></div>
          <div class="field"><label for="${id}-photo">Trip image <span class="hint">(optional)</span></label><input id="${id}-photo" type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic"></div>
          <div class="field"><label for="${id}-scheduled-start">Scheduled start <span class="hint">(from Trip times)</span></label><input id="${id}-scheduled-start" type="time" required></div>
          <div class="field"><label for="${id}-actual-start">Actual start</label><input id="${id}-actual-start" type="time" required></div>
          <div class="field"><label for="${id}-scheduled-end">Scheduled end <span class="hint">(from Trip times)</span></label><input id="${id}-scheduled-end" type="time" required></div>
          <div class="field"><label for="${id}-actual-end">Actual end</label><input id="${id}-actual-end" type="time" required></div>
        </div><p class="hint gps-note" id="${id}-gps" hidden></p></fieldset>`; })).join('')}
        <div class="btns full"><button class="btn" type="submit" id="trip-save">Save daily report</button></div>
      </form>
    </div>`,
  };
}

function wireExpenseForm(lists, p) {
  // Insurance, F.C and road tax renew a document: ask for its new valid-until date
  const showRenewal = () => {
    const r = (lists.expense_renewals || {})[$(`#${p}-category`).value];
    $(`#${p}-renew`).hidden = !r;
    $(`#${p}-renew-no`).hidden = !r;
    const dbox = $(`#${p}-discount-box`);
    const nbox = $(`#${p}-note-box`); // a broker expense carries a comment
    if (nbox) { nbox.hidden = $(`#${p}-category`).value !== 'Broker expense'; if (nbox.hidden) $(`#${p}-note`).value = ''; }
    if (dbox) { dbox.hidden = $(`#${p}-category`).value !== 'Insurance'; if (dbox.hidden) $(`#${p}-discount`).value = ''; }
    if (r) {
      $(`#${p}-valid-req`).hidden = !r.required;
      $(`#${p}-renew-hint`).textContent = `Sets the bus's ${r.doc_type.toLowerCase()} valid-until date.${r.required ? '' : ' Leave blank if this is not a renewal.'}`;
    } else { $(`#${p}-valid`).value = ''; $(`#${p}-docno`).value = ''; }
  };
  // Insurance with a discount: show what will be saved
  const showFinal = () => {
    const out = $(`#${p}-final`);
    if (!out) return;
    const amount = Number($(`#${p}-amount`).value);
    const discount = Number($(`#${p}-discount`).value);
    const on = $(`#${p}-category`).value === 'Insurance' && amount > 0 && discount > 0;
    out.hidden = !on;
    if (!on) return;
    out.classList.toggle('bad', discount >= amount);
    out.innerHTML = discount >= amount ? 'The discount must be less than the amount.' : `Final amount: <b>${inr(Math.round((amount - discount) * 100) / 100)}</b> <span class="hint">(${inr(amount)} − ${inr(discount)})</span>`;
  };
  for (const id of ['amount', 'discount']) $(`#${p}-${id}`).addEventListener('input', showFinal);
  $(`#${p}-category`).addEventListener('change', showFinal);
  $(`#${p}-category`).addEventListener('change', showRenewal);
  showRenewal();
  $(`#${p}-form`).addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = $(`#${p}-error`);
    error.hidden = true;
    const button = $(`#${p}-save`);
    button.disabled = true;
    const date = $(`#${p}-date`).value;
    try {
      const saved = await postJSON('/api/reports/expense', { bus_no: $(`#${p}-bus`).value, report_date: date, category: $(`#${p}-category`).value, valid_until: $(`#${p}-valid`).value, doc_number: $(`#${p}-docno`).value, amount: $(`#${p}-amount`).value, discount: $(`#${p}-discount`)?.value || '', note: $(`#${p}-note`)?.value || '', mode: 'add' });
      toast(`${busName(saved.bus_no)}: ${saved.category && saved.category !== 'Daily running' ? saved.category : 'daily running expenses'} for ${date} are now ${inr(saved.expenses)}.${saved.valid_until ? ` ${saved.doc_type} is now valid until ${fullDate(saved.valid_until)}.` : ''}`);
      const target = isManager ? `#monthlyyearlyreport/${encodeURIComponent(`monthly!${acadStart(date)}!${Number(date.slice(5, 7))}!${$(`#${p}-bus`).value}`)}` : `#bus/${encodeURIComponent($(`#${p}-bus`).value)}`;
      if (location.hash === target) router(); else location.hash = target;
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  });
}

// The entries already saved on a bus's Driver expense / Insurance & tax tab (salary, beta, toll, tax…), for one year at a time.
async function showExpenseRecords(lists, tab, year) {
  const p = EXPENSE_TABS[tab].prefix;
  const slot = $(`#${p}-list`);
  if (!slot) return; // a driver's bus page has no expense tabs
  const busNo = $(`#${p}-bus`).value;
  const thisYear = acadStart(lists.today);
  year = year || thisYear;
  try {
    const data = await api(`/api/reports/expense-detail?bus_no=${encodeURIComponent(busNo)}&start_date=${year}-04-01&end_date=${year + 1}-03-31`);
    const key = GROUP_OF_TAB[tab];
    const names = new Set([...((lists.expense_groups || []).find((g) => g.key === key)?.categories || []), ...(lists.custom_expense_categories || []).filter((c) => c.bus_no === busNo && c.kind === key).map((c) => c.name)]);
    const items = data.items.filter((i) => names.has(i.category)).reverse();
    const total = items.reduce((a, i) => a + i.amount, 0);
    slot.innerHTML = `<div class="fgroup" style="padding:8px 12px"><label for="${p}-year">Academic year</label><select id="${p}-year">${[thisYear, thisYear - 1, thisYear - 2].map((y) => `<option value="${y}" ${y === year ? 'selected' : ''}>${acadLabel(y)}</option>`).join('')}</select></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Category</th><th>Details</th><th>Amount</th></tr></thead><tbody>${items.map((i) => `<tr><td>${fullDate(i.date)}</td><td>${esc(i.category)}</td><td>${esc(i.detail || '—')}</td><td class="mono">${inr(i.amount)}</td></tr>`).join('') || '<tr><td colspan="4" class="hint">No entries in this academic year.</td></tr>'}
      ${items.length ? `<tr><td colspan="3"><b>Total · ${items.length} entries</b></td><td class="mono"><b>${inr(total)}</b></td></tr>` : ''}</tbody></table></div>`;
    $(`#${p}-year`).addEventListener('change', (e) => showExpenseRecords(lists, tab, Number(e.target.value)));
  } catch (err) { slot.innerHTML = `<p class="hint" style="padding:12px">${esc(err.message)}</p>`; }
}

function wireBusEntryForms(lists) {
  for (const tab of Object.keys(EXPENSE_TABS)) { wireExpenseForm(lists, EXPENSE_TABS[tab].prefix); showExpenseRecords(lists, tab); }
  // Only as many trips as the chosen bus runs in a day are shown; none until a bus is chosen.
  const shownTrips = () => [...document.querySelectorAll('#trip-form .trip-leg:not([disabled])')].map((el) => ({ number: Number(el.dataset.trip), session: el.dataset.session, id: `trip-${el.dataset.trip}-${el.dataset.session === 'Morning' ? 'm' : 'e'}` }));
  // The trips, stops, times and planned km are those in force on the chosen date, so they follow the date as well as the bus.
  const refreshPlans = async () => {
    const bus = $('#trip-bus').value;
    const date = $('#trip-date').value;
    let info = { trips: 0, plans: [] };
    if (bus && date) {
      try { info = await api(`/api/trip-plans?bus_no=${encodeURIComponent(bus)}&date=${encodeURIComponent(date)}`); } catch { info = { trips: 0, plans: [] }; }
    }
    if ($('#trip-bus').value !== bus || $('#trip-date').value !== date) return; // a newer choice is already loading
    const count = info.trips;
    const plans = info.plans;
    document.querySelectorAll('#trip-form .trip-leg').forEach((el) => {
      const n = Number(el.dataset.trip);
      const k = el.dataset.session === 'Morning' ? 'm' : 'e';
      const on = n <= count;
      el.disabled = !on;
      el.style.display = on ? '' : 'none';
      // expected times and planned km are set once per bus (Edit bus → Trip times) and only read here
      const pre = el.dataset.session === 'Morning' ? 'expected_' : 'expected_evening_';
      const kmKey = el.dataset.session === 'Morning' ? 'planned_km' : 'planned_evening_km';
      const morning = el.dataset.session === 'Morning';
      const stop = (on && plans[n - 1]) ? (morning ? plans[n - 1].start_stop : plans[n - 1].end_stop) || '' : '';
      for (const [field, value] of [['origin', morning ? stop : (stop ? 'School' : '')], ['destination', morning ? (stop ? 'School' : '') : stop]]) {
        const input = $(`#trip-${n}-${k}-${field}`);
        input.readOnly = true;
        input.title = 'Set under Edit bus → Trip times';
        input.value = value;
      }
      for (const [field, key] of [['scheduled-start', `${pre}start`], ['scheduled-end', `${pre}end`], ['planned', kmKey]]) {
        const input = $(`#trip-${n}-${k}-${field}`);
        const set = on && plans[n - 1] ? plans[n - 1][key] : '';
        input.readOnly = true;
        input.title = 'Set under Edit bus → Trip times';
        input.value = set === undefined || set === null ? '' : set;
      }
    });
  };
  // The actual start and end come from the GPS when the trip was driven with the phone app. Only empty boxes are filled, and a time the
  // person typed is never replaced; they can change what the GPS put there. Times from another date or bus are cleared first.
  const fillFromGps = async () => {
    const bus = $('#trip-bus').value;
    const date = $('#trip-date').value;
    document.querySelectorAll('#trip-form [data-from-gps]').forEach((input) => { input.value = ''; delete input.dataset.fromGps; });
    document.querySelectorAll('#trip-form .gps-note').forEach((note) => { note.hidden = true; note.textContent = ''; });
    if (!bus || !date) return;
    let gps;
    try { gps = await api(`/api/buses/${encodeURIComponent(bus)}/gps-day?date=${encodeURIComponent(date)}`); } catch { return; } // no GPS data is not an error here
    if ($('#trip-bus').value !== bus || $('#trip-date').value !== date) return;
    for (const leg of gps.legs) {
      const id = `trip-${leg.trip_number}-${leg.session === 'Morning' ? 'm' : 'e'}`;
      const start = $(`#${id}-actual-start`);
      const end = $(`#${id}-actual-end`);
      if (!start || !end || start.closest('fieldset').disabled) continue;
      const used = [];
      for (const [input, value, label] of [[start, leg.actual_start, 'started'], [end, leg.actual_end, 'ended']]) {
        if (!value || input.value) continue;
        input.value = value;
        input.dataset.fromGps = '1';
        input.addEventListener('input', () => { delete input.dataset.fromGps; }, { once: true });
        used.push(`${label} ${value}`);
      }
      if (used.length) {
        const note = $(`#${id}-gps`);
        note.textContent = `Filled from the GPS: ${used.join(', ')}${leg.running ? ' (the trip is still running)' : ''}. You can change the times.`;
        note.hidden = false;
      }
    }
  };
  const refreshAll = async () => { await refreshPlans(); await fillFromGps(); };
  $('#trip-bus').addEventListener('change', refreshAll);
  $('#trip-date').addEventListener('change', refreshAll);
  $('#trip-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = $('#trip-error');
    error.hidden = true;
    const unset = shownTrips().filter(({ id }) => !$(`#${id}-origin`).value || !$(`#${id}-destination`).value || !$(`#${id}-planned`).value || !$(`#${id}-scheduled-start`).value || !$(`#${id}-scheduled-end`).value);
    if (unset.length) {
      error.textContent = `Set the stops, expected times and planned km for ${unset.map((l) => `Trip ${l.number} ${l.session.toLowerCase()}`).join(', ')} under Edit bus → Trip times first.`;
      error.hidden = false;
      return;
    }
    const report = {
      bus_no: $('#trip-bus').value,
      report_date: $('#trip-date').value,
      driver_name: $('#trip-driver').value.trim(),
      notes: $('#daily-notes').value.trim(),
      trips: shownTrips().map(({ number, session, id }) => ({
        trip_number: number,
        session,
        origin: $(`#${id}-origin`).value.trim(),
        destination: $(`#${id}-destination`).value.trim(),
        planned_km: $(`#${id}-planned`).value,
        start_odometer_km: $(`#${id}-start-odo`).value,
        end_odometer_km: $(`#${id}-end-odo`).value,
        scheduled_start: $(`#${id}-scheduled-start`).value,
        actual_start: $(`#${id}-actual-start`).value,
        scheduled_end: $(`#${id}-scheduled-end`).value,
        actual_end: $(`#${id}-actual-end`).value,
      })),
    };
    const data = new FormData();
    data.append('report', JSON.stringify(report));
    const shown = shownTrips();
    const withPhoto = shown.filter((leg) => $(`#${leg.id}-photo`).files[0]);
    withPhoto.forEach((leg) => data.append('photos', $(`#${leg.id}-photo`).files[0]));
    report.photo_for = withPhoto.map((leg) => shown.indexOf(leg));
    data.set('report', JSON.stringify(report));
    const button = $('#trip-save');
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      const saved = await api('/api/reports/daily', { method: 'POST', body: data });
      toast(`Saved daily report for ${busName(saved.bus_no)}.`);
      location.hash = isManager ? `#latereport/${encodeURIComponent(`${report.report_date}~${report.report_date}!${report.bus_no}`)}` : `#bus/${encodeURIComponent(report.bus_no)}`;
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
      button.textContent = 'Save daily report';
    }
  });
  refreshAll();
}

// ---------- Fuel expense tab on a bus's page: refuelling and interval records, mileage, and the diesel price list

async function renderFuelTab(busNo, slot) {
  const data = await api(`/api/buses/${encodeURIComponent(busNo)}/fuel`);
  const s = data.summary;
  const mileage = (v) => (v === '' || v === undefined ? '—' : `${v} km/L`);
  const priceFor = (date) => data.prices.find((p) => p.effective_from <= date) || null; // prices come newest first
  const fuelLists = await getLists();
  // Engine oil and Brake oil, then the names this bus added with Add a category
  const ownFuel = [...(fuelLists.oil_expense_categories || ['Engine oil', 'Brake oil', 'Distilled water', 'Acid', 'AdBlue']), ...(fuelLists.custom_expense_categories || []).filter((c) => c.bus_no === busNo && c.kind === 'fuel').map((c) => c.name)];
  slot.innerHTML = `
    <div class="strip">
      <div><div class="n">${inr(s.amount)}</div><div class="d">Fuel spend (all records)</div></div>
      <div><div class="n">${Number(s.litres).toLocaleString('en-IN')} L</div><div class="d">Diesel / petrol bought</div></div>
      <div><div class="n">${s.estimated && s.average_mileage !== '' ? '≈ ' : ''}${mileage(s.average_mileage)}</div><div class="d">Average mileage${s.intervals ? ` · ${s.intervals} ${s.estimated ? 'estimated' : 'full-tank'} interval${s.intervals === 1 ? '' : 's'}` : ''}</div></div>
      <div><div class="n">${s.estimated && s.last_mileage !== '' ? '≈ ' : ''}${mileage(s.last_mileage)}</div><div class="d">Latest mileage</div></div>
      <div><div class="n">${s.records}</div><div class="d">Fuel records</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2 id="fu-title">Add a fuel record</h2><span class="hint">Each refuelling is added to this bus's expenses as Diesel / petrol</span></div>
      <form class="trip-form" id="fuel-form" novalidate>
        <div class="error full" id="fu-error" hidden></div>
        <div class="field"><label for="fu-fuel">Fuel<span class="req">*</span></label><select id="fu-fuel"><option value="Diesel">Diesel</option><option value="Petrol">Petrol</option></select></div>
        <input type="hidden" id="fu-type" value="Refuelling">
        <div class="field full fu-check"><label for="fu-full"><input id="fu-full" type="checkbox"><span>Full tank</span></label>
          <span class="hint">Tick only when the tank was filled completely. Date and odometer are required for this fill.</span></div>
        <div class="field"><label for="fu-date">Date (blank = today)</label><input id="fu-date" type="date" max="${esc(data.today)}" value="${esc(data.today)}"></div>
        <div class="field"><label for="fu-litres">Diesel / petrol purchased (L)<span class="req">*</span></label><input id="fu-litres" type="number" min="0" step="0.01" inputmode="decimal"></div>
        <div class="field"><label for="fu-odo">Odometer reading (km, optional)</label><input id="fu-odo" type="number" min="0" step="1" inputmode="numeric" value="0"></div>
        <div class="field"><label for="fu-bill">Bill number (optional)</label><input id="fu-bill" maxlength="40" autocomplete="off"></div>
        <div class="field"><label for="fu-price">Diesel / petrol price (₹ / L)</label><input id="fu-price" readonly tabindex="-1" class="auto-field" title="Worked out automatically">
          <span class="hint" id="fu-price-hint">Worked out automatically: amount ÷ litres.</span></div>
        <div class="field"><label for="fu-amount">Amount (₹)</label><input id="fu-amount" type="number" min="0" step="0.01" inputmode="decimal">
          <span class="hint" id="fu-amount-hint">Automatically calculated from dated diesel prices when covered. Enter the actual bill total to override.</span></div>
        <div class="field"><label for="fu-station">Petrol station (optional)</label><input id="fu-station" maxlength="80" autocomplete="off"></div>
        ${ownFuel.map((name, i) => `<div class="field"><label for="fx-${i}">${esc(name)} (₹)</label><input id="fx-${i}" data-extra="${esc(name)}" type="number" min="0" step="0.01" inputmode="decimal"><span class="hint">Optional · added to this bus's expenses on the date</span></div>`).join('')}
        <div class="btns full"><button class="btn" type="submit" id="fu-save">Save fuel record</button> <button class="btn ghost" type="button" id="fu-cancel" hidden>Cancel edit</button></div>
      </form>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>Fuel records · ${esc(busName(busNo))}</h2><span class="hint">Mileage = km since the previous odometer reading ÷ litres put in since then · exact between two full tanks, ≈ an estimate otherwise</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Litres</th><th>Odometer</th><th>Full tank</th><th>₹ / L</th><th>Amount</th><th>Station / bill</th><th>Mileage</th><th class="mgr-only">Actions</th></tr></thead>
      <tbody>${data.records.map((r) => `<tr>
        <td>${fullDate(r.fuel_date)}</td><td>${esc(r.record_type)}<div class="hint">${esc(r.fuel_type)}</div></td><td class="mono">${r.litres}</td><td class="mono">${r.odometer_km === '' ? `—${r.record_type === 'Refuelling' ? ' <button type="button" class="btn ghost mgr-only" data-fedit="${esc(r.fuel_id)}" data-odo="1" title="Add the odometer reading">Add</button>' : ''}` : Number(r.odometer_km).toLocaleString('en-IN')}</td>
        <td>${r.full_tank ? '<b>Yes</b>' : '—'}</td>
        <td class="mono">${r.price_per_litre === '' ? '—' : r.price_per_litre}</td><td class="mono">${r.amount === '' ? '—' : inr(r.amount)}${r.record_type === 'Interval' ? '<div class="hint">not an expense</div>' : ''}${Object.entries(r.extras || {}).map(([k, v]) => `<div class="hint">+ ${esc(k)} ${inr(v)}</div>`).join('')}</td>
        <td>${esc(r.station || '—')}${r.bill_no ? `<div class="hint">Bill ${esc(r.bill_no)}</div>` : ''}</td>
        <td class="mono">${r.mileage ? `<b>${r.mileage} km/L</b><div class="hint">${Number(r.interval_km).toLocaleString('en-IN')} km on ${r.interval_litres} L</div>` : r.est_mileage ? `≈ ${r.est_mileage} km/L<div class="hint">estimate: ${Number(r.est_km).toLocaleString('en-IN')} km on ${r.est_litres} L, tank not full</div>` : '—'}</td>
        <td class="tt-acts mgr-only"><button type="button" class="icon-btn" data-fedit="${esc(r.fuel_id)}" aria-label="Edit this fuel record" title="Edit">${ICON_EDIT}</button><button type="button" class="icon-btn danger" data-fdel="${esc(r.fuel_id)}" aria-label="Delete this fuel record" title="Delete">${ICON_TRASH}</button></td>
      </tr>`).join('') || '<tr><td colspan="10" class="hint">No fuel records yet.</td></tr>'}</tbody></table></div>
    </div>
`;

  let editing = null;
  const form = $('#fuel-form', slot);
  const q = (id) => $(`#${id}`, slot);
  // show what the price list would give for this date and litres
  const refreshCalc = () => {
    const listed = priceFor(q('fu-date').value || data.today);
    const litres = Number(q('fu-litres').value);
    const amount = Number(q('fu-amount').value);
    // the price is never typed: it is the amount ÷ litres when an amount is entered, otherwise the price-list price for the date
    if (amount > 0 && litres > 0) {
      q('fu-price').value = (amount / litres).toFixed(2);
      q('fu-price-hint').textContent = 'Worked out from the amount ÷ litres.';
    } else if (listed) {
      q('fu-price').value = Number(listed.price_per_litre).toFixed(2);
      q('fu-price-hint').textContent = 'From the diesel price list for this date.';
    } else {
      q('fu-price').value = '';
      q('fu-price-hint').textContent = 'Worked out automatically from the amount ÷ litres.';
    }
    q('fu-amount').placeholder = listed && litres > 0 ? (litres * listed.price_per_litre).toFixed(2) : '';
    q('fu-amount-hint').textContent = !listed && q('fu-type').value === 'Refuelling'
      ? 'No diesel price is saved for this date: enter the actual bill total.'
      : 'Automatically calculated from dated diesel prices when covered. Enter the actual bill total to override.';
  };
  const syncType = () => {
    const interval = q('fu-type').value === 'Interval';
    if (interval) q('fu-full').checked = true;
    q('fu-full').disabled = interval;
    q('fu-save').textContent = editing ? 'Save changes' : 'Save fuel record';
    refreshCalc();
  };
  ['fu-date', 'fu-litres', 'fu-amount', 'fu-type'].forEach((id) => q(id).addEventListener('input', syncType));
  syncType();
  const reset = () => {
    editing = null;
    form.reset();
    q('fu-date').value = data.today;
    q('fu-title').textContent = 'Add a fuel record';
    q('fu-cancel').hidden = true;
    q('fu-error').hidden = true;
    syncType();
  };
  q('fu-cancel').addEventListener('click', reset);

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      record_type: q('fu-type').value, fuel_type: q('fu-fuel').value, full_tank: q('fu-full').checked, fuel_date: q('fu-date').value, litres: q('fu-litres').value,
      odometer_km: q('fu-odo').value, bill_no: q('fu-bill').value, amount: q('fu-amount').value, station: q('fu-station').value,
      extras: Object.fromEntries($$('[data-extra]', slot).map((el) => [el.dataset.extra, el.value])), // oil and other amounts
    };
    q('fu-save').disabled = true;
    try {
      if (editing) { const r = await putJSON(`/api/fuel/${encodeURIComponent(editing.fuel_id)}`, body); toast(r.changed ? 'Fuel record saved.' : 'Nothing was changed.'); }
      else { const r = await postJSON(`/api/buses/${encodeURIComponent(busNo)}/fuel`, body); toast(`Saved: ${r.litres} L${r.amount !== '' ? `, ${inr(r.amount)}` : ''}.`); }
      listsCache = null; listsAge = 0;
      await renderFuelTab(busNo, slot);
    } catch (err) {
      q('fu-error').textContent = err.message;
      q('fu-error').hidden = false;
      q('fu-save').disabled = false;
    }
  });

  $$('[data-fedit]', slot).forEach((b) => b.addEventListener('click', () => {
    const r = data.records.find((x) => x.fuel_id === b.dataset.fedit);
    editing = r;
    q('fu-type').value = r.record_type;
    q('fu-fuel').value = r.fuel_type || 'Diesel';
    q('fu-full').checked = r.full_tank;
    q('fu-date').value = r.fuel_date;
    q('fu-litres').value = r.litres;
    q('fu-odo').value = r.odometer_km === '' ? '' : r.odometer_km;
    q('fu-bill').value = r.bill_no;
    q('fu-amount').value = r.amount;
    q('fu-station').value = r.station;
    $$('[data-extra]', slot).forEach((el) => { el.value = (r.extras || {})[el.dataset.extra] ?? ''; });
    q('fu-title').textContent = `Edit the fuel record of ${fullDate(r.fuel_date)}`;
    q('fu-cancel').hidden = false;
    syncType();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (b.dataset.odo) q('fu-odo').focus({ preventScroll: true }); // "Add" beside a blank odometer: straight to the field
  }));
  $$('[data-fdel]', slot).forEach((b) => b.addEventListener('click', async () => {
    const r = data.records.find((x) => x.fuel_id === b.dataset.fdel);
    if (!confirm(`Delete the ${r.record_type.toLowerCase()} record of ${fullDate(r.fuel_date)} (${r.litres} L)? ${r.record_type === 'Refuelling' ? 'Its fuel expense is taken off too.' : ''}`)) return;
    try {
      await api(`/api/fuel/${encodeURIComponent(r.fuel_id)}`, { method: 'DELETE' });
      toast('Fuel record deleted.');
      listsCache = null; listsAge = 0;
      await renderFuelTab(busNo, slot);
    } catch (err) {
      toast(err.message);
    }
  }));
}

// ---------- Fees collected tab on a bus's page: what the students paid (termly), counted as income on the date collected

async function renderFeesTab(busNo, slot) {
  const data = await api(`/api/buses/${encodeURIComponent(busNo)}/fees`);
  const s = data.summary;
  slot.innerHTML = `
    <div class="strip">
      <div><div class="n">${inr(s.year_total)}</div><div class="d" title="Academic year ${esc(s.year)}: 1 April to 31 March">Fees collected this academic year</div></div>
      <div><div class="n">${inr(s.total)}</div><div class="d">Collected in all, ${s.count} payment${s.count === 1 ? '' : 's'}</div></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2 id="fe-title">Add fees collected</h2><span class="hint">Students pay each term. Enter what was collected and the date: it counts as this bus's income in the report on that date</span></div>
      <form class="trip-form" id="fee-form" novalidate>
        <div class="error full" id="fe-error" hidden></div>
        <div class="field"><label for="fe-date">Date collected<span class="req">*</span></label><input id="fe-date" type="date" max="${esc(data.today)}" value="${esc(data.today)}" required></div>
        <div class="field"><label for="fe-student">Student</label><select id="fe-student"><option value="">— not for one student —</option>${data.students.map((s) => `<option value="${esc(s.admission_no)}">${esc(s.name)} · ${esc(s.class_sec || '—')} · ${esc(s.admission_no)}</option>`).join('')}</select>
          <span class="hint">Choose the student who paid, so the pending fee is worked out correctly. Needs a term: Term 1, 2 or 3.</span></div>
        <div class="field"><label for="fe-kind">Fee</label><select id="fe-kind"><option>Bus fee</option><option>Special bus fee</option><option>Extra bus fee</option></select></div>
        <div class="field"><label for="fe-year" title="The academic year this payment is for: choose the earlier year to settle fees pending from it">For academic year</label><select id="fe-year">${data.fee_years.map((y) => `<option ${y === data.current_fee_year ? 'selected' : ''}>${esc(y)}</option>`).join('')}</select></div>
        <div class="field"><label for="fe-term">Term (optional)</label><select id="fe-term"><option value="">—</option>${data.terms.map((t) => `<option>${esc(t)}</option>`).join('')}</select>
          <span class="hint">Only a label. Pick "All terms" when several terms were paid together.</span></div>
        <div class="field"><label for="fe-amount">Amount collected (₹)<span class="req">*</span></label><input id="fe-amount" type="number" min="0" step="0.01" inputmode="decimal" required></div>
        <div class="field full"><label for="fe-note">Note (optional)</label><input id="fe-note" maxlength="120" autocomplete="off" placeholder="For example: collected from the parents' committee"></div>
        <div class="btns full"><button class="btn" type="submit" id="fe-save">Save</button> <button class="btn ghost" type="button" id="fe-cancel" hidden>Cancel edit</button></div>
      </form>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>Fees collected · ${esc(busName(busNo))}</h2><span class="hint">Newest first</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Date collected</th><th>Student</th><th>Class</th><th>Term</th><th>Amount</th><th>Note</th><th class="mgr-only">Actions</th></tr></thead>
      <tbody>${data.records.map((r) => `<tr>
        <td>${fullDate(r.collected_date)}</td><td>${r.student_name ? `<b>${esc(r.student_name)}</b><div class="hint">${esc(r.admission_no)}${r.kind && r.kind !== 'Bus fee' ? ` · ${esc(r.kind)}` : ''}${r.fee_year && r.fee_year !== data.current_fee_year ? ` · for ${esc(r.fee_year)}` : ''}</div>` : esc(r.admission_no || '—')}</td><td>${esc(r.class_sec || '—')}</td><td>${esc(r.term || '—')}</td><td class="mono"><b>${inr(r.amount)}</b></td><td>${esc(r.note || '—')}</td>
        <td class="tt-acts mgr-only"><button type="button" class="icon-btn" data-feedit="${esc(r.fee_id)}" aria-label="Edit this entry" title="Edit">${ICON_EDIT}</button><button type="button" class="icon-btn danger" data-feedel="${esc(r.fee_id)}" aria-label="Delete this entry" title="Delete">${ICON_TRASH}</button></td>
      </tr>`).join('') || '<tr><td colspan="7" class="hint">No fees recorded yet.</td></tr>'}</tbody></table></div>
    </div>`;

  let editing = null;
  const form = $('#fee-form', slot);
  const q = (id) => $(`#${id}`, slot);
  const reset = () => {
    editing = null;
    form.reset();
    q('fe-date').value = data.today;
    q('fe-title').textContent = 'Add fees collected';
    q('fe-cancel').hidden = true;
    q('fe-error').hidden = true;
  };
  q('fe-cancel').addEventListener('click', reset);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = { collected_date: q('fe-date').value, term: q('fe-term').value, amount: q('fe-amount').value, note: q('fe-note').value, admission_no: q('fe-student').value, kind: q('fe-kind').value, fee_year: q('fe-year').value };
    q('fe-save').disabled = true;
    try {
      if (editing) { const r = await putJSON(`/api/fees/${encodeURIComponent(editing.fee_id)}`, body); toast(r.changed ? 'Saved.' : 'Nothing was changed.'); }
      else { const r = await postJSON(`/api/buses/${encodeURIComponent(busNo)}/fees`, body); toast(`Saved: ${inr(r.amount)} collected on ${fullDate(r.collected_date)}.`); }
      await renderFeesTab(busNo, slot);
    } catch (err) {
      q('fe-error').textContent = err.message;
      q('fe-error').hidden = false;
      q('fe-save').disabled = false;
    }
  });
  $$('[data-feedit]', slot).forEach((b) => b.addEventListener('click', () => {
    const r = data.records.find((x) => x.fee_id === b.dataset.feedit);
    editing = r;
    q('fe-date').value = r.collected_date;
    q('fe-term').value = r.term;
    if (r.admission_no && !data.students.some((s) => s.admission_no === r.admission_no)) q('fe-student').insertAdjacentHTML('beforeend', `<option value="${esc(r.admission_no)}">${esc(r.student_name || r.admission_no)} · ${esc(r.class_sec || '—')} · ${esc(r.admission_no)}</option>`); // a student who has since moved to another bus
    q('fe-student').value = r.admission_no || '';
    q('fe-kind').value = r.kind || 'Bus fee';
    if (r.fee_year && ![...q('fe-year').options].some((o) => o.value === r.fee_year)) q('fe-year').insertAdjacentHTML('beforeend', `<option>${esc(r.fee_year)}</option>`);
    q('fe-year').value = r.fee_year || data.current_fee_year;
    q('fe-amount').value = r.amount;
    q('fe-note').value = r.note;
    q('fe-title').textContent = `Edit the entry of ${fullDate(r.collected_date)}`;
    q('fe-cancel').hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $$('[data-feedel]', slot).forEach((b) => b.addEventListener('click', async () => {
    const r = data.records.find((x) => x.fee_id === b.dataset.feedel);
    if (!confirm(`Delete the ${inr(r.amount)} collected on ${fullDate(r.collected_date)}? It will no longer count as income.`)) return;
    try {
      await api(`/api/fees/${encodeURIComponent(r.fee_id)}`, { method: 'DELETE' });
      toast('Entry deleted.');
      await renderFeesTab(busNo, slot);
    } catch (err) {
      toast(err.message);
    }
  }));
}

// ---------- The bus page for staff and drivers: the bus and the forms they may use, with no service history

const noBusHtml = () => '<div class="topbar"><h1>No bus linked yet</h1></div><div class="panel empty"><b>Your account is not linked to a bus</b><span>Ask management to link your account to your bus on the Users page.</span></div>';

async function viewBusLimited(arg) {
  const [busNo, openTab = ''] = String(arg ?? '').split('!'); // #bus/04!fuel opens the bus page on its Fuel expense tab
  if (!busNo || (userRole === 'driver' && busNo !== userBus)) { main.innerHTML = noBusHtml(); return; }
  const [d, lists] = await Promise.all([api(`/api/buses/${encodeURIComponent(busNo)}`), getLists(true)]);
  const b = d.bus;
  const panels = busEntryPanels(lists, busNo);
  // a driver records bus days and fuel; staff also add expenses and fees
  const tabs = userRole === 'driver'
    ? [['day', 'Record a bus day'], ['fuel', 'Fuel expense']]
    : [['day', 'Record a bus day'], ['driver', 'Driver expense'], ['tax', 'Insurance / tax'], ['fuel', 'Fuel expense'], ['fees', 'Fees collected']];
  main.innerHTML = `
    <div class="topbar">${userRole === 'driver' ? '' : '<button class="back" data-go="#buses">← All buses</button>'}</div>
    <div class="bus-head">
      <div class="bus-plate">${esc(b.bus_no)}</div>
      <div><h1>${esc(busName(b.bus_no))}${b.route ? ` · ${esc(b.route)}` : ''}</h1>
        <p class="sub">${esc([b.make_model, b.year, b.seats ? `${b.seats} seats` : '', b.reg_no, b.chassis_no ? `Chassis ${b.chassis_no}` : '', b.engine_no ? `Engine ${b.engine_no}` : '', b.driver_name ? `Driver ${b.driver_name}` : '', b.cleaner_name ? `Cleaner ${b.cleaner_name}` : '', b.incharge_name ? `In-charge ${b.incharge_name}` : ''].filter(Boolean).join(' · '))}</p>
        <div style="margin-top:6px">${pill(b.status)}</div></div>
      <div class="head-actions"><a class="btn ghost" href="#timetable/${encodeURIComponent(b.bus_no)}">Timetable</a>${userRole === 'driver' ? '' : ' <button type="button" class="btn ghost" id="add-category">Add an Expense Category</button>'}</div>
    </div>
    <nav class="rtabs" id="bus-tabs" aria-label="Bus sections">${tabs.map(([k, l], i) => `<a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="${k}" ${i === 0 ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
    <div id="tab-day">${panels.day}</div>
    <div id="tab-driver" hidden>${panels.driver}</div>
    <div id="tab-tax" hidden>${panels.tax}</div>
    <div id="tab-fuel" hidden><p class="loading">Loading…</p></div>
    <div id="tab-fees" hidden><p class="loading">Loading…</p></div>`;
  wireBusEntryForms(lists);
  $('#add-category')?.addEventListener('click', () => addCategoryDialog(b.bus_no));
  $$('#bus-tabs a').forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault();
    $$('#bus-tabs a').forEach((x) => (x === a ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current')));
    for (const t of ['day', 'driver', 'tax', 'fuel', 'fees']) $(`#tab-${t}`).hidden = a.dataset.tab !== t;
    const render = { fuel: renderFuelTab, fees: renderFeesTab }[a.dataset.tab];
    if (render) render(b.bus_no, $(`#tab-${a.dataset.tab}`)).catch((err) => { $(`#tab-${a.dataset.tab}`).innerHTML = `<div class="error">${esc(err.message)}</div>`; });
  }));
  if (openTab === 'fuel') $('#bus-tabs a[data-tab="fuel"]')?.click();
}

// ---------- Approvals (management): new accounts and forgotten-password requests waiting for a decision

// The number on the Approvals item in the sidebar: how many requests are waiting.
function setApprovalBadge(n) {
  const button = $$('.nav button').find((b) => b.dataset.go === '#approvals');
  const span = button && button.querySelector('span');
  if (!span) return;
  span.textContent = n > 0 ? `Approvals (${n})` : 'Approvals';
  button.classList.toggle('has-pending', n > 0);
}

async function viewApprovals() {
  const data = await api('/api/approvals');
  setApprovalBadge(data.pending);
  const when = (iso) => (iso ? `${fullDate(new Date(iso).toLocaleDateString('en-CA'))} ${new Date(iso).toTimeString().slice(0, 5)}` : '—');
  const contact = (u) => `${u.phone ? `<div class="mono">${esc(u.phone)}</div>` : ''}${u.email ? `<div>${esc(u.email)}</div>` : ''}`;
  const roleName = { management: 'Management', staff: 'Admin staff', security: 'Security', staff_in_charge: 'Staff in charge', driver: 'Driver' };
  const waitingResets = data.resets.filter((r) => r.status === 'pending');
  const decided = data.resets.filter((r) => r.status !== 'pending');

  const accountRow = (a) => `<tr>
    <td><b>${esc(a.name || '—')}</b></td><td>${contact(a)}</td>
    <td>${rolePill(a.role, roleName[a.role] || a.role)}</td>
    <td>${when(a.created_at)}</td>
    <td>${a.role === 'driver' ? `<select data-bus-for="${esc(a.user_id)}" aria-label="Bus for ${esc(a.name || 'this driver')}"><option value="">Choose the bus…</option>${data.buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === a.bus_no ? 'selected' : ''}>${esc(busName(b.bus_no))}${b.route ? ` · ${esc(b.route)}` : ''}</option>`).join('')}</select>` : '<span class="hint">all buses</span>'}</td>
    <td class="tt-acts">${a.status === 'rejected' ? '<span class="pill crit"><i></i>Rejected</span> ' : ''}<button type="button" class="btn" data-acc-approve="${esc(a.user_id)}">${a.status === 'rejected' ? 'Approve anyway' : 'Approve'}</button>${a.status === 'rejected' ? '' : ` <button type="button" class="btn ghost danger" data-acc-reject="${esc(a.user_id)}">Reject</button>`}</td>
  </tr>`;
  const resetRow = (r) => `<tr>
    <td><b>${esc(r.name || '—')}</b>${r.user_id === data.me ? ' <span class="hint">(you)</span>' : ''}</td><td>${contact(r)}</td>
    <td>${rolePill(r.role, roleName[r.role] || r.role)}</td>
    <td>${when(r.requested_at)}</td>
    <td class="tt-acts">${r.user_id === data.me ? '<span class="hint">Another manager must decide this</span>' : `<button type="button" class="btn" data-reset-approve="${esc(r.request_id)}">Approve</button> <button type="button" class="btn ghost danger" data-reset-reject="${esc(r.request_id)}">Reject</button>`}</td>
  </tr>`;

  main.innerHTML = `
    <div class="topbar"><div><h1>Approvals</h1><p class="sub">Requests waiting for a manager's decision: new accounts and forgotten passwords</p></div></div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>New accounts · ${data.accounts.filter((a) => a.status === 'pending').length} waiting</h2><span class="hint">Drivers and new managers need approval. A driver needs a bus: they see only that bus</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Phone / email</th><th>Role asked for</th><th>Registered</th><th>Bus (drivers)</th><th>Decision</th></tr></thead>
      <tbody>${data.accounts.map(accountRow).join('') || '<tr><td colspan="6" class="hint">No accounts are waiting.</td></tr>'}</tbody></table></div>
    </div>
    <div class="panel report-panel">
      <div class="panel-h"><h2>Password reset requests · ${waitingResets.length} waiting</h2><span class="hint">Approving lets whoever made the request log in with the new password they chose. Check with the person first, for example by phone</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Phone / email</th><th>Role</th><th>Requested</th><th>Decision</th></tr></thead>
      <tbody>${waitingResets.map(resetRow).join('') || '<tr><td colspan="5" class="hint">No password resets are waiting.</td></tr>'}</tbody></table></div>
    </div>
    ${decided.length ? `<div class="panel report-panel">
      <div class="panel-h"><h2>Decided in the last 30 days</h2><span class="hint">Password reset requests</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Phone / email</th><th>Requested</th><th>Decision</th><th>By</th></tr></thead>
      <tbody>${decided.map((r) => `<tr><td>${esc(r.name || '—')}</td><td>${contact(r)}</td><td>${when(r.requested_at)}</td><td><span class="pill ${r.status === 'approved' ? 'ok' : 'crit'}"><i></i>${r.status === 'approved' ? 'Approved' : 'Rejected'}</span><div class="hint">${when(r.decided_at)}</div></td><td>${esc(r.decided_by || '—')}</td></tr>`).join('')}</tbody></table></div>
    </div>` : ''}`;

  const act = async (fn, done) => {
    try { await fn(); toast(done); router(); } catch (err) { toast(err.message); }
  };
  const account = (id) => data.accounts.find((a) => a.user_id === id);
  $$('[data-acc-approve]').forEach((b) => b.addEventListener('click', () => {
    const a = account(b.dataset.accApprove);
    const bus = a.role === 'driver' ? ($(`[data-bus-for="${a.user_id}"]`).value || a.bus_no || '') : '';
    if (a.role === 'driver' && !bus) { toast('Choose the bus for this driver first.'); return; }
    act(() => postJSON(`/api/approvals/accounts/${encodeURIComponent(a.user_id)}/approve`, { bus_no: bus }), `${a.name || 'The account'} approved.`);
  }));
  $$('[data-acc-reject]').forEach((b) => b.addEventListener('click', () => {
    const a = account(b.dataset.accReject);
    if (confirm(`Reject the account request of ${a.name || 'this person'}? They will be told at login that it was not approved.`)) act(() => postJSON(`/api/approvals/accounts/${encodeURIComponent(a.user_id)}/reject`, {}), 'Account rejected.');
  }));
  const reset = (id) => data.resets.find((r) => r.request_id === id);
  $$('[data-reset-approve]').forEach((b) => b.addEventListener('click', () => {
    const r = reset(b.dataset.resetApprove);
    if (confirm(`Approve the new password for ${r.name || 'this person'}? Did they really ask for it? They are logged out everywhere and must use the new password.`)) act(() => postJSON(`/api/approvals/resets/${encodeURIComponent(r.request_id)}/approve`, {}), `New password approved for ${r.name || 'the user'}.`);
  }));
  $$('[data-reset-reject]').forEach((b) => b.addEventListener('click', () => {
    const r = reset(b.dataset.resetReject);
    if (confirm(`Reject the password reset request of ${r.name || 'this person'}? Their password stays as it is.`)) act(() => postJSON(`/api/approvals/resets/${encodeURIComponent(r.request_id)}/reject`, {}), 'Request rejected.');
  }));
}

// ---------- Users (management): who can log in, their roles and access, and approving new accounts

const ROLE_PILL = { management: 'ok', staff: 'warn', security: 'warn', staff_in_charge: 'warn', driver: 'crit' };
const rolePill = (role, label) => `<span class="pill ${ROLE_PILL[role] || 'warn'}"><i></i>${esc(label)}</span>`;

async function viewUsers() {
  const data = await api('/api/users');
  const mail = isManager ? await api('/api/email-settings') : null; // the school's sender mailbox for reminder emails
  const label = Object.fromEntries(data.roles.map((r) => [r.role, r.label]));
  const pending = data.users.filter((u) => u.status === 'pending');
  const when = (iso) => (iso ? fullDate(String(iso).slice(0, 10)) : '—');
  const lastLogin = (iso) => (iso ? `${fullDate(new Date(iso).toLocaleDateString('en-CA'))} ${new Date(iso).toTimeString().slice(0, 5)}` : 'never');
  const statusPill = (u) => (u.status === 'active' ? '<span class="pill ok"><i></i>Active</span>' : u.status === 'rejected' ? '<span class="pill crit"><i></i>Rejected</span>' : u.status === 'pending' ? '<span class="pill warn"><i></i>Waiting for approval</span>' : '<span class="pill crit"><i></i>Disabled</span>');
  const row = (u) => {
    const me = u.user_id === data.me;
    return `<tr>
      <td><b>${esc(u.name || '—')}</b>${me ? ' <span class="hint">(you)</span>' : ''}</td>
      <td>${u.phone ? `<div class="mono">${esc(u.phone)}</div>` : ''}${u.email ? `<div>${esc(u.email)}</div>` : ''}</td>
      <td>${rolePill(u.role, label[u.role] || u.role)}</td>
      <td>${u.role === 'driver' ? (u.bus_no ? `${esc(busName(u.bus_no))}` : '<span class="hint">no bus linked</span>') : '<span class="hint">all buses</span>'}</td>
      <td>${statusPill(u)}</td>
      <td>${when(u.created_at)}<div class="hint">last login ${esc(lastLogin(u.last_login_at))}</div></td>
      <td class="tt-acts mgr-only">${u.status === 'pending' || u.status === 'rejected' ? `<button type="button" class="btn" data-approve="${esc(u.user_id)}">Approve</button> ` : ''}<button type="button" class="btn ghost" data-uedit="${esc(u.user_id)}">Edit</button>
        <button type="button" class="btn ghost" data-upass="${esc(u.user_id)}">Reset password</button>${me ? '' : ` ${u.status === 'disabled' ? `<button type="button" class="btn ghost" data-uenable="${esc(u.user_id)}">Enable</button>` : u.status === 'active' ? `<button type="button" class="btn ghost" data-udisable="${esc(u.user_id)}">Disable</button>` : ''}
        <button type="button" class="icon-btn danger" data-udel="${esc(u.user_id)}" aria-label="Delete ${esc(u.name || 'this user')}" title="Delete">${ICON_TRASH}</button>`}</td>
    </tr>`;
  };
  main.innerHTML = `
    <div class="topbar"><div><h1>Users</h1><p class="sub">Everyone who can log in, their roles and what they can access</p></div><button class="btn" type="button" id="user-add">Add user</button></div>
    ${pending.length && isManager ? `<div class="notice-warn"><b>${pending.length} account${pending.length === 1 ? ' is' : 's are'} waiting for your approval.</b> Review and decide on the <a href="#approvals">Approvals page</a>, where password reset requests are too.</div>` : ''}
    ${data.join_code ? `<div class="panel report-panel">
      <div class="panel-h"><h2>Organisation code</h2><span class="hint">People enter this code on the “Create your account” page (${esc(location.origin)}/join.html)</span></div>
      <div class="op-bar"><span class="join-code" id="join-code">${esc(data.join_code)}</span><button class="btn ghost" type="button" id="code-copy">Copy</button><button class="btn ghost" type="button" id="code-new">Make a new code</button>
        <span class="hint">Admin staff can log in as soon as they create their account. Drivers and new managers wait here for approval. A new code stops the old one working; people who already have an account are not affected.</span></div>
    </div>` : ''}
    <div class="panel report-panel">
      <div class="panel-h"><h2>All users · ${data.users.length}</h2><span class="hint">Waiting accounts are listed first</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Phone / email</th><th>Role</th><th>Bus</th><th>Status</th><th>Registered</th><th class="mgr-only">Actions</th></tr></thead>
      <tbody>${data.users.map(row).join('')}</tbody></table></div>
    </div>
    ${mail ? emailPanel(mail) : ''}
    <div class="panel report-panel">
      <div class="panel-h"><h2>Access by role</h2><span class="hint">What each role can open and do</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Role</th><th>Pages</th><th>Can do</th><th>Can create an account</th></tr></thead>
      <tbody>${data.roles.map((r) => `<tr><td>${rolePill(r.role, r.label)}</td><td>${r.pages.map(esc).join(' · ')}</td><td><div>${esc(r.summary)}</div><div class="hint">${esc(r.can)}</div></td><td>${r.role === 'staff' ? 'Yes, active at once' : 'Yes, after a manager approves'}</td></tr>`).join('')}</tbody></table></div>
    </div>`;

  const find = (id) => data.users.find((u) => u.user_id === id);
  const act = async (fn, done) => {
    try { await fn(); toast(done); router(); } catch (err) { toast(err.message); }
  };
  $('#user-add').addEventListener('click', () => addUserDialog(data));
  $('#code-copy')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(data.join_code); toast('Code copied.'); } catch { toast(`The code is ${data.join_code}`); }
  });
  $('#code-new')?.addEventListener('click', () => {
    if (!confirm('Make a new organisation code? The old code stops working for new accounts.')) return;
    act(() => postJSON('/api/join-code/regenerate', {}), 'New code made.');
  });
  $$('[data-approve]').forEach((b) => b.addEventListener('click', () => {
    const u = find(b.dataset.approve);
    if (u.role === 'driver' && !u.bus_no) { toast('Link a bus first: press Edit, choose the bus, then approve.'); return; }
    act(() => postJSON(`/api/users/${encodeURIComponent(u.user_id)}/approve`, {}), `${u.name || 'The account'} approved.`);
  }));
  $$('[data-udisable]').forEach((b) => b.addEventListener('click', () => {
    const u = find(b.dataset.udisable);
    if (confirm(`Disable ${u.name || 'this account'}? They are logged out and cannot log in until you enable it again.`)) act(() => putJSON(`/api/users/${encodeURIComponent(u.user_id)}`, { active: false }), 'Account disabled.');
  }));
  $$('[data-uenable]').forEach((b) => b.addEventListener('click', () => act(() => putJSON(`/api/users/${encodeURIComponent(b.dataset.uenable)}`, { active: true }), 'Account enabled.')));
  $$('[data-udel]').forEach((b) => b.addEventListener('click', () => {
    const u = find(b.dataset.udel);
    if (confirm(`Delete the account of ${u.name || 'this user'}? They cannot log in any more. This cannot be undone.`)) act(() => api(`/api/users/${encodeURIComponent(u.user_id)}`, { method: 'DELETE' }), 'Account deleted.');
  }));
  $$('[data-upass]').forEach((b) => b.addEventListener('click', () => askNewPassword(find(b.dataset.upass), act)));
  $$('[data-uedit]').forEach((b) => b.addEventListener('click', () => editUserDialog(find(b.dataset.uedit), data, act)));
  if (mail) wireEmailPanel(mail);
}

// This school's reminder emails (fitness certificate, pollution certificate, insurance, road tax and permit running out): who they appear to come from and where replies go.
function emailPanel(m) {
  const state = m.configured ? `<span class="pill ok"><i></i>On</span> Sent as <b>${esc(m.school_name || 'your school')}</b> from ${esc(m.sender_address)}` : '<span class="pill crit"><i></i>Off</span> The server has no email service set up yet, so no reminders are sent';
  return `<div class="panel report-panel" id="mail-panel">
    <div class="panel-h"><h2>Reminder emails</h2><span class="hint">Management users who have an email address get reminders as insurance, road tax or a permit runs out. The days are set in Settings</span></div>
    <form id="mail-form" class="op-bar" style="flex-wrap:wrap;align-items:flex-end;gap:12px" novalidate>
      <div class="field"><label for="mail-reply">Replies go to <span class="hint">(optional)</span></label><input id="mail-reply" type="email" maxlength="120" placeholder="office@yourschool.org" value="${esc(m.reply_to)}"></div>
      <div><button class="btn" type="submit" id="mail-save">Save</button> <button class="btn ghost" type="button" id="mail-test" ${m.configured ? '' : 'disabled'}>Send a test email</button></div>
    </form>
    <p class="hint" style="padding:0 16px 14px">${state}.${m.updated_at ? ` Reply address last changed by ${esc(m.updated_by)}.` : ''}</p>
  </div>`;
}
function wireEmailPanel() {
  $('#mail-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('#mail-save').disabled = true;
    try {
      await putJSON('/api/email-settings', { reply_to: $('#mail-reply').value });
      toast('Saved.');
      router();
    } catch (err) { toast(err.message); $('#mail-save').disabled = false; }
  });
  $('#mail-test').addEventListener('click', async (ev) => {
    const to = prompt('Send a test email to which address?', $('#mail-reply').value.trim());
    if (!to) return;
    ev.target.disabled = true;
    try { const r = await postJSON('/api/email-settings/test', { to }); toast(`Test email sent to ${r.sent_to}.`); } catch (err) { toast(err.message); }
    ev.target.disabled = false;
  });
}

function editUserDialog(u, data, act) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  const me = u.user_id === data.me;
  dlg.innerHTML = `<form id="ue-form" novalidate><h2>Edit ${esc(u.name || 'user')}</h2>
    <div class="error" id="ue-error" hidden></div>
    <div class="dlg-grid">
      <div class="field full"><label for="ue-name">Name</label><input id="ue-name" maxlength="80" value="${esc(u.name || '')}"></div>
      <div class="field"><label for="ue-role">Role</label><select id="ue-role" ${me ? 'disabled title="You cannot change your own role"' : ''}>${data.roles.map((r) => `<option value="${esc(r.role)}" ${r.role === u.role ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
      <div class="field" id="ue-bus-field"><label for="ue-bus">Linked bus (drivers)</label><select id="ue-bus"><option value="">No bus</option>${data.buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === u.bus_no ? 'selected' : ''}>${esc(busName(b.bus_no))}${b.route ? ` · ${esc(b.route)}` : ''}</option>`).join('')}</select></div>
    </div>
    <p class="hint" id="ue-note">A driver sees only the linked bus. A role change takes effect the next time they log in.</p>
    <div class="btns"><button class="btn ghost" type="button" id="ue-close">Close</button><button class="btn" type="submit" id="ue-save">Save</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const q = (id) => $(`#${id}`, dlg);
  const sync = () => { q('ue-bus-field').style.display = q('ue-role').value === 'driver' ? '' : 'none'; };
  q('ue-role').addEventListener('change', sync);
  sync();
  q('ue-close').addEventListener('click', () => dlg.close());
  q('ue-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = { name: q('ue-name').value, bus_no: q('ue-role').value === 'driver' ? q('ue-bus').value : '' };
    if (!me) body.role = q('ue-role').value;
    try {
      await putJSON(`/api/users/${encodeURIComponent(u.user_id)}`, body);
      dlg.close();
      toast('Saved.');
      router();
    } catch (err) {
      q('ue-error').textContent = err.message;
      q('ue-error').hidden = false;
    }
  });
  dlg.showModal();
}

function addUserDialog(data) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  dlg.innerHTML = `<form id="au-form" novalidate><h2>Add a user</h2>
    <div class="error" id="au-error" hidden></div>
    <div class="dlg-grid">
      <div class="field full"><label for="au-name">Name</label><input id="au-name" maxlength="80"></div>
      <div class="field"><label for="au-role">Role</label><select id="au-role">${data.roles.filter((r) => isManager || r.role !== 'management').map((r) => `<option value="${esc(r.role)}" ${r.role === 'staff' ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
      <div class="field" id="au-bus-field"><label for="au-bus">Bus (drivers)</label><select id="au-bus"><option value="">Choose the bus…</option>${data.buses.map((b) => `<option value="${esc(b.bus_no)}">${esc(busName(b.bus_no))}${b.route ? ` · ${esc(b.route)}` : ''}</option>`).join('')}</select></div>
      <div class="field"><label for="au-phone">Phone number</label><input id="au-phone" inputmode="tel" autocomplete="off"></div>
      <div class="field"><label for="au-email">Email</label><input id="au-email" type="email" autocomplete="off"></div>
      <div class="field full"><label for="au-pass">Starting password (at least 8 characters)</label><input id="au-pass" type="text" autocomplete="off" minlength="8"></div>
    </div>
    <p class="hint">Give a phone number or an email (either one is enough). ${isManager ? 'The account works at once.' : 'An admin staff account works at once. Any other account waits for management to approve it.'} Tell the person the password and ask them to keep it private.</p>
    <div class="btns"><button class="btn ghost" type="button" id="au-close">Close</button><button class="btn" type="submit">Add user</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const q = (id) => $(`#${id}`, dlg);
  const sync = () => { q('au-bus-field').style.display = q('au-role').value === 'driver' ? '' : 'none'; };
  q('au-role').addEventListener('change', sync);
  sync();
  q('au-close').addEventListener('click', () => dlg.close());
  q('au-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = { name: q('au-name').value, role: q('au-role').value, phone: q('au-phone').value, email: q('au-email').value, password: q('au-pass').value, bus_no: q('au-bus').value };
    try {
      const created = await postJSON('/api/users', body);
      dlg.close();
      toast(created.approved === false ? `${body.name.trim()} was added. Management must approve the account before they can log in.` : `${body.name.trim()} can now log in.`);
      router();
    } catch (err) {
      q('au-error').textContent = err.message;
      q('au-error').hidden = false;
    }
  });
  dlg.showModal();
}

function askNewPassword(u, act) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  dlg.innerHTML = `<form id="np-form" novalidate><h2>New password for ${esc(u.name || 'this user')}</h2>
    <div class="error" id="np-error" hidden></div>
    <div class="field"><label for="np-pass">New password (at least 8 characters)</label><input id="np-pass" type="text" autocomplete="off" minlength="8"></div>
    <p class="hint">They are logged out everywhere. Tell them the new password and ask them to keep it private.</p>
    <div class="btns"><button class="btn ghost" type="button" id="np-close">Close</button><button class="btn" type="submit">Set password</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  $('#np-close', dlg).addEventListener('click', () => dlg.close());
  $('#np-form', dlg).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await postJSON(`/api/users/${encodeURIComponent(u.user_id)}/reset-password`, { password: $('#np-pass', dlg).value });
      dlg.close();
      toast('Password changed.');
    } catch (err) {
      $('#np-error', dlg).textContent = err.message;
      $('#np-error', dlg).hidden = false;
    }
  });
  dlg.showModal();
  $('#np-pass', dlg).focus();
}

async function viewBus(arg) {
  if (!isManager) return viewBusLimited(arg);
  const [busNo, openTab = ''] = String(arg ?? '').split('!'); // staff and drivers get the bus page without the service history
  const [d, lists] = await Promise.all([api(`/api/buses/${encodeURIComponent(busNo)}`), getLists(true)]);
  const panels = busEntryPanels(lists, busNo);
  const b = d.bus, f = d.facts;
  const facts = [
    ['Odometer', kmText(f.odometer)],
    ['Last service', fullDate(f.last_service)],
    ['Spent since last service', inr(f.spent_since_service)],
    ['Total spent this academic year, all expenses', inr(f.spent_year)],
    ['Repairs · 12 mo', f.repairs12],
    ['Fitness certificate', f.fitness_until ? `Valid till ${fullDate(f.fitness_until)}` : 'Not recorded'],
    ['Insurance', f.insurance_until ? `Valid till ${fullDate(f.insurance_until)}` : 'Not recorded'],
    ['Road tax', f.tax_until ? `Valid till ${fullDate(f.tax_until)}` : 'Not recorded'],
    ['Permit', f.permit_until ? `Valid till ${fullDate(f.permit_until)}` : 'Not recorded'],
  ];
  const sp = d.spending;
  const maxT = Math.max(1, ...sp.periods.map((p) => p.total));
  const spendHTML = !d.entries.length ? '<p class="hint" style="margin:0">No entries yet.</p>' : `
    <div class="spend-now"><div><div class="label">${sp.current.since ? `Since last service (${fullDate(sp.current.since)})` : 'No scheduled service recorded yet'}</div><div class="big">${inr(sp.current.total)}</div></div>
      <span class="hint">${sp.current.jobs.length} job${sp.current.jobs.length === 1 ? '' : 's'}${sp.current.jobs.length ? ': ' + esc(sp.current.jobs.join(' · ').toLowerCase()) : ''}</span></div>
    ${sp.periods.length ? `<div><div class="label" style="margin-bottom:6px">Repair spend in each service period</div>
      <div style="display:flex;flex-direction:column;gap:6px">${sp.periods.slice().reverse().map((p) => `<div class="sp-row" title="${p.jobs} job${p.jobs === 1 ? '' : 's'}"><span>${p.from ? dayMonth(p.from) : 'Start'} → ${p.to ? dayMonth(p.to) : 'today'}</span><div class="bar"><span style="width:${((p.total / maxT) * 100).toFixed(0)}%"></span></div><b>${inr(p.total)}</b></div>`).join('')}</div>
      <p class="hint" style="margin:8px 0 0">Excludes the cost of the scheduled service itself.</p></div>` : ''}`;
  const whyHTML = d.findings.length || d.lifeChart ? `
    ${d.findings.map((x) => `<div class="finding ${x.level === 'minor' ? 'minor' : ''}"><b>${esc(x.title)}</b><p>${esc(x.detail)}</p></div>`).join('')}
    ${d.lifeChart && d.lifeChart.intervals.length ? `<div><div class="label" style="margin-bottom:6px">${esc(d.lifeChart.label)}</div>${lifeChart(d.lifeChart)}</div>` : ''}`
    : '<div class="finding minor" style="border-left-color:var(--ok)"><b>No repeat problems</b><p>No part or system has needed repeated repairs in the last 12 months.</p></div>';

  main.innerHTML = `
    <div class="topbar"><button class="back" data-go="#fleet">← All buses</button></div>
    <div class="bus-head">
      <div class="bus-plate">${esc(b.bus_no)}</div>
      <div><h1>${esc(busName(b.bus_no))}${b.route ? ` · ${esc(b.route)}` : ''}</h1>
        <p class="sub">${esc([b.make_model, b.year, b.seats ? `${b.seats} seats` : '', b.reg_no, b.chassis_no ? `Chassis ${b.chassis_no}` : '', b.engine_no ? `Engine ${b.engine_no}` : '', b.driver_name ? `Driver ${b.driver_name}` : '', b.cleaner_name ? `Cleaner ${b.cleaner_name}` : '', b.incharge_name ? `In-charge ${b.incharge_name}` : ''].filter(Boolean).join(' · '))}</p>
        <div style="margin-top:6px">${pill(b.status)}${b.active === false ? ' <span class="hint">Retired: not shown in the fleet</span>' : ''}</div></div>
      <div class="head-actions"><a class="btn ghost" href="#timetable/${encodeURIComponent(b.bus_no)}">Timetable</a> <a class="btn ghost" href="#editbus/${encodeURIComponent(b.bus_no)}">Edit bus</a> <button type="button" class="btn ghost" id="add-category">Add an Expense Category</button></div>
    </div>
    <nav class="rtabs" id="bus-tabs" aria-label="Bus sections"><a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="history" aria-current="page">Service history</a><a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="day">Record a bus day</a><a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="driver">Driver expense</a><a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="tax">Insurance / tax</a><a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="fuel">Fuel expense</a><a href="#bus/${encodeURIComponent(b.bus_no)}" data-tab="fees">Fees collected</a></nav>
    <div id="tab-day" hidden>${panels.day}</div>
    <div id="tab-driver" hidden>${panels.driver}</div>
    <div id="tab-tax" hidden>${panels.tax}</div>
    <div id="tab-fuel" hidden><p class="loading">Loading…</p></div>
    <div id="tab-fees" hidden><p class="loading">Loading…</p></div>
    <div id="tab-history">
    <div class="facts">${facts.map(([k, v]) => `<div><div class="label">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>
    ${d.tyreHistory.length ? `<div class="panel report-panel"><div class="panel-h"><h2>Tyre replacement history</h2><span class="hint">Distance from each recorded fitment to its next recorded replacement</span></div><div class="tbl-wrap"><table><thead><tr><th>Tyre / position</th><th>Changed on</th><th>Odometer at change</th><th>Km survived</th><th>Replaced on</th></tr></thead><tbody>${d.tyreHistory.map((tyre) => `<tr><td>${esc(tyre.part_name)}${tyre.position ? `<div class="hint">${esc(tyre.position)}</div>` : ''}</td><td>${fullDate(tyre.date)}</td><td class="mono">${kmText(tyre.odometer_km)}</td><td class="mono">${tyre.km_survived === null ? '<span class="hint">Awaiting next recorded change</span>' : kmText(tyre.km_survived)}</td><td>${fullDate(tyre.replaced_on)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
    <div class="detail">
      <div class="panel">
        <div class="panel-h"><h2>Service history</h2>
          <div class="filters" id="ev-filters">
            ${[['all', 'All'], ['breakdown', 'Breakdowns'], ['repair', 'Repairs'], ['service', 'Scheduled service'], ['inspection', 'Inspections'], ['tyre', 'Tyres']].map(([k, l], i) => `<button class="fbtn" aria-pressed="${i === 0}" data-f="${k}">${l}</button>`).join('')}
          </div></div>
        ${d.entries.length ? `<ol class="timeline" id="timeline">${d.entries.map(eventItem).join('')}</ol><p class="hint" id="tl-empty" style="padding:0 16px 16px" hidden>No entries of this type.</p>`
          : `<div class="empty"><b>No entries yet</b><span>Use "Enter a bill" in the menu to add the first one.</span></div>`}
        ${d.voided.length ? `<details class="removed"><summary>Removed entries (${d.voided.length})</summary><p class="hint">These no longer count in costs or repeat checks. They are kept here, with the reason, for the record.</p><ul>${d.voided.map((v) => `<li><b>${fullDate(v.date_in)}</b> · ${esc(v.title)} · ${inr(v.total_cost)} <span class="mono hint">${esc(v.entry_id)}</span><br><span class="hint">Removed${v.removed_by ? ` by ${esc(v.removed_by)}` : ''}${v.removed_at ? ` on ${esc(v.removed_at.slice(0, 10))}` : ''}: ${esc(v.reason)}</span></li>`).join('')}</ul></details>` : ''}
      </div>
      <div class="right">
        <div class="panel"><div class="panel-h"><h2>Spending between services</h2></div><div class="spend">${spendHTML}</div></div>
        <div class="panel"><div class="panel-h"><h2>Why does it keep coming back?</h2></div><div class="why">${whyHTML}</div></div>
      </div>
    </div>
    </div>`;
  // the tabs switch what is shown on this page; the forms are wired once
  wireBusEntryForms(lists);
  $('#add-category')?.addEventListener('click', () => addCategoryDialog(b.bus_no));
  $$('#bus-tabs a').forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault();
    $$('#bus-tabs a').forEach((x) => (x === a ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current')));
    for (const t of ['history', 'day', 'driver', 'tax', 'fuel', 'fees']) $(`#tab-${t}`).hidden = a.dataset.tab !== t;
    if (a.dataset.tab === 'fees') renderFeesTab(b.bus_no, $('#tab-fees')).catch((err) => { $('#tab-fees').innerHTML = `<div class="error">${esc(err.message)}</div>`; });
    if (a.dataset.tab === 'fuel') renderFuelTab(b.bus_no, $('#tab-fuel')).catch((err) => { $('#tab-fuel').innerHTML = `<div class="error">${esc(err.message)}</div>`; }); // loaded each time it is opened, so it is always current
  }));
  if (openTab === 'fuel') $('#bus-tabs a[data-tab="fuel"]')?.click();
  const filters = $('#ev-filters');
  filters.addEventListener('click', (e) => {
    const btn = e.target.closest('.fbtn');
    if (!btn) return;
    $$('.fbtn', filters).forEach((x) => x.setAttribute('aria-pressed', x === btn));
    let shown = 0;
    $$('#timeline .ev').forEach((li) => { li.hidden = btn.dataset.f !== 'all' && li.dataset.kind !== btn.dataset.f; if (!li.hidden) shown++; });
    const empty = $('#tl-empty');
    if (empty) empty.hidden = shown > 0;
  });
  $('.detail').addEventListener('click', async (e) => { // inside this page's own content, so listeners never pile up
    const btn = e.target.closest('[data-void]');
    if (!btn) return;
    const reason = await askReason({
      title: `Remove entry ${btn.dataset.void}?`,
      hint: 'It stops counting in costs and repeat checks, but is kept in the history with your reason. Write why it should not count, for example "Entered against the wrong bus".',
      confirmLabel: 'Remove entry',
    });
    if (reason === null) return;
    try {
      await postJSON(`/api/entries/${encodeURIComponent(btn.dataset.void)}/void`, { reason });
      toast('Entry removed.');
      router();
    } catch (err) {
      toast(err.message);
    }
  });
}

// A small box that asks for a written reason. Resolves with the text, or null if cancelled.
function askReason({ title, hint, confirmLabel }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask';
    dlg.innerHTML = `<form class="ask-form" novalidate><h2>${esc(title)}</h2><p class="hint">${esc(hint)}</p>
      <textarea rows="3" maxlength="300" aria-label="Reason"></textarea><div class="error" hidden></div>
      <div class="btns"><button class="btn danger" type="submit">${esc(confirmLabel)}</button><button class="btn ghost" type="button" data-cancel>Cancel</button></div></form>`;
    document.body.append(dlg);
    let answer = null;
    dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); });
    $('[data-cancel]', dlg).addEventListener('click', () => dlg.close());
    $('form', dlg).addEventListener('submit', (ev) => {
      ev.preventDefault();
      const text = $('textarea', dlg).value.trim();
      if (text.length < 5) {
        const box = $('.error', dlg);
        box.textContent = 'Write a short reason (at least 5 characters).';
        box.hidden = false;
        return;
      }
      answer = text;
      dlg.close();
    });
    dlg.showModal();
    $('textarea', dlg).focus();
  });
}

// ---------- Repeat repairs

async function viewRepeats() {
  const d = await api('/api/repeats');
  const level = (v) => Math.min(v, 4);
  main.innerHTML = `
    ${reportTabs('repeats')}<div class="topbar"><div><h1>Repeat repairs</h1><p class="sub">Which buses keep failing, and on which part · last 12 months</p></div></div>
    ${d.matrix.length ? `
    <div class="panel">
      <div class="panel-h"><h2>Repairs by bus and system</h2>
        <div class="legend">Repairs <i style="background:var(--h0)"></i>0 <i style="background:var(--h1)"></i>1 <i style="background:var(--h2)"></i>2 <i style="background:var(--h3)"></i>3 <i style="background:var(--h4)"></i>4+</div></div>
      <div class="heat-wrap"><table class="heat" id="heat">
        <thead><tr><th></th><th>Model</th><th>Seat capacity</th>${d.systems.map((s) => `<th>${esc(s)}</th>`).join('')}<th>Total</th></tr></thead>
        <tbody>${d.matrix.map((r) => `<tr data-go="#bus/${encodeURIComponent(r.bus_no)}" style="cursor:pointer"><th class="rowh"><span class="busno" style="font-size:15px">${esc(busShort(r.bus_no))}</span></th>${modelCell(r.bus_no)}
          ${r.counts.map((v, i) => `<td class="l${level(v)}" data-tip="${esc(busName(r.bus_no))} · ${esc(d.systems[i])}: ${v} repair${v === 1 ? '' : 's'} in 12 months">${v || '·'}</td>`).join('')}
          <td class="tot mono">${r.total}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>
    ${d.patterns.length ? `<div class="patterns">${d.patterns.map((p) => `<div class="panel pat"><span class="label">Repeat pattern</span><div class="big">${esc(p.headline)}</div><p class="hint" style="margin:0">${esc(p.detail)}</p><button class="back" data-go="#bus/${encodeURIComponent(p.bus_no)}">Open ${esc(busName(p.bus_no))} →</button></div>`).join('')}</div>`
      : '<p class="hint">No bus has had the same system repaired 3 or more times in the last 12 months.</p>'}`
    : '<div class="panel empty"><b>No buses yet</b><a class="btn" href="#buses">Add buses</a></div>'}`;
  const heat = $('#heat');
  if (!heat) return;
  const tip = $('#tip');
  heat.addEventListener('mousemove', (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip + ' · click to open';
    tip.hidden = false;
    tip.style.left = Math.min(e.clientX + 12, innerWidth - 250) + 'px';
    tip.style.top = e.clientY + 14 + 'px';
  });
  heat.addEventListener('mouseleave', () => { tip.hidden = true; });
}

// ---------- Enter a bus repair bill / correct an entry

function viewNew(busNo) { return entryForm({ bus_no: busNo }); }

async function viewCorrect(entryId) {
  const entry = await api(`/api/entries/${encodeURIComponent(entryId)}`);
  return entryForm(entry, entryId);
}

function lineRow(systems, l = {}) {
  return `<div class="partrow linerow withrm">
    <select aria-label="Category" data-l="category"><option value="">Choose…</option>${systems.map((s) => `<option ${s === l.category ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
    <input aria-label="Amount" data-l="amount" class="mono" inputmode="numeric" placeholder="₹" value="${esc(l.amount)}">
    <input aria-label="What was done or bought" data-l="description" placeholder="e.g. Fog lamp, wiring, fuses" value="${esc(l.description)}">
    <button type="button" class="rm" aria-label="Remove this category">×</button></div>`;
}

function partRow(p = {}) {
  return `<div class="partrow withrm">
    <input aria-label="Part" data-p="part_name" placeholder="e.g. Front brake pads" value="${esc(p.part_name)}">
    <input aria-label="Position" data-p="position" placeholder="Front-left" value="${esc(p.position)}">
    <input aria-label="Removed part no." data-p="removed_part_no" class="mono" value="${esc(p.removed_part_no)}">
    <input aria-label="Fitted part no." data-p="fitted_part_no" class="mono" value="${esc(p.fitted_part_no)}">
    <input aria-label="Part cost" data-p="part_cost" class="mono" inputmode="numeric" value="${esc(p.part_cost)}">
    <input aria-label="Warranty until" data-p="warranty_until" type="date" value="${esc(p.warranty_until)}">
    <button type="button" class="rm" aria-label="Remove this part">×</button></div>`;
}

async function entryForm(e, correctsId = null) {
  const lists = await getLists(true);
  if (!lists.buses.length) {
    main.innerHTML = '<div class="topbar"><h1>Enter a bus repair bill</h1></div><div class="panel empty"><b>Add a bus first</b><span>Bills are always entered against a bus.</span><a class="btn" href="#buses">Add buses</a></div>';
    return;
  }
  const v = (k) => esc(e[k] ?? '');
  const kind = e.kind || 'Repair';
  main.innerHTML = `
    ${correctsId ? '' : billTabs('new')}
    <div class="topbar"><div><h1>${correctsId ? `Correct entry ${esc(correctsId)}` : 'Enter a bus repair bill'}</h1>
      <p class="sub">${correctsId ? 'Fix any mistakes and save. The original stays in the Change log.' : 'From the bill and details the driver hands in'}</p></div></div>
    <form class="panel form" id="entryform" novalidate>
      <div class="error full field" id="form-error" hidden></div>
      ${correctsId ? `<div class="correct-note">Saving creates a corrected copy of ${esc(correctsId)} and marks the original as "Corrected". Nothing is deleted.</div>` : ''}
      <div class="step"><span>1</span>Upload the bill <small>${correctsId ? 'optional: only if you want to replace it' : 'from the driver'}</small></div>
      <div class="drop" id="drop">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M13 18v-6M10.5 14.5 13 12l2.5 2.5"/></svg>
        <b>Drag the bill here, or choose a file</b>
        <span class="hint">A phone photo, a scan or a PDF · JPG, PNG or PDF, up to 10 MB</span>
        <div class="row">
          <label class="filebtn">Choose file<input class="vh" type="file" id="f-bill" accept="image/*,application/pdf"></label>
          <label class="filebtn ghost">Take photo<input class="vh" type="file" id="f-bill-cam" accept="image/*" capture="environment"></label>
        </div>
        ${e.bill_url ? `<span class="hint">Current bill: <a href="${esc(e.bill_url)}" target="_blank" rel="noopener">view</a></span>` : ''}
      </div>
      <div class="receipt" id="receipt" hidden>
        <div class="thumb" id="bill-thumb">PDF</div>
        <div class="txt"><b id="bill-name"></b><span class="hint" id="bill-size"></span>
          <div class="acts"><label class="linkbtn">Replace<input class="vh" type="file" id="f-bill-2" accept="image/*,application/pdf"></label><button type="button" class="linkbtn" id="bill-remove">Remove</button></div></div>
        <button type="button" class="btn" id="scan" ${lists.aiEnabled ? '' : 'disabled'}>Read bill with AI</button>
      </div>
      <p class="hint full field" style="margin:0" id="ai-hint">${lists.aiEnabled ? 'Reading the bill with AI is optional; you can type the details yourself below.' : 'AI bill reading is off. To turn it on, add your Anthropic API key to the .env file and restart the app. You can type the details yourself below.'}</p>

      <div class="step"><span>2</span>Check the details</div>
      <div class="ai-done" id="ai-done" hidden></div>
      <div class="field"><label for="f-bus">Bus<span class="req">*</span></label>
        <select id="f-bus" ${correctsId ? 'disabled' : ''}><option value="">Choose a bus…</option>${lists.buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === e.bus_no ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select></div>
      <div class="field"><label for="f-workshop">Workshop</label><input id="f-workshop" list="workshops" value="${v('workshop')}"><datalist id="workshops">${lists.workshops.map((w) => `<option value="${esc(w)}"></option>`).join('')}</datalist></div>
      <fieldset class="field full"><legend>What kind of visit?<span class="req">*</span></legend>
        <div class="seg">${lists.entry_kinds.map((k, i) => `<label><input type="radio" name="kind" id="k${i}" value="${esc(k)}" ${k === kind ? 'checked' : ''}> ${esc(k)}</label>`).join('')}</div></fieldset>
      <div class="field"><label for="f-date-in">Date in<span class="req">*</span></label><input id="f-date-in" type="date" max="${lists.today}" value="${v('date_in') || lists.today}"></div>
      <div class="field"><label for="f-date-out">Date out</label><input id="f-date-out" type="date" value="${v('date_out')}"><span class="hint">Leave blank if the bus is still in the workshop.</span></div>
      <div class="field"><label for="f-odo">Odometer (km)</label><input id="f-odo" class="mono" inputmode="numeric" value="${v('odometer_km')}"></div>
      <fieldset class="field full" id="lines-box"><legend>What was the bill for?<span class="req" id="sys-req">*</span></legend>
        <div class="partrow linerow withrm head hint"><span>Category</span><span>Amount (₹)</span><span>What was done or bought</span><span></span></div>
        <div id="lines">${(e.lines && e.lines.length ? e.lines : [{ category: e.system || '' }]).map((l) => lineRow(lists.systems, l)).join('')}</div>
        <button type="button" class="btn ghost" id="add-line" style="margin-top:10px">+ Add another category</button>
        <span class="hint" id="lines-sum">One category: no amount needed, it takes the bill total. Mixed bill (say electrical and body work): add a line for each with its amount. Insurance, tax, F.C and broker expenses go in the Insurance / tax tab of the bus.</span>
      </fieldset>
      <div class="field full"><label for="f-why">Problem reported (why it came in)</label><textarea id="f-why">${v('problem_reported')}</textarea></div>
      <div class="inline-warn full field" id="repeat-warn" hidden></div>
      <fieldset class="field full"><legend>What was changed</legend>
        <div class="partrow withrm head hint"><span>Part</span><span>Position</span><span>Removed part no.</span><span>Fitted part no.</span><span>Cost (₹)</span><span>Warranty until</span><span></span></div>
        <div id="parts">${(e.parts && e.parts.length ? e.parts : [{}]).map(partRow).join('')}</div>
        <button type="button" class="btn ghost" id="add-part" style="margin-top:10px">+ Add part</button>
      </fieldset>
      <div class="field full"><label for="f-root">Root cause (mechanic's finding)<span class="req" id="root-req" hidden>*</span></label><textarea id="f-root">${v('root_cause')}</textarea></div>
      <div class="field"><label for="f-billno">Bill number</label><input id="f-billno" value="${v('bill_no')}"></div>
      <div class="field"><label for="f-labour">Labour cost (₹)</label><input id="f-labour" class="mono" inputmode="numeric" value="${v('labour_cost')}"></div>
      <div class="field"><label for="f-total">Bill total (₹)<span class="req">*</span></label><input id="f-total" class="mono" inputmode="numeric" value="${v('total_cost')}"></div>
      <div class="field"><label for="f-photos">Other photos, e.g. the damaged part</label><input id="f-photos" type="file" multiple accept="image/*,application/pdf"></div>
      <div class="step"><span>3</span>Save</div>
      <div class="btns"><button class="btn" type="submit" id="save">${correctsId ? 'Save correction' : 'Save to history'}</button><button class="btn ghost" type="button" data-go="${e.bus_no ? `#bus/${encodeURIComponent(e.bus_no)}` : '#fleet'}">Cancel</button></div>
    </form>`;

  const form = $('#entryform');
  let billFile = null;
  let billURL = null;
  let filledByAI = Boolean(e.filled_by_ai);

  // Bill upload
  const showBill = (file) => {
    if (billURL) URL.revokeObjectURL(billURL);
    billURL = null;
    const th = $('#bill-thumb');
    if (file.type.startsWith('image/')) { billURL = URL.createObjectURL(file); th.innerHTML = `<img src="${billURL}" alt="Bill preview">`; } else th.textContent = 'PDF';
    $('#bill-name').textContent = file.name;
    $('#bill-size').textContent = file.size > 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${Math.round(file.size / 1024)} KB`;
    $('#drop').hidden = true;
    $('#receipt').hidden = false;
  };
  const takeFile = (file) => {
    if (!file) return;
    if (!/^image\/|application\/pdf/.test(file.type)) { toast("That file type isn't supported. Upload a JPG, PNG or PDF."); return; }
    if (file.size > 10 * 1024 * 1024) { toast('That file is over 10 MB. Take a smaller photo or compress the PDF.'); return; }
    billFile = file;
    showBill(file);
  };
  ['#f-bill', '#f-bill-cam', '#f-bill-2'].forEach((q) => $(q).addEventListener('change', (ev) => { takeFile(ev.target.files[0]); ev.target.value = ''; }));
  $('#bill-remove').addEventListener('click', () => {
    billFile = null;
    if (billURL) URL.revokeObjectURL(billURL);
    $('#receipt').hidden = true;
    $('#drop').hidden = false;
  });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (ev) => { ev.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (ev) => takeFile(ev.dataTransfer.files[0]));

  // Parts rows
  // Category lines of the bill
  const lineRows = () => $$('#lines .linerow');
  const firstCat = () => (($$('#lines select')[0] || {}).value || '');
  const money = (x) => Number(String(x).replace(/[,₹\s]/g, ''));
  function showSum() {
    const rows = lineRows();
    const total = money($('#f-total').value);
    const filled = rows.map((r) => $('[data-l=amount]', r).value.trim()).filter(Boolean);
    const hint = $('#lines-sum');
    if (rows.length < 2 && !filled.length) { hint.textContent = 'One category: no amount needed, it takes the bill total. Mixed bill (say electrical and body work): add a line for each with its amount. Insurance, tax, F.C and broker expenses go in the Insurance / tax tab of the bus.'; return; }
    const sum = rows.reduce((a, r) => a + (money($('[data-l=amount]', r).value) || 0), 0);
    hint.textContent = Math.abs(sum - total) < 0.01 ? `Lines add up to ₹${sum} · matches the bill total.` : `Lines add up to ₹${sum} · bill total ₹${Number.isFinite(total) ? total : 0} · difference ₹${(Number.isFinite(total) ? total : 0) - sum}.`;
  }
  $('#add-line').addEventListener('click', () => { $('#lines').insertAdjacentHTML('beforeend', lineRow(lists.systems)); showSum(); });
  $('#lines').addEventListener('click', (ev) => { if (ev.target.classList.contains('rm') && lineRows().length > 1) { ev.target.closest('.linerow').remove(); showSum(); checkRepeat(); } });
  $('#lines').addEventListener('input', showSum);
  $('#f-total').addEventListener('input', showSum);
  $('#add-part').addEventListener('click', () => $('#parts').insertAdjacentHTML('beforeend', partRow()));
  $('#parts').addEventListener('click', (ev) => {
    if (!ev.target.classList.contains('rm')) return;
    const rows = $$('#parts .partrow');
    if (rows.length > 1) ev.target.closest('.partrow').remove();
    else $$('input', rows[0]).forEach((i) => { i.value = ''; });
  });

  // AI bill reading
  const setVal = (sel, val) => {
    if (val === null || val === undefined || val === '') return false;
    const el = $(sel);
    if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === String(val))) return false;
    el.value = val;
    el.classList.add('from-ai');
    return true;
  };
  $('#scan').addEventListener('click', async () => {
    if (!billFile) return;
    const btn = $('#scan');
    btn.disabled = true;
    btn.textContent = 'Reading bill…';
    try {
      const fd = new FormData();
      fd.append('bill', billFile);
      const r = await api('/api/bills/read', { method: 'POST', body: fd });
      $$('.from-ai', form).forEach((x) => x.classList.remove('from-ai'));
      let n = 0;
      n += setVal('#f-date-in', r.date_in);
      n += setVal('#f-date-out', r.date_out);
      n += setVal('#f-workshop', r.workshop);
      n += setVal('#f-billno', r.bill_no);
      n += setVal('#lines select', r.system);
      n += setVal('#f-odo', r.odometer_km);
      n += setVal('#f-why', r.problem_reported);
      n += setVal('#f-root', r.root_cause);
      n += setVal('#f-labour', r.labour_cost);
      n += setVal('#f-total', r.total_cost);
      if (r.kind) {
        const radio = $$('input[name=kind]').find((x) => x.value === r.kind);
        if (radio) { radio.checked = true; n++; }
      }
      if (r.parts && r.parts.length) {
        $('#parts').innerHTML = r.parts.map((p) => partRow({ ...p, part_cost: p.part_cost ?? '' })).join('');
        $$('#parts input').forEach((i) => { if (i.value) i.classList.add('from-ai'); });
        n += r.parts.length;
      }
      filledByAI = true;
      const unclear = (r.unclear || []).filter(Boolean);
      $('#ai-done').innerHTML = `Filled ${n} field${n === 1 ? '' : 's'} from the bill. Highlighted fields came from AI, so please check them before saving.${unclear.length ? ` <span class="ai-unclear">Could not read clearly: ${esc(unclear.join(', '))}.</span>` : ''}`;
      $('#ai-done').hidden = false;
      checkRepeat();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Read again';
    }
  });

  // Repeat warning, checked as the bus, kind, system or date change
  const kindNow = () => ($$('input[name=kind]').find((x) => x.checked) || {}).value;
  let repeatOn = false;
  async function checkRepeat() {
    const k = kindNow();
    $('#sys-req').hidden = !['Repair', 'Breakdown'].includes(k);
    const body = { bus_no: $('#f-bus').value, system: firstCat(), date_in: $('#f-date-in').value, kind: k, exclude_entry_id: correctsId };
    if (!body.bus_no || !body.system || !body.date_in) { setRepeat(null); return; }
    try { setRepeat(await postJSON('/api/check-repeat', body)); } catch { setRepeat(null); }
  }
  function setRepeat(r) {
    repeatOn = Boolean(r && r.isRepeat);
    $('#repeat-warn').hidden = !repeatOn;
    $('#repeat-warn').textContent = repeatOn ? `Heads up: ${r.message}` : '';
    $('#root-req').hidden = !repeatOn;
  }
  ['#f-bus', '#lines', '#f-date-in'].forEach((q) => $(q).addEventListener('change', checkRepeat));
  $$('input[name=kind]').forEach((r) => r.addEventListener('change', checkRepeat));
  checkRepeat();

  // Save
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#form-error');
    errBox.hidden = true;
    const entry = {
      bus_no: $('#f-bus').value,
      kind: kindNow(),
      date_in: $('#f-date-in').value,
      date_out: $('#f-date-out').value,
      odometer_km: $('#f-odo').value.trim(),
      lines: lineRows().map((r) => ({ category: $('[data-l=category]', r).value, amount: $('[data-l=amount]', r).value.trim(), description: $('[data-l=description]', r).value.trim() })).filter((l) => l.category || l.amount || l.description),
      problem_reported: $('#f-why').value,
      root_cause: $('#f-root').value,
      workshop: $('#f-workshop').value,
      bill_no: $('#f-billno').value,
      labour_cost: $('#f-labour').value.trim(),
      total_cost: $('#f-total').value.trim(),
      filled_by_ai: filledByAI,
      parts: $$('#parts .partrow').map((row) => Object.fromEntries($$('input', row).map((i) => [i.dataset.p, i.value.trim()]))),
    };
    if (repeatOn && entry.root_cause.trim().length < 12) {
      errBox.textContent = 'This is a repeat repair. Write at least a short sentence in "Root cause" before saving.';
      errBox.hidden = false;
      $('#f-root').focus();
      return;
    }
    const fd = new FormData();
    fd.append('entry', JSON.stringify(entry));
    if (billFile) fd.append('bill', billFile);
    for (const ph of $('#f-photos').files) fd.append('photos', ph);
    const btn = $('#save');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const url = correctsId ? `/api/entries/${encodeURIComponent(correctsId)}/correct` : '/api/entries';
      const r = await api(url, { method: 'POST', body: fd });
      toast(`Saved to ${busName(r.bus_no)} history as ${r.entry_id}.`);
      location.hash = `#bus/${encodeURIComponent(r.bus_no)}`;
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
      errBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
      btn.disabled = false;
      btn.textContent = correctsId ? 'Save correction' : 'Save to history';
    }
  });
}

// ---------- Settings (management): the late evening classes, the bus change reminder days and the repeat repair window
async function viewSettings() {
  const s = await api('/api/settings');
  main.innerHTML = `
    <div class="topbar"><div><h1>Settings</h1><p class="sub">The school's own choices · every change is recorded in the change log</p></div></div>
    <form class="panel set-form" id="settings-form" novalidate>
      <div class="error" id="set-error" hidden></div>
      <h2>Late evening trip</h2>
      <p class="hint">The classes that can have an evening bus of their own. The evening bus and stop show in a student's details only for these classes.</p>
      <div class="set-classes">${s.all_classes.map((c) => `<label class="set-class"><input type="checkbox" name="late" value="${c.class}" data-evening="${c.with_evening_bus}" ${s.late_evening_classes.includes(c.class) ? 'checked' : ''}><b>${c.class}</b><span class="hint">${c.students} student${c.students === 1 ? '' : 's'}${c.with_evening_bus ? ` · ${c.with_evening_bus} with an evening bus` : ''}</span></label>`).join('')}</div>
      <p class="hint set-warn" id="set-warn" hidden></p>
      <h2>Bus fee terms</h2>
      <div class="field"><label for="set-terms">Bus fee terms due now</label><select id="set-terms">${[1, 2, 3].map((n) => `<option value="${n}" ${s.fee_terms_due === n ? 'selected' : ''}>${n === 1 ? 'Term 1' : `Terms 1 to ${n}`}</option>`).join('')}</select><span class="hint">The Students report counts a student as paid when every term due so far is paid. Change it as each term falls due.</span></div>
      <h2>KG bus fee</h2>
      ${s.kg_fee_years.map((k) => `<div class="field"><label for="set-kg-${esc(k.year)}">KG share of the bus fee, ${esc(k.year)} (%)</label><input id="set-kg-${esc(k.year)}" class="set-kg" data-year="${esc(k.year)}" type="number" min="0" max="100" step="1" value="${esc(k.percent)}"><span class="hint">0 = KG students pay no bus fee · 50 = half the village fee · 100 = the full fee. It applies to the Pre-KG, LKG and UKG students of that academic year.</span></div>`).join('')}
      <h2>Bus changes</h2>
      <div class="field"><label for="set-days">Remind the office when a bus change lasts (days)</label><input id="set-days" type="number" min="1" max="365" step="1" value="${esc(s.bus_change_days)}"><span class="hint">A student who comes by another bus for this many days or more: the office is reminded to collect the extra bus fee. The fee goes under Fees collected.</span></div>
      <h2>Repair checks</h2>
      <div class="field"><label for="set-repeat">Repeat repair window (days)</label><input id="set-repeat" type="number" min="7" max="1000" step="1" value="${esc(s.repeat_window_days)}"><span class="hint">A repair is a repeat when the same system on the same bus was already repaired twice or more in this many days before it.</span></div>
      <h2>Renewal reminder emails</h2>
      <p class="hint">Fitness certificate (FC), pollution certificate (PUC), insurance, road tax and permit: management users with an email address are reminded as each document runs out. Each reminder is sent once. The same email also lists buses whose service is due soon (a month and 2 weeks before, then daily in the last week) or overdue (daily until the service is recorded); set the days below.</p>
      <div class="field fu-check"><label for="set-rm-on"><input id="set-rm-on" type="checkbox" ${s.reminders.on ? 'checked' : ''}><span>Send reminder emails</span></label></div>
      <div class="field"><label for="set-rm-first">First reminder (days before the valid-until date)</label><input id="set-rm-first" type="number" min="1" max="365" step="1" value="${esc(s.reminders.first_days)}"></div>
      <div class="field"><label for="set-rm-before">Then a reminder every day from (days before)</label><input id="set-rm-before" type="number" min="0" max="90" step="1" value="${esc(s.reminders.daily_before)}"></div>
      <div class="field"><label for="set-rm-after">... until (days after the valid-until date)</label><input id="set-rm-after" type="number" min="0" max="90" step="1" value="${esc(s.reminders.daily_after)}"></div>
      <div class="field fu-check"><label for="set-rm-weekly"><input id="set-rm-weekly" type="checkbox" ${s.reminders.weekly ? 'checked' : ''}><span>After that, one reminder a week until the new date is added</span></label></div>
      <p class="hint">The same email also lists buses whose service is due soon or overdue. An overdue service is reminded every day until it is recorded.</p>
      <div class="field"><label for="set-sv-first">First service reminder (days before it is due)</label><input id="set-sv-first" type="number" min="1" max="365" step="1" value="${esc(s.reminders.service_first_days)}"></div>
      <div class="field"><label for="set-sv-second">Second service reminder (days before)</label><input id="set-sv-second" type="number" min="0" max="365" step="1" value="${esc(s.reminders.service_second_days)}"></div>
      <div class="field"><label for="set-sv-daily">Then a service reminder every day from (days before)</label><input id="set-sv-daily" type="number" min="0" max="90" step="1" value="${esc(s.reminders.service_daily_before)}"></div>
      <h2>Bills</h2>
      <div class="field fu-check"><label for="set-ai"><input id="set-ai" type="checkbox" ${s.ai_enabled ? 'checked' : ''}><span>Read bills with AI when a photo is added</span></label></div>
      <div class="btns"><button class="btn" type="submit">Save settings</button></div>
    </form>
    <div class="panel set-form" id="year-panel">
      <h2>New academic year</h2>
      <p class="hint">Moves every student up one class: LKG to UKG, UKG to I, I to II … XI to XII, and class XII leaves the school (kept in the history, not deleted). Do it once an academic year, before school reopens, then add the new admissions with <a href="#import">Import → New students</a>. ${s.academic_year ? `The last academic year started was <b>${esc(s.academic_year)}</b>.` : 'No academic year has been started yet.'}</p>
      <div class="field" style="max-width:260px"><label for="yr-year">The new academic year</label><input id="yr-year" placeholder="${esc(s.current_academic_year)}" value="${s.current_academic_year !== s.academic_year ? esc(s.current_academic_year) : ''}" autocomplete="off"></div>
      <div class="btns"><button class="btn ghost" type="button" id="yr-preview">Show what will change</button> <button class="btn ghost" type="button" id="yr-backup">Download the student list first (CSV)</button></div>
      <div id="yr-result"></div>
    </div>`;
  const yrResult = $('#yr-result');
  const stepName = (x) => `${x.from} → ${x.to || 'leaves the school'}`;
  const nameList = (list) => list.map((x) => `${esc(x.name)} <span class="hint">${esc(x.admission_no)} · ${esc(x.class_sec)}${x.to ? ` → ${esc(x.to)}` : ''}</span>`).join('<br>');
  $('#yr-backup').addEventListener('click', async () => {
    const d = await api('/api/students');
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const text = ['Admission no,Student,Class,Village,Bus,Stop,Evening bus,Evening stop', ...d.students.map((x) => [x.admission_no, x.name, x.class_sec, x.village, x.bus_no, x.stop, x.evening_bus_no, x.evening_stop].map(q).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = `Students before the new academic year ${new Date().toLocaleDateString('en-CA')}.csv`;
    a.click();
  });
  $('#yr-preview').addEventListener('click', async () => {
    const year = $('#yr-year').value.trim();
    yrResult.innerHTML = '<p class="loading">Working it out…</p>';
    try {
      const p = await api(`/api/academic-year?year=${encodeURIComponent(year)}`);
      yrResult.innerHTML = `<div style="margin-top:14px"><b>${plural(p.students, 'student', 'students')} · ${plural(p.leaving, 'student leaves', 'students leave')} after class XII</b>
        <div class="tbl-wrap"><table><thead><tr><th>Move</th><th class="num">Students</th></tr></thead><tbody>${p.steps.map((x) => `<tr><td>${esc(stepName(x))}</td><td class="num mono">${x.count}</td></tr>`).join('')}</tbody></table></div>
        ${p.unreadable.length ? `<p class="hint" style="color:var(--warn)"><b>${plural(p.unreadable.length, 'student has', 'students have')} a class the app cannot move</b> (for example just "KG"). They stay as they are: change their class by hand.<br>${nameList(p.unreadable)}</p>` : ''}
        ${p.entering_late.length ? `<p class="hint"><b>${plural(p.entering_late.length, 'student', 'students')} move into a late evening class.</b> Set their late evening bus afterwards on the Attendance page.</p>` : ''}
        ${p.losing_late.length ? `<p class="hint"><b>${plural(p.losing_late.length, 'student', 'students')} leave a late evening class</b>, so their late evening bus is cleared.</p>` : ''}
        <div class="btns"><button class="btn" type="button" id="yr-go"${year ? '' : ' disabled'}>Start ${esc(year || 'the new academic year')}: move everyone up</button></div>
        ${year ? '' : '<p class="hint">Write the new academic year above (like 2027-28) to start it.</p>'}</div>`;
      $('#yr-go')?.addEventListener('click', async (ev) => {
        if (!confirm(`Move ${p.students - p.unreadable.length} students up a class and let ${p.leaving} leave, for ${year}? This is done once an academic year. Download the student list first if you have not.`)) return;
        ev.target.disabled = true;
        try {
          const r = await postJSON('/api/academic-year', { year });
          listsCache = null; listsAge = 0;
          toast(`${year} started: ${r.moved} students moved up, ${r.leaving} left.`);
          await viewSettings();
        } catch (err) { yrResult.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
      });
    } catch (err) { yrResult.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
  const warn = () => {
    const off = $$('input[name="late"]').filter((b) => !b.checked && Number(b.dataset.evening) > 0);
    const w = $('#set-warn');
    w.hidden = !off.length;
    w.textContent = off.length ? `${off.map((b) => `${b.value}: ${b.dataset.evening} student${b.dataset.evening === '1' ? '' : 's'}`).join(' · ')} have an evening bus. Their evening placement is kept but not used while the class is off; tick the class again to bring it back.` : '';
  };
  $$('input[name="late"]').forEach((b) => b.addEventListener('change', warn));
  $('#settings-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await putJSON('/api/settings', { late_evening_classes: $$('input[name="late"]').filter((b) => b.checked).map((b) => b.value), bus_change_days: $('#set-days').value, fee_terms_due: $('#set-terms').value, kg_fee_percent: Object.fromEntries($$('.set-kg').map((i) => [i.dataset.year, i.value])), repeat_window_days: $('#set-repeat').value, reminders: { on: $('#set-rm-on').checked, first_days: $('#set-rm-first').value, daily_before: $('#set-rm-before').value, daily_after: $('#set-rm-after').value, weekly: $('#set-rm-weekly').checked, service_first_days: $('#set-sv-first').value, service_second_days: $('#set-sv-second').value, service_daily_before: $('#set-sv-daily').value }, ai_enabled: $('#set-ai').checked });
      listsCache = null; listsAge = 0;
      toast('Settings saved.');
      await viewSettings();
    } catch (err) { $('#set-error').textContent = err.message; $('#set-error').hidden = false; }
  });
}

// ---------- Buses

// A document's valid-until date in the Buses table: red once it has run out, amber in the last 30 days.
function docCell(date) {
  if (!date) return '<span class="hint">—</span>';
  const days = Math.round((new Date(`${date}T00:00:00`) - new Date(`${new Date().toLocaleDateString('en-CA')}T00:00:00`)) / 86400000);
  const text = fullDate(date);
  if (days < 0) return `<span class="pill crit" title="Expired ${-days} day${days === -1 ? '' : 's'} ago"><i></i>${text}</span>`;
  if (days <= 30) return `<span class="pill warn" title="Runs out in ${days} day${days === 1 ? '' : 's'}"><i></i>${text}</span>`;
  return text;
}

async function viewBuses() {
  const buses = await api('/api/buses');
  if (userRole === 'driver' && !buses.length) { main.innerHTML = noBusHtml(); return; }
  main.innerHTML = `
    <div class="topbar"><div><h1>Buses</h1><p class="sub">The fleet the office tracks · service is due every 10,000 km or 90 days unless set per bus</p></div></div>
    ${buses.length ? `<div class="field" style="max-width:380px;margin-bottom:12px"><label for="bus-find">Find a bus</label><input id="bus-find" type="search" autocomplete="off" placeholder="Bus no, registration, chassis or engine number"></div>` : ''}
    ${buses.length ? `<div class="panel" style="margin-bottom:18px"><div class="tbl-wrap"><table>
      <thead><tr><th>Bus</th><th>Route</th><th>Driver</th><th>FC</th><th>Insurance</th><th>Tax</th><th>Permit</th><th>Last service</th><th>Status</th><th title="Kilometres per litre at the last full-tank fill">Mileage</th><th>Next service</th><th>Model</th><th>Seat capacity</th><th>Chassis no</th><th>Engine no</th><th>Year</th><th>In-charge</th><th>Registration</th></tr></thead>
      <tbody>${buses.map((b) => `<tr data-go="#bus/${encodeURIComponent(b.bus_no)}"><td><span class="busno">${esc(busShort(b.bus_no))}</span></td><td>${esc(b.route || '—')}<div class="route">${esc([b.make_model, b.year, b.seats ? `${b.seats} seater` : ''].filter(Boolean).join(' · '))}</div></td><td>${esc(b.driver_name || '—')}</td><td>${docCell(b.fc_until)}</td><td>${docCell(b.insurance_until)}</td><td>${docCell(b.tax_until)}</td><td>${docCell(b.permit_until)}</td><td>${b.active === false ? '—' : fullDate(b.last_service)}</td><td>${b.active === false ? '<span class="hint">Retired</span>' : pill(b.status || 'On route')}</td><td>${mileagePill(b)}</td><td>${b.active === false ? '<span class="hint">—</span>' : serviceCell(b.service, b.status)}</td><td>${esc(b.make_model || '—')}</td><td class="num">${esc(b.seats || '—')}</td><td class="mono">${esc(b.chassis_no || '—')}</td><td class="mono">${esc(b.engine_no || '—')}</td><td>${esc(b.year || '—')}</td><td>${esc(b.incharge_name || '—')}</td><td class="mono">${esc(b.reg_no || '—')}</td></tr>`).join('')}</tbody>
    </table></div></div>` : ''}
    <form class="panel" id="busform" novalidate>
      <div class="panel-h"><h2>Add a bus</h2></div>
      <div class="busform">
        <div class="error" id="bus-error" style="grid-column:1/-1" hidden></div>
        <div class="field"><label for="b-no">Bus number<span class="req">*</span></label><input id="b-no" placeholder="04"></div>
        <div class="field"><label for="b-route">Route</label><input id="b-route" placeholder="Hillside Colony"></div>
        <div class="field"><label for="b-model">Model</label><input id="b-model" placeholder="Tata Starbus 40"></div>
        <div class="field"><label for="b-reg">Registration</label><input id="b-reg" placeholder="TN 22 BX 1104"></div>
        <div class="field"><label for="b-chassis">Chassis number</label><input id="b-chassis" autocomplete="off" placeholder="MB1PBEHC69EYB2735"></div>
        <div class="field"><label for="b-engine">Engine number</label><input id="b-engine" autocomplete="off" placeholder="YXE112897Z"></div>
        <div class="field"><label for="b-year">Year</label><input id="b-year" inputmode="numeric" placeholder="2018"></div>
        <div class="field"><label for="b-seats">Seat capacity</label><input id="b-seats" inputmode="numeric" placeholder="40"></div>
        <div class="field"><label for="b-driver">Driver</label><input id="b-driver"></div>
        <div class="field"><label for="b-incharge">Bus in-charge</label><input id="b-incharge"></div>
        <div class="field"><label for="b-km">Service every (km)</label><input id="b-km" inputmode="numeric" placeholder="10000"></div>
        <div class="btns"><button class="btn" type="submit">Add bus</button></div>
      </div>
    </form>
    <p class="ann">To change a bus (driver, cleaner, in-charge, registration, route, or retiring it), open the bus and choose <b>Edit bus</b>. Every change is recorded in the change log.</p>`;
  // Find a bus by any of its numbers: capitals, spaces and dashes do not matter
  $('#bus-find')?.addEventListener('input', (e) => {
    const key = (v) => String(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const q = key(e.target.value);
    main.querySelectorAll('tbody tr[data-go]').forEach((tr) => { tr.hidden = q !== '' && !key(tr.textContent).includes(q); });
  });
  $('#busform').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = { bus_no: $('#b-no').value.trim(), route_name: $('#b-route').value, make_model: $('#b-model').value, reg_no: $('#b-reg').value, chassis_no: $('#b-chassis').value, engine_no: $('#b-engine').value, year: $('#b-year').value, seats: $('#b-seats').value, driver_name: $('#b-driver').value, incharge_name: $('#b-incharge').value, service_every_km: $('#b-km').value };
    try {
      const r = await postJSON('/api/buses', body);
      toast(`Added ${busName(r.bus_no)}.`);
      listsCache = null; listsAge = 0;
      router();
    } catch (err) {
      $('#bus-error').textContent = err.message;
      $('#bus-error').hidden = false;
    }
  });
}


// ---------- Attendance: the students on each bus, by stop. The office puts the students who are not on a bus yet onto one (a village at a time, or one by one).

// What the Attendance page was last showing: the date and the trip, kept while you move between buses.
const attState = { date: '', session: '' };

async function viewAttendance(busArg = '') {
  const data = await api('/api/students');
  const canEdit = userRole === 'management' || userRole === 'staff' || userRole === 'staff_in_charge'; // adds and edits students
  const canMark = canEdit || userRole === 'staff_in_charge'; // ticks who was present
  const buses = data.buses;
  if (!buses.length) { main.innerHTML = `<div class="topbar"><h1>Attendance</h1></div><div class="panel empty"><b>No bus to show</b><span>${userRole === 'driver' ? 'Ask management to link your account to your bus on the Users page.' : 'Add a bus and its timetable first.'}</span></div>`; return; }
  const isOut = (busArg === 'Outbus' || busArg === 'Hostel' || busArg === 'KG') && userRole !== 'driver'; // students who come by other transport or stay in the hostel: a list only, nobody rides a school bus to be ticked
  const bus = isOut ? busArg : buses.some((b) => b.bus_no === busArg) ? busArg : buses[0].bus_no;
  const cur = isOut ? { bus_no: busArg, stops: [] } : buses.find((b) => b.bus_no === bus);
  const label = isOut ? busArg : busName(bus);
  const todayStr = new Date().toLocaleDateString('en-CA');
  if (!attState.date) attState.date = todayStr;
  if (!attState.session) attState.session = new Date().getHours() < 12 ? 'Morning' : 'Evening'; // the trip that is likely running now
  if (attState.session === 'Late evening' && !cur.has_late_trip) attState.session = 'Evening'; // this bus has no late evening trip
  // the students expected on this trip: a bus change or the late evening trip puts a student on another bus, so the server works the list out
  const att = canMark && !isOut ? await api(`/api/attendance?bus_no=${encodeURIComponent(bus)}&date=${attState.date}&session=${encodeURIComponent(attState.session)}`) : null;
  const marked = new Set(att ? att.present : []);
  const byId = new Map(data.students.map((s) => [s.student_id, s]));
  const rosterAll = att ? att.roster.map((r) => ({ ...byId.get(r.student_id), stop: r.stop, tag: r.tag, to_bus_no: r.to_bus_no })).filter((s) => s.student_id) : [];
  const away = rosterAll.filter((s) => s.tag === 'away'); // moved to another bus for some days: shown greyed out
  const mine = att ? rosterAll.filter((s) => s.tag !== 'away') : (isOut && bus === 'KG' ? data.students.filter((s) => isKgClass(s.class_sec)) : data.students.filter((s) => s.bus_no === bus));
  const lateAway = data.students.filter((s) => s.bus_no === bus && s.evening_bus_no && (data.late_classes || []).includes(classOfText(s.class_sec))).length;
  const tagPill = (s) => (s.tag === 'change' ? '<span class="pill warn" title="Comes by this bus for some days (a bus change)"><i></i>Temporary</span>' : s.tag === 'late' ? '<span class="pill ok" title="On the late evening trip"><i></i>Late trip</span>' : s.tag === 'away' ? `<span class="pill" title="Comes by another bus for some days (a bus change)"><i></i>On bus ${esc(s.to_bus_no)}</span>` : '');
  const waiting = data.students.filter((s) => !s.bus_no).sort((a, b) => (a.village || '~').toLowerCase().localeCompare((b.village || '~').toLowerCase()) || a.name.localeCompare(b.name));
  const searchText = (s) => esc(`${s.name} ${s.admission_no} ${s.class_sec} ${s.village}`.toLowerCase());
  const editCell = (s) => (canEdit ? `<td class="tt-acts"><button type="button" class="icon-btn" data-sedit="${esc(s.student_id)}" aria-label="Edit ${esc(s.name)}" title="Edit">${ICON_EDIT}</button></td>` : '');
  const tick = (s) => (canMark ? (s.tag === 'away' ? `<td class="att-tick"><input type="checkbox" disabled aria-label="${esc(s.name)} is on bus ${esc(s.to_bus_no)}"></td>` : `<td class="att-tick"><input type="checkbox" class="att-present" data-sid="${esc(s.student_id)}" aria-label="${esc(s.name)} present" ${marked.has(s.student_id) ? 'checked' : ''}></td>`) : '');
  const row = (s, onBus) => `<tr data-text="${searchText(s)}"${s.tag === 'away' ? ' class="att-away"' : ''}>${onBus ? tick(s) : ''}<td>${esc(s.name)} ${tagPill(s)}${isKgClass(s.class_sec) ? ' <span class="pill" title="KG: comes by bus, no fee"><i></i>KG</span>' : ''}</td><td class="mono">${esc(s.admission_no)}</td><td>${esc(s.class_sec || '—')}</td><td>${esc(s.village || '—')}</td>${bus === 'KG' && isOut ? `<td>${s.bus_no ? esc(busName(s.bus_no)) : '—'}</td>` : ''}${editCell(s)}</tr>`;
  const head = (onBus) => `<thead><tr>${onBus && canMark ? '<th class="att-tick">Present</th>' : ''}<th>Student</th><th>Admission no</th><th>Class</th><th>Village</th>${bus === 'KG' && isOut ? '<th>Bus</th>' : ''}${canEdit ? '<th></th>' : ''}</tr></thead>`;
  const byStop = new Map((attState.session === 'Late evening' ? cur.late_stops || [] : cur.stops).map((s) => [s, []]));
  const noStop = [];
  for (const s of [...mine, ...away]) (byStop.get(s.stop) || noStop).push(s);
  const cols = (canMark ? 1 : 0) + 4 + (canEdit ? 1 : 0);
  // extra: a class for the students who have no stop yet, shown in orange
  const stopRows = (title, list, extra = '') => `<tr class="att-village att-stop ${extra}" data-stop-head><th colspan="${cols}">${esc(title)} · <span class="att-count">${list.filter((s) => s.tag !== 'away').length} student${list.filter((s) => s.tag !== 'away').length === 1 ? '' : 's'}</span></th></tr>`
    + (list.length ? list.map((s) => (extra ? row(s, true).replace('<tr ', `<tr class="${extra}-row" `) : row(s, true))).join('') : `<tr data-stop-empty><td colspan="${cols}" class="hint">No students at this stop yet.</td></tr>`);
  const villageRows = [];
  let lastVillage = null;
  const outRows = [];
  if (isOut) {
    const sorted = [...mine].sort((a, z) => (a.village || '~').toLowerCase().localeCompare((z.village || '~').toLowerCase()) || a.name.localeCompare(z.name));
    let last = null;
    for (const s of sorted) {
      const v = s.village || '';
      if (v !== last) { const n = sorted.filter((x) => (x.village || '') === v).length; outRows.push(`<tr class="att-village" data-village-head="${esc(v)}"><th colspan="${4 + (bus === 'KG' ? 1 : 0) + (canEdit ? 1 : 0)}">${esc(v || 'No village')} · ${n} student${n === 1 ? '' : 's'}</th></tr>`); last = v; }
      outRows.push(row(s, false));
    }
  }
  for (const s of waiting) {
    const v = s.village || '';
    if (v !== lastVillage) {
      const n = waiting.filter((x) => (x.village || '') === v).length;
      villageRows.push(`<tr class="att-village" data-village-head="${esc(v)}"><th colspan="5">${esc(v || 'No village')} · ${n} student${n === 1 ? '' : 's'}${canEdit && v ? ` <button type="button" class="btn ghost" data-vassign="${esc(v)}" data-count="${n}">Put them on a bus…</button>` : ''}</th></tr>`);
      lastVillage = v;
    }
    villageRows.push(row(s, false));
  }
  const tripName = { Morning: 'Morning trip (to school)', Evening: 'Evening trip (home)', 'Late evening': `Late evening trip${cur.late_time ? ` (${clock12(cur.late_time)})` : ''}` };

  main.innerHTML = `
    <div class="topbar"><div><h1>Attendance</h1><p class="sub">${userRole === 'driver' ? 'The students on your bus, by stop' : isOut ? (busArg === 'KG' ? 'KG students: they come by their usual bus but pay no bus fee, by village' : busArg === 'Hostel' ? 'Students who stay in the school hostel and ride no bus, by village' : 'Students who come by other public or private transport instead of a school bus, by village') : canMark ? 'Tick the students who were on the bus for a trip, then save · the students not on a bus yet are at the bottom' : 'The students on each bus, by stop'}</p></div>
      ${canEdit ? '<button class="btn" type="button" id="st-add">+ Add a student</button>' : ''}</div>
    <div class="panel tt-head"><div class="fgroup"><label for="att-bus">Bus</label>${userRole === 'driver' ? `<b>${esc(busName(bus))}</b>` : `<select id="att-bus">${buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === bus ? 'selected' : ''}>${esc(busName(b.bus_no))} · ${b.count} student${b.count === 1 ? '' : 's'}</option>`).join('')}<option value="Outbus" ${isOut && busArg === 'Outbus' ? 'selected' : ''}>Outbus · ${data.outbus} student${data.outbus === 1 ? '' : 's'}</option><option value="Hostel" ${isOut && busArg === 'Hostel' ? 'selected' : ''}>Hostel · ${data.hostel || 0} student${data.hostel === 1 ? '' : 's'}</option><option value="KG" ${isOut && busArg === 'KG' ? 'selected' : ''}>KG (no fee) · ${data.kg || 0} student${data.kg === 1 ? '' : 's'}</option></select>`}</div>
      ${canMark && !isOut ? `<div class="fgroup"><label for="att-date">Date</label><input type="date" id="att-date" max="${todayStr}" value="${esc(attState.date)}"></div>
      <div class="fgroup"><label for="att-session">Trip</label><select id="att-session">${['Morning', 'Evening', ...(cur.has_late_trip ? ['Late evening'] : [])].map((t) => `<option value="${t}" ${t === attState.session ? 'selected' : ''}>${tripName[t]}</option>`).join('')}</select></div>` : ''}
      <input type="search" id="att-search" placeholder="Search students…" aria-label="Search students"></div>
    <div class="strip">
      <div><div class="n" id="att-total">${mine.length}</div><div class="d">Students on ${esc(label)}</div></div>
      ${canMark && !isOut ? `<div><div class="n" id="att-present">${mine.filter((s) => marked.has(s.student_id)).length}</div><div class="d">Present · ${esc(tripName[attState.session])}</div></div>` : ''}
      ${canEdit ? `<div><div class="n">${data.students.length - waiting.length}</div><div class="d">Students on a bus</div></div><div><div class="n">${waiting.length}</div><div class="d">Not on a bus yet</div></div>` : ''}
    </div>
    ${canMark && !isOut && attState.session === 'Evening' && lateAway ? `<p class="hint">${lateAway} student${lateAway === 1 ? '' : 's'} of ${esc(label)} go${lateAway === 1 ? 'es' : ''} on the late evening trip instead, so they are not in this list.</p>` : ''}
    <div id="bus-changes-slot"></div>
    ${canMark && !isOut && mine.length ? `<div class="att-bar"><button type="button" class="btn ghost" id="att-all">Mark all present</button> <button type="button" class="btn ghost" id="att-none">Clear</button> <button type="button" class="btn" id="att-save">Save attendance</button> <span class="hint" id="att-dirty"></span></div>` : ''}
    ${isOut ? (outRows.length ? `<div class="panel report-panel"><div class="tbl-wrap"><table>${head(false)}<tbody>${outRows.join('')}</tbody></table></div></div>` : `<div class="panel report-panel"><p class="hint" style="padding:14px">${busArg === 'KG' ? 'No KG student yet. Add a student whose class is LKG, UKG or KG, or change a student\'s class.' : `No student is on ${busArg} yet. Choose ${busArg} when you edit a student, or for a whole village under Not on a bus yet.`}</p></div>`) : cur.stops.length || noStop.length ? `<div class="panel report-panel att-group"><div class="tbl-wrap"><table>${head(true)}<tbody>${cur.stops.map((s) => stopRows(s, byStop.get(s))).join('')}${noStop.length ? stopRows('No stop chosen yet', noStop, 'att-nostop') : ''}</tbody></table></div></div>` : '<div class="panel report-panel"><p class="hint" style="padding:14px">This bus has no stops yet. Add its stops on the Timetable page.</p></div>'}
    ${canEdit && waiting.length ? `<div class="panel report-panel" id="att-waiting"><div class="panel-h"><h2>Not on a bus yet · ${waiting.length}</h2><span class="hint">Put a whole village on a bus at once, or open a student to choose the bus and stop</span></div>
      <div class="tbl-wrap"><table>${head(false)}<tbody>${villageRows.join('')}</tbody></table></div></div>` : ''}`;

  const again = async () => { const y = window.scrollY; await viewAttendance(bus); window.scrollTo(0, y); };
  if ((userRole === 'management' || userRole === 'staff') && !isOut) wireBusChanges($('#bus-changes-slot'), data, again);
  // ticks not saved yet: a change of bus, date or trip would lose them, so ask first
  let dirty = false;
  const boxes = () => $$('.att-present');
  const refresh = () => {
    const n = boxes().filter((b) => b.checked).length;
    if ($('#att-present')) $('#att-present').textContent = n;
    $$('tr[data-stop-head]').forEach((h) => {
      const all = [];
      for (let r = h.nextElementSibling; r && !r.matches('[data-stop-head]'); r = r.nextElementSibling) { const x = r.querySelector('.att-present'); if (x) all.push(x); }
      if (all.length) h.querySelector('.att-count').textContent = `${all.filter((x) => x.checked).length} of ${all.length} present`;
    });
    if ($('#att-dirty')) $('#att-dirty').textContent = dirty ? 'Not saved yet' : '';
  };
  const leave = () => !dirty || confirm('You have ticks that are not saved. Leave without saving?');
  refresh();
  boxes().forEach((b) => b.addEventListener('change', () => { dirty = true; refresh(); }));
  $('#att-all')?.addEventListener('click', () => { boxes().forEach((b) => { if (!b.closest('tr').hidden) b.checked = true; }); dirty = true; refresh(); });
  $('#att-none')?.addEventListener('click', () => { boxes().forEach((b) => { b.checked = false; }); dirty = true; refresh(); });
  $('#att-save')?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      const r = await putJSON('/api/attendance', { bus_no: bus, date: attState.date, session: attState.session, present: boxes().filter((b) => b.checked).map((b) => b.dataset.sid) });
      toast(`Saved: ${r.present} of ${r.students} present on ${busName(bus)}, ${tripName[attState.session].toLowerCase()}, ${fullDate(attState.date)}.`);
      dirty = false;
      await again();
    } catch (err) { toast(err.message); ev.target.disabled = false; }
  });
  $('#att-bus')?.addEventListener('change', (e) => { if (!leave()) { e.target.value = bus; return; } location.hash = `#attendance/${encodeURIComponent(e.target.value)}`; });
  $('#att-date')?.addEventListener('change', async (e) => { if (!e.target.value || !leave()) { e.target.value = attState.date; return; } attState.date = e.target.value; await again(); });
  $('#att-session')?.addEventListener('change', async (e) => { if (!leave()) { e.target.value = attState.session; return; } attState.session = e.target.value; await again(); });
  $('#att-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$('tr[data-text]').forEach((tr) => { tr.hidden = Boolean(q) && !tr.dataset.text.includes(q); });
    $$('tr[data-village-head], tr[data-stop-head], tr[data-stop-empty]').forEach((tr) => { tr.hidden = Boolean(q); }); // the village headings step aside while searching
  });
  $('#st-add')?.addEventListener('click', () => studentDialog(null, data, bus, again));
  $$('[data-sedit]').forEach((b) => b.addEventListener('click', () => studentDialog(data.students.find((s) => s.student_id === b.dataset.sedit), data, bus, again)));
  $$('[data-vassign]').forEach((b) => b.addEventListener('click', () => villageDialog(b.dataset.vassign, Number(b.dataset.count), data, bus, again)));
}

// The bus and stop choice used by both dialogs: choosing a bus fills the stop list with that bus's stops.
function busStopFields(data, busNo, stop, prefix) {
  return `<div class="field"><label for="${prefix}-bus">Bus</label><select id="${prefix}-bus"><option value="">Not on a bus yet</option>${data.buses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === busNo ? 'selected' : ''}>${esc(busName(b.bus_no))}</option>`).join('')}<option value="Outbus" ${busNo === 'Outbus' ? 'selected' : ''}>Outbus (other transport)</option><option value="Hostel" ${busNo === 'Hostel' ? 'selected' : ''}>Hostel (stays in the hostel)</option></select></div>
    <div class="field"><label for="${prefix}-stop">Stop</label><select id="${prefix}-stop"></select></div>`;
}
function wireBusStop(dlg, data, prefix, stop) {
  const fill = (keep) => {
    const stops = (data.buses.find((b) => b.bus_no === dlg.querySelector(`#${prefix}-bus`).value) || { stops: [] }).stops;
    dlg.querySelector(`#${prefix}-stop`).innerHTML = `<option value="">No stop yet</option>${stops.map((s) => `<option value="${esc(s)}" ${s === keep ? 'selected' : ''}>${esc(s)}</option>`).join('')}`;
  };
  dlg.querySelector(`#${prefix}-bus`).addEventListener('change', () => fill(''));
  fill(stop);
}

// "X - A", "XII - B", "10th" -> "X", "XII", "X" (the same reading as the server's, for the late evening classes)
const ROMAN_CLASSES = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
const isKgClass = (c) => /^\s*(l\.?\s*kg|u\.?\s*kg|pre[\s-]*kg|kg|nursery)\b/i.test(String(c || '')); // KG students ride the bus and pay no fee
function classOfText(text) {
  const first = String(text || '').trim().toUpperCase().replace(/^(CLASS|STD|STANDARD)\.?\s*/, '').split(/[\s\-–./,]+/)[0] || '';
  const digits = first.match(/^(\d{1,2})(ST|ND|RD|TH)?$/);
  if (digits) return ROMAN_CLASSES[Number(digits[1])] || '';
  return ROMAN_CLASSES.includes(first) ? first : '';
}
// 18:30 -> 6:30 pm
const clock12 = (hhmm) => { const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/); if (!m) return ''; const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`; };

// Bus changes (management and admin staff): a student rides another bus for some days, both morning and evening. A change that lasts the
// number of days in Settings (15) or more reminds the office to collect the extra bus fee (it goes under Fees collected); "Fee noted" clears the reminder.
async function wireBusChanges(slot, data, again) {
  if (!slot) return;
  let bc;
  try { bc = await api('/api/bus-changes'); } catch { return; }
  const rows = bc.changes;
  const moves = bc.moves || [];
  const dlgData = { ...data, fee_terms_due: bc.fee_terms_due };
  const state = rows.some((c) => c.state === 'Ended') ? 'ended' : '';
  const stateName = { Now: 'Now', Coming: 'Coming', Ended: 'Ended' };
  const line = (c) => `<tr data-bc="${esc(c.change_id)}" class="${c.state === 'Ended' ? 'bc-ended' : ''}" ${c.state === 'Ended' && !c.fee_due ? 'hidden' : ''}>
      <td>${esc(c.name)}<div class="hint">${esc(c.admission_no)} · ${esc(c.class_sec || '—')}</div>${c.history ? `<div class="hint">${esc(c.history)}</div>` : ''}</td>
      <td>Bus ${esc(c.usual_bus_no)} → <b>Bus ${esc(c.to_bus_no)}</b>${c.to_stop ? `<div class="hint">${esc(c.to_stop)}</div>` : ''}</td>
      <td>${fullDate(c.from_date)} – ${c.to_date ? fullDate(c.to_date) : '<span class="hint">no last day yet</span>'}</td>
      <td class="mono">${c.days}</td>
      <td><span class="pill ${c.state === 'Now' ? 'ok' : c.state === 'Coming' ? 'warn' : ''}"><i></i>${stateName[c.state]}</span>${c.fee_due ? '<div><span class="pill crit"><i></i>Extra bus fee due</span></div>' : c.fee_noted_at ? `<div class="hint">Fee noted by ${esc(c.fee_noted_by)}</div>` : ''}</td>
      <td class="tt-acts">${c.fee_due ? `<button type="button" class="btn ghost" data-feenoted="${esc(c.change_id)}">Fee noted</button> ` : ''}<button type="button" class="icon-btn" data-bcedit="${esc(c.change_id)}" aria-label="Edit ${esc(c.name)}'s bus change" title="Edit or extend">${ICON_EDIT}</button>${isManager ? `<button type="button" class="icon-btn danger" data-bcdel="${esc(c.change_id)}" aria-label="Remove ${esc(c.name)}'s bus change" title="Remove">${ICON_TRASH}</button>` : ''}</td>
    </tr>`;
  const moveLine = (m) => `<tr data-bm="${esc(m.move_id)}">
      <td>${esc(m.name)}<div class="hint">${esc(m.admission_no)} · ${esc(m.class_sec || '—')}</div></td>
      <td>Bus ${esc(m.from_bus_no)}${m.from_village ? ` (${esc(m.from_village)})` : ''} → <b>Bus ${esc(m.to_bus_no)}${m.to_village ? ` (${esc(m.to_village)})` : ''}</b>${m.to_stop ? `<div class="hint">${esc(m.to_stop)}</div>` : ''}</td>
      <td>${fullDate(m.move_date)}${m.state === 'Scheduled' ? '<div><span class="pill warn" title="The move takes effect by itself on this day"><i></i>Scheduled</span></div>' : ''}</td>
      <td>Term ${m.fee_term}: ${m.term_fee_amount === '' ? '<span class="hint">for management to decide (old village fee until then)</span>' : `<b>${inr(m.term_fee_amount)}</b> set by management`}<div class="hint">Term ${m.fee_term < 3 ? `${m.fee_term + 1} onwards` : 'of the next academic year'}: the fee of ${esc(m.to_village || 'the new village')}</div></td>
      <td class="hint">${esc(m.history || '')}</td>
      <td class="tt-acts"><button type="button" class="icon-btn" data-bmedit="${esc(m.move_id)}" aria-label="Edit ${esc(m.name)}'s move" title="Set the fee of that term, or change the notes">${ICON_EDIT}</button>${isManager && m.state === 'Scheduled' ? `<button type="button" class="icon-btn danger" data-bmcancel="${esc(m.move_id)}" aria-label="Cancel ${esc(m.name)}'s scheduled move" title="Cancel the scheduled move">${ICON_TRASH}</button>` : ''}</td>
    </tr>`;
  slot.innerHTML = `${bc.due ? `<div class="notice-warn bc-due" role="status"><b>${bc.due} bus change${bc.due === 1 ? ' has' : 's have'} lasted ${bc.limit} days or more.</b> Collect the extra bus fee (under Fees collected on the bus page), then press “Fee noted”.</div>` : ''}
    <details class="panel report-panel bus-changes" ${bc.due ? 'open' : ''}><summary><b>Bus changes</b> <span class="hint">· a student on another bus for some days, or moved for good · ${rows.filter((c) => c.state !== 'Ended').length} now or coming${moves.length ? ` · ${moves.length} permanent move${moves.length === 1 ? '' : 's'}` : ''}</span></summary>
      <div class="bc-bar"><button class="btn" type="button" id="bc-add">+ Add a bus change</button> ${state ? '<label class="chip"><input type="checkbox" id="bc-ended"> Show ended</label>' : ''}</div>
      ${rows.length ? `<div class="tbl-wrap"><table><thead><tr><th>Student</th><th>Bus</th><th>Dates</th><th>Days</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(line).join('')}</tbody></table></div>` : '<p class="hint" style="padding:0 14px 14px">No bus changes yet.</p>'}
      ${moves.length ? `<h3 style="padding:6px 14px 0">Permanent moves</h3><div class="tbl-wrap"><table><thead><tr><th>Student</th><th>Moved</th><th>On</th><th>Fee</th><th>Bus history this academic year</th><th></th></tr></thead><tbody>${moves.map(moveLine).join('')}</tbody></table></div>` : ''}
    </details>`;
  $('#bc-ended')?.addEventListener('change', (e) => { $$('tr.bc-ended', slot).forEach((tr) => { tr.hidden = !e.target.checked && !rows.find((c) => c.change_id === tr.dataset.bc)?.fee_due; }); });
  $('#bc-add', slot).addEventListener('click', () => busChangeDialog(null, dlgData, again));
  $$('[data-bcedit]', slot).forEach((b) => b.addEventListener('click', () => busChangeDialog(rows.find((c) => c.change_id === b.dataset.bcedit), dlgData, again)));
  $$('[data-bmedit]', slot).forEach((b) => b.addEventListener('click', () => busChangeDialog(moves.find((m) => m.move_id === b.dataset.bmedit), dlgData, again)));
  $$('[data-bmcancel]', slot).forEach((b) => b.addEventListener('click', async () => {
    const m = moves.find((x) => x.move_id === b.dataset.bmcancel);
    if (!confirm(`Cancel ${m.name}'s move to Bus ${m.to_bus_no} on ${fullDate(m.move_date)}?`)) return;
    try { await api(`/api/bus-changes/${encodeURIComponent(m.move_id)}`, { method: 'DELETE' }); toast('Cancelled.'); await again(); } catch (err) { toast(err.message); }
  }));
  $$('[data-feenoted]', slot).forEach((b) => b.addEventListener('click', async () => { try { await postJSON(`/api/bus-changes/${encodeURIComponent(b.dataset.feenoted)}/fee-noted`, {}); toast('Noted.'); await again(); } catch (err) { toast(err.message); } }));
  $$('[data-bcdel]', slot).forEach((b) => b.addEventListener('click', async () => {
    const c = rows.find((x) => x.change_id === b.dataset.bcdel);
    if (!confirm(`Remove ${c.name}'s bus change?`)) return;
    try { await api(`/api/bus-changes/${encodeURIComponent(c.change_id)}`, { method: 'DELETE' }); toast('Removed.'); await again(); } catch (err) { toast(err.message); }
  }));
}
function busChangeDialog(c, data, again) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  const onBus = data.students.filter((s) => s.bus_no && s.bus_no !== 'Outbus' && s.bus_no !== 'Hostel');
  const today = new Date().toLocaleDateString('en-CA');
  const move = Boolean(c && c.permanent); // editing a permanent move: only the fee of its term and the notes can change
  const term = data.fee_terms_due || 1;
  const villages = [...new Set(data.students.map((s) => s.village).filter(Boolean))].sort();
  dlg.innerHTML = `<form id="bc-form" novalidate><h2>${move ? 'Edit the permanent move' : c ? 'Edit the bus change' : 'Add a bus change'}</h2>
    <div class="error" id="bc-error" hidden></div>
    <div class="dlg-grid">
      <div class="field full"><label for="bc-student">Student</label>${c ? `<b>${esc(c.name)}</b> <span class="hint">${esc(c.admission_no)} · ${esc(c.class_sec || '')} · ${move ? `moved from Bus ${esc(c.from_bus_no)} to Bus ${esc(c.to_bus_no)} on ${esc(fullDate(c.move_date))}` : `usual bus ${esc(c.usual_bus_no)}`}</span>` : `<input id="bc-student" list="bc-students" autocomplete="off" placeholder="Type a name or admission number"><datalist id="bc-students">${onBus.map((s) => `<option value="${esc(`${s.name} · ${s.admission_no} · ${s.class_sec || ''} · Bus ${s.bus_no}`)}"></option>`).join('')}</datalist>`}</div>
      ${move ? '' : '<div class="field full fu-check"><label for="bc-perm"><input id="bc-perm" type="checkbox"><span>Is it a permanent move? <span class="hint">(the student\'s usual bus, stop and village change for good)</span></span></label></div>'}
      ${move ? '' : `<div class="field"><label for="bc-bus">Bus to be changed to</label><select id="bc-bus"><option value="">Choose a bus</option>${data.buses.map((b) => `<option value="${esc(b.bus_no)}" ${c && b.bus_no === c.to_bus_no ? 'selected' : ''}>${esc(busName(b.bus_no))}</option>`).join('')}</select></div>
      <div class="field"><label for="bc-stop">Stop on that bus</label><select id="bc-stop"></select></div>
      <div class="field"><label for="bc-from" id="bc-from-label">First day</label><input id="bc-from" type="date" value="${esc(c ? c.from_date : today)}"></div>
      <div class="field bc-temp"><label for="bc-to">Last day <span class="hint">(blank if not known yet)</span></label><input id="bc-to" type="date" value="${esc(c ? c.to_date : '')}"></div>`}
      ${move ? '' : `<div class="field bc-perm" hidden><label for="bc-village">Village the student moves to</label><input id="bc-village" list="bc-villages" autocomplete="off" placeholder="The bus fee follows the village"><datalist id="bc-villages">${villages.map((v) => `<option value="${esc(v)}"></option>`).join('')}</datalist></div>`}
      <div class="field bc-perm" ${move ? '' : 'hidden'}><label for="bc-term">Term the move is made in</label><select id="bc-term">${[1, 2, 3].map((t) => `<option value="${t}" ${(move ? c.fee_term : term) === t ? 'selected' : ''}>Term ${t}</option>`).join('')}</select></div>
      <div class="field bc-perm" ${move ? '' : 'hidden'}><label for="bc-termfee">Fee for that term (₹) <span class="hint">(blank = the old village's fee)</span></label><input id="bc-termfee" type="number" min="0" step="1" inputmode="numeric" value="${esc(move ? c.term_fee_amount : '')}"></div>
      <p class="hint full bc-perm" ${move ? '' : 'hidden'}>${move ? '' : 'A later day is fine: the move is recorded now and takes effect by itself on that day. '}The terms before and including that term are for management to decide: leave the fee blank to use the old village's fee, or enter what the student should pay for that term. The terms after it use the new village's fee.</p>
      <div class="field full"><label for="bc-reason">Reason</label><input id="bc-reason" maxlength="200" value="${esc(c ? c.reason : '')}"></div>
      <div class="field full"><label for="bc-by">Who told the office</label><input id="bc-by" maxlength="80" placeholder="Parent's name" value="${esc(c ? c.informed_by : '')}"></div>
      <p class="hint full bc-temp" id="bc-days"></p>
    </div>
    <div class="btns"><button class="btn ghost" type="button" id="bc-close">Close</button><button class="btn" type="submit" id="bc-submit">${c ? 'Save changes' : 'Add bus change'}</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const q = (id) => dlg.querySelector(`#${id}`);
  q('bc-close').addEventListener('click', () => dlg.close());
  if (!move) {
    const fillStops = (keep) => { const stops = (data.buses.find((b) => b.bus_no === q('bc-bus').value) || { stops: [] }).stops; q('bc-stop').innerHTML = `<option value="">No stop yet</option>${stops.map((x) => `<option value="${esc(x)}" ${x === keep ? 'selected' : ''}>${esc(x)}</option>`).join('')}`; };
    q('bc-bus').addEventListener('change', () => fillStops(''));
    fillStops(c ? c.to_stop : '');
    // the days so far, worked out as the dates are typed
    const days = () => {
      const f = q('bc-from').value, t = q('bc-to').value;
      if (!f) { q('bc-days').textContent = ''; return; }
      const n = Math.floor((Date.parse(`${t || new Date().toLocaleDateString('en-CA')}T00:00:00Z`) - Date.parse(`${f}T00:00:00Z`)) / 86400000) + 1;
      q('bc-days').textContent = n > 0 ? `${n} day${n === 1 ? '' : 's'}${t ? '' : ' so far (no last day yet)'}` : '';
    };
    q('bc-from').addEventListener('input', days); q('bc-to').addEventListener('input', days); days();
    // a permanent move has no last day, but it has a village and the term it is made in
    const perm = () => {
      const on = Boolean(q('bc-perm')?.checked);
      dlg.querySelectorAll('.bc-temp').forEach((el) => { el.hidden = on; });
      dlg.querySelectorAll('.bc-perm').forEach((el) => { el.hidden = !on; });
      q('bc-from-label').textContent = on ? 'Moves on' : 'First day';
      q('bc-submit').textContent = on ? 'Move the student' : 'Add bus change';
    };
    q('bc-perm')?.addEventListener('change', perm); perm();
    // suggest the student's own village to start from once the student is chosen
    q('bc-student')?.addEventListener('change', () => { const picked = onBus.find((x) => `${x.name} · ${x.admission_no} · ${x.class_sec || ''} · Bus ${x.bus_no}` === q('bc-student').value); if (picked && q('bc-village') && !q('bc-village').value) q('bc-village').placeholder = `Now: ${picked.village || 'no village'}`; });
  }
  q('bc-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      if (move) {
        const r = await putJSON(`/api/bus-changes/${encodeURIComponent(c.move_id)}`, { fee_term: q('bc-term').value, term_fee_amount: q('bc-termfee').value, reason: q('bc-reason').value, informed_by: q('bc-by').value });
        toast(r.changed ? 'Saved.' : 'Nothing changed.');
      } else {
        const permanent = Boolean(q('bc-perm')?.checked);
        const body = { to_bus_no: q('bc-bus').value, to_stop: q('bc-stop').value, from_date: q('bc-from').value, to_date: q('bc-to').value, reason: q('bc-reason').value, informed_by: q('bc-by').value };
        if (c && permanent) { // a temporary change turned into a permanent move
          const r = await postJSON('/api/bus-changes', { permanent: true, convert_change_id: c.change_id, student_id: c.student_id, to_bus_no: body.to_bus_no, to_stop: body.to_stop, move_date: body.from_date, village: q('bc-village').value, fee_term: q('bc-term').value, term_fee_amount: q('bc-termfee').value, reason: body.reason, informed_by: body.informed_by });
          toast(r.state === 'Scheduled' ? `${r.name} will move to Bus ${r.to_bus_no}, ${r.to_village}, on ${fullDate(r.move_date)}.` : `${r.name} moved to Bus ${r.to_bus_no}, ${r.to_village}.`);
        } else if (c) { const r = await putJSON(`/api/bus-changes/${encodeURIComponent(c.change_id)}`, body); toast(r.fee_due ? `Saved: ${r.days} days. Extra bus fee due.` : 'Saved.'); }
        else {
          const picked = onBus.find((x) => `${x.name} · ${x.admission_no} · ${x.class_sec || ''} · Bus ${x.bus_no}` === q('bc-student').value);
          if (!picked) throw new Error('Choose the student from the list.');
          if (permanent) {
            const r = await postJSON('/api/bus-changes', { permanent: true, student_id: picked.student_id, to_bus_no: body.to_bus_no, to_stop: body.to_stop, move_date: body.from_date, village: q('bc-village').value, fee_term: q('bc-term').value, term_fee_amount: q('bc-termfee').value, reason: body.reason, informed_by: body.informed_by });
            toast(r.state === 'Scheduled' ? `${r.name} will move to Bus ${r.to_bus_no}, ${r.to_village}, on ${fullDate(r.move_date)}.` : `${r.name} moved to Bus ${r.to_bus_no}, ${r.to_village}.`);
          } else {
            const r = await postJSON('/api/bus-changes', { ...body, student_id: picked.student_id });
            toast(r.fee_due ? `Added: ${r.days} days. Extra bus fee due.` : 'Bus change added.');
          }
        }
      }
      dlg.close();
      await again();
    } catch (err) { q('bc-error').textContent = err.message; q('bc-error').hidden = false; }
  });
  dlg.showModal();
  (q('bc-student') || q('bc-bus') || q('bc-termfee')).focus();
}

// Add a student, or edit one (the office assigns the bus and stop here).
function studentDialog(s, data, defaultBus, done) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  dlg.innerHTML = `<form id="sd-form" novalidate><h2>${s ? 'Edit student' : 'Add a student'}</h2>
    <div class="error" id="sd-error" hidden></div>
    <div class="dlg-grid">
      <div class="field full"><label for="sd-name">Name</label><input id="sd-name" maxlength="80" value="${esc(s?.name || '')}"></div>
      <div class="field"><label for="sd-adm">Admission no</label><input id="sd-adm" maxlength="20" value="${esc(s?.admission_no || '')}"></div>
      <div class="field"><label for="sd-class">Class</label><input id="sd-class" maxlength="20" placeholder="I - A" value="${esc(s?.class_sec || '')}"></div>
      <div class="field full"><label for="sd-village">Village</label><input id="sd-village" maxlength="60" value="${esc(s?.village || '')}"></div>
      ${busStopFields(data, s ? s.bus_no : defaultBus, s?.stop || '', 'sd')}
      <div class="full sd-evening" id="sd-evening" hidden>
        <b>Late evening trip</b> <span class="hint">For ${esc((data.late_classes || []).join(', ') || 'no class yet')}: the bus and stop this student takes in the late evening instead of the usual evening bus</span>
        <div class="dlg-grid"><div class="field"><label for="sd-ebus">Evening bus</label><select id="sd-ebus"></select></div>
        <div class="field"><label for="sd-estop">Evening stop</label><select id="sd-estop"></select></div></div>
        <p class="hint" id="sd-enone" hidden>No bus has a late evening trip yet. Add it on the Timetable page.</p>
      </div>
    </div>
    <div class="btns"><button class="btn ghost" type="button" id="sd-close">Close</button>${s && isManager ? '<button class="btn ghost danger" type="button" id="sd-remove">Remove student</button>' : ''}<button class="btn" type="submit">${s ? 'Save changes' : 'Add student'}</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const q = (id) => dlg.querySelector(`#${id}`);
  wireBusStop(dlg, data, 'sd', s?.stop || '');
  // the evening bus and stop show only when the class is one of the late evening classes (Settings)
  const lateBuses = data.buses.filter((b) => b.has_late_trip);
  const fillEvening = (keepStop) => {
    const bus = lateBuses.find((b) => b.bus_no === q('sd-ebus').value);
    q('sd-estop').innerHTML = `<option value="">No stop yet</option>${(bus ? bus.late_stops : []).map((x) => `<option value="${esc(x)}" ${x === keepStop ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  };
  q('sd-ebus').innerHTML = `<option value="">Same as the usual bus</option>${lateBuses.map((b) => `<option value="${esc(b.bus_no)}" ${b.bus_no === s?.evening_bus_no ? 'selected' : ''}>${esc(busName(b.bus_no))}${b.late_time ? ` · ${esc(clock12(b.late_time))}` : ''}</option>`).join('')}`;
  q('sd-ebus').addEventListener('change', () => fillEvening(''));
  fillEvening(s?.evening_stop || '');
  const showEvening = () => { const on = (data.late_classes || []).includes(classOfText(q('sd-class').value)); q('sd-evening').hidden = !on; q('sd-enone').hidden = lateBuses.length > 0; };
  q('sd-class').addEventListener('input', showEvening);
  showEvening();
  q('sd-close').addEventListener('click', () => dlg.close());
  q('sd-remove')?.addEventListener('click', async () => {
    if (!confirm(`Remove ${s.name} from the list?`)) return;
    try { await api(`/api/students/${encodeURIComponent(s.student_id)}`, { method: 'DELETE' }); dlg.close(); toast('Student removed.'); await done(); } catch (err) { q('sd-error').textContent = err.message; q('sd-error').hidden = false; }
  });
  q('sd-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = { name: q('sd-name').value, admission_no: q('sd-adm').value, class_sec: q('sd-class').value, village: q('sd-village').value, bus_no: q('sd-bus').value, stop: q('sd-stop').value, ...(q('sd-evening').hidden ? { evening_bus_no: '', evening_stop: '' } : { evening_bus_no: q('sd-ebus').value, evening_stop: q('sd-estop').value }) };
    try {
      if (s) { const r = await putJSON(`/api/students/${encodeURIComponent(s.student_id)}`, body); toast(r.changed ? `${r.name} saved.` : 'Nothing was changed.'); }
      else { const r = await postJSON('/api/students', body); toast(`${r.name} added.`); }
      dlg.close();
      await done();
    } catch (err) { q('sd-error').textContent = err.message; q('sd-error').hidden = false; }
  });
  dlg.showModal();
  q('sd-name').focus();
}

// Put every student of a village who is not on a bus yet onto one bus and stop.
function villageDialog(village, count, data, defaultBus, done) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  dlg.innerHTML = `<form id="vd-form" novalidate><h2>Put ${esc(village)} on a bus</h2>
    <div class="error" id="vd-error" hidden></div>
    <p class="hint">${count} student${count === 1 ? '' : 's'} from ${esc(village)} ${count === 1 ? 'is' : 'are'} not on a bus yet. Choose the bus they ride and, if you know it, their stop.</p>
    <div class="dlg-grid">${busStopFields(data, '', '', 'vd')}</div>
    <div class="btns"><button class="btn ghost" type="button" id="vd-close">Close</button><button class="btn" type="submit">Put ${count === 1 ? 'the student' : `all ${count}`} on this bus</button></div></form>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  const q = (id) => dlg.querySelector(`#${id}`);
  wireBusStop(dlg, data, 'vd', '');
  q('vd-close').addEventListener('click', () => dlg.close());
  q('vd-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await postJSON('/api/students/assign', { village, bus_no: q('vd-bus').value, stop: q('vd-stop').value });
      dlg.close();
      toast(`${r.assigned} student${r.assigned === 1 ? '' : 's'} from ${village} put on ${busName(r.bus_no)}${r.stop ? `, ${r.stop}` : ''}.`);
      await done();
    } catch (err) { q('vd-error').textContent = err.message; q('vd-error').hidden = false; }
  });
  dlg.showModal();
}

// ---------- Tyres

async function viewTyres(arg = '') {
  const tab = ['add', 'move'].includes(arg) ? arg : 'list'; // sub pages: the tyre list, Add tyres, Move or swap tyres
  const data = await api('/api/tyres');
  const km = (n) => `${Math.round(Number(n) || 0).toLocaleString('en-IN')} km`;
  const where = (t) => (t.status === 'Fitted' ? `${esc(busName(t.bus_no))} · ${esc(t.position)}` : esc(t.status));
  const routesText = (list) => list.length ? list.map((r) => `${esc(r.route)} ${km(r.km)}`).join(' · ') : '—';
  const busOptions = data.buses.map((b) => `<option value="${esc(b)}">${esc(busName(b))}</option>`).join('');
  main.innerHTML = `
    <div class="topbar"><div><h1>Tyres</h1><p class="sub">A tyre stays on its bus until it goes to repair, the retreader or scrap. Unfitted tyres are common stock, and a retreaded tyre can go on any bus</p></div></div>
    <nav class="rtabs" aria-label="Tyre sections"><a href="#tyres" ${tab === 'list' ? 'aria-current="page"' : ''}>All tyres</a><a href="#tyres/add" ${tab === 'add' ? 'aria-current="page"' : ''}>Add tyres</a><a href="#tyres/move" ${tab === 'move' ? 'aria-current="page"' : ''}>Move or swap tyres</a></nav>
    <div class="panel" style="margin-bottom:18px" ${tab === 'list' ? '' : 'hidden'}>
      <div class="panel-h"><h2>All tyres</h2><span class="hint">Press History to see where a tyre has been, the km on each bus, and the km by route. Retread before/after km are in the Tyre report</span></div>
      <div class="tyre-filter"><label for="tyre-where">Where now</label><select id="tyre-where"><option value="">All tyres</option><option value="Fitted">Fitted on any bus</option>${data.buses.map((b) => `<option value="bus:${esc(b)}">${esc(busName(b))}</option>`).join('')}${['In stock', 'In repair', 'At retreader', 'Scrapped'].map((p) => `<option value="${p}">${p}</option>`).join('')}</select><span class="hint" id="tyre-count"></span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Tyre no.</th><th>Make / condition</th><th>Where now</th><th></th></tr></thead><tbody>
      ${data.tyres.map((t, i) => `<tr class="tyre-row" data-status="${esc(t.status)}" data-bus="${esc(t.bus_no)}"><td class="mono">${esc(t.tyre_no)}</td><td>${esc([t.make, t.condition].filter(Boolean).join(' · ') || '—')}${t.retread_count ? `<div class="hint">Retreaded ${t.retread_count} time${t.retread_count === 1 ? '' : 's'}</div>` : ''}</td><td>${where(t)}</td><td><button class="btn ghost tyre-hist" type="button" data-i="${i}">History</button></td></tr>
        <tr class="tyre-hist-row" id="hist-${i}" hidden><td colspan="4">${t.journey.length ? `<table><thead><tr><th>Where</th><th>From</th><th>Until</th><th>Km</th><th>Km by route</th></tr></thead><tbody>${t.journey.map((s) => s.kind === 'place' ? `<tr class="tyre-place"><td>${esc(s.place)}</td><td>${fullDate(s.from)}</td><td>${s.to ? fullDate(s.to) : 'Now'}</td><td class="mono">—</td><td>—</td></tr>` : `<tr><td>${esc(busName(s.bus_no))} · ${esc(s.position)}</td><td>${fullDate(s.fitted_date)}<div class="hint">odometer ${Number(s.fitted_km).toLocaleString('en-IN')}</div></td><td>${s.removed_date ? `${fullDate(s.removed_date)}<div class="hint">odometer ${Number(s.removed_km).toLocaleString('en-IN')}${s.removed_to === 'Position changed' ? ' · moved to another wheel' : ''}</div>` : 'Now'}</td><td class="mono">${km(s.km)}<div class="hint">${esc(s.km_from)}</div></td><td>${routesText(s.by_route)}<div class="hint">logged trips: ${km(s.logged_km)}</div></td></tr>`).join('')}</tbody></table>` : '<span class="hint">Never fitted yet.</span>'}
          <div class="tyre-costs" data-tyre="${esc(t.tyre_no)}"><b>Costs</b>
            <label>Bought for (₹) <input class="tc-cost" inputmode="decimal" value="${esc(t.cost || '')}"></label>
            <label>Bought on <input class="tc-date" type="date" max="${esc(data.today)}" value="${esc(t.bought_on)}"></label>
            <label>Bill number <input class="tc-bill" maxlength="40" value="${esc(t.bill_no || '')}"></label>
            ${t.retreads.map((r) => `<label>Retread ${esc(fullDate(r.returned_date))} (₹) <input class="tc-rt" data-date="${esc(r.returned_date)}" inputmode="decimal" value="${esc(r.cost || '')}"></label>`).join('')}
            <button class="btn ghost tc-save" type="button">Save costs</button>
            <span class="hint">A price entered here is charged to the bus the tyre was first fitted on, and the bus history and the day's expenses follow</span></div></td></tr>`).join('') || '<tr><td colspan="4" class="hint">No tyres yet. Add them below.</td></tr>'}
      </tbody></table></div>
    </div>
    <form class="panel" id="add-tyres" style="margin-bottom:18px" ${tab === 'add' ? '' : 'hidden'} novalidate>
      <div class="panel-h"><h2>Add tyres</h2><span class="hint">Step 1. Every tyre starts either on a bus or as a spare in common stock. After that, use "Move or swap tyres"</span></div>
      <div class="busform">
        <div class="error" id="at-error" style="grid-column:1/-1" hidden></div>
        <div class="field"><label for="at-make">Make</label><input id="at-make" placeholder="e.g. MRF, Apollo"></div>
        <div class="field"><label for="at-cond">Condition</label><select id="at-cond"><option>New</option><option>Retreaded</option><option selected>Unknown</option></select></div>
        <div class="field"><label for="at-km">Km already run (if known)</label><input id="at-km" inputmode="numeric" placeholder="0"></div>
        <div class="field"><label for="at-cost">Cost per tyre (₹)</label><input id="at-cost" inputmode="decimal" placeholder="optional"></div>
        <div class="field"><label for="at-bought">Bought on</label><input id="at-bought" type="date" max="${esc(data.today)}"></div>
        <div class="field"><label for="at-bill">Bill number</label><input id="at-bill" maxlength="40" autocomplete="off" placeholder="optional"></div>
        <div class="field" style="grid-column:1/-1"><label for="at-bus">Fit on a bus</label><select id="at-bus"><option value="">No, add as spares only</option>${busOptions}</select></div>
        <div id="at-fit" style="grid-column:1/-1;display:none;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px">
          <div class="field"><label for="at-date">Fitted on</label><input id="at-date" type="date" max="${esc(data.today)}" value="${esc(data.today)}"></div>
          <div class="field"><label for="at-odo">Bus odometer now (km)</label><input id="at-odo" inputmode="decimal"></div>
          ${data.positions.map((p, i) => `<div class="field"><label for="at-pos-${i}">${esc(p)}</label><input id="at-pos-${i}" data-pos="${esc(p)}" placeholder="tyre no." autocomplete="off"></div>`).join('')}
        </div>
        <div class="field" id="at-spares" style="grid-column:1/-1"><label for="at-nos">Spare tyres (common stock), one tyre number per line</label><textarea id="at-nos" rows="3" placeholder="30294492023&#10;30159451923"></textarea></div>
        <div class="btns" style="grid-column:1/-1"><button class="btn" type="submit">Add tyres</button></div>
      </div>
    </form>
    <form class="panel" id="move-form" style="margin-bottom:18px" ${tab === 'move' ? '' : 'hidden'} novalidate>
      <div class="panel-h"><h2>Move or swap tyres</h2><span class="hint">List every tyre that changes place. Example: tyre A goes to the retreader, stock tyre C is fitted on that bus in its place</span></div>
      <div class="busform">
        <div class="error" id="mv-error" style="grid-column:1/-1" hidden></div>
        <div class="field"><label for="mv-date">Date of the change</label><input id="mv-date" type="date" max="${esc(data.today)}" value="${esc(data.today)}" required></div>
        <div id="mv-lines" class="full" style="grid-column:1/-1;display:grid;gap:10px"></div>
        <div class="btns" style="grid-column:1/-1"><button class="btn ghost" type="button" id="mv-add">Add another tyre</button></div>
        <div id="mv-odo" style="grid-column:1/-1;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px"></div>
        <div class="btns" style="grid-column:1/-1"><button class="btn" type="submit">Save the change</button></div>
      </div>
    </form>`;
  const applyWhere = () => {
    const v = $('#tyre-where').value;
    let shown = 0;
    document.querySelectorAll('.tyre-row').forEach((row) => {
      const ok = !v || (v === 'Fitted' ? row.dataset.status === 'Fitted' : v.startsWith('bus:') ? row.dataset.status === 'Fitted' && row.dataset.bus === v.slice(4) : row.dataset.status === v);
      row.hidden = !ok;
      if (ok) shown += 1;
      const hist = row.nextElementSibling;
      if (hist && hist.classList.contains('tyre-hist-row')) hist.hidden = true;
    });
    $('#tyre-count').textContent = v ? `${shown} of ${data.tyres.length} tyres` : '';
  };
  $('#tyre-where').addEventListener('change', applyWhere);
  document.querySelectorAll('.tc-save').forEach((btn) => btn.addEventListener('click', async () => {
    const box = btn.closest('.tyre-costs');
    try {
      const r = await putJSON(`/api/tyres/${encodeURIComponent(box.dataset.tyre)}/costs`, { cost: box.querySelector('.tc-cost').value, bought_on: box.querySelector('.tc-date').value, bill_no: box.querySelector('.tc-bill').value, retreads: [...box.querySelectorAll('.tc-rt')].map((i) => ({ returned_date: i.dataset.date, cost: i.value })) });
      toast(r.changed ? 'Costs saved.' : 'Nothing was changed.');
      if (r.changed) router();
    } catch (err) { toast(err.message); }
  }));
  document.querySelectorAll('.tyre-hist').forEach((b) => b.addEventListener('click', () => { const r = $(`#hist-${b.dataset.i}`); r.hidden = !r.hidden; }));

  const lines = [{ tyre_no: '', to: '', bus_no: '', position: '' }, { tyre_no: '', to: '', bus_no: '', position: '' }];
  const odo = {};
  const tyreOf = (no) => data.tyres.find((t) => t.tyre_no.toLowerCase() === String(no).trim().toLowerCase());
  const involved = () => {
    const set = new Set();
    for (const l of lines) {
      const t = tyreOf(l.tyre_no);
      if (t && t.bus_no) set.add(t.bus_no);
      if (l.to === 'bus' && l.bus_no) set.add(l.bus_no);
    }
    return [...set].sort();
  };
  const drawOdo = () => {
    $('#mv-odo').innerHTML = involved().map((b) => `<div class="field"><label for="odo-${esc(b)}">${esc(busName(b))} odometer now (km)</label><input id="odo-${esc(b)}" data-bus="${esc(b)}" inputmode="decimal" value="${esc(odo[b] ?? '')}" required></div>`).join('');
    document.querySelectorAll('#mv-odo input').forEach((i) => i.addEventListener('input', () => { odo[i.dataset.bus] = i.value; }));
  };
  // Which destinations a tyre may be given depends on where it is now (the app enforces the same rules).
  const optionsFor = (t) => {
    if (!t) return { dests: [], lockBus: '' };
    if (t.status === 'Fitted') return { dests: [['bus', `Change position on ${busName(t.bus_no)}`], 'In repair', 'At retreader', 'Scrapped'], lockBus: t.bus_no };
    if (t.status === 'In repair') { const last = t.spells.length ? t.spells[t.spells.length - 1].bus_no : ''; return { dests: [['bus', last ? `Fit back on ${busName(last)}` : 'Fit on a bus'], 'At retreader', 'Scrapped'], lockBus: last }; }
    if (t.status === 'At retreader') return { dests: [], lockBus: '', note: 'This tyre is at the retreader. Record its return under Enter a bill → Tyre repair bill.' };
    if (t.status === 'Scrapped') return { dests: [], lockBus: '', note: 'This tyre is scrapped.' };
    return { dests: [['bus', 'Fit on a bus'], 'In repair', 'At retreader', 'Scrapped'], lockBus: '' };
  };
  const drawLines = () => {
    $('#mv-lines').innerHTML = lines.map((l, i) => {
      const t = tyreOf(l.tyre_no);
      const o = optionsFor(t);
      if (o.lockBus && l.to === 'bus') l.bus_no = o.lockBus;
      const fit = l.to === 'bus';
      return `<div style="display:grid;grid-template-columns:minmax(140px,1.4fr) minmax(130px,1.2fr) ${fit ? 'minmax(110px,1fr) minmax(140px,1fr)' : ''} auto;gap:10px;align-items:end">
      <div class="field"><label>Tyre no.</label><input list="tyre-list" data-i="${i}" data-k="tyre_no" value="${esc(l.tyre_no)}" autocomplete="off"></div>
      <div class="field"><label>Goes to</label><select data-i="${i}" data-k="to" ${o.dests.length ? '' : 'disabled'}><option value="">Choose…</option>${o.dests.map((d) => { const [v, label] = Array.isArray(d) ? d : [d, d]; return `<option value="${esc(v)}" ${l.to === v ? 'selected' : ''}>${esc(label)}</option>`; }).join('')}</select></div>
      ${fit ? `<div class="field"><label>Bus</label><select data-i="${i}" data-k="bus_no" ${o.lockBus ? 'disabled' : ''}><option value="">Choose…</option>${data.buses.map((b) => `<option value="${esc(b)}" ${l.bus_no === b ? 'selected' : ''}>${esc(busName(b))}</option>`).join('')}</select></div>
      <div class="field"><label>Position</label><select data-i="${i}" data-k="position"><option value="">Choose…</option>${data.positions.map((p) => `<option ${l.position === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>` : ''}
      <div>${lines.length > 1 ? `<button class="btn ghost" type="button" data-rm="${i}">Remove</button>` : ''}</div>
      ${t ? `<div class="hint" style="grid-column:1/-1">Now: ${where(t)} · ${km(t.total_km)} so far${o.note ? ` · ${esc(o.note)}` : ''}</div>` : (l.tyre_no.trim() ? '<div class="hint" style="grid-column:1/-1">This tyre is not in the list. Add it first.</div>' : '')}
    </div>`; }).join('') + `<datalist id="tyre-list">${data.tyres.map((t) => `<option value="${esc(t.tyre_no)}">`).join('')}</datalist>`;
    document.querySelectorAll('#mv-lines [data-k]').forEach((el) => el.addEventListener('change', () => {
      const l = lines[el.dataset.i];
      l[el.dataset.k] = el.value;
      if (el.dataset.k === 'tyre_no') { l.to = ''; l.bus_no = ''; l.position = ''; }
      if (el.dataset.k === 'to' && el.value !== 'bus') { l.bus_no = ''; l.position = ''; }
      drawLines(); drawOdo();
    }));
    document.querySelectorAll('#mv-lines [data-rm]').forEach((el) => el.addEventListener('click', () => { lines.splice(Number(el.dataset.rm), 1); drawLines(); drawOdo(); }));
  };
  drawLines(); drawOdo();
  $('#mv-add').addEventListener('click', () => { lines.push({ tyre_no: '', to: '', bus_no: '', position: '' }); drawLines(); });
  $('#move-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = $('#mv-error'); err.hidden = true;
    const used = lines.filter((l) => l.tyre_no.trim());
    const odometers = {}; for (const b of involved()) odometers[b] = odo[b] ?? '';
    try {
      const r = await postJSON('/api/tyres/move', { date: $('#mv-date').value, odometers, moves: used });
      toast(`Saved. ${r.moved} tyre${r.moved === 1 ? '' : 's'} moved.`);
      router();
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
  // Fitting on a bus and adding spares are separate: the spares box is hidden while a bus is chosen.
  $('#at-bus').addEventListener('change', (ev) => { $('#at-fit').style.display = ev.target.value ? 'grid' : 'none'; $('#at-spares').style.display = ev.target.value ? 'none' : ''; });
  $('#add-tyres').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = $('#at-error'); err.hidden = true;
    const body = { tyre_nos: $('#at-bus').value ? '' : $('#at-nos').value, make: $('#at-make').value, condition: $('#at-cond').value, km_before: $('#at-km').value, cost_each: $('#at-cost').value, bought_on: $('#at-bought').value, bill_no: $('#at-bill').value };
    if ($('#at-bus').value) {
      body.fitted = { bus_no: $('#at-bus').value, date: $('#at-date').value, odometer: $('#at-odo').value, positions: {} };
      document.querySelectorAll('#at-fit [data-pos]').forEach((i) => { body.fitted.positions[i.dataset.pos] = i.value; });
    }
    try {
      const r = await postJSON('/api/tyres', body);
      toast(`Added ${r.added} tyre${r.added === 1 ? '' : 's'}: ${r.fitted} on the bus, ${r.spares} spare.${r.expense_saved ? ' The cost was added to the bus expenses.' : ''}`);
      router();
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}

async function viewTyreBill() {
  const data = await api('/api/tyres');
  main.innerHTML = `
    ${billTabs('tyrebill')}
    <div class="topbar"><div><h1>Enter a tyre repair bill</h1><p class="sub">Tyre work does not go through a workshop visit, so it is entered here</p></div></div>
    <form class="panel" id="retread-form" novalidate>
      <div class="panel-h"><h2>Retread came back</h2><span class="hint">The tyre keeps its number and goes to stock. Fit it on any bus from the Tyres page. The cost is added to the expenses of the bus it came off</span></div>
      <div class="busform">
        <div class="error" id="rt-error" style="grid-column:1/-1" hidden></div>
        <div class="field"><label for="rt-tyre">Tyre</label><select id="rt-tyre" required><option value="">Choose…</option>${data.tyres.filter((t) => t.status === 'At retreader').map((t) => `<option>${esc(t.tyre_no)}</option>`).join('')}</select></div>
        <div class="field"><label for="rt-date">Date it came back</label><input id="rt-date" type="date" max="${esc(data.today)}" value="${esc(data.today)}" required></div>
        <div class="field"><label for="rt-co">Retread company</label><input id="rt-co"></div>
        <div class="field"><label for="rt-cost">Cost (₹)</label><input id="rt-cost" inputmode="decimal"></div>
        <div class="field"><label for="rt-bill">Bill <span class="hint">(optional)</span></label><input id="rt-bill" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"></div>
        <div class="btns" style="grid-column:1/-1"><button class="btn" type="submit">Save</button></div>
      </div>
    </form>`;
  $('#retread-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = $('#rt-error'); err.hidden = true;
    try {
      const form = new FormData();
      for (const [k, v] of [['tyre_no', $('#rt-tyre').value], ['date', $('#rt-date').value], ['company', $('#rt-co').value], ['cost', $('#rt-cost').value]]) form.append(k, v);
      if ($('#rt-bill').files[0]) form.append('bill', $('#rt-bill').files[0]);
      const r = await api('/api/tyres/retread-return', { method: 'POST', body: form });
      toast(r.expense_saved ? 'Saved. The cost was added to the bus expenses.' : 'Saved.');
      router();
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  });
}

// ---------- Tyre report: each tyre on its own, not tied to a bus

async function viewTyreReport() {
  const data = await api('/api/tyres');
  const km = (n) => `${Math.round(Number(n) || 0).toLocaleString('en-IN')} km`;
  const rows = data.tyres.map((t) => {
    const after = t.lives.slice(1).reduce((a, l) => a + l.km, 0);
    const last = t.retreads[t.retreads.length - 1];
    return { ...t, before: t.lives[0].km, after, last };
  });
  const retreaded = rows.filter((t) => t.retread_count);
  main.innerHTML = `
    ${reportTabs('tyrereport')}<div class="topbar"><div><h1>Tyre report</h1><p class="sub">Every tyre on its own, whichever bus it ran on: the km it ran before it was retreaded and the km since</p></div></div>
    <div class="panel">
      <div class="panel-h"><h2>Retreaded tyres</h2><span class="hint">Km are measured from each bus's odometer at fitting and at removal. A tyre still on a bus counts up to that bus's latest logged odometer reading</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Tyre no.</th><th>Make</th><th>Retreaded on</th><th>Retread company</th><th>Km before retread</th><th>Km after retread</th><th>Bought for</th><th>Retread cost</th><th>Where now</th><th>Bill</th></tr></thead><tbody>
      ${retreaded.map((t) => `<tr><td class="mono">${esc(t.tyre_no)}</td><td>${esc(t.make || '—')}</td><td>${fullDate(t.last.returned_date)}${t.retread_count > 1 ? `<div class="hint">${t.retread_count} retreads, the latest shown</div>` : ''}</td><td>${esc(t.last.company || '—')}</td><td class="mono">${km(t.before)}</td><td class="mono">${km(t.after)}</td><td class="mono">${t.cost ? inr(t.cost) : '—'}</td><td class="mono">${t.retread_cost ? inr(t.retread_cost) : '—'}</td><td>${t.status === 'Fitted' ? `${esc(busName(t.bus_no))} · ${esc(t.position)}` : esc(t.status)}</td><td>${t.last.bill_url ? `<a href="${esc(t.last.bill_url)}" target="_blank" rel="noopener">View bill</a>` : '<span class="hint">—</span>'}</td></tr>`).join('') || '<tr><td colspan="10" class="hint">No tyre has been retreaded yet.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="panel" style="margin-top:18px">
      <div class="panel-h"><h2>Tyres not retreaded yet</h2><span class="hint">Km run so far</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Tyre no.</th><th>Make / condition</th><th>Km so far</th><th>Bought for</th><th>Where now</th></tr></thead><tbody>
      ${rows.filter((t) => !t.retread_count).map((t) => `<tr><td class="mono">${esc(t.tyre_no)}</td><td>${esc([t.make, t.condition].filter(Boolean).join(' · ') || '—')}</td><td class="mono">${km(t.before)}${t.km_before ? `<div class="hint">incl. ${km(t.km_before)} before it was added</div>` : ''}</td><td class="mono">${t.cost ? inr(t.cost) : '—'}${t.bought_on ? `<div class="hint">${fullDate(t.bought_on)}${t.bill_no ? ` · bill ${esc(t.bill_no)}` : ''}</div>` : t.bill_no ? `<div class="hint">bill ${esc(t.bill_no)}</div>` : ''}</td><td>${t.status === 'Fitted' ? `${esc(busName(t.bus_no))} · ${esc(t.position)}` : esc(t.status)}</td></tr>`).join('') || '<tr><td colspan="5" class="hint">No tyres.</td></tr>'}
      </tbody></table></div>
    </div>`;
}

// ---------- Change log

const LOG_WHAT = { Entries: 'service visit', Buses: 'bus', 'Parts changed': 'parts', 'Daily reports': 'daily report', Trips: 'trip', 'Bus documents': 'document', Workshops: 'workshop', 'Bus stops': 'timetable stop', 'Fuel records': 'fuel record', 'Fee collections': 'fee payment', Outpasses: 'outpass', 'Diesel prices': 'diesel price' };
const prettyField = (f) => String(f || '').replace(/_/g, ' ');

function logEvent(ev) {
  const what = LOG_WHAT[ev.tab] || '';
  let title;
  if (ev.tab === 'Import') title = 'Imported from Excel';
  else if (ev.tab === 'Buses' && ev.record_id) title = `${ev.action} bus <a href="#bus/${encodeURIComponent(ev.record_id)}">${esc(ev.record_id)}</a>`;
  else title = `${esc(ev.action)} ${esc(what)}${ev.record_id ? ` <span class="mono">${esc(ev.record_id)}</span>` : ''}`.trim();

  const lines = ev.changes.map((c) => {
    if (ev.action === 'Removed') return `<li>Reason: <b>${esc(c.new_value)}</b><br><span class="hint">Was: ${esc(c.old_value || '—')}</span></li>`;
    if (c.field) return `<li><span class="hint">${esc(prettyField(c.field))}:</span> ${esc(c.old_value || '—')} → <b>${esc(c.new_value || '—')}</b></li>`;
    return c.new_value ? `<li>${esc(c.new_value)}</li>` : '';
  }).join('');
  return `<li class="logrow"><div class="logwhen mono">${esc(ev.timestamp)}</div>
    <div><div class="logtitle">${title}</div>${lines ? `<ul class="logdetail">${lines}</ul>` : ''}</div>
    <div class="logwho hint">${esc(ev.user || '')}</div></li>`;
}

async function viewChangeLog() {
  const state = { action: '', q: '', page: 1 };
  main.innerHTML = `
    <div class="topbar"><div><h1>Change log</h1><p class="sub">Everything that was added, corrected, edited or removed, and by whom</p></div></div>
    <div class="panel">
      <div class="panel-h" style="gap:10px">
        <div class="filters" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <select id="log-action" aria-label="Kind of change"><option value="">All changes</option></select>
          <input id="log-q" type="search" placeholder="Search a bus, entry, name or word" aria-label="Search the change log" style="min-width:230px">
        </div>
        <span class="hint" id="log-count"></span>
      </div>
      <div id="log-body"><p class="loading">Loading…</p></div>
      <div class="btns" id="log-pager" style="padding:12px 16px" hidden>
        <button class="btn ghost" id="log-prev" type="button">← Newer</button>
        <span class="hint" id="log-page" style="align-self:center"></span>
        <button class="btn ghost" id="log-next" type="button">Older →</button>
      </div>
    </div>`;

  async function load() {
    const body = $('#log-body');
    try {
      const params = new URLSearchParams({ page: state.page, ...(state.action && { action: state.action }), ...(state.q && { q: state.q }) });
      const d = await api(`/api/changelog?${params}`);
      state.page = d.page;
      const select = $('#log-action');
      if (select.options.length === 1) d.actions.forEach((a) => select.append(new Option(a, a)));
      $('#log-count').textContent = `${d.total.toLocaleString('en-IN')} ${d.total === 1 ? 'event' : 'events'}`;
      body.innerHTML = d.events.length
        ? `<ol class="logs">${d.events.map(logEvent).join('')}</ol>`
        : `<div class="empty"><b>${state.action || state.q ? 'Nothing matches' : 'Nothing recorded yet'}</b><span>${state.action || state.q ? 'Try a different word or choose "All changes".' : 'Changes appear here as the office adds and corrects records.'}</span></div>`;
      $('#log-pager').hidden = d.pages <= 1;
      $('#log-page').textContent = `Page ${d.page} of ${d.pages}`;
      $('#log-prev').disabled = d.page <= 1;
      $('#log-next').disabled = d.page >= d.pages;
    } catch (err) {
      body.innerHTML = `<div class="error" style="margin:16px">${esc(err.message)}</div>`;
    }
  }

  $('#log-action').addEventListener('change', (e) => { state.action = e.target.value; state.page = 1; load(); });
  let timer;
  $('#log-q').addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => { state.q = e.target.value.trim(); state.page = 1; load(); }, 250); });
  $('#log-prev').addEventListener('click', () => { state.page -= 1; load(); window.scrollTo(0, 0); });
  $('#log-next').addEventListener('click', () => { state.page += 1; load(); window.scrollTo(0, 0); });
  await load();
}

// ---------- Edit a bus

// One trip's settings: a morning column (first stop to school) and an evening column (school back to the first stop).
function ttCard(p, title, sat) {
  const hist = (p.history || []).length ? `<div class="hint tt-hist">Changes so far: ${p.history.map((h) => `from ${fullDate(h.effective_from)}: ${esc(h.start_stop)} ${esc(h.expected_start)}–${esc(h.expected_end)}, ${esc(h.planned_km)} km`).join(' · ')}</div>` : '';
  return `<div class="tt-card" data-route="${esc(p.route_id)}" ${sat ? 'data-sat="1"' : ''}>
    <div class="tt-title">${esc(title)}</div>
    <div class="tt-cols">
      <div class="tt-col"><h4>Morning</h4>
        <div class="field"><label>From (first stop)</label><input class="tt-from" value="${esc(p.start_stop)}"></div>
        <div class="field"><label>To</label><input value="School" readonly></div>
        <div class="tt-pair"><div class="field"><label>Pick-up</label><input type="time" class="tt-start" value="${esc(p.expected_start)}"></div><div class="field"><label>Drop-off</label><input type="time" class="tt-end" value="${esc(p.expected_end)}"></div></div>
        <div class="field"><label>Planned km</label><input type="number" min="0" step="0.1" class="tt-km" value="${esc(p.planned_km)}"></div>
      </div>
      <div class="tt-col"><h4>Evening</h4>
        <div class="field"><label>From</label><input value="School" readonly></div>
        <div class="field"><label>To (last drop-off)</label><input class="tt-to" value="${esc(p.end_stop)}" placeholder="Same as the first stop"></div>
        <div class="tt-pair"><div class="field"><label>Pick-up</label><input type="time" class="tt-estart" value="${esc(p.expected_evening_start)}"></div><div class="field"><label>Drop-off</label><input type="time" class="tt-eend" value="${esc(p.expected_evening_end)}"></div></div>
        <div class="field"><label>Planned km</label><input type="number" min="0" step="0.1" class="tt-ekm" value="${esc(p.planned_evening_km)}" placeholder="same as morning"></div>
      </div>
    </div>
    ${hist}
  </div>`;
}

async function viewEditBus(busNo) {
  const [{ bus: b, documents: docs }, lists] = await Promise.all([api(`/api/buses/${encodeURIComponent(busNo)}`), getLists(true)]);
  main.innerHTML = `
    <div class="topbar"><div><h1>Edit ${esc(busName(b.bus_no))}</h1><p class="sub">Change the details. The bus number stays the same, because its history is filed under it.</p></div></div>
    <form class="panel" id="editform" novalidate>
      <div class="busform">
        <div class="error" id="eb-error" style="grid-column:1/-1" hidden></div>
        <div class="field"><label for="eb-route">Route</label><input id="eb-route" value="${esc(b.route)}" placeholder="Hillside Colony"${(b.trip_plans || []).length > 1 ? ' readonly' : ''}></div>
        <div class="field"><label for="eb-model">Make / model</label><input id="eb-model" value="${esc(b.make_model)}"></div>
        <div class="field"><label for="eb-reg">Registration</label><input id="eb-reg" value="${esc(b.reg_no)}"></div>
        <div class="field"><label for="eb-chassis">Chassis number</label><input id="eb-chassis" autocomplete="off" value="${esc(b.chassis_no || '')}"></div>
        <div class="field"><label for="eb-engine">Engine number</label><input id="eb-engine" autocomplete="off" value="${esc(b.engine_no || '')}"></div>
        <div class="field"><label for="eb-minmile">Lowest mileage (km per litre)</label><input id="eb-minmile" inputmode="decimal" value="${esc(b.min_mileage ?? '')}" placeholder="e.g. 5"><span class="hint">The Fleet page shows red when the last full-tank mileage is below this</span></div>
        <div class="field"><label for="eb-year">Year</label><input id="eb-year" inputmode="numeric" value="${esc(b.year)}"></div>
        <div class="field"><label for="eb-seats">Seat capacity</label><input id="eb-seats" inputmode="numeric" value="${esc(b.seats)}"></div>
        <div class="field"><label for="eb-driver">Driver</label><input id="eb-driver" value="${esc(b.driver_name)}"></div>
        <div class="field"><label for="eb-cleaner">Cleaner</label><input id="eb-cleaner" value="${esc(b.cleaner_name)}"></div>
        <div class="field"><label for="eb-incharge">Bus in-charge</label><input id="eb-incharge" value="${esc(b.incharge_name)}"></div>
        <div class="field"><label for="eb-km">Service every (km)</label><input id="eb-km" inputmode="numeric" value="${esc(b.service_every_km)}"></div>
        <div class="field"><label for="eb-days">Service every (days)</label><input id="eb-days" inputmode="numeric" value="${esc(b.service_every_days)}"></div>
        <div class="field full"><label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" id="eb-active" ${b.active === false ? '' : 'checked'} style="width:auto"> This bus is still in use</label>
          <span class="hint">Untick to retire it. A retired bus leaves the fleet screens, but its history is kept and you can bring it back here.</span></div>
        <div class="field full"><label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" id="eb-trips" ${b.school_trips === false ? '' : 'checked'} style="width:auto"> This vehicle runs school trips</label>
          <span class="hint">Untick for a car, auto or van that has no route. It is then left out of the Drive and Timetable pages and stays everywhere else.</span></div>
        <div class="btns"><button class="btn" type="submit">Save changes</button><button class="btn ghost" type="button" data-go="#bus/${encodeURIComponent(b.bus_no)}">Cancel</button></div>
      </div>
    </form>
    <div class="panel" id="bus-docs" style="margin-top:18px">
      <div class="panel-h"><h2>Documents</h2><span class="hint">Insurance, fitness certificate, permit and so on. The latest valid-until date for each type is the one shown on the bus page. Renewing a document: add a new one.</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Document</th><th>Number</th><th>Valid until</th><th></th><th></th></tr></thead>
      <tbody>${(docs || []).length ? docs.map((x, i) => `<tr><td>${esc(x.doc_type)}</td><td class="mono">${esc(x.doc_number) || '—'}</td><td>${x.valid_until ? fullDate(x.valid_until) : '—'}</td>
        <td>${x.state === 'expired' ? '<span class="report-status late">Expired</span>' : x.state === 'soon' ? '<span class="report-status missing">Due within 30 days</span>' : x.state === 'valid' ? '<span class="report-status ontime">Valid</span>' : ''}${x.file_url ? ` <a href="${esc(x.file_url)}" target="_blank" rel="noopener">View file</a>` : ''}</td>
        <td><button class="text-link doc-remove" data-i="${i}" type="button">Remove</button></td></tr>`).join('') : '<tr><td colspan="5" class="hint">No documents recorded yet.</td></tr>'}</tbody></table></div>
      <form class="busform" id="docform" novalidate style="margin-top:12px">
        <div class="error" id="doc-error" style="grid-column:1/-1" hidden></div>
        <div class="field"><label for="doc-type">Document<span class="req">*</span></label><select id="doc-type"><option value="">Choose…</option>${(lists.doc_types || []).map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
        <div class="field"><label for="doc-no">Policy / certificate number</label><input id="doc-no" autocomplete="off"></div>
        <div class="field"><label for="doc-valid">Valid until<span class="req">*</span></label><input id="doc-valid" type="date"></div>
        <div class="field"><label for="doc-file">Certificate (photo or PDF)</label><input id="doc-file" type="file" accept="image/*,application/pdf"></div>
        <div class="btns"><button class="btn" type="submit" id="doc-save">Add document</button></div>
      </form>
    </div>
    <div class="panel" id="trip-times" style="margin-top:18px">
      <div class="panel-h"><h2>Trip times</h2><span class="hint">Stops, pick-up and drop-off times and planned km for each trip. The morning runs from the first stop to school; the evening is the way back, from school to the first stop</span></div>
      <div class="tt-body">
        ${(b.trip_plans || []).map((p) => ttCard(p, `Trip ${p.trip_number} · ${p.route_name.replace(/^Trip \d+:\s*/, '')}`, false)).join('') || '<span class="hint">This bus has no trips set up yet.</span>'}
        ${b.saturday_plan ? `<h3 class="tt-sat">Saturday</h3><p class="hint tt-note">On Saturdays this bus runs one combined trip: the same first stop, straight to school, and the same way back in the evening. Until this is set, Saturdays show the normal trips.</p>${ttCard(b.saturday_plan, b.saturday_plan.route_name.replace(/^Trip \d+:\s*/, ''), true)}` : ''}
        <div class="tt-bar">
          <div class="field"><label for="tt-from-date">Change applies from</label><input id="tt-from-date" type="date" value="${(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; })()}"></div>
          <label class="tt-check"><input type="checkbox" id="tt-all"> Apply to all days, past ones too <span class="hint">(to fill in or correct a trip)</span></label>
        </div>
        <p class="hint tt-note">When a bus changes its stops, set the date the change starts. Days before it keep the old stops, times and planned km; that day and later days use the new ones.</p>
        <div class="tt-actions"><button class="btn" type="button" id="tt-save">Save</button></div>
        <div class="error" id="tt-error" hidden></div>
      </div>
    </div>`;
  // The evening drop-off follows the first stop until it is given a different stop.
  document.querySelectorAll('#trip-times .tt-card').forEach((card) => {
    const from = card.querySelector('.tt-from');
    const to = card.querySelector('.tt-to');
    let follows = to.value === from.value;
    from.addEventListener('input', () => { if (follows) to.value = from.value; });
    to.addEventListener('input', () => { follows = to.value.trim() === '' || to.value === from.value; });
  });
  $('#tt-save').addEventListener('click', async () => {
    $('#tt-error').hidden = true;
    const button = $('#tt-save');
    button.disabled = true;
    try {
      let changed = 0;
      let last = null;
      for (const row of document.querySelectorAll('#trip-times .tt-card')) {
        // an empty Saturday plan is left alone, so saving the weekday trips does not start one
        if (row.dataset.sat && !['.tt-start', '.tt-end', '.tt-estart', '.tt-eend', '.tt-km', '.tt-ekm'].some((c) => row.querySelector(c).value)) continue;
        const r = await putJSON(`/api/routes/${encodeURIComponent(row.dataset.route)}/times`, { expected_start: row.querySelector('.tt-start').value, expected_end: row.querySelector('.tt-end').value, expected_evening_start: row.querySelector('.tt-estart').value, expected_evening_end: row.querySelector('.tt-eend').value, planned_km: row.querySelector('.tt-km').value, planned_evening_km: row.querySelector('.tt-ekm').value, start_stop: row.querySelector('.tt-from').value, end_stop: row.querySelector('.tt-to').value === row.querySelector('.tt-from').value ? '' : row.querySelector('.tt-to').value.trim(), effective_from: $('#tt-from-date').value, all_days: $('#tt-all').checked, ...(row.dataset.sat ? { day_type: 'Saturday' } : {}) });
        changed += r.changed;
        if (r.changed) last = r;
      }
      listsCache = null; listsAge = 0;
      toast(!changed ? 'Nothing was changed.' : $('#tt-all').checked ? 'Saved for all days.' : `Saved. It applies from ${fullDate($('#tt-from-date').value)}.`);
      if (changed) router();
    } catch (err) {
      $('#tt-error').textContent = err.message;
      $('#tt-error').hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  $('#docform').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = $('#doc-error');
    err.hidden = true;
    const btn = $('#doc-save');
    btn.disabled = true;
    try {
      const fd = new FormData();
      fd.append('doc_type', $('#doc-type').value);
      fd.append('doc_number', $('#doc-no').value);
      fd.append('valid_until', $('#doc-valid').value);
      const file = $('#doc-file').files[0];
      if (file) fd.append('file', file);
      await api(`/api/buses/${encodeURIComponent(b.bus_no)}/documents`, { method: 'POST', body: fd });
      toast('Document added.');
      listsCache = null; listsAge = 0;
      router();
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
  $$('#bus-docs .doc-remove').forEach((btn) => btn.addEventListener('click', async () => {
    const x = docs[Number(btn.dataset.i)];
    if (!confirm(`Remove the ${x.doc_type} valid until ${fullDate(x.valid_until)}? Use this only for a wrong entry. To renew a document, add a new one.`)) return;
    try {
      await postJSON(`/api/buses/${encodeURIComponent(b.bus_no)}/documents/remove`, { doc_type: x.doc_type, doc_number: x.doc_number, valid_until: x.valid_until });
      toast('Document removed.');
      router();
    } catch (e) { toast(e.message); }
  }));
  $('#editform').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      route_name: $('#eb-route').value, make_model: $('#eb-model').value, reg_no: $('#eb-reg').value, chassis_no: $('#eb-chassis').value, engine_no: $('#eb-engine').value, min_mileage: $('#eb-minmile').value, year: $('#eb-year').value,
      seats: $('#eb-seats').value, driver_name: $('#eb-driver').value, cleaner_name: $('#eb-cleaner').value, incharge_name: $('#eb-incharge').value, service_every_km: $('#eb-km').value,
      service_every_days: $('#eb-days').value, active: $('#eb-active').checked, school_trips: $('#eb-trips').checked,
    };
    try {
      const r = await putJSON(`/api/buses/${encodeURIComponent(b.bus_no)}`, body);
      listsCache = null; listsAge = 0;
      toast(r.changed ? `Saved ${r.changed} change${r.changed === 1 ? '' : 's'}.` : 'Nothing was changed.');
      location.hash = `#bus/${encodeURIComponent(b.bus_no)}`;
    } catch (err) {
      $('#eb-error').textContent = err.message;
      $('#eb-error').hidden = false;
    }
  });
}

// ---------- Import from Excel

const IMPORT_LABELS = { Buses: 'Buses', Entries: 'Service visits', 'Parts changed': 'Parts changed', 'Bus documents': 'Documents', Workshops: 'Workshops' };
const plural = (n, one, many) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

// What the Import page brings in: the bus records of a workbook (bills, parts, documents), or the fuel station's monthly statements
const importKindPicker = (kind) => `<div class="panel" style="margin-bottom:18px;padding:14px 16px"><div class="field" style="max-width:420px"><label for="imp-kind">What are you importing?</label><select id="imp-kind"><option value="records" ${kind === 'records' ? 'selected' : ''}>Bus records (bills, parts changed, documents…)</option><option value="fuel" ${kind === 'fuel' ? 'selected' : ''}>Fuel expense (monthly fuel station statements)</option><option value="fees" ${kind === 'fees' ? 'selected' : ''}>Fee collection (bus fee receipts)</option><option value="students" ${kind === 'students' ? 'selected' : ''}>New students (admissions)</option><option value="left" ${kind === 'left' ? 'selected' : ''}>Students who left</option><option value="salary" ${kind === 'salary' ? 'selected' : ''}>Driver and cleaner salary (monthly)</option></select></div>
  <p class="hint" style="margin:12px 0 0;max-width:760px"><b>Duplicate check.</b> ${{
    records: 'A repair or service visit that is already in the app (the same Entry ID, or the same bus, date, kind, system, problem, bill number and amount) is skipped, and so are its parts. A bus already in the app is skipped. Loading the same file twice does not add anything twice.',
    fuel: 'A fuel bill is skipped when the same bill number is already in the app for that bus, or when that bus already has a fill on the same day with the same litres and amount (for example one typed in by hand), or when the same bill is twice in the files. The same goes for oil, water and acid lines. Loading the same statement twice does not add anything twice. The skipped ones are listed below, with the reason.',
    students: 'A student whose admission number is already in the app is skipped, and so is the same admission number twice in the file. Nothing already in the app is changed, so a file with old and new students can be loaded safely. A student whose village is a stop of exactly one bus is put on that bus; the others wait for the office to place them.',
    fees: 'A payment already in the app is skipped: the same receipt number, student, term, amount and date. A student paying Term 1, Term 2 and Term 3 is not a duplicate, because the term is different, even when the amounts match. Fee income already entered earlier for that bus and day is also skipped, and so is the same payment appearing twice in the files.',
    left: 'A student is found by the admission number. One who is not in the app, or who was already marked as left, is skipped and listed below with the reason, and so is the same admission number twice in the file. Loading the same file twice changes nothing.',
    salary: 'An amount for a person and month that is already in the app is left as it is; a different amount for the same person and month is changed, and so is that bus\'s expense for the month. A bus month already booked with the same amount is not booked twice, so the same file can be loaded again safely.',
  }[kind]}</p></div>`;
const wireImportKind = () => $('#imp-kind').addEventListener('change', (e) => { if (e.target.value === 'fuel') viewImportFuel(); else if (e.target.value === 'fees') viewImportFees(); else if (e.target.value === 'students') viewImportStudents(); else if (e.target.value === 'left') viewImportLeft(); else if (e.target.value === 'salary') viewImportSalary(); else viewImport(); });

// Driver and cleaner salary: the school's salary sheet (BUS NO., BUSPLATE NO., Driver/Cleaner, NAME, April to March). Checked first, saved on "Import".
// Each amount is kept for the person and month, and each bus's month is booked as an expense (Driver / Cleaner weekly salary) that shows in the Income / Expense report.
async function viewImportSalary() {
  let file = null;
  main.innerHTML = `
    <div class="topbar"><div><h1>Import from Excel</h1><p class="sub">Bring in the records you already keep in an Excel file</p></div></div>
    ${importKindPicker('salary')}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>1. Choose the salary file</h2></div>
      <div class="busform">
        <div class="drop" id="sal-drop">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
          <b>Drop the salary file here</b>
          <div class="row"><label class="btn ghost" for="sal-file" style="cursor:pointer">Choose a file</label></div>
          <input type="file" id="sal-file" accept=".xlsx" hidden>
          <span class="hint" id="sal-name">Nothing is saved until you confirm in step 2.</span>
        </div>
        <div style="grid-column:1/-1"><b>Sample template</b> <a href="/api/import/salary/template" download>Download the sample file (.xlsx)</a></div>
        <p class="hint" style="grid-column:1/-1;margin:0">The first row is the title with the year (<b>SALARY DETAILS 2026-27</b>). The columns are: <b>BUS NO., BUSPLATE NO., (Driver or Cleaner), NAME</b>, then one column for each month from <b>April</b> to <b>March</b>. A month with no amount (or in the future) is left out. A person is found by name and bus; one not found is added as a new driver or cleaner on that bus.</p>
      </div>
    </div>
    <div id="sal-result"></div>
    <div id="sal-have"></div>`;
  wireImportKind();
  const result = $('#sal-result');
  const send = (commit) => { const body = new FormData(); body.append('file', file); body.append('commit', commit ? '1' : '0'); return api('/api/import/salary', { method: 'POST', body }); };
  const showHave = async () => {
    try {
      const s = await api('/api/staff/salary');
      $('#sal-have').innerHTML = `<div class="panel report-panel"><div class="panel-h"><h2>Salary in the app · ${s.year}-${String(s.year + 1).slice(2)}</h2><span class="hint">${s.rows.length ? `${s.rows.length} people · ${inr(s.total)} · ` : ''}<a href="#drivers/salary!${s.year}">See each person under Drivers &amp; cleaners → Salary</a></span></div>
        ${s.rows.length ? `<div class="tbl-wrap"><table><thead><tr><th>Month</th>${s.months.map((m) => `<th class="num">${esc(m.label.split(' ')[0].slice(0, 3))}</th>`).join('')}<th class="num">Total</th></tr></thead><tbody><tr><td>Salary</td>${s.months.map((m) => `<td class="num mono">${s.month_totals[m.key] ? inr(s.month_totals[m.key]) : '—'}</td>`).join('')}<td class="num mono"><b>${inr(s.total)}</b></td></tr></tbody></table></div>` : '<p class="hint" style="padding:12px 16px">No salary has been loaded yet.</p>'}</div>`;
    } catch { $('#sal-have').innerHTML = ''; }
  };
  showHave();
  async function check() {
    $('#sal-name').textContent = file ? file.name : 'Nothing chosen yet';
    if (!file) { result.innerHTML = ''; return; }
    result.innerHTML = '<p class="loading">Reading the file…</p>';
    try { render(await send(false)); } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }
  function render(p) {
    const s = p.summary;
    result.innerHTML = `<div class="panel">
      <div class="panel-h"><h2>2. Check, then import</h2></div>
      <div style="padding:14px 16px"><b style="font-size:16px">${s.people ? `Ready to load ${plural(s.months, 'monthly amount', 'monthly amounts')} of ${plural(s.people, 'person', 'people')}` : 'No salary rows found'}</b>
        <span class="hint"> · year ${p.year}-${String(p.year + 1).slice(2)} · ${inr(s.total)} (drivers ${inr(s.drivers)}, cleaners ${inr(s.cleaners)}) · ${s.matched} found in the app${s.new ? `, <b>${s.new} new</b> to be added` : ''}${s.skipped_future ? ` · ${s.skipped_future} future months left out` : ''}${p.problems.length ? ` · <span style="color:var(--warn)">${p.problems.length} rows not loaded</span>` : ''}</span>
        <p class="hint" style="margin:6px 0 0">An amount already in the app is left as it is; a different amount for the same person and month is changed, and so is that bus's expense for the month.</p></div>
      ${p.people.length ? `<div class="tbl-wrap"><table><thead><tr><th>Role</th><th>Name in the file</th><th>Found in the app as</th><th>Bus</th><th class="num">Months</th><th class="num">Total</th></tr></thead><tbody>${p.people.map((x) => `<tr><td>${esc(x.role)}</td><td>${esc(x.name)}</td><td>${x.staff_id ? esc(x.staff_name) : '<b style="color:var(--warn)">New person</b>'}</td><td>${x.bus ? esc(busName(x.bus)) : '—'}</td><td class="num mono">${x.months.length}</td><td class="num mono">${inr(x.total)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${p.problems.length ? `<details style="padding:12px 16px" open><summary><b>Not loaded (${p.problems.length})</b></summary><div class="tbl-wrap"><table><thead><tr><th>Where</th><th>Name</th><th>Why</th></tr></thead><tbody>${p.problems.map((x) => `<tr><td class="mono">row ${x.row}</td><td>${esc(x.name)}</td><td>${esc(x.why)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      <div class="btns" style="padding:0 16px 16px"><button class="btn" id="sal-go" type="button"${s.people ? '' : ' disabled'}>Import the salary</button> <button class="btn ghost" id="sal-other" type="button">Choose a different file</button></div>
    </div>`;
    $('#sal-other').addEventListener('click', () => $('#sal-file').click());
    $('#sal-go').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Importing…';
      try {
        const d = await send(true);
        result.innerHTML = `<div class="panel" style="padding:18px 16px"><b style="font-size:16px">Salary imported.</b>
          <p class="hint">${d.added} amounts added, ${d.changed} changed, ${d.same} already there${d.people_added ? ` · ${plural(d.people_added, 'new person', 'new people')} added` : ''}. Bus expenses: ${d.expenses_added} added, ${d.expenses_changed} changed, ${d.expenses_same} already there.${d.expenses_conflicts.length ? ` <b style="color:var(--warn)">${d.expenses_conflicts.length} bus months were not changed because the app already has a different salary expense for them:</b> ${d.expenses_conflicts.slice(0, 8).map((c) => `${esc(busName(c.bus_no))} ${esc(c.date.slice(0, 7))} (in the app ${inr(c.in_app)}, in the file ${inr(c.in_file)})`).join('; ')}${d.expenses_conflicts.length > 8 ? '…' : ''}. Check them in the Income / Expense report.` : ''}
          They show in the <a href="#monthlyyearlyreport">Income / Expense report</a> and, for each person, under <a href="#drivers/salary!${p.year}">Drivers &amp; cleaners → Salary</a>.</p>
          <div class="btns"><button class="btn ghost" type="button" id="sal-again">Import another file</button></div></div>`;
        $('#sal-again').addEventListener('click', () => viewImportSalary());
        showHave();
      } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
    });
  }
  const pick = (list) => { file = [...list].find((f) => /\.xlsx$/i.test(f.name)) || null; check(); };
  $('#sal-file').addEventListener('change', (e) => pick(e.target.files));
  const drop = $('#sal-drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files));
}

// Students who left: Sl, Student Name, Admn No, Class - Sec, Left Date, Reason. Checked first, saved on "Import". They leave every list and count, and stay in the Detailed student report.
async function viewImportLeft() {
  let file = null;
  main.innerHTML = `
    <div class="topbar"><div><h1>Import from Excel</h1><p class="sub">Bring in the records you already keep in an Excel file</p></div></div>
    ${importKindPicker('left')}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>1. Choose the file of the students who left</h2></div>
      <div class="busform">
        <div class="drop" id="lft-drop">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
          <b>Drop the file here</b>
          <div class="row"><label class="btn ghost" for="lft-file" style="cursor:pointer">Choose a file</label></div>
          <input type="file" id="lft-file" accept=".xlsx" hidden>
          <span class="hint" id="lft-name">Nothing is saved until you confirm in step 2.</span>
        </div>
        <div style="grid-column:1/-1"><b>Sample template</b> <a href="/api/import/left/template" download>Download the sample file (.xlsx)</a></div>
        <p class="hint" style="grid-column:1/-1;margin:0">The columns are: <b>Sl, Student Name, Admn No, Class - Sec, Left Date, Reason</b>. The student is found by the <b>admission number</b>. Left Date (like 15/08/2026, day first) and Reason are optional: without a date, today is used. The academic year the student left in (April to March) is worked out from the date.</p>
      </div>
    </div>
    <div id="lft-result"></div>
    <div id="lft-have"></div>`;
  wireImportKind();
  const result = $('#lft-result');
  const send = (commit) => { const body = new FormData(); body.append('file', file); body.append('commit', commit ? '1' : '0'); return api('/api/import/left', { method: 'POST', body }); };
  const showHave = async () => {
    try {
      const list = await api('/api/students/left');
      const years = [...new Set(list.map((x) => x.left_year))].sort().reverse();
      $('#lft-have').innerHTML = `<div class="panel report-panel"><div class="panel-h"><h2>Students who left · ${list.length}</h2><span class="hint">${years.map((y) => `${y}: ${list.filter((x) => x.left_year === y).length}`).join(' · ')}${list.length ? ' · ' : ''}<a href="#studentdetail/Left">See them in the Detailed student report</a></span></div>
        ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Student</th><th>Admission no</th><th>Class</th><th>Village</th><th>Bus</th><th>Left on</th><th>Year</th><th>Reason</th></tr></thead><tbody>${list.map((x) => `<tr><td><b>${esc(x.name)}</b></td><td class="mono">${esc(x.admission_no)}</td><td>${esc(x.class_sec || '—')}</td><td>${esc(x.village || '—')}</td><td>${x.bus_no ? esc(busName(x.bus_no)) : '—'}</td><td>${fullDate(x.left_date)}</td><td>${esc(x.left_year)}</td><td>${esc(x.reason || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint" style="padding:12px 16px">No student has been marked as left yet.</p>'}</div>`;
    } catch { $('#lft-have').innerHTML = ''; }
  };
  showHave();
  async function check() {
    $('#lft-name').textContent = file ? file.name : 'Nothing chosen yet';
    if (!file) { result.innerHTML = ''; return; }
    result.innerHTML = '<p class="loading">Reading the file…</p>';
    try { render(await send(false)); } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }
  function render(p) {
    const s = p.summary;
    const rows = (list, why) => list.map((x) => `<tr><td class="mono">row ${x.row}</td><td>${esc(x.name)}</td><td class="mono">${esc(x.admission_no)}</td><td>${esc(x.class_sec)}</td><td>${why ? esc(x.why) : `${fullDate(x.left_date)}${x.reason ? ` · ${esc(x.reason)}` : ''}${x.note ? `<div class="hint" style="color:var(--warn)">${esc(x.note)}</div>` : ''}`}</td></tr>`).join('');
    const head = (last) => `<thead><tr><th>Where</th><th>Student</th><th>Admission no</th><th>Class</th><th>${last}</th></tr></thead>`;
    result.innerHTML = `<div class="panel">
      <div class="panel-h"><h2>2. Check, then import</h2></div>
      <div style="padding:14px 16px"><b style="font-size:16px">${s.leaving ? `Ready to mark ${plural(s.leaving, 'student', 'students')} as left` : 'Nobody to mark as left'}</b>
        <span class="hint"> · ${s.skipped} skipped${s.problems ? ` · <span style="color:var(--warn)">${s.problems} not found or with a problem</span>` : ''}</span>
        <p class="hint" style="margin:6px 0 0">They leave the bus lists, the fee status and the student counts, and stay in the Detailed student report with the date and year they left.</p></div>
      ${p.students.length ? `<details style="padding:12px 16px" open><summary><b>The students who left (${p.students.length})</b></summary><div class="tbl-wrap"><table>${head('Left on · reason')}<tbody>${rows(p.students, false)}</tbody></table></div></details>` : ''}
      ${p.skipped.length ? `<details style="padding:12px 16px"><summary><b>Skipped (${p.skipped.length})</b></summary><div class="tbl-wrap"><table>${head('Why')}<tbody>${rows(p.skipped, true)}</tbody></table></div></details>` : ''}
      ${p.problems.length ? `<details style="padding:12px 16px" open><summary><b>Not loaded (${p.problems.length})</b></summary><div class="tbl-wrap"><table>${head('Why')}<tbody>${rows(p.problems, true)}</tbody></table></div></details>` : ''}
      <div class="btns" style="padding:0 16px 16px"><button class="btn" id="lft-go" type="button"${s.leaving ? '' : ' disabled'}>Mark ${s.leaving ? plural(s.leaving, 'student', 'students') : ''} as left</button> <button class="btn ghost" id="lft-other" type="button">Choose a different file</button></div>
    </div>`;
    $('#lft-other').addEventListener('click', () => $('#lft-file').click());
    $('#lft-go').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Saving…';
      try {
        const d = await send(true);
        listsCache = null; listsAge = 0;
        result.innerHTML = `<div class="panel" style="padding:18px 16px"><b style="font-size:16px">${plural(d.marked, 'student', 'students')} marked as left.</b>
          <p class="hint">They are out of the bus lists and counts now. See them in the <a href="#studentdetail/Left">Detailed student report</a>.</p>
          <div class="btns"><button class="btn ghost" type="button" id="lft-again">Import another file</button></div></div>`;
        $('#lft-again').addEventListener('click', () => viewImportLeft());
        showHave();
      } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
    });
  }
  const pick = (list) => { file = [...list].find((f) => /\.xlsx$/i.test(f.name)) || null; check(); };
  $('#lft-file').addEventListener('change', (e) => pick(e.target.files));
  const drop = $('#lft-drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files));
}

// Fee collection: the school's fee receipt report (the MAY (3-10) Bus fees collection report layout). Checked first, saved on "Import".
// A payment already in the app (same receipt, student, term and amount) is skipped; paying term 1, 2 and 3 is not a duplicate.
function viewImportFees() {
  let files = [];
  main.innerHTML = `
    <div class="topbar"><div><h1>Import from Excel</h1><p class="sub">Bring in the records you already keep in an Excel file</p></div></div>
    ${importKindPicker('fees')}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>1. Choose the fee collection report</h2></div>
      <div class="busform">
        <div class="drop" id="feimp-drop">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
          <b>Drop the fee collection report here</b>
          <div class="row"><label class="btn ghost" for="feimp-files" style="cursor:pointer">Choose files</label></div>
          <input type="file" id="feimp-files" accept=".xlsx" multiple hidden>
          <span class="hint" id="feimp-names">Nothing is saved until you confirm in step 2.</span>
        </div>
        <div style="grid-column:1/-1"><b>Sample template</b> <a href="/api/import/fees/template" download>Download the sample file (.xlsx)</a></div>
        <p class="hint" style="grid-column:1/-1;margin:0">The columns are: <b>SL, ReceiptNo, ReceiptDate, Name, Admnno, Class-Sec, Payment Mode, BUS FEES I, BUS FEES II, BUS FEES III, Total</b> (like the MAY (3-10) Bus fees collection report). Dates are day/month/year. Put each term's amount in its own column and "-" where there is none. Each amount is saved as Fees collected on the student's bus, on the receipt date. A payment already in the app is skipped, so the same file can be loaded twice; a student paying term 1, 2 and 3 is not counted as a duplicate.</p>
      </div>
    </div>
    <div id="feimp-result"></div>`;
  wireImportKind();
  const result = $('#feimp-result');
  const send = (commit) => { const body = new FormData(); files.forEach((f) => body.append('files', f)); body.append('commit', commit ? '1' : '0'); return api('/api/import/fees', { method: 'POST', body }); };
  const csv = (skipped) => {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const text = ['File,Row,Receipt no,Date,Student,Admission no,Class,Term,Amount,Why it was not loaded', ...skipped.map((s) => [s.file, s.row, s.receipt, s.date, s.name, s.adm, s.cls, s.term, s.amount, s.reason].map(q).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = 'Fee payments not loaded.csv';
    a.click();
  };
  async function check() {
    $('#feimp-names').textContent = files.map((f) => f.name).join(', ') || 'Nothing chosen yet';
    if (!files.length && !km) { result.innerHTML = ''; return; }
    result.innerHTML = '<p class="loading">Reading the files…</p>';
    try { render(await send(false)); } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }
  function render(p) {
    const s = p.summary;
    const fileRows = p.files.map((f) => `<tr><td><b>${esc(f.name)}</b></td><td class="mono">${f.rows}</td><td class="mono">${inr(f.total)}</td><td class="mono">${f.sheet_total === null ? '<span class="hint">not found</span>' : inr(f.sheet_total)}</td><td>${f.problem ? `<span style="color:var(--crit)">${esc(f.problem)}</span>` : ''}</td></tr>`).join('');
    const busRows = s.per_bus.map((b) => `<tr><td>${esc(busName(b.bus_no))}</td><td class="mono">${b.payments}</td><td class="mono">${inr(b.amount)}</td></tr>`).join('');
    const line = (x, why) => `<tr><td>${esc(x.file)} · row ${x.row}</td><td class="mono">${esc(x.receipt)}</td><td>${fullDate(x.date)}</td><td>${esc(x.name)} <span class="hint">${esc(x.adm)}</span></td><td>${esc(x.term)}</td><td class="mono">${inr(x.amount)}</td><td>${esc(why)}</td></tr>`;
    const head = '<thead><tr><th>Where</th><th>Receipt</th><th>Date</th><th>Student</th><th>Term</th><th>Amount</th><th>Why</th></tr></thead>';
    result.innerHTML = `<div class="panel">
      <div class="panel-h"><h2>2. Check, then import</h2></div>
      <div style="padding:14px 16px"><b style="font-size:16px">${s.new ? `Ready to import ${plural(s.new, 'payment', 'payments')} (${inr(s.new_amount)})` : 'Nothing new to import'}</b>
        <span class="hint"> · ${s.already} already in the app and skipped${s.skipped ? ` · <span style="color:var(--warn)">${s.skipped} not loaded</span>` : ''}</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>File</th><th>Payments</th><th>Total of the rows</th><th>The sheet's total</th><th></th></tr></thead><tbody>${fileRows}</tbody></table></div>
      ${s.per_bus.length ? `<div class="tbl-wrap" style="margin-top:12px"><table><thead><tr><th>Bus</th><th>New payments</th><th>Amount</th></tr></thead><tbody>${busRows}</tbody></table></div>` : ''}
      ${p.already.length ? `<details style="padding:12px 16px"><summary><b>Already in the app (${p.already.length})</b> <span class="hint">· skipped, so nothing is entered twice</span></summary><div class="tbl-wrap"><table>${head}<tbody>${p.already.map((x) => line(x, x.why)).join('')}</tbody></table></div></details>` : ''}
      ${p.skipped.length ? `<details style="padding:12px 16px" open><summary><b>Not loaded (${p.skipped.length})</b> <span class="hint">· follow these up</span> <button class="btn ghost" type="button" id="feimp-csv" style="margin-left:8px">Download as CSV</button></summary><div class="tbl-wrap"><table>${head}<tbody>${p.skipped.map((x) => line(x, x.reason)).join('')}</tbody></table></div></details>` : ''}
      <div class="btns" style="padding:0 16px 16px"><button class="btn" id="feimp-go" type="button"${s.new ? '' : ' disabled'}>Import ${s.new ? plural(s.new, 'payment', 'payments') : ''}</button> <button class="btn ghost" id="feimp-other" type="button">Choose different files</button></div>
    </div>`;
    $('#feimp-csv')?.addEventListener('click', (e) => { e.preventDefault(); csv(p.skipped); });
    $('#feimp-other').addEventListener('click', () => $('#feimp-files').click());
    $('#feimp-go').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Importing…';
      try {
        const done = await send(true);
        listsCache = null; listsAge = 0;
        result.innerHTML = `<div class="panel" style="padding:18px 16px"><b style="font-size:16px">Imported ${plural(done.added, 'payment', 'payments')}.</b>
          ${done.failed.length ? `<div class="error" style="margin-top:10px"><b>${done.failed.length} could not be saved:</b><ul style="margin:6px 0 0;padding-left:18px">${done.failed.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
          <p class="hint">The payments are on each bus's Fees collected tab, and count as income in the Income / Expense report.</p>
          <div class="btns"><button class="btn ghost" type="button" id="feimp-again">Import more files</button></div></div>`;
        $('#feimp-again').addEventListener('click', () => viewImportFees());
      } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
    });
  }
  const pick = (list) => { files = [...list].filter((f) => /\.xlsx$/i.test(f.name)); check(); };
  $('#feimp-files').addEventListener('change', (e) => pick(e.target.files));
  const drop = $('#feimp-drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files));
}

// New students: an Excel file shaped like the bus pass list (Sl, Student Name, Admn No, Class - Sec, Route). Checked first, saved on "Import".
function viewImportStudents() {
  let file = null;
  main.innerHTML = `
    <div class="topbar"><div><h1>Import from Excel</h1><p class="sub">Bring in the records you already keep in an Excel file</p></div></div>
    ${importKindPicker('students')}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>1. Choose the students file</h2></div>
      <div class="busform">
        <div class="drop" id="simp-drop">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
          <b>Drop the students file here</b>
          <div class="row"><label class="btn ghost" for="simp-file" style="cursor:pointer">Choose a file</label></div>
          <input type="file" id="simp-file" accept=".xlsx" hidden>
          <span class="hint" id="simp-name">Nothing is saved until you confirm in step 2.</span>
        </div>
        <div style="grid-column:1/-1"><b>Sample template</b> <a href="/api/import/students/template" download>Download the sample file (.xlsx)</a></div>
        <p class="hint" style="grid-column:1/-1;margin:0">The columns are: <b>Sl, Student Name, Admn No, Class - Sec, Route</b> (like the bus pass students list). Write the class as <b>LKG - A</b>, <b>UKG - A</b>, <b>I - B</b> … <b>XII - A</b>; LKG and UKG students are counted as KG (no fee). The Route is the student's village.</p>
      </div>
    </div>
    <div id="simp-result"></div>`;
  wireImportKind();
  const result = $('#simp-result');
  const send = (commit) => { const body = new FormData(); body.append('file', file); body.append('commit', commit ? '1' : '0'); return api('/api/import/students', { method: 'POST', body }); };
  async function check() {
    $('#simp-name').textContent = file ? file.name : 'Nothing chosen yet';
    if (!file) { result.innerHTML = ''; return; }
    result.innerHTML = '<p class="loading">Reading the file…</p>';
    try { render(await send(false)); } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }
  function render(p) {
    const s = p.summary;
    const rows = (list, why) => list.map((x) => `<tr><td class="mono">row ${x.row}</td><td>${esc(x.name)}</td><td class="mono">${esc(x.admission_no)}</td><td>${esc(x.class_sec)}</td><td>${esc(x.village)}</td><td>${esc(why ? x.why : x.bus_no ? busName(x.bus_no) : 'No bus yet')}</td></tr>`).join('');
    const head = (last) => `<thead><tr><th>Where</th><th>Student</th><th>Admission no</th><th>Class</th><th>Village</th><th>${last}</th></tr></thead>`;
    result.innerHTML = `<div class="panel">
      <div class="panel-h"><h2>2. Check, then import</h2></div>
      <div style="padding:14px 16px"><b style="font-size:16px">${s.new ? `Ready to add ${plural(s.new, 'student', 'students')}` : 'Nothing new to import'}</b>
        <span class="hint"> · ${s.on_a_bus} on a bus, ${s.no_bus} with no bus yet · ${s.already} already in the app and skipped${s.problems ? ` · <span style="color:var(--warn)">${s.problems} rows have a problem</span>` : ''}</span></div>
      ${s.per_bus.length ? `<div class="tbl-wrap"><table><thead><tr><th>Bus</th><th>New students</th></tr></thead><tbody>${s.per_bus.map((b) => `<tr><td>${esc(busName(b.bus_no))}</td><td class="mono">${b.count}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${p.students.length ? `<details style="padding:12px 16px"><summary><b>The new students (${p.students.length})</b></summary><div class="tbl-wrap"><table>${head('Bus')}<tbody>${rows(p.students, false)}</tbody></table></div></details>` : ''}
      ${p.already.length ? `<details style="padding:12px 16px"><summary><b>Already in the app (${p.already.length})</b> <span class="hint">· skipped</span></summary><div class="tbl-wrap"><table>${head('Why')}<tbody>${rows(p.already, true)}</tbody></table></div></details>` : ''}
      ${p.problems.length ? `<details style="padding:12px 16px" open><summary><b>Not loaded (${p.problems.length})</b></summary><div class="tbl-wrap"><table>${head('Why')}<tbody>${rows(p.problems, true)}</tbody></table></div></details>` : ''}
      <div class="btns" style="padding:0 16px 16px"><button class="btn" id="simp-go" type="button"${s.new ? '' : ' disabled'}>Add ${s.new ? plural(s.new, 'student', 'students') : ''}</button> <button class="btn ghost" id="simp-other" type="button">Choose a different file</button></div>
    </div>`;
    $('#simp-other').addEventListener('click', () => $('#simp-file').click());
    $('#simp-go').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Adding…';
      try {
        const done = await send(true);
        listsCache = null; listsAge = 0;
        result.innerHTML = `<div class="panel" style="padding:18px 16px"><b style="font-size:16px">Added ${plural(done.added, 'student', 'students')}.</b>
          <p class="hint">${done.on_a_bus} on a bus. ${done.not_on_a_bus ? `${done.not_on_a_bus} have no bus yet: place them on the <a href="#attendance">Attendance page</a> (under Not on a bus yet).` : ''}</p>
          <div class="btns"><button class="btn ghost" type="button" id="simp-again">Import another file</button></div></div>`;
        $('#simp-again').addEventListener('click', () => viewImportStudents());
      } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
    });
  }
  const pick = (list) => { file = [...list].find((f) => /\.xlsx$/i.test(f.name)) || null; check(); };
  $('#simp-file').addEventListener('change', (e) => pick(e.target.files));
  const drop = $('#simp-drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files));
}

// Fuel expense: one or more monthly statements from the fuel station (MAY.xlsx, JUNE.xlsx…), optionally with the km sheet for the odometer readings.
// The files are read and checked first (nothing is saved); then "Import" saves them. A bill already in the app is skipped, so the same file can be loaded twice.
function viewImportFuel() {
  let files = [];
  let km = null;
  main.innerHTML = `
    <div class="topbar"><div><h1>Import from Excel</h1><p class="sub">Bring in the records you already keep in an Excel file</p></div></div>
    ${importKindPicker('fuel')}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>1. Choose the fuel statements</h2></div>
      <div class="busform">
        <div class="drop" id="fimp-drop">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
          <b>Drop the monthly statements here</b>
          <div class="row"><label class="btn ghost" for="fimp-files" style="cursor:pointer">Choose files</label></div>
          <input type="file" id="fimp-files" accept=".xlsx" multiple hidden>
          <span class="hint" id="fimp-names">One file for each month, for example MAY.xlsx and JUNE.xlsx. Nothing is saved until you confirm in step 2.</span>
        </div>
        <div style="grid-column:1/-1"><b>Sample templates</b> <a href="/api/import/fuel/statement-template" download>Fuel statement (.xlsx)</a> · <a href="/api/import/fuel/km-template" download>Km sheet (.xlsx)</a>
          <p class="hint" style="margin:4px 0 0"><b>Statement:</b> columns Sl.No, Date, Details, Debit and a Total row; the bus registration, fuel, rate and litres are read from the Details text, like <i>Cr.Bill:100, TN01AB1234, Diesel, Rate:100.35x50.00 lt/nos</i>. <b>Km sheet:</b> one block for each bus, starting with a line <i>VECHILE NO. &lt;registration&gt;</i>, then the headings <i>DATE, BILL NO., LITRE, QTY, OPENING K.M, CLOSING K.M</i> and one row for each fill. A fill is matched by bus, date and litres.</p></div>
        <div class="field full"><label for="fimp-km">Odometer sheet (optional)</label>
          <div><label class="btn ghost" for="fimp-km" style="cursor:pointer">Choose the km sheet</label> <span class="hint" id="fimp-kmname">Each fill is looked up here by bus, date and litres: the closing km becomes the odometer reading and the fill counts as a full tank. It also fills in the odometer of bills already in the app that have none: choose only the km sheet, with no statement, to add the readings to the bills already loaded.</span></div>
          <input type="file" id="fimp-km" accept=".xlsx" hidden></div>
        <p class="hint" style="grid-column:1/-1;margin:0">Each line of a statement reads like <b>Cr.Bill:19913, TN46AB2266, Petrol, Rate:101.57x38.9</b>: bill number, registration, fuel, price × litres. The bus is found from the registration. Lines that are not for a bus (cars, autos, cans) are listed, not loaded.</p>
      </div>
    </div>
    <div id="fimp-result"></div>`;
  wireImportKind();
  const result = $('#fimp-result');
  const names = $('#fimp-names');
  const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const send = (commit) => {
    const body = new FormData();
    files.forEach((f) => body.append('files', f));
    if (km) body.append('km', km);
    body.append('commit', commit ? '1' : '0');
    return api('/api/import/fuel', { method: 'POST', body });
  };
  // the lines not loaded, as a CSV file for the office to take to the staff
  const downloadSkipped = (skipped) => {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = ['File,Row,Date,Bill no,Litres,Amount,What is written,Why it was not loaded', ...skipped.map((k) => [k.file, k.row, k.date, k.bill, k.litres ?? '', k.amount, k.details, k.reason].map(q).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'Fuel lines not loaded.csv';
    a.click();
  };
  async function check() {
    names.textContent = files.map((f) => f.name).join(', ') || 'Nothing chosen yet';
    if (!files.length) { result.innerHTML = ''; return; }
    result.innerHTML = '<p class="loading">Reading the files…</p>';
    try { render(await send(false)); } catch (err) { result.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }
  function render(p) {
    const s = p.summary;
    const stRows = p.statements.map((f) => `<tr><td><b>${esc(f.name)}</b></td><td class="mono">${f.lines}</td><td class="mono">${inr(f.to_load)}</td><td class="mono">${f.not_loaded ? inr(f.not_loaded) : '—'}</td><td class="mono">${f.sheet_total === null ? '<span class="hint">not found</span>' : inr(f.sheet_total)}</td></tr>`).join('');
    const busRows = s.per_bus.map((b) => `<tr><td>${esc(busName(b.bus_no))}</td><td class="mono">${b.bills}</td><td class="mono">${money(b.litres)}</td><td class="mono">${inr(b.amount)}</td><td>${esc(b.fuels.join(' / '))}</td><td class="mono">${b.odometer || '—'}</td></tr>`).join('');
    const dupRows = (p.duplicates || []).map((d) => `<tr><td>${esc(d.file)} · row ${d.row}</td><td>${fullDate(d.date)}</td><td class="mono">${esc(d.bill)}</td><td>${esc(busName(d.bus))}</td><td>${esc(d.what)}</td><td class="num">${inr(d.amount)}</td><td>${esc(d.already)}${d.update ? '<div class="hint"><b>Odometer reading will be added</b> from the km sheet</div>' : ''}</td></tr>`).join('');
    const guessRows = p.guesses.map((g) => `<tr><td>${esc(g.file)} · row ${g.row}</td><td>${fullDate(g.date)}</td><td class="mono">${esc(g.bill)}</td><td>${esc(busName(g.bus))}</td><td>${esc(g.how)}</td><td class="hint">${esc(g.details.replace(/Rate:.*/i, '').trim())}</td></tr>`).join('');
    const skipRows = p.skipped.map((k) => `<tr><td>${esc(k.file)} · row ${k.row}</td><td>${fullDate(k.date)}</td><td class="mono">${esc(k.bill)}</td><td class="mono">${inr(k.amount)}</td><td>${esc(k.reason)}</td><td class="hint">${esc(k.details)}</td></tr>`).join('');
    const total = s.fuel_new + s.extras_new + (s.odometer_updates || 0);
    result.innerHTML = `<div class="panel">
      <div class="panel-h"><h2>2. Check, then import</h2></div>
      <div style="padding:14px 16px"><b style="font-size:16px">${total ? `Ready to import ${plural(s.fuel_new, 'fuel bill', 'fuel bills')} (${inr(s.amount_new)})${s.odometer_updates ? ` and add the odometer reading to ${plural(s.odometer_updates, 'bill already in the app', 'bills already in the app')}` : ''}${s.extras_new ? ` and ${plural(s.extras_new, 'oil or water line', 'oil and water lines')}` : ''}` : 'Nothing new to import'}</b>
        <span class="hint"> · ${s.fuel_already + s.extras_already} already in the app and skipped${s.km_sheet ? ` · ${s.odometer_found} odometer readings found${s.odometer_unusable ? `, ${s.odometer_unusable} matched but have no usable closing km` : ''}` : ''}${s.skipped ? ` · <span style="color:var(--warn)">${s.skipped} lines not loaded</span>` : ''}</span></div>
      ${p.statements.length ? `<div class="tbl-wrap"><table><thead><tr><th>Statement</th><th>Lines</th><th>To load</th><th>Not loaded</th><th>The sheet's total</th></tr></thead><tbody>${stRows}</tbody></table></div>` : ''}
      ${s.per_bus.length ? `<div class="tbl-wrap" style="margin-top:12px"><table><thead><tr><th>Bus</th><th>New bills</th><th>Litres</th><th>Amount</th><th>Fuel</th><th>Odometer readings</th></tr></thead><tbody>${busRows}</tbody></table></div>` : ''}
      ${(p.duplicates || []).length ? `<details style="padding:12px 16px"><summary><b>Already in the app (${p.duplicates.length})</b> <span class="hint">· skipped, so nothing is entered twice</span></summary><div class="tbl-wrap"><table><thead><tr><th>Where</th><th>Date</th><th>Bill</th><th>Bus</th><th>What</th><th>Amount</th><th>Why skipped</th></tr></thead><tbody>${dupRows}</tbody></table></div></details>` : ''}
      ${p.guesses.length ? `<details style="padding:12px 16px"><summary><b>Bus worked out from a typo or a hint (${p.guesses.length})</b> <span class="hint">· please glance at these</span></summary><div class="tbl-wrap"><table><thead><tr><th>Where</th><th>Date</th><th>Bill</th><th>Bus</th><th>How</th><th>As written</th></tr></thead><tbody>${guessRows}</tbody></table></div></details>` : ''}
      ${p.skipped.length ? `<details style="padding:12px 16px" ${p.skipped.length <= 12 ? 'open' : ''}><summary><b>Not loaded (${p.skipped.length})</b> <span class="hint">· not for a bus here, or unclear: ask the staff</span></summary><div class="tbl-wrap"><table><thead><tr><th>Where</th><th>Date</th><th>Bill</th><th>Amount</th><th>Why</th><th>As written</th></tr></thead><tbody>${skipRows}</tbody></table></div><p style="margin:8px 0 0"><button class="btn ghost" type="button" id="fimp-csv">Download this list (CSV)</button></p></details>` : ''}
      <div class="btns" style="padding:0 16px 16px"><button class="btn" id="fimp-go" type="button"${total ? '' : ' disabled'}>Import ${total ? plural(total, 'record', 'records') : ''}</button> <button class="btn ghost" id="fimp-other" type="button">Choose different files</button></div>
    </div>`;
    $('#fimp-csv')?.addEventListener('click', () => downloadSkipped(p.skipped));
    $('#fimp-other').addEventListener('click', () => $('#fimp-files').click());
    $('#fimp-go').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Importing…';
      try {
        const done = await send(true);
        listsCache = null; listsAge = 0;
        result.innerHTML = `<div class="panel" style="padding:18px 16px"><b style="font-size:16px">Imported ${plural(done.added, 'record', 'records')}${done.updated ? ` and added the odometer reading to ${plural(done.updated, 'bill already in the app', 'bills already in the app')}` : ''}.</b>
          ${done.failed.length ? `<div class="error" style="margin-top:10px"><b>${done.failed.length} could not be saved:</b><ul style="margin:6px 0 0;padding-left:18px">${done.failed.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
          ${(() => { const need = p.summary.per_bus.map((b) => ({ ...b, missing: b.bills - b.odometer })).filter((b) => b.missing > 0);
            return need.length ? `<div class="notice-warn" role="status" style="margin-top:12px"><b>Next: add the odometer reading to the new fuel bills.</b> The statements have no odometer reading, so mileage cannot be worked out until it is added. Open each bus's <b>Fuel expense</b> tab, press <b>Add</b> beside the blank odometer, enter the reading and tick <b>Full tank</b> if the tank was filled to the top.
              <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px">${need.map((b) => `<a class="btn ghost" href="#bus/${encodeURIComponent(`${b.bus_no}!fuel`)}">${esc(busName(b.bus_no))} · ${b.missing} bill${b.missing === 1 ? '' : 's'} to update</a>`).join('')}</div></div>` : ''; })()}
          <p class="hint">The fuel records are on each bus's Fuel expense tab, and in the Fuel &amp; mileage report and the Income / Expense report.</p>
          ${p.skipped.length ? '<p><button class="btn ghost" type="button" id="fimp-csv2">Download the list of lines not loaded (CSV)</button></p>' : ''}
          <div class="btns"><button class="btn ghost" type="button" id="fimp-again">Import more files</button></div></div>`;
        $('#fimp-csv2')?.addEventListener('click', () => downloadSkipped(p.skipped));
        $('#fimp-again').addEventListener('click', () => viewImportFuel());
      } catch (err) {
        result.innerHTML = `<div class="error">${esc(err.message)}</div>`;
      }
    });
  }
  const pick = (list) => { files = [...list].filter((f) => /\.xlsx$/i.test(f.name)); check(); };
  $('#fimp-files').addEventListener('change', (e) => pick(e.target.files));
  $('#fimp-km').addEventListener('change', (e) => { km = e.target.files[0] || null; if (km) check(); $('#fimp-kmname').textContent = km ? km.name : 'Each fill is looked up here by bus, date and litres: the closing km becomes the odometer reading and the fill counts as a full tank. It also fills in the odometer of bills already in the app that have none: choose only the km sheet, with no statement, to add the readings to the bills already loaded.'; if (files.length) check(); });
  const drop = $('#fimp-drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files));
}

function viewImport() {
  let file = null;
  main.innerHTML = `
    <div class="topbar"><div><h1>Import from Excel</h1><p class="sub">Bring in the records you already keep in an Excel file</p></div></div>
    ${importKindPicker('records')}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>1. Choose your Excel file</h2></div>
      <div class="busform">
        <div class="drop" id="imp-drop">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>
          <b>Drop your .xlsx file here</b>
          <div class="row"><label class="btn ghost" for="imp-file" style="cursor:pointer">Choose a file</label></div>
          <input type="file" id="imp-file" accept=".xlsx" hidden>
          <span class="hint" id="imp-name">Nothing is saved until you confirm in step 2.</span>
        </div>
        <p class="hint" style="grid-column:1/-1;margin:0">The logbook reads sheets with headings such as <b>Date, Bus No, Work Done, Garage, Amount</b>. Dates like 18/10/${new Date().getFullYear()} are read day first. If your sheet looks different, <a href="/api/import/template">download the template</a> and copy your records into it.</p>
      </div>
    </div>
    <div id="imp-result"></div>`;

  wireImportKind();
  const result = $('#imp-result');
  const nameEl = $('#imp-name');
  const drop = $('#imp-drop');

  const send = (commit) => {
    const body = new FormData();
    body.append('file', file);
    body.append('commit', commit ? '1' : '0');
    return api('/api/import', { method: 'POST', body });
  };

  async function check() {
    nameEl.textContent = file.name;
    result.innerHTML = '<p class="loading">Reading the file…</p>';
    try {
      renderPreview(await send(false));
    } catch (err) {
      result.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  }

  function renderPreview(r) {
    const { add, skipped, errors } = r.totals;
    const rows = r.tabs.map((t) => `<tr>
      <td><b>${esc(IMPORT_LABELS[t.tab] || t.tab)}</b><br><span class="hint">from sheet "${esc(t.sheet)}"</span></td>
      <td class="mono">${t.found.toLocaleString('en-IN')}</td>
      <td class="mono"><b>${t.add.toLocaleString('en-IN')}</b></td>
      <td class="mono">${t.skipped.toLocaleString('en-IN')}</td>
      <td class="mono">${t.errorCount ? `<span style="color:var(--crit);font-weight:600">${t.errorCount.toLocaleString('en-IN')}</span>` : '0'}</td></tr>`).join('');
    const problems = r.tabs.filter((t) => t.errorCount).map((t) => `
      <div style="padding:12px 16px;border-top:1px solid var(--line)">
        <b>${esc(IMPORT_LABELS[t.tab] || t.tab)}: rows that cannot be imported</b>
        <ul style="margin:6px 0 0;padding-left:18px">${t.errors.map((e) => `<li>Row ${e.row}: ${esc(e.message)}</li>`).join('')}</ul>
        ${t.errorCount > t.errors.length ? `<p class="hint" style="margin:6px 0 0">…and ${t.errorCount - t.errors.length} more.</p>` : ''}
      </div>`).join('');

    result.innerHTML = `
      <div class="panel">
        <div class="panel-h"><h2>2. Check, then import</h2></div>
        ${r.tabs.length ? `
        <div style="padding:14px 16px">
          <b style="font-size:16px">${add ? `Ready to import ${plural(add, 'record', 'records')}` : 'Nothing new to import'}</b>
          <span class="hint"> · ${plural(skipped, 'record is', 'records are')} already in the logbook and will be skipped${errors ? ` · <span style="color:var(--crit)">${plural(errors, 'row has a problem', 'rows have problems')}</span>` : ''}</span>
        </div>
        <div class="tbl-wrap"><table>
          <thead><tr><th>What</th><th>Rows found</th><th>Will add</th><th>Already there</th><th>Problems</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>` : ''}
        ${r.notes.length ? `<div style="padding:12px 16px;border-top:1px solid var(--line)"><b>Please note</b><ul style="margin:6px 0 0;padding-left:18px">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
        ${problems}
        ${errors ? '<p class="hint" style="padding:0 16px">Rows with problems are left out. Fix them in Excel and import the file again: records already imported are skipped, so nothing is duplicated.</p>' : ''}
        ${r.ignoredSheets.length ? `<p class="hint" style="padding:0 16px">Sheets not used: ${r.ignoredSheets.map((n) => `"${esc(n)}"`).join(', ')}.</p>` : ''}
        <div class="btns" style="padding:0 16px 16px">
          <button class="btn" id="imp-go" type="button"${add ? '' : ' disabled'}>Import ${add ? plural(add, 'record', 'records') : ''}</button>
          <button class="btn ghost" id="imp-other" type="button">Choose a different file</button>
        </div>
      </div>`;
    $('#imp-other').addEventListener('click', () => $('#imp-file').click());
    $('#imp-go').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = 'Importing…';
      try {
        const done = await send(true);
        listsCache = null; listsAge = 0;
        result.innerHTML = `<div class="panel" style="padding:18px 16px">
          <b style="font-size:16px">Imported ${plural(done.totals.add, 'record', 'records')} from ${esc(done.file)}.</b>
          <p class="hint">Your fleet and bus histories now include them.</p>
          <div class="btns"><button class="btn" data-go="#fleet">Open the fleet</button><button class="btn ghost" data-go="#buses">See the buses</button></div></div>`;
        nameEl.textContent = 'Nothing is saved until you confirm in step 2.';
        toast('Import finished.');
      } catch (err) {
        ev.target.disabled = false;
        ev.target.textContent = 'Try again';
        result.insertAdjacentHTML('afterbegin', `<div class="error" style="margin-bottom:12px">${esc(err.message)}</div>`);
      }
    });
  }

  const pick = (f) => {
    if (!f) return;
    file = f;
    check();
  };
  $('#imp-file').addEventListener('change', (e) => { pick(e.target.files[0]); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));
}

accountReady.then(router); // the pages depend on the signed-in role
