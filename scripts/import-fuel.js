// Load fuel purchases from the fuel station's monthly statements (Apr_Fuel_Expense.xlsx, MAY.xlsx, JUNE.xlsx ...).
//   node --env-file=.env scripts/import-fuel.js <org-id> [--files "MAY.xlsx,JUNE.xlsx"] [--km "bus km oct month.xlsx"]
//        [--bus-for 9=13,29=15] [--skipped-csv out.csv] [--commit]
//
// A statement has Sl.No, Date, Details, (Credit), Debit. Details looks like
//   Cr.Bill:19913, TN46AB2266, Petrol, Rate:101.57x38.9 lt/nos
// = bill number, registration, Petrol / Diesel / Power (premium petrol = Petrol), price per litre x litres. Debit is the amount.
//
// What is loaded:
//   - a fuel bill on a bus of the school            -> a Refuelling (also posted as a fuel expense)
//   - engine oil (MILCY TURBO) or distilled water    -> an Engine oil / Distilled water expense on that bus
// How the bus is found: the registration; else a registration typed with a slip (closest bus, only when one bus is clearly closest);
// else "BUS NO 4"; else a "CAR 8581" style last four digits that belong to one bus. Every such guess is listed in the preview.
// What is NOT loaded, and is listed (and written to --skipped-csv) so the office can ask the staff:
//   cars, autos, cans and other vehicles that are not buses, lines with no vehicle, a registration that fits two buses, acid.
// With --km, each fuel bill is looked up in the km sheet (same bus, date and litres) and the closing km becomes the odometer reading.
// A bill already loaded for a bus (same bill number) is skipped, so running it again is safe. Without --commit nothing is saved.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const docs = path.join(root, 'data', 'Bus documents');
const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--commit') flags.commit = true;
  else if (['--files', '--km', '--bus-for', '--skipped-csv', '--file'].includes(args[i])) flags[args[i].slice(2)] = args[++i];
  else positional.push(args[i]);
}
const orgId = positional[0];
if (!orgId) {
  console.error('Usage: node --env-file=.env scripts/import-fuel.js <org-id> [--files "MAY.xlsx,JUNE.xlsx"] [--km "bus km oct month.xlsx"] [--bus-for 9=13] [--skipped-csv out.csv] [--commit]\nFind the organisation id with: node --env-file=.env scripts/admin.js list');
  process.exit(1);
}
const fileNames = String(flags.files || flags.file || 'Apr_Fuel_Expense.xlsx').split(',').map((f) => f.trim()).filter(Boolean);
const busFor = Object.fromEntries(String(flags['bus-for'] || '').split(',').filter(Boolean).map((p) => p.split('=').map((x) => x.trim()))); // "ROW=BUS" or "FILE:ROW=BUS"

const plain = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '');
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const money = (n) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
// the sheet's date: a real date cell is read in UTC (Excel stores midnight); text is yyyy-mm-dd
const dayOf = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : '');
const fuelName = (w) => (/power/i.test(w) ? 'Petrol' : w[0].toUpperCase() + w.slice(1).toLowerCase());

// ---- which bus
function makeFinder(buses) {
  const regs = buses.filter((b) => b.reg_no).map((b) => [b.bus_no, norm(b.reg_no), b.reg_no]);
  return (text) => {
    const t = String(text);
    const busNo = t.match(/BU[SD]\s*NO\.?\s*(\d{1,2})\b/i);
    const stripped = t.replace(/BU[SD]\s*NO\.?\s*\d{1,2}/gi, ' ');
    const cands = [...stripped.toUpperCase().matchAll(/TN\s?\d?\s?\d{0,2}\s?[A-Z]{0,2}\s?\d{3,5}|TNAE\d+|[A-Z]{0,2}\d{4}/g)].map((m) => norm(m[0])).filter((x) => x.length >= 4);
    for (const c of cands) { const e = regs.filter(([, r]) => r === c); if (e.length === 1) return { bus: e[0][0], how: 'registration' }; }
    let tie = '';
    for (const c of cands) {
      if (c.length < 7) continue;
      const e = regs.map(([b, r, raw]) => [b, lev(c, r), raw]).sort((a, b) => a[1] - b[1]);
      if (e[0][1] <= 2 && (!e[1] || e[1][1] > e[0][1])) return { bus: e[0][0], how: `typed "${c}", nearest ${e[0][2]}` };
      if (e[0][1] <= 2) tie = `"${c}" could be bus ${e.filter((x) => x[1] === e[0][1]).map((x) => x[0]).join(' or ')}`;
    }
    if (tie) return { bus: null, reason: `registration unclear: ${tie}` };
    if (busNo) { const b = busNo[1].padStart(2, '0'); if (regs.some(([x]) => x === b)) return { bus: b, how: `"bus no ${busNo[1]}"` }; }
    for (const d of [...stripped.toUpperCase().matchAll(/(?<![0-9])(\d{4})(?![0-9])/g)].map((m) => m[1])) {
      const e = regs.filter(([, r]) => r.endsWith(d));
      if (e.length === 1) return { bus: e[0][0], how: `last 4 digits ${d}` };
    }
    return null;
  };
}

// ---- read a statement
async function readStatement(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets.find((s) => s.rowCount > 0);
  let at = { date: 2, details: 3, debit: 4 };
  const lines = [];
  let sheetTotal = null;
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const h = [1, 2, 3, 4, 5, 6].map((c) => String(plain(row.getCell(c).value)).toLowerCase());
    if (h.includes('details')) { at = { date: h.indexOf('date') + 1, details: h.indexOf('details') + 1, debit: h.indexOf('debit') + 1 }; return; }
    if (/^total/i.test(String(plain(row.getCell(1).value)))) { sheetTotal = Number(plain(row.getCell(at.debit).value)); return; }
    const date = dayOf(plain(row.getCell(at.date).value));
    const details = String(plain(row.getCell(at.details).value) || '').trim();
    if (!date || !details) {
      const t = Number(plain(row.getCell(at.debit).value));
      if (!date && !details && t > 1000) sheetTotal = t; // a total row without the word
      return;
    }
    lines.push({ file: path.basename(file), row: n, date, details, amount: Number(plain(row.getCell(at.debit).value)) || 0 });
  });
  return { lines, sheetTotal };
}

// ---- the km sheet: closing km at a fill, by bus, date and litres
async function readKm(file, buses) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const byReg = new Map(buses.filter((b) => b.reg_no).map((b) => [norm(b.reg_no), b.bus_no]));
  const fixDate = (d) => { // a date cell was typed d/m but read m/d (swap back); text is d/m/yy
    d = String(d);
    let m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (m) return `${m[1]}-${m[3]}-${m[2]}`;
    m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return '';
  };
  const out = [];
  let bus = '';
  let cols = null;
  wb.worksheets[0].eachRow({ includeEmpty: false }, (row, n) => {
    const cell = plain(row.getCell(1).value);
    const a = String(cell instanceof Date ? cell.toISOString().slice(0, 10) : cell || '');
    if (/VECH|VEHI/i.test(a)) { const r = norm(a.replace(/.*NO\.?/i, '')); bus = byReg.get(r) || [...byReg].find(([k]) => k.endsWith(r) || r.endsWith(k))?.[1] || ''; cols = null; return; }
    if (/^DATE$/i.test(a)) { cols = {}; for (let c = 1; c <= 10; c++) { const h = String(plain(row.getCell(c).value)).toUpperCase(); if (/LITRE/.test(h)) cols.litre = c; else if (/QTY/.test(h)) cols.qty = c; else if (/OPEN/.test(h)) cols.open = c; else if (/CLOS/.test(h)) cols.close = c; } return; }
    if (!cols || !bus || !cols.open || !cols.close) return;
    const d = fixDate(a);
    if (!d) return;
    const open = Number(plain(row.getCell(cols.open).value));
    const close = Number(plain(row.getCell(cols.close).value));
    out.push({ row: n, bus, date: d, litres: Number(plain(row.getCell(cols.litre || cols.qty).value)), close: close > 0 && open > 0 && close > open ? close : null });
  });
  return out;
}

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const school = storage.forSchool(orgId);
  const service = createService(school, { user: 'fuel import' });
  const buses = await service.listBuses();
  const findBus = makeFinder(buses);
  const kmRows = flags.km ? await readKm(path.resolve(docs, flags.km), buses) : [];
  const usedKm = new Set();

  const fuel = [];
  const extras = []; // engine oil, distilled water
  const skipped = [];
  const guesses = [];
  const perFile = [];
  for (const name of fileNames) {
    const { lines, sheetTotal } = await readStatement(path.resolve(docs, name));
    // the fuel each price belongs to in this statement, to name the fuel on a line that does not say it
    const rateFuel = new Map();
    for (const l of lines) {
      const w = (l.details.match(/\b(Petrol|Diesel|Power)\b/i) || [])[1];
      const r = (l.details.match(/Rate:\s*([\d.]+)/i) || [])[1];
      if (w && r) { const set = rateFuel.get(r) || new Set(); set.add(fuelName(w)); rateFuel.set(r, set); }
    }
    let loadedSum = 0;
    let skippedSum = 0;
    for (const l of lines) {
      const d = l.details;
      const bill = (d.match(/Bill:\s*([^,]+?)\s*,/i) || [])[1] || '';
      const rate = d.match(/Rate:\s*([\d.]+)\s*x\s*([\d.]+)/i);
      const wordFuel = (d.match(/\b(Petrol|Diesel|Power)\b/i) || [])[1];
      const kind = /DISTILLED/i.test(d) ? 'Distilled water' : /MILCY|\bOIL\b/i.test(d) ? 'Engine oil' : /\bACID\b/i.test(d) ? 'Acid' : rate ? 'fuel' : 'other';
      const forced = busFor[`${l.file}:${l.row}`] ?? busFor[l.row];
      const what = d.replace(/Rate:.*$/i, '').replace(/Cr\.Bill:\s*[^,]+,?/i, '');
      const found = forced ? { bus: forced, how: `you chose bus ${forced}` } : findBus(what) || findBus(d);
      const base = { ...l, bill };
      const skip = (reason) => { skipped.push({ ...base, litres: rate ? Number(rate[2]) : undefined, reason }); skippedSum += l.amount; };
      if (kind === 'Acid') { skip('Acid: not a category in the app'); continue; }
      if (kind === 'other' || !rate) { skip('not a fuel bill that could be read'); continue; }
      if (!found || !found.bus) { skip(found?.reason || 'no bus registration on the line (car, auto, can or unknown)'); continue; }
      if (found.how !== 'registration') guesses.push({ ...base, bus: found.bus, how: found.how });
      if (kind !== 'fuel') { extras.push({ ...base, kind, bus: found.bus }); loadedSum += l.amount; continue; }
      let fuelType = wordFuel ? fuelName(wordFuel) : null;
      if (!fuelType) { const s = rateFuel.get(rate[1]); if (s && s.size === 1) fuelType = [...s][0]; }
      if (!fuelType) { skip('cannot tell petrol from diesel'); continue; }
      const litres = Number(rate[2]);
      const km = kmRows.find((k) => !usedKm.has(k.row) && k.bus === found.bus && k.date === l.date && Math.abs(k.litres - litres) < 0.05);
      if (km) usedKm.add(km.row);
      fuel.push({ ...base, bus: found.bus, fuel_type: fuelType, litres, odo: km?.close || null, kmFound: !!km });
      loadedSum += l.amount;
    }
    perFile.push({ name, lines: lines.length, sheetTotal, loadedSum, skippedSum });
  }

  // already loaded
  const have = new Set();
  for (const bus of new Set(fuel.map((r) => r.bus))) for (const f of (await service.getFuel(bus)).records || []) if (f.bill_no) have.add(`${bus}|${f.bill_no}`);
  const items = await school.read('Expense items');
  const noteOf = (x) => `${x.kind} · bill ${x.bill}`;
  const haveExtra = (x) => items.some((i) => i.bus_no === x.bus && i.category === x.kind && i.record_status !== 'Removed' && i.note === noteOf(x));
  const freshFuel = fuel.filter((r) => !have.has(`${r.bus}|${r.bill}`));
  const freshExtras = extras.filter((x) => !haveExtra(x));

  console.log(`\nStatements: ${fileNames.join(', ')}`);
  for (const f of perFile) console.log(`  ${f.name}: ${f.lines} lines · to be loaded ₹${money(f.loadedSum)} + not loaded ₹${money(f.skippedSum)} = ₹${money(f.loadedSum + f.skippedSum)} · the sheet's own total ${f.sheetTotal === null ? 'was not found' : '₹' + money(f.sheetTotal)}`);
  console.log(`\nFuel bills: ${fuel.length} on a bus (${fuel.length - freshFuel.length} already loaded, ${freshFuel.length} to add): ₹${money(freshFuel.reduce((s, r) => s + r.amount, 0))}`);
  const perBus = {};
  for (const r of freshFuel) { const p = perBus[r.bus] || (perBus[r.bus] = { n: 0, litres: 0, amount: 0, odo: 0, types: new Set() }); p.n++; p.litres += r.litres; p.amount += r.amount; if (r.odo) p.odo++; p.types.add(r.fuel_type); }
  for (const [b, p] of Object.entries(perBus).sort()) console.log(`    Bus ${b}: ${p.n} bills, ${money(p.litres)} L, ₹${money(p.amount)} (${[...p.types].join('/')}), ${p.odo} with an odometer reading`);
  if (flags.km) console.log(`  Odometer readings found: ${freshFuel.filter((r) => r.odo).length} of ${freshFuel.length} (${freshFuel.filter((r) => r.kmFound && !r.odo).length} matched a km row with no usable closing km)`);
  console.log(`Oil / water: ${freshExtras.length} to add (${extras.length - freshExtras.length} already loaded): ${['Engine oil', 'Distilled water'].map((k) => `${freshExtras.filter((x) => x.kind === k).length} ${k}`).join(', ')}`);
  if (guesses.length) {
    console.log(`\nBus worked out from a typo or a hint (${guesses.length}) — please glance at these:`);
    for (const g of guesses) console.log(`    ${g.file} row ${g.row}  ${g.date}  bill ${g.bill}  -> bus ${g.bus}  [${g.how}]  "${g.details.replace(/Rate:.*/i, '').trim()}"`);
  }
  console.log(`\nNOT loaded (${skipped.length}):`);
  for (const s of skipped) console.log(`    ${s.file} row ${s.row}  ${s.date}  bill ${s.bill}  ₹${money(s.amount)}  ${s.reason}  | ${s.details}`);
  if (flags['skipped-csv']) {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    fs.writeFileSync(path.resolve(flags['skipped-csv']), ['File,Row,Date,Bill no,Litres,Amount,What is written,Why it was not loaded', ...skipped.map((s) => [s.file, s.row, s.date, s.bill, s.litres ?? '', s.amount, s.details, s.reason].map(q).join(','))].join('\n') + '\n');
    console.log(`\nThe list of skipped lines is saved to ${flags['skipped-csv']}`);
  }

  if (!flags.commit) console.log('\nPreview only; nothing was saved. Run again with --commit to load it.');
  else {
    let added = 0;
    const failed = [];
    for (const r of freshFuel) {
      try { await service.addFuel(r.bus, { record_type: 'Refuelling', fuel_type: r.fuel_type, fuel_date: r.date, litres: r.litres, amount: r.amount, bill_no: r.bill, ...(r.odo ? { odometer_km: r.odo } : {}) }); added++; }
      catch (e) { failed.push(`${r.file} row ${r.row} (bill ${r.bill}): ${e.message}`); }
    }
    for (const x of freshExtras) {
      try { await service.saveExpense({ bus_no: x.bus, report_date: x.date, category: x.kind, amount: x.amount, note: noteOf(x) }); added++; }
      catch (e) { failed.push(`${x.file} row ${x.row} (${x.kind}): ${e.message}`); }
    }
    console.log(`\nDone: ${added} records added, ${failed.length} failed.`);
    for (const f of failed) console.log(`  ${f}`);
  }
} finally {
  await storage.close();
}
