// Loading bus fee payments from the school's fee receipt report (the "MAY (3-10) Bus fees collection report.xlsx" layout).
// Used by the Import page (Fee collection).
//
// The sheet has: SL, ReceiptNo, ReceiptDate (dd/mm/yyyy), Name, Admnno, Class-Sec, Payment Mode, then one column for each term's bus fee
// ("BUS FEES I - (26-27)", "BUS FEES II -(26-27)", "BUS FEES III ..."), and Total. A row with an amount in a term column is a payment of that term.
//
// Each payment is saved as a Fees collected entry on the bus the student is on (Students list), dated the receipt date, with its receipt number
// and the student's admission number.
//
// Not loaded, and listed so the office can follow up: a student who is not in the app or is on no bus (or Outbus), a date in the future, a row with no amount.
// Duplicate check (loading the same data twice is safe). A payment is the same as one already in the app when its receipt number, student,
// term, amount and date are all the same. A student paying term 1, term 2 and term 3 is NOT a duplicate: the term differs. The same
// payment twice in one file is counted once. Fee income that was loaded earlier as a day's income on a bus (the older fee report import)
// is also respected: a payment on a bus and date where that income already covers it is skipped.

import ExcelJS from 'exceljs';
import { specialShares } from './special-fees.js';

const plain = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? (v.richText ? v.richText.map((r) => r.text).join('') : '')) : v ?? '');
const text = (v) => String(plain(v)).replace(/\s+/g, ' ').trim();
const money = (v) => { const t = String(plain(v)).replace(/[,₹\s]/g, ''); const n = Number(t); return t && t !== '-' && Number.isFinite(n) ? n : 0; };
const TERMS = { I: 'Term 1', II: 'Term 2', III: 'Term 3' };
const r2 = (n) => Math.round(n * 100) / 100;

// dd/mm/yyyy text (or a real date cell, read in UTC) -> yyyy-mm-dd, or ''
function dayOf(v) {
  const x = plain(v);
  if (x instanceof Date) return x.toISOString().slice(0, 10);
  const m = String(x).trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}/.test(String(x)) ? String(x).slice(0, 10) : '';
}

async function workbookOf(source) {
  const wb = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await wb.xlsx.load(source); else await wb.xlsx.readFile(source);
  return wb;
}

// ---- read one report: { payments: [{ file, row, receipt, date, name, adm, cls, mode, term, amount }], total, rows }
export async function readFeeReport(source, name) {
  const wb = await workbookOf(source);
  const ws = wb.worksheets.find((s) => s.rowCount > 0);
  if (!ws) return { payments: [], sheetTotal: null, problem: 'The file is empty.' };
  let cols = null;
  const payments = [];
  let sheetTotal = null;
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const cells = row.values.slice(1).map(text);
    if (!cols) {
      const head = cells.map((c) => c.toLowerCase().replace(/[^a-z0-9]/g, ''));
      const at = (re) => head.findIndex((h) => re.test(h));
      const receipt = at(/^receiptno/); const date = at(/^receiptdate|^date/); const adm = at(/^admn+o|^admission/);
      if (receipt < 0 || date < 0 || adm < 0) return; // not the heading row yet
      const terms = [];
      cells.forEach((c, i) => { const m = c.match(/BUS\s*FEES?\s*-?\s*(III|II|I)\b/i); const sp = /^\s*SP\b/i.test(c) || /special/i.test(c); if (m) terms.push({ col: i, term: TERMS[m[1].toUpperCase()], special: sp }); else { const e = c.match(/^\s*E\s*\.?\s*B\s*\.?\s*FEES?\s*-?\s*(III|II|I)\b/i); if (e) terms.push({ col: i, term: TERMS[e[1].toUpperCase()], extra: true }); } }); // "E. B. FEES II": the extra bus fee, part of the student's bus fee // "Sp. Bus Fee - I": the special bus fee (classes X and XII)
      cols = { receipt, date, adm, name: at(/^name/), cls: at(/^class/), mode: at(/^paymentmode|^mode/), terms, total: at(/^total/) };
      return;
    }
    if (/^total/i.test(cells[0])) { sheetTotal = money(cells[cols.total >= 0 ? cols.total : cells.length - 1]); return; }
    const adm = cells[cols.adm];
    if (!adm) return;
    const base = { file: name, row: n, receipt: cells[cols.receipt], date: dayOf(row.values.slice(1)[cols.date]), name: cols.name >= 0 ? cells[cols.name] : '', adm, cls: cols.cls >= 0 ? cells[cols.cls] : '', mode: cols.mode >= 0 ? cells[cols.mode] : '' };
    let any = false;
    for (const t of cols.terms) { const amount = money(row.values.slice(1)[t.col]); if (amount > 0) { payments.push({ ...base, term: t.term, amount, ...(t.special ? { special: true } : {}), ...(t.extra ? { extra: true } : {}) }); any = true; } }
    if (!any) payments.push({ ...base, term: '', amount: 0 });
  });
  return { payments, sheetTotal, problem: cols ? '' : 'This does not look like the fee collection report: the ReceiptNo, ReceiptDate and Admnno columns were not found.' };
}

// ---- say what would be loaded. files: [{ name, source }]. Nothing is saved here.
export async function planFeeImport({ school, files, today }) {
  const [students, fees, daily] = await Promise.all([school.read('Students'), school.read('Fee collections'), school.read('Daily reports')]);
  const byAdm = new Map(students.filter((s) => s.admission_no && s.record_status !== 'Removed').map((s) => [String(s.admission_no).trim().toUpperCase(), s]));
  const key = (receipt, adm, term, amount, date) => [String(receipt).trim(), String(adm).trim().toUpperCase(), term, r2(Number(amount)), date].join('|');
  const have = new Set(fees.filter((f) => f.fee_id && f.record_status !== 'Removed' && f.receipt_no && !/^Special bus fee/.test(f.note || '')).map((f) => key(f.receipt_no, f.admission_no, f.term, f.amount, String(f.collected_date).slice(0, 10))));
  // a special bus fee is saved in two parts (morning and evening bus), so it is found again by receipt, student, term and day
  const spKey = (receipt, adm, term, date) => [String(receipt).trim(), String(adm).trim().toUpperCase(), term, date].join('|');
  const haveSp = new Set(fees.filter((f) => f.fee_id && f.record_status !== 'Removed' && f.receipt_no && /^Special bus fee/.test(f.note || '')).map((f) => spKey(f.receipt_no, f.admission_no, f.term, String(f.collected_date).slice(0, 10))));
  // fee income already entered as a day's income on a bus (the older report import)
  const dayIncome = new Map();
  for (const d of daily) if (/^Bus fees:/i.test(d.notes || '') && Number(d.income_collected) > 0) dayIncome.set(`${d.bus_no}|${String(d.report_date).slice(0, 10)}`, (dayIncome.get(`${d.bus_no}|${String(d.report_date).slice(0, 10)}`) || 0) + Number(d.income_collected));

  const out = { files: [], fresh: [], already: [], skipped: [] };
  const seen = new Set();
  for (const f of files) {
    const rep = await readFeeReport(f.source, f.name);
    if (rep.problem) { out.files.push({ name: f.name, rows: 0, total: 0, sheet_total: null, problem: rep.problem }); continue; }
    let total = 0;
    for (const p of rep.payments) {
      total += p.amount;
      const skip = (reason) => out.skipped.push({ ...p, reason });
      if (!p.amount) { skip('no bus fee amount on the row'); continue; }
      if (!p.date) { skip('the receipt date could not be read'); continue; }
      if (p.date > today) { skip('the receipt date is in the future'); continue; }
      const s = byAdm.get(p.adm.toUpperCase());
      if (!s) { skip('the admission number is not in the app'); continue; }
      if (!s.bus_no || s.bus_no === 'Outbus' || s.bus_no === 'Hostel') { skip(`${s.name} is not on a bus yet: put the student on a bus (Attendance page), then load again`); continue; }
      const k = p.special ? `S|${spKey(p.receipt, p.adm, p.term, p.date)}` : key(p.receipt, p.adm, p.term, p.amount, p.date);
      const item = { ...p, bus: s.bus_no, student: s.name };
      if (p.special ? haveSp.has(spKey(p.receipt, p.adm, p.term, p.date)) : have.has(k)) { out.already.push({ ...item, why: 'already in the app (same receipt, student, term and amount)' }); continue; }
      if (seen.has(k)) { out.already.push({ ...item, why: 'the same payment is twice in the files' }); continue; }
      seen.add(k);
      if (p.special) { // two thirds to the morning bus, one third to the evening bus
        for (const share of specialShares(p.amount, s.bus_no, s.evening_bus_no)) out.fresh.push({ ...item, bus: share.bus, amount: share.amount, full_amount: p.amount, share: share.bus === s.bus_no ? 'morning bus' : 'evening bus' });
        continue;
      }
      out.fresh.push(item);
    }
    out.files.push({ name: f.name, rows: rep.payments.length, total: r2(total), sheet_total: rep.sheetTotal });
  }
  // a bus and day whose income was loaded earlier already covers these payments
  const groups = new Map();
  for (const x of out.fresh) groups.set(`${x.bus}|${x.date}`, r2((groups.get(`${x.bus}|${x.date}`) || 0) + x.amount));
  const covered = new Set([...groups].filter(([k, sum]) => (dayIncome.get(k) || 0) >= sum).map(([k]) => k));
  const fresh = [];
  for (const x of out.fresh) { if (covered.has(`${x.bus}|${x.date}`)) out.already.push({ ...x, why: 'already counted as the day\'s fee income on this bus' }); else fresh.push(x); }
  out.fresh = fresh;

  const perBus = {};
  for (const x of fresh) { const p = perBus[x.bus] || (perBus[x.bus] = { bus_no: x.bus, payments: 0, amount: 0 }); p.payments++; p.amount = r2(p.amount + x.amount); }
  return {
    files: out.files, fresh, already: out.already, skipped: out.skipped,
    summary: { new: fresh.length, new_amount: r2(fresh.reduce((a, x) => a + x.amount, 0)), already: out.already.length, skipped: out.skipped.length, per_bus: Object.values(perBus).sort((a, b) => a.bus_no.localeCompare(b.bus_no)) },
  };
}

// ---- save what a plan says is new
export async function applyFeeImport({ service, plan }) {
  let added = 0;
  const failed = [];
  for (const x of plan.fresh) {
    try {
      await service.addFee(x.bus, { collected_date: x.date, term: x.term, amount: x.amount, receipt_no: x.receipt, admission_no: x.adm, special: Boolean(x.special), extra: Boolean(x.extra), note: `${x.special ? `Special bus fee (${x.share}) · ` : ''}Receipt ${x.receipt} · ${x.student} (${x.adm})${x.mode ? ` · ${x.mode.replace(/\s*-\s*\d+\s*-\s*QR Code/i, '')}` : ''}` });
      added++;
    } catch (e) { failed.push(`${x.file} row ${x.row} (receipt ${x.receipt}): ${e.message}`); }
  }
  return { added, failed };
}

export function skippedFeesCsv(skipped) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['File,Row,Receipt no,Date,Student,Admission no,Class,Term,Amount,Why it was not loaded', ...skipped.map((s) => [s.file, s.row, s.receipt, s.date, s.name, s.adm, s.cls, s.term, s.amount, s.reason].map(q).join(','))].join('\n') + '\n';
}

// ---- the sample file for the Import page: the same layout as the MAY (3-10) Bus fees collection report, with three example rows
export const FEE_SAMPLE_HEAD = ['SL', 'ReceiptNo', 'ReceiptDate', 'Name', 'Admnno', 'Class-Sec', 'Payment Mode', 'BUS FEES I - (26-27)', 'BUS FEES II -(26-27)', 'BUS FEES III -(26-27)', 'Total'];
export const FEE_SAMPLE_ROWS = [
  ['1', '101', '05/05/2026', 'ANU.R', 'MS1001', 'I-C', 'UPI - 1 - QR Code', '2,000', '-', '-', '2,000'],
  ['2', '102', '06/05/2026', 'BABU.M', 'MS1002', 'V-B', 'Cash-In-Hand', '3,600', '-', '-', '3,600'],
  ['3', '230', '10/08/2026', 'BABU.M', 'MS1002', 'V-B', 'Cash-In-Hand', '-', '3,600', '-', '3,600'],
];
export async function feeTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(FEE_SAMPLE_HEAD).font = { bold: true };
  FEE_SAMPLE_ROWS.forEach((r) => ws.addRow(r));
  ws.addRow(['Total', '', '', '', '', '', '', '', '', '', '9,200']);
  ws.columns.forEach((c, i) => { c.width = [5, 11, 13, 22, 10, 10, 20, 20, 20, 21, 10][i]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
