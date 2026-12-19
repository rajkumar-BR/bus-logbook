// One-time: share the money of the special bus fee (classes X and XII) between the morning bus (two thirds) and the late evening bus (one third).
//   node --env-file=.env scripts/split-special-fees.js <org-id> [--commit]
// The payments come from the student-wise fee record (kind "Special bus fee"). Until now each payment was counted on the one bus it was loaded on:
// for the students listed in "Students_without_bus_fees_counted_on_updated.xlsx" that is the bus in its column "Bus the fees were counted on" ("01 or 05" is the
// student's morning bus); for the others it is the student's morning bus. Done once: the date is kept in Settings.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';
import { planSpecialSplit } from '../src/special-fees.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const orgId = process.argv[2];
const commit = process.argv.includes('--commit');
if (!orgId) { console.error('Usage: node --env-file=.env scripts/split-special-fees.js <org-id> [--commit]'); process.exit(1); }
const cell = (v) => String(v && typeof v === 'object' ? (v.result ?? v.text ?? '') : v ?? '').trim();

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const school = storage.forSchool(orgId);
  const service = createService(school, { user: 'special fee split' });
  const students = (await school.read('Students')).filter((s) => s.record_status !== 'Removed');
  const payments = (await school.read('Student fees')).filter((r) => r.record_status !== 'Removed' && r.kind === 'Special bus fee').map((r) => ({ admission_no: r.admission_no, term: r.term, amount: Number(r.amount), paid_date: String(r.paid_date).slice(0, 10) }));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.join(root, 'data', 'Bus documents', 'Students_without_bus_fees_counted_on_updated.xlsx'));
  const countedBy = new Map();
  const byAdm = new Map(students.map((s) => [s.admission_no.toLowerCase(), s]));
  wb.worksheets[0].eachRow((row, n) => {
    if (n === 1) return;
    const adm = cell(row.getCell(1).value).toLowerCase();
    let bus = cell(row.getCell(6).value);
    if (!/^\d+$/.test(bus)) bus = byAdm.get(adm)?.bus_no || ''; // "01 or 05": the staff's morning bus
    if (adm && bus) countedBy.set(adm, bus.padStart(2, '0'));
  });
  const plan = planSpecialSplit({ payments, students, countedBy });
  const sum = (list, f) => Math.round(list.reduce((a, x) => a + f(x), 0) * 100) / 100;
  console.log(`${plan.payments.length} special bus fee payments (₹${sum(plan.payments, (p) => p.amount)}); ${plan.skipped.length} skipped.`);
  const change = {};
  for (const x of plan.reduce) change[x.bus] = (change[x.bus] || 0) - x.amount;
  for (const x of plan.add) change[x.bus] = (change[x.bus] || 0) + x.amount;
  console.log('Change of fee income for each bus:', Object.fromEntries(Object.entries(change).sort().map(([b, v]) => [b, Math.round(v * 100) / 100])), 'net', Math.round(Object.values(change).reduce((a, b) => a + b, 0) * 100) / 100);
  console.log(`${plan.reduce.length} bus-days reduced, ${plan.add.length} entries added.`);
  if (!commit) console.log('Preview only; nothing was saved. Run again with --commit to apply it.');
  else console.log('Done:', await service.applySpecialSplit(plan));
} finally { await storage.close(); }
