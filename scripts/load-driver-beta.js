// One-time load of "driver batta normal duty.xlsx": the drivers and cleaners (name, bus), and the beta paid to each for each week.
//   node --env-file=.env scripts/load-driver-beta.js <org-id> [--commit]
// Each column is a week (Monday to Sunday), the first one starting 6 April 2026. For every driver and cleaner it
//   - adds the person (or, for the drivers already on a bus, puts the full name from the sheet) and the bus they work on,
//   - records the weekly amounts as the beta paid (Drivers and cleaners > Weekly beta, "Paid (recorded)"),
//   - and books each bus's week as an expense: "Driver beta" (drivers) and "Cleaner beta" (cleaners), dated the Sunday that ends the week.
// "CAR" is bus 15 and "OMNI" is bus 11. A row "cl duty" is a substitute driver of bus 4 for the weeks he was paid.
// Run twice it adds nothing twice (a person, a week and an expense already there are skipped).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';
import { createStaff } from '../src/staff.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const orgId = process.argv[2];
const commit = process.argv.includes('--commit');
if (!orgId) { console.error('Usage: node --env-file=.env scripts/load-driver-beta.js <org-id> [--commit]'); process.exit(1); }

const FIRST_MONDAY = '2026-04-06';
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const cell = (v) => (v && typeof v === 'object' ? (v.result ?? v.text ?? '') : v ?? '');
const proper = (s) => String(s).trim().toLowerCase().replace(/(^|[\s.-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const OTHER = { CAR: '15', OMNI: '11' };

const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(path.join(root, 'data', 'Bus documents', 'driver batta normal duty.xlsx'));
const ws = wb.worksheets[0];
const all = [];
ws.eachRow((row, n) => { if (n >= 3) all.push(row.values.slice(1).map(cell)); });
const people = all.filter((r) => r[3] && /^(DRIVER|CLEANER)$/i.test(String(r[2]).trim()));
const plateBus = new Map(people.filter((r) => Number(r[0]) > 0 && Number(r[0]) < 100).map((r) => [String(r[1]).trim(), String(Number(r[0])).padStart(2, '0')]));
const weeks = Array.from({ length: Math.max(...people.map((r) => r.length)) - 4 }, (_, i) => addDays(FIRST_MONDAY, 7 * i));
const out = people.map((r) => {
  const role = /^driver/i.test(r[2]) ? 'Driver' : 'Cleaner';
  const raw = typeof r[0] === 'string' ? r[0].trim().toUpperCase() : r[0];
  const bus = OTHER[raw] || (Number(raw) > 0 && Number(raw) < 100 ? String(Number(raw)).padStart(2, '0') : plateBus.get(String(r[1]).trim()) || '');
  const substitute = /cl duty/i.test(String(r[1]));
  const pay = weeks.map((w, i) => ({ week: w, amount: Number(r[4 + i]) || 0 })).filter((p) => p.amount > 0);
  return { name: proper(r[3]), role, bus, substitute, pay };
});

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const school = storage.forSchool(orgId);
  const staffSvc = createStaff(school, { user: 'beta sheet' });
  const service = createService(school, { user: 'beta sheet' });
  const buses = new Set((await school.read('Buses')).filter((b) => b.active !== false).map((b) => b.bus_no));
  const problems = out.filter((p) => !buses.has(p.bus));
  const total = (list) => list.reduce((a, p) => a + p.pay.reduce((x, y) => x + y.amount, 0), 0);
  console.log(`${out.length} people (${out.filter((p) => p.role === 'Driver').length} drivers, ${out.filter((p) => p.role === 'Cleaner').length} cleaners), ${weeks.length} weeks from ${weeks[0]}.`);
  console.log(`Beta in the sheet: drivers ₹${total(out.filter((p) => p.role === 'Driver'))}, cleaners ₹${total(out.filter((p) => p.role === 'Cleaner'))}.`);
  if (problems.length) console.log('No such bus for:', problems.map((p) => `${p.name} (${p.bus || '?'})`).join(', '));
  for (const p of out) console.log(`  ${p.role.padEnd(7)} ${p.name.padEnd(16)} bus ${p.bus}${p.substitute ? ' (substitute)' : ''}  ${p.pay.length} weeks, ₹${p.pay.reduce((a, b) => a + b.amount, 0)}`);
  if (!commit) { console.log('Preview only; nothing was saved. Run again with --commit to load it.'); process.exit(0); }

  // 1. the people and their buses
  const existing = (await staffSvc.getStaff()).staff;
  const ids = new Map();
  for (const p of out) {
    let s = existing.find((x) => x.role === p.role && x.name.toLowerCase() === p.name.toLowerCase());
    if (!s && p.role === 'Driver' && !p.substitute) s = existing.find((x) => x.role === 'Driver' && x.allocations.some((a) => a.kind === 'Regular' && a.bus_no === p.bus)); // the driver already on this bus: use the full name
    const first = p.pay[0]?.week;
    const last = p.pay.at(-1)?.week;
    const left = p.role === 'Cleaner' && p.name === 'Thangavel' ? addDays(last, 6) : ''; // paid only until June, a new cleaner follows him on that bus
    const saved = await staffSvc.saveStaff({ ...(s ? { staff_id: s.staff_id, phone: s.phone, salary: s.salary, beta: s.beta, joined_date: s.joined_date, licence_no: s.licence_no, licence_valid_until: s.licence_valid_until, user_id: s.user_id, notes: s.notes } : {}), name: p.name, role: p.role, left_date: left || s?.left_date || '' });
    ids.set(p, saved.staff_id);
    if (!s) {
      if (p.substitute) { // one substitute line for each run of paid weeks
        let start = null;
        for (let i = 0; i < weeks.length; i++) {
          const paid = p.pay.some((x) => x.week === weeks[i]);
          if (paid && !start) start = weeks[i];
          if ((!paid || i === weeks.length - 1) && start) { const end = addDays(paid ? weeks[i] : weeks[i - 1], 6); await staffSvc.allocate({ staff_id: saved.staff_id, bus_no: p.bus, kind: 'Substitute', from_date: start, to_date: end }); start = null; }
        }
      } else await staffSvc.allocate({ staff_id: saved.staff_id, bus_no: p.bus, kind: 'Regular', from_date: first || '2026-06-01' });
    }
  }
  console.log('People done.');
  // 2. the beta paid for each week
  console.log('Payments:', await staffSvc.loadPayments(out.flatMap((p) => p.pay.map((x) => ({ staff_id: ids.get(p), week_start: x.week, amount: x.amount }))), 'driver batta normal duty'));
  // 3. the beta of each bus for each week, as an expense
  const items = (await school.read('Expense items')).filter((x) => x.record_status !== 'Removed' && /^Weekly beta/.test(x.note || ''));
  const have = new Set(items.map((x) => `${x.bus_no}|${x.category}|${String(x.expense_date).slice(0, 10)}`));
  const groups = new Map();
  for (const p of out) for (const x of p.pay) {
    const k = `${p.bus}|${p.role === 'Driver' ? 'Driver beta' : 'Cleaner beta'}|${addDays(x.week, 6)}`;
    const g = groups.get(k) || { amount: 0, names: [], week: x.week };
    g.amount += x.amount;
    g.names.push(`${p.name} ${x.amount}`);
    groups.set(k, g);
  }
  let added = 0;
  const failed = [];
  for (const [k, g] of groups) {
    if (have.has(k)) continue;
    const [bus_no, category, report_date] = k.split('|');
    try { await service.saveExpense({ bus_no, report_date, category, amount: g.amount, note: `Weekly beta · week of ${g.week} · ${g.names.join(', ')}`.slice(0, 200) }); added++; } catch (e) { failed.push(`${k}: ${e.message}`); }
  }
  console.log(`Expenses: ${added} added, ${groups.size - added - failed.length} already there, ${failed.length} failed.`, failed.slice(0, 5));
} finally { await storage.close(); }
