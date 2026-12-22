// Drivers and cleaners: who they are (joining and leaving dates, salary, beta per day), which bus each one is on (a regular driver or cleaner, or a substitute for some days),
// their attendance (marked by hand, or by itself when a driver presses START in the Drive page) and the weekly beta: days present x beta per day.

import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { UserError } from './ai.js';

export const ROLES = ['Driver', 'Cleaner', 'Casual leave driver']; // a casual leave driver covers a bus when its driver is away: always a substitute, for the days given
const roleOrder = (r) => ROLES.indexOf(r);
export const STATUSES = ['Present', 'Half day', 'Absent'];
const DAY = 86400000;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
// the Monday of the week a date is in
export const mondayOf = (d) => { const day = new Date(`${d}T00:00:00Z`).getUTCDay(); return addDays(d, -((day + 6) % 7)); };
const num = (v, label) => {
  const raw = String(v ?? '').trim();
  if (raw === '') return '';
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 10000000) throw new UserError(`${label} must be an amount in rupees.`);
  return Math.round(n * 100) / 100;
};
const day = (v, label) => { const d = String(v ?? '').trim(); if (d && !isDate(d)) throw new UserError(`${label} must be a date.`); return d; };
const live = (rows) => rows.filter((r) => r.record_status !== 'Removed');

export function createStaff(storage, { user = '', now = () => new Date(), today = () => now().toLocaleDateString('en-CA') } = {}) {
  const stamp = () => now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const activeOn = (a, d) => a.from_date <= d && (!a.to_date || a.to_date >= d);

  // The driver and cleaner name shown on a bus follow its regular allocation of today (a bus with none keeps the name it has).
  function syncBusNames(tx) {
    const t = today();
    const people = new Map(live(tx.read('Staff')).map((s) => [s.staff_id, s]));
    const names = new Map(); // bus|field -> the names (a bus can have more than one cleaner)
    for (const a of live(tx.read('Staff allocations'))) {
      const s = people.get(a.staff_id);
      if (a.kind !== 'Regular' || !s || !activeOn(a, t) || (s.left_date && s.left_date <= t)) continue;
      const k = `${a.bus_no}|${s.role === 'Driver' ? 'driver_name' : 'cleaner_name'}`;
      names.set(k, [...(names.get(k) || []), s.name]);
    }
    for (const [k, list] of names) {
      const [bus_no, field] = k.split('|');
      const value = list.join(', ');
      const bus = tx.read('Buses').find((b) => b.bus_no === bus_no);
      if (bus && bus[field] !== value) tx.update('Buses', (b) => b.bus_no === bus_no, { [field]: value });
    }
  }

  async function getStaff() {
    const [people, allocations, buses] = await Promise.all([storage.read('Staff'), storage.read('Staff allocations'), storage.read('Buses')]);
    const t = today();
    const staff = live(people).filter((s) => s.staff_id).map((s) => {
      const mine = live(allocations).filter((a) => a.staff_id === s.staff_id).sort((a, z) => String(z.from_date).localeCompare(String(a.from_date)));
      const left = Boolean(s.left_date) && s.left_date <= t;
      return {
        staff_id: s.staff_id, name: s.name, role: s.role, phone: s.phone || '', licence_no: s.licence_no || '', licence_valid_until: s.licence_valid_until || '',
        salary: s.salary === '' || s.salary == null ? '' : Number(s.salary), beta: s.beta === '' || s.beta == null ? '' : Number(s.beta),
        joined_date: s.joined_date || '', left_date: s.left_date || '', user_id: s.user_id || '', notes: s.notes || '', status: left ? 'Left' : 'Working',
        buses_now: left ? [] : mine.filter((a) => activeOn(a, t)).map((a) => ({ bus_no: a.bus_no, kind: a.kind })),
        allocations: mine.map((a) => ({ allocation_id: a.allocation_id, bus_no: a.bus_no, from_date: a.from_date, to_date: a.to_date || '', kind: a.kind })),
        entered_by: s.entered_by || '', entered_at: s.entered_at || '',
      };
    }).sort((a, z) => (a.status === 'Left') - (z.status === 'Left') || roleOrder(a.role) - roleOrder(z.role) || a.name.localeCompare(z.name));
    return { staff, buses: buses.filter((b) => b.bus_no && b.active !== false).map((b) => b.bus_no).sort(), today: t };
  }

  // Adds a person, or (with staff_id) changes one. A leaving date ends their allocations on that day.
  async function saveStaff(input = {}) {
    const name = String(input.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (name.length < 2) throw new UserError('Enter the name.');
    const role = String(input.role ?? '').trim();
    if (!ROLES.includes(role)) throw new UserError('Choose Driver, Cleaner or Casual leave driver.');
    const f = {
      name, role, phone: String(input.phone ?? '').trim().slice(0, 30), licence_no: String(input.licence_no ?? '').trim().slice(0, 40), licence_valid_until: day(input.licence_valid_until, 'The licence date'),
      salary: num(input.salary, 'The salary'), beta: num(input.beta, 'The beta'), joined_date: day(input.joined_date, 'The joining date'), left_date: day(input.left_date, 'The leaving date'),
      user_id: String(input.user_id ?? '').trim().slice(0, 60), notes: String(input.notes ?? '').trim().slice(0, 200),
    };
    if (f.joined_date && f.left_date && f.left_date < f.joined_date) throw new UserError('The leaving date is before the joining date.');
    const id = String(input.staff_id ?? '').trim();
    const t = stamp();
    return storage.transact((tx) => {
      const rows = live(tx.read('Staff'));
      const cur = id ? rows.find((r) => r.staff_id === id) : null;
      if (id && !cur) throw new UserError('That person was not found.', 404);
      if (f.user_id) { const taken = rows.find((r) => r.user_id === f.user_id && r.staff_id !== id); if (taken) throw new UserError(`That app login is already linked to ${taken.name}.`); }
      const staff_id = cur ? cur.staff_id : `SF-${randomUUID().slice(0, 8)}`;
      const row = { staff_id, ...f, record_status: 'Active', entered_by: user, entered_at: t };
      if (cur) {
        const changed = Object.keys(f).filter((k) => String(cur[k] ?? '') !== String(f[k] ?? ''));
        if (changed.length) tx.update('Staff', (r) => r.staff_id === staff_id, row);
        for (const k of changed) tx.append('Change log', [{ timestamp: t, user, action: 'Edited', tab: 'Staff', record_id: name, field: k, old_value: String(cur[k] ?? ''), new_value: String(f[k] ?? '') }]);
      } else {
        tx.append('Staff', [row]);
        tx.append('Change log', [{ timestamp: t, user, action: 'Added', tab: 'Staff', record_id: name, field: '', old_value: '', new_value: `${role}${f.joined_date ? `, joined ${f.joined_date}` : ''}` }]);
      }
      if (f.left_date) { // they leave: what is still open ends that day
        tx.update('Staff allocations', (a) => a.staff_id === staff_id && a.record_status !== 'Removed' && (!a.to_date || a.to_date > f.left_date), { to_date: f.left_date });
      }
      syncBusNames(tx);
      return { staff_id, name, role };
    });
  }

  async function removeStaff(staffId) {
    const t = stamp();
    return storage.transact((tx) => {
      const cur = live(tx.read('Staff')).find((r) => r.staff_id === staffId);
      if (!cur) throw new UserError('That person was not found.', 404);
      tx.update('Staff', (r) => r.staff_id === staffId, { record_status: 'Removed' });
      tx.update('Staff allocations', (a) => a.staff_id === staffId, { record_status: 'Removed' });
      tx.append('Change log', [{ timestamp: t, user, action: 'Removed', tab: 'Staff', record_id: cur.name, field: '', old_value: cur.role, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // Puts a person on a bus from a date. A regular allocation replaces the person's earlier regular one and the bus's earlier regular driver (or cleaner) from that day;
  // a substitute covers a bus for the days given (from and to).
  async function allocate(input = {}) {
    const staff_id = String(input.staff_id ?? '').trim();
    const bus_no = String(input.bus_no ?? '').trim();
    const staffRole = (await storage.read('Staff')).find((s) => s.staff_id === String(input.staff_id ?? '').trim() && s.record_status !== 'Removed')?.role;
    const kind = input.kind === 'Substitute' || staffRole === 'Casual leave driver' ? 'Substitute' : 'Regular'; // a casual leave driver is only ever a substitute
    const from_date = day(input.from_date, 'The from date') || today();
    const to_date = day(input.to_date, 'The to date');
    if (kind === 'Substitute' && !to_date) throw new UserError('A substitute needs the last day too.');
    if (to_date && to_date < from_date) throw new UserError('The last day is before the first day.');
    const t = stamp();
    return storage.transact((tx) => {
      const person = live(tx.read('Staff')).find((s) => s.staff_id === staff_id);
      if (!person) throw new UserError('Choose the person.', 404);
      if (!tx.read('Buses').some((b) => b.bus_no === bus_no && b.active !== false)) throw new UserError('Choose an active bus.', 404);
      if (person.left_date && from_date > person.left_date) throw new UserError(`${person.name} left on ${person.left_date}.`);
      const all = live(tx.read('Staff allocations'));
      const people = new Map(live(tx.read('Staff')).map((s) => [s.staff_id, s]));
      if (kind === 'Regular') {
        // the same person, and (for a driver: a bus has one) the bus's earlier regular driver, stop the day before; a bus can have several cleaners at once
        const clash = all.filter((a) => a.kind === 'Regular' && (!a.to_date || a.to_date >= from_date) && (a.staff_id === staff_id || (person.role === 'Driver' && a.bus_no === bus_no && people.get(a.staff_id)?.role === 'Driver')));
        for (const a of clash) {
          if (a.from_date >= from_date) throw new UserError(`${people.get(a.staff_id)?.name || 'Someone'} is already on Bus ${a.bus_no} from ${a.from_date}. Remove that line first, or choose a later date.`);
          tx.update('Staff allocations', (r) => r.allocation_id === a.allocation_id, { to_date: addDays(from_date, -1) });
        }
      }
      const allocation_id = `SA-${randomUUID().slice(0, 8)}`;
      tx.append('Staff allocations', [{ allocation_id, staff_id, bus_no, from_date, to_date: to_date || '', kind, record_status: 'Active', entered_by: user, entered_at: t }]);
      tx.append('Change log', [{ timestamp: t, user, action: 'Added', tab: 'Staff allocations', record_id: person.name, field: kind, old_value: '', new_value: `Bus ${bus_no} from ${from_date}${to_date ? ` to ${to_date}` : ''}` }]);
      syncBusNames(tx);
      return { allocation_id };
    });
  }

  async function removeAllocation(allocationId) {
    const t = stamp();
    return storage.transact((tx) => {
      const a = live(tx.read('Staff allocations')).find((r) => r.allocation_id === allocationId);
      if (!a) throw new UserError('That line was not found.', 404);
      tx.update('Staff allocations', (r) => r.allocation_id === allocationId, { record_status: 'Removed' });
      const person = tx.read('Staff').find((s) => s.staff_id === a.staff_id);
      tx.append('Change log', [{ timestamp: t, user, action: 'Removed', tab: 'Staff allocations', record_id: person?.name || a.staff_id, field: a.kind, old_value: `Bus ${a.bus_no} from ${a.from_date}${a.to_date ? ` to ${a.to_date}` : ''}`, new_value: '' }]);
      return { removed: 1 };
    });
  }

  // Attendance by hand: status '' takes the mark away.
  async function setAttendance(input = {}) {
    const staff_id = String(input.staff_id ?? '').trim();
    const date = String(input.date ?? '').trim();
    const status = String(input.status ?? '').trim();
    if (!isDate(date) || date > today()) throw new UserError('Choose a date that is not in the future.');
    if (status && !STATUSES.includes(status)) throw new UserError('Choose Present, Half day or Absent.');
    const t = stamp();
    return storage.transact((tx) => {
      const person = live(tx.read('Staff')).find((s) => s.staff_id === staff_id);
      if (!person) throw new UserError('Choose the person.', 404);
      const cur = live(tx.read('Staff attendance')).find((r) => r.staff_id === staff_id && String(r.att_date).slice(0, 10) === date);
      if (!status) { if (cur) tx.update('Staff attendance', (r) => r.staff_id === staff_id && String(r.att_date).slice(0, 10) === date, { record_status: 'Removed' }); return { staff_id, date, status: '' }; }
      const mark = { status, source: 'Manual', marked_by: user, marked_at: t, record_status: 'Active' };
      if (cur) tx.update('Staff attendance', (r) => r.staff_id === staff_id && String(r.att_date).slice(0, 10) === date, mark);
      else tx.append('Staff attendance', [{ staff_id, att_date: date, bus_no: '', ...mark }]);
      return { staff_id, date, status };
    });
  }

  // Marks everyone present for some days, so only the people who were absent have to be changed. Only the drivers and cleaners who were working that day
  // and have no mark yet are marked; a mark already there is left as it is. A casual leave driver is not marked (they work only on the days they cover a bus).
  async function markAllPresent(input = {}) {
    const dates = [...new Set((Array.isArray(input.dates) ? input.dates : [input.date]).map((d) => String(d ?? '').trim()))];
    if (!dates.length || dates.length > 7 || dates.some((d) => !isDate(d) || d > today())) throw new UserError('Choose days that are not in the future.');
    const t = stamp();
    return storage.transact((tx) => {
      const people = live(tx.read('Staff')).filter((s) => s.role !== 'Casual leave driver');
      const have = new Set(live(tx.read('Staff attendance')).map((m) => `${m.staff_id}|${String(m.att_date).slice(0, 10)}`));
      const add = [];
      for (const d of dates) {
        for (const s of people) {
          if ((s.joined_date && s.joined_date > d) || (s.left_date && s.left_date < d) || have.has(`${s.staff_id}|${d}`)) continue;
          add.push({ staff_id: s.staff_id, att_date: d, status: 'Present', source: 'Manual', bus_no: '', marked_by: user, marked_at: t, record_status: 'Active' });
        }
      }
      if (add.length) tx.append('Staff attendance', add);
      return { marked: add.length, days: dates.length };
    });
  }

  // Takes away every mark of some days (made by hand or by START), to start the days again.
  async function clearAttendance(input = {}) {
    const dates = [...new Set((Array.isArray(input.dates) ? input.dates : [input.date]).map((d) => String(d ?? '').trim()))];
    if (!dates.length || dates.length > 7 || dates.some((d) => !isDate(d))) throw new UserError('Choose the days to clear.');
    const t = stamp();
    return storage.transact((tx) => {
      const gone = tx.update('Staff attendance', (m) => m.record_status !== 'Removed' && dates.includes(String(m.att_date).slice(0, 10)), { record_status: 'Removed' });
      if (gone.length) tx.append('Change log', [{ timestamp: t, user, action: 'Removed', tab: 'Staff attendance', record_id: dates.length === 1 ? dates[0] : `${dates[0]} to ${dates.at(-1)}`, field: '', old_value: `${gone.length} marks`, new_value: '' }]);
      return { cleared: gone.length, days: dates.length };
    });
  }

  // A driver pressed START in the Drive page: the person linked to that login is present that day (a mark made by hand is left as it is).
  async function markFromStart({ user_id, bus_no, date } = {}) {
    if (!user_id) return null;
    const d = date || today();
    const t = stamp();
    return storage.transact((tx) => {
      const person = live(tx.read('Staff')).find((s) => s.user_id && s.user_id === String(user_id) && (!s.left_date || s.left_date >= d));
      if (!person) return null;
      const cur = live(tx.read('Staff attendance')).find((r) => r.staff_id === person.staff_id && String(r.att_date).slice(0, 10) === d);
      if (cur) return { staff_id: person.staff_id, status: cur.status, kept: true };
      tx.append('Staff attendance', [{ staff_id: person.staff_id, att_date: d, status: 'Present', source: 'App start', bus_no: String(bus_no || ''), marked_by: user, marked_at: t, record_status: 'Active' }]);
      return { staff_id: person.staff_id, status: 'Present', kept: false };
    });
  }

  // The people working in a week (Monday to Sunday) with their marks for each day.
  async function getAttendance(week = '') {
    const start = mondayOf(isDate(week) ? week : today());
    const end = addDays(start, 6);
    const [people, marks, allocations, payments] = await Promise.all([storage.read('Staff'), storage.read('Staff attendance'), storage.read('Staff allocations'), storage.read('Staff payments')]);
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const rows = live(people).filter((s) => s.staff_id && (!s.joined_date || s.joined_date <= end) && (!s.left_date || s.left_date >= start)).map((s) => {
      const mine = live(marks).filter((m) => m.staff_id === s.staff_id);
      const cells = Object.fromEntries(days.map((d) => { const m = mine.find((x) => String(x.att_date).slice(0, 10) === d); return [d, m ? { status: m.status, source: m.source || 'Manual' } : null]; }));
      const buses = [...new Set(live(allocations).filter((a) => a.staff_id === s.staff_id && a.from_date <= end && (!a.to_date || a.to_date >= start)).map((a) => a.bus_no))].sort();
      const dayCount = days.reduce((n, d) => n + (cells[d]?.status === 'Present' ? 1 : cells[d]?.status === 'Half day' ? 0.5 : 0), 0);
      const paid = live(payments).filter((p) => p.staff_id === s.staff_id && String(p.week_start).slice(0, 10) === start).reduce((n, p) => n + (Number(p.amount) || 0), 0);
      return { staff_id: s.staff_id, name: s.name, role: s.role, buses, cells, paid, days_present: dayCount, joined_date: s.joined_date || '', left_date: s.left_date || '', beta: s.beta === '' || s.beta == null ? '' : Number(s.beta) };
    }).sort((a, z) => roleOrder(a.role) - roleOrder(z.role) || a.name.localeCompare(z.name));
    return { week_start: start, week_end: end, days, today: today(), rows };
  }

  // The beta to pay for a week: days present x the beta per day, for every driver and cleaner.
  async function getBeta(week = '') {
    const a = await getAttendance(week);
    const [extras, payments] = await Promise.all([storage.read('Staff extra pay'), storage.read('Staff payments')]);
    const r2 = (n) => Math.round(n * 100) / 100;
    const rows = a.rows.map((r) => {
      const amount = r.beta === '' ? '' : r2(r.days_present * r.beta);
      const extra = live(extras).find((x) => x.staff_id === r.staff_id && String(x.week_start).slice(0, 10) === a.week_start);
      const pays = live(payments).filter((p) => p.staff_id === r.staff_id && String(p.week_start).slice(0, 10) === a.week_start);
      const paid = r2(pays.reduce((n, p) => n + (Number(p.amount) || 0), 0));
      const app = pays.find((p) => p.source === 'app');
      const extraAmount = extra ? Number(extra.amount) || 0 : 0;
      const total = amount === '' && !extraAmount ? '' : r2((Number(amount) || 0) + extraAmount);
      return {
        staff_id: r.staff_id, name: r.name, role: r.role, buses: r.buses, days_present: r.days_present, beta: r.beta, amount,
        extra: extraAmount || '', extra_comment: extra?.comment || '', total, paid: pays.length ? paid : '', paid_date: app?.paid_date ? String(app.paid_date).slice(0, 10) : '',
        paid_source: pays.length ? (app ? 'app' : 'sheet') : '', balance: total === '' ? '' : r2(total - paid), marks: a.days.map((d) => r.cells[d]?.status || ''),
      };
    });
    const sum = (k) => r2(rows.reduce((n, r) => n + (Number(r[k]) || 0), 0));
    const total = { days_present: rows.reduce((n, r) => n + r.days_present, 0), amount: sum('amount'), extra: sum('extra'), total: sum('total'), paid: sum('paid'), balance: sum('balance'), no_beta: rows.filter((r) => r.beta === '' && r.days_present > 0).length };
    return { week_start: a.week_start, week_end: a.week_end, days: a.days, rows, total };
  }

  // Extra pay for a week (work on a holiday and the like): an amount and a comment for a person; blank amount takes it away.
  async function setExtraPay(input = {}) {
    const staff_id = String(input.staff_id ?? '').trim();
    const week = isDate(String(input.week ?? '')) ? mondayOf(String(input.week)) : '';
    if (!week) throw new UserError('Choose the week.');
    const raw = String(input.amount ?? '').trim();
    const amount = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) throw new UserError('The extra pay must be an amount in rupees.');
    const comment = String(input.comment ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const t = stamp();
    return storage.transact((tx) => {
      const person = live(tx.read('Staff')).find((s) => s.staff_id === staff_id);
      if (!person) throw new UserError('Choose the person.', 404);
      const same = (r) => r.staff_id === staff_id && String(r.week_start).slice(0, 10) === week && r.record_status !== 'Removed';
      const cur = tx.read('Staff extra pay').find(same);
      if (!amount) { if (cur) tx.update('Staff extra pay', same, { record_status: 'Removed' }); }
      else if (cur) tx.update('Staff extra pay', same, { amount: Math.round(amount * 100) / 100, comment, entered_by: user, entered_at: t });
      else tx.append('Staff extra pay', [{ staff_id, week_start: week, amount: Math.round(amount * 100) / 100, comment, record_status: 'Active', entered_by: user, entered_at: t }]);
      if (cur || amount) tx.append('Change log', [{ timestamp: t, user, action: amount ? (cur ? 'Edited' : 'Added') : 'Removed', tab: 'Staff extra pay', record_id: person.name, field: week, old_value: cur ? `₹${cur.amount} ${cur.comment || ''}`.trim() : '', new_value: amount ? `₹${amount} ${comment}`.trim() : '' }]);
      return { staff_id, week, amount: amount || '', comment };
    });
  }

  // The bus a person's pay of a week is booked to: their regular bus in the week, else a bus they covered.
  const busOfWeek = (allocations, staff_id, start, end) => {
    const mine = live(allocations).filter((a) => a.staff_id === staff_id && a.from_date <= end && (!a.to_date || a.to_date >= start));
    return (mine.find((a) => a.kind === 'Regular') || mine[0])?.bus_no || '';
  };

  // Records what was paid to a person for a week (blank amount takes the payment back) and books it as a bus expense: "Driver beta" (drivers, casual leave drivers)
  // or "Cleaner beta". A payment loaded from the sheet is already in the expenses, so it is not changed here.
  async function setPaid(input = {}) {
    const staff_id = String(input.staff_id ?? '').trim();
    const week = isDate(String(input.week ?? '')) ? mondayOf(String(input.week)) : '';
    if (!week) throw new UserError('Choose the week.');
    const raw = String(input.amount ?? '').trim();
    const amount = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) throw new UserError('Enter the amount paid in rupees.');
    const paidDate = String(input.paid_date ?? '').trim() || today();
    if (!isDate(paidDate) || paidDate > today()) throw new UserError('The date paid cannot be in the future.');
    const end = addDays(week, 6);
    const t = stamp();
    return storage.transact((tx) => {
      const person = live(tx.read('Staff')).find((s) => s.staff_id === staff_id);
      if (!person) throw new UserError('Choose the person.', 404);
      const mine = live(tx.read('Staff payments')).filter((p) => p.staff_id === staff_id && String(p.week_start).slice(0, 10) === week);
      if (mine.some((p) => p.source !== 'app')) throw new UserError('This week was loaded from the payment sheet and is already in the bus expenses. It cannot be changed here.');
      const cur = mine[0];
      const category = person.role === 'Cleaner' ? 'Cleaner beta' : 'Driver beta';
      const bus_no = busOfWeek(tx.read('Staff allocations'), staff_id, week, end);
      const expenseDate = end > today() ? today() : end;
      const note = `Weekly beta · week of ${week} · ${person.name} ${Math.round(amount * 100) / 100}`;
      if (!amount) {
        if (cur) {
          tx.update('Staff payments', (p) => p.payment_id === cur.payment_id, { record_status: 'Removed' });
          if (cur.expense_id) tx.update('Expense items', (x) => x.expense_id === cur.expense_id, { record_status: 'Removed' });
          tx.append('Change log', [{ timestamp: t, user, action: 'Removed', tab: 'Staff payments', record_id: person.name, field: week, old_value: `₹${cur.amount} paid`, new_value: '' }]);
        }
        return { staff_id, week, paid: '' };
      }
      if (!bus_no) throw new UserError(`Put ${person.name} on a bus first: the pay is booked to the bus as an expense.`);
      const rounded = Math.round(amount * 100) / 100;
      if (cur) {
        tx.update('Staff payments', (p) => p.payment_id === cur.payment_id, { amount: rounded, paid_date: paidDate, entered_by: user, entered_at: t });
        if (cur.expense_id) tx.update('Expense items', (x) => x.expense_id === cur.expense_id, { bus_no, expense_date: expenseDate, category, amount: rounded, note, record_status: 'Active' });
        tx.append('Change log', [{ timestamp: t, user, action: 'Edited', tab: 'Staff payments', record_id: person.name, field: week, old_value: `₹${cur.amount}`, new_value: `₹${rounded}` }]);
      } else {
        const expense_id = `X-${expenseDate}-${bus_no}-B${randomUUID().slice(0, 6)}`;
        tx.append('Expense items', [{ expense_id, bus_no, expense_date: expenseDate, category, amount: rounded, note, record_status: 'Active', entered_by: user, entered_at: t }]);
        tx.append('Staff payments', [{ payment_id: `SP-${randomUUID().slice(0, 8)}`, staff_id, kind: 'Beta', week_start: week, week_end: end, amount: rounded, source: 'app', paid_date: paidDate, expense_id, record_status: 'Active', entered_by: user, entered_at: t }]);
        tx.append('Change log', [{ timestamp: t, user, action: 'Added', tab: 'Staff payments', record_id: person.name, field: week, old_value: '', new_value: `₹${rounded} paid, booked to bus ${bus_no} as ${category}` }]);
      }
      return { staff_id, week, paid: rounded, bus_no, category };
    });
  }

  // Marks everyone as paid what they are due for the week (days x beta, and the extra pay). Anyone already paid, or with nothing due, is left as they are.
  async function markAllPaid(input = {}) {
    const week = isDate(String(input.week ?? '')) ? mondayOf(String(input.week)) : '';
    if (!week) throw new UserError('Choose the week.');
    const beta = await getBeta(week);
    let paid = 0;
    const skipped = [];
    for (const r of beta.rows) {
      if (r.paid !== '' || !(Number(r.total) > 0)) continue;
      try { await setPaid({ staff_id: r.staff_id, week, amount: r.total, paid_date: input.paid_date }); paid++; } catch (e) { skipped.push(`${r.name}: ${e.message}`); }
    }
    return { paid, skipped };
  }

  // The beta already paid for weeks: [{ staff_id, week_start, amount, source }]. A week already recorded for a person is skipped.
  async function loadPayments(list = [], source = 'payment sheet') {
    const t = stamp();
    return storage.transact((tx) => {
      const have = new Set(live(tx.read('Staff payments')).map((p) => `${p.staff_id}|${p.kind}|${String(p.week_start).slice(0, 10)}`));
      const add = [];
      let skipped = 0;
      for (const p of list) {
        const k = `${p.staff_id}|Beta|${p.week_start}`;
        if (!p.staff_id || !isDate(p.week_start) || !(Number(p.amount) > 0) || have.has(k)) { skipped++; continue; }
        have.add(k);
        add.push({ payment_id: `SP-${randomUUID().slice(0, 8)}`, staff_id: p.staff_id, kind: 'Beta', week_start: p.week_start, week_end: addDays(p.week_start, 6), amount: Number(p.amount), source: p.source || source, record_status: 'Active', entered_by: user, entered_at: t });
      }
      if (add.length) { tx.append('Staff payments', add); tx.append('Change log', [{ timestamp: t, user, action: 'Added', tab: 'Staff payments', record_id: source, field: '', old_value: '', new_value: `${add.length} weekly beta payments` }]); }
      return { added: add.length, skipped };
    });
  }

  // ---------- Monthly salary (loaded from the salary file): one amount for each person and month, and each bus's month booked as one expense

  const MONTH_NAMES = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
  const monthKey = (startYear, i) => { const m = (3 + i) % 12; const y = startYear + Math.floor((3 + i) / 12); return { key: `${y}-${String(m + 1).padStart(2, '0')}`, label: `${MONTH_NAMES[i]} ${y}`, end: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10) }; };
  const SALARY_CATEGORY = { Driver: 'Driver weekly salary', 'Casual leave driver': 'Driver weekly salary', Cleaner: 'Cleaner weekly salary' };

  // items: [{ staff_id, month: 'YYYY-MM', amount, bus_no }]. A person and month already there with the same amount is left; a different amount is changed.
  async function loadSalaries(items = [], source = 'salary file') {
    const t = stamp();
    return storage.transact((tx) => {
      const people = new Map(live(tx.read('Staff')).map((s) => [s.staff_id, s]));
      const have = new Map(live(tx.read('Staff salary')).map((r) => [`${r.staff_id}|${r.month}`, r]));
      const out = { added: 0, changed: 0, same: 0, expenses_added: 0, expenses_changed: 0, expenses_same: 0 };
      const groups = new Map();
      for (const it of items) {
        const person = people.get(it.staff_id);
        const amount = Math.round(Number(it.amount) * 100) / 100;
        if (!person || !/^\d{4}-\d{2}$/.test(it.month) || !(amount > 0)) continue;
        const cur = have.get(`${it.staff_id}|${it.month}`);
        if (!cur) { tx.append('Staff salary', [{ salary_id: `SL-${randomUUID().slice(0, 8)}`, staff_id: it.staff_id, month: it.month, amount, bus_no: it.bus_no || '', source, record_status: 'Active', entered_by: user, entered_at: t }]); out.added++; }
        else if (Number(cur.amount) !== amount || (it.bus_no && cur.bus_no !== it.bus_no)) { tx.update('Staff salary', (r) => r.salary_id === cur.salary_id, { amount, bus_no: it.bus_no || cur.bus_no, source }); out.changed++; }
        else out.same++;
        if (it.bus_no) {
          const [y, m] = it.month.split('-').map(Number);
          const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
          const k = `${it.bus_no}|${SALARY_CATEGORY[it.role] || SALARY_CATEGORY[person.role] || 'Driver weekly salary'}|${end}`;
          const g = groups.get(k) || { amount: 0, names: [], label: `${MONTH_NAMES[(m + 8) % 12]} ${y}` };
          g.amount += amount; g.names.push(`${person.name} ${amount}`); groups.set(k, g);
        }
      }
      // The bus's month as an expense. Salary expenses already there for the bus, category and month (loaded earlier one by one, or typed in) are added up: the same total is left
      // alone, a month this import booked itself is changed, and any other difference is only reported, so nothing is ever counted twice.
      const kinds = new Set(Object.values(SALARY_CATEGORY));
      const expenses = live(tx.read('Expense items')).filter((x) => kinds.has(x.category));
      out.expenses_conflicts = [];
      for (const [k, g] of groups) {
        const [bus_no, category, date] = k.split('|');
        const amount = Math.round(g.amount * 100) / 100;
        const note = `Monthly salary · ${g.label} · ${g.names.join(', ')}`.slice(0, 200);
        const found = expenses.filter((x) => x.bus_no === bus_no && x.category === category && String(x.expense_date).slice(0, 10) === date);
        const have = Math.round(found.reduce((a, x) => a + (Number(x.amount) || 0), 0) * 100) / 100;
        if (!found.length) { tx.append('Expense items', [{ expense_id: `EX-${randomUUID().slice(0, 8)}`, bus_no, expense_date: date, category, amount, note, record_status: 'Active', entered_by: user, entered_at: t }]); out.expenses_added++; }
        else if (have === amount) out.expenses_same++;
        else if (found.length === 1 && /^Monthly salary/.test(found[0].note || '')) { tx.update('Expense items', (x) => x.expense_id === found[0].expense_id, { amount, note }); out.expenses_changed++; }
        else out.expenses_conflicts.push({ bus_no, category, date, in_app: have, in_file: amount });
      }
      if (out.added || out.changed) tx.append('Change log', [{ timestamp: t, user, action: 'Added', tab: 'Staff salary', record_id: source, field: '', old_value: '', new_value: `${out.added} added, ${out.changed} changed` }]);
      return out;
    });
  }

  // The salary of each person for the months of one year (April of `year` to March of the next).
  async function getSalary(year) {
    const [people, pay, allocations] = await Promise.all([storage.read('Staff'), storage.read('Staff salary'), storage.read('Staff allocations')]);
    const all = live(pay);
    const t = today();
    const [ty, tm] = [Number(t.slice(0, 4)), Number(t.slice(5, 7))];
    const thisYear = tm >= 4 ? ty : ty - 1;
    const years = [...new Set([thisYear, ...all.map((r) => { const y = Number(String(r.month).slice(0, 4)); return Number(String(r.month).slice(5, 7)) >= 4 ? y : y - 1; })])].sort((a, z) => z - a);
    const start = Number(year) || years[0] || thisYear;
    const months = MONTH_NAMES.map((_, i) => monthKey(start, i));
    const byStaff = new Map();
    for (const r of all) {
      if (!months.some((m) => m.key === r.month)) continue;
      const m = byStaff.get(r.staff_id) || byStaff.set(r.staff_id, {}).get(r.staff_id);
      m[r.month] = (m[r.month] || 0) + Number(r.amount);
    }
    const rows = live(people).filter((s) => byStaff.has(s.staff_id)).map((s) => {
      const cells = byStaff.get(s.staff_id);
      const buses = [...new Set(live(allocations).filter((a) => a.staff_id === s.staff_id).map((a) => a.bus_no))].sort();
      return { staff_id: s.staff_id, name: s.name, role: s.role, buses, months: cells, total: Math.round(Object.values(cells).reduce((a, b) => a + b, 0) * 100) / 100 };
    }).sort((a, z) => roleOrder(a.role) - roleOrder(z.role) || a.name.localeCompare(z.name));
    const monthTotals = Object.fromEntries(months.map((m) => [m.key, Math.round(rows.reduce((a, r) => a + (r.months[m.key] || 0), 0) * 100) / 100]));
    return { year: start, years, months, rows, month_totals: monthTotals, total: Math.round(rows.reduce((a, r) => a + r.total, 0) * 100) / 100 };
  }

  return { loadSalaries, getSalary, setExtraPay, setPaid, markAllPaid, clearAttendance, markAllPresent, loadPayments, getStaff, saveStaff, removeStaff, allocate, removeAllocation, setAttendance, markFromStart, getAttendance, getBeta };
}

const mark = { Present: 'P', 'Half day': 'H', Absent: 'A', '': '' };
export async function betaWorkbook(report) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Weekly beta');
  ws.addRow([`Beta to pay · ${report.week_start} to ${report.week_end}`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  const dayNames = report.days.map((d) => `${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][report.days.indexOf(d)]} ${d.slice(8)}`);
  ws.addRow(['Role', 'Name', 'Bus', ...dayNames, 'Days present', 'Beta per day', 'Days x beta', 'Extra pay', 'Extra pay comment', 'Total to pay', 'Paid', 'Paid on', 'Balance']).font = { bold: true };
  for (const r of report.rows) ws.addRow([r.role, r.name, r.buses.join(', '), ...r.marks.map((m) => mark[m] ?? ''), r.days_present, r.beta, r.amount, r.extra, r.extra_comment, r.total, r.paid, r.paid_date, r.balance]);
  ws.addRow(['Total', '', '', ...report.days.map(() => ''), report.total.days_present, '', report.total.amount, report.total.extra, '', report.total.total, report.total.paid, '', report.total.balance]).font = { bold: true };
  ws.addRow([]);
  ws.addRow(['P = present, H = half day (counts 0.5), A = absent. Days x beta + extra pay = total to pay. Balance = total to pay - paid.']);
  ws.columns.forEach((c, i) => { c.width = i === 1 ? 26 : i < 3 ? 12 : i === 3 + report.days.length + 4 ? 34 : 12; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
export async function staffWorkbook(data) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Drivers and cleaners');
  ws.addRow(['Name', 'Role', 'Status', 'Bus now', 'Substitute now', 'Phone', 'Licence no', 'Licence valid until', 'Salary', 'Beta per day', 'Joined', 'Left', 'Entered by']).font = { bold: true };
  for (const s of data.staff) ws.addRow([s.name, s.role, s.status, s.buses_now.filter((b) => b.kind === 'Regular').map((b) => b.bus_no).join(', '), s.buses_now.filter((b) => b.kind === 'Substitute').map((b) => b.bus_no).join(', '), s.phone, s.licence_no, s.licence_valid_until, s.salary, s.beta, s.joined_date, s.left_date, s.entered_by]);
  ws.columns.forEach((c, i) => { c.width = [26, 10, 10, 10, 14, 14, 16, 18, 10, 12, 12, 12, 16][i]; });
  const hs = wb.addWorksheet('Bus allocations');
  hs.addRow(['Name', 'Role', 'Bus', 'Kind', 'From', 'To']).font = { bold: true };
  for (const s of data.staff) for (const a of s.allocations) hs.addRow([s.name, s.role, a.bus_no, a.kind, a.from_date, a.to_date]);
  hs.columns.forEach((c, i) => { c.width = [26, 10, 8, 12, 12, 12][i]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
