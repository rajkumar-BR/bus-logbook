// One-time load of what each student has paid, term by term, from the school's fee files (for the Students report). It does not change any income figure.
//   node --env-file=.env scripts/load-student-fees.js <org-id> [--commit]
// Reads data/Bus documents/BUS FEES PAID REPORT 26-27.xlsx (one row for each payment: DATE, NAME, ADMI.NO, STD, FEE NAME, MODE, AMOUNT)
// and the receipt reports (like "MAY (3-10) Bus fees collection report.xlsx") that are in the same folder. A payment already there is skipped.
// FEE NAME: "BUS FEES I/II/III" = Bus fee, "Sp. Bus Fee - I/II/III" = Special bus fee (classes X and XII), "E. B . FEES II/III" = Extra bus fee.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';
import { readFeeReport } from '../src/fee-import.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data', 'Bus documents');
const orgId = process.argv[2];
const commit = process.argv.includes('--commit');
if (!orgId) { console.error('Usage: node --env-file=.env scripts/load-student-fees.js <org-id> [--commit]'); process.exit(1); }

const cell = (v) => String(v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '').trim();
const TERM = { I: 'Term 1', II: 'Term 2', III: 'Term 3' };
const iso = (v) => { const m = String(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''; };

const list = [];
const paidReport = path.join(dir, 'BUS FEES PAID REPORT 26-27.xlsx');
if (fs.existsSync(paidReport)) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(paidReport);
  wb.worksheets[0].eachRow((row, n) => {
    if (n === 1) return;
    const v = row.values.slice(1).map(cell);
    const [, date, , adm, , fee, , amount] = v;
    const t = String(fee).match(/\b(III|II|I)\b/);
    if (!adm || !t) return;
    const kind = /^E\.?\s*B/i.test(fee) ? 'Extra bus fee' : /^Sp/i.test(fee) ? 'Special bus fee' : 'Bus fee';
    list.push({ admission_no: adm, term: TERM[t[1]], kind, amount: Number(amount), paid_date: iso(date), source: 'BUS FEES PAID REPORT 26-27' });
  });
}
for (const f of fs.readdirSync(dir).filter((x) => /fees collection report\.xlsx$/i.test(x) && !x.startsWith('~$'))) {
  const r = await readFeeReport(path.join(dir, f), f);
  for (const p of r.payments) if (p.term) list.push({ admission_no: p.adm, term: p.term, kind: 'Bus fee', amount: p.amount, paid_date: p.date, receipt_no: p.receipt });
}
const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const service = createService(storage.forSchool(orgId), { user: 'fee file load' });
  const kinds = {};
  for (const p of list) kinds[`${p.kind} ${p.term}`] = (kinds[`${p.kind} ${p.term}`] || 0) + 1;
  console.log(`Read ${list.length} payments.`, kinds);
  if (!commit) console.log('Preview only; nothing was saved. Run again with --commit to load it.');
  else console.log('Loaded:', await service.loadStudentFees(list, 'fee files'));
} finally { await storage.close(); }
