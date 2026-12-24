// Loading fuel purchases from the fuel station's monthly statements (Apr_Fuel_Expense.xlsx, MAY.xlsx, JUNE.xlsx ...).
// Used by the Import page (Fuel expense) and by scripts/import-fuel.js.
//
// A statement has Sl.No, Date, Details, (Credit), Debit. Details looks like
//   Cr.Bill:19913, TN46AB2266, Petrol, Rate:101.57x38.9 lt/nos
// = bill number, registration, Petrol / Diesel / Power (premium petrol = Petrol), price per litre x litres. Debit is the amount.
//
// What is loaded:
//   - a fuel bill on a bus of the school            -> a Refuelling (also posted as a fuel expense)
//   - engine oil (MILCY TURBO), distilled water, acid or AdBlue -> an Engine oil / Distilled water / Acid / AdBlue expense on that bus
// How the bus is found: the registration; else a registration typed with a slip (the closest bus, only when one bus is clearly closest);
// else "BUS NO 4"; else a "CAR 8581" style last four digits that belong to one bus. Every such guess is listed.
// What is NOT loaded, and is listed so the office can ask the staff:
//   cars, autos, cans and other vehicles that are not buses, lines with no vehicle, a registration that fits two buses.
// With a km sheet, each fuel bill is looked up in it (same bus, date and litres): the closing km becomes the odometer reading, and the
// fill counts as a full tank (the km sheet works out mileage between fills).
// A bill already loaded for a bus (same bill number) is skipped, so loading the same file again is safe.

import ExcelJS from 'exceljs';

const plain = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '');
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fuelName = (w) => (/power/i.test(w) ? 'Petrol' : w[0].toUpperCase() + w.slice(1).toLowerCase());
const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
// the sheet's date: a real date cell is read in UTC (Excel stores midnight); text is yyyy-mm-dd
const dayOf = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : '');

async function workbookOf(source) {
  const wb = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await wb.xlsx.load(source); else await wb.xlsx.readFile(source);
  return wb;
}

// ---- which bus (buses: [{ bus_no, reg_no }])
export function makeFinder(buses) {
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

// ---- read a statement: { lines: [{ file, row, date, details, amount }], sheetTotal }
export async function readStatement(source, name) {
  const wb = await workbookOf(source);
  const ws = wb.worksheets.find((s) => s.rowCount > 0);
  if (!ws) return { lines: [], sheetTotal: null };
  let at = { date: 2, details: 3, debit: 4 };
  const lines = [];
  let sheetTotal = null;
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const h = [1, 2, 3, 4, 5, 6].map((c) => String(plain(row.getCell(c).value)).toLowerCase());
    if (h.includes('details')) { at = { date: h.indexOf('date') + 1, details: h.indexOf('details') + 1, debit: h.indexOf('debit') + 1 || at.debit }; return; }
    if (/^total/i.test(String(plain(row.getCell(1).value)))) { sheetTotal = Number(plain(row.getCell(at.debit).value)); return; }
    const date = dayOf(plain(row.getCell(at.date).value));
    const details = String(plain(row.getCell(at.details).value) || '').trim();
    if (!date || !details) {
      const t = Number(plain(row.getCell(at.debit).value));
      if (!date && !details && t > 1000) sheetTotal = t; // a total row without the word
      return;
    }
    lines.push({ file: name, row: n, date, details, amount: Number(plain(row.getCell(at.debit).value)) || 0 });
  });
  return { lines, sheetTotal };
}

// ---- the km sheet: closing km at a fill, by bus, date and litres
export async function readKm(source, buses) {
  const wb = await workbookOf(source);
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
  (wb.worksheets[0]?.rowCount ? wb.worksheets[0] : { eachRow() {} }).eachRow({ includeEmpty: false }, (row, n) => {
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

// ---- read the statements and say what would be loaded. statements: [{ name, source }] (source = file path or Buffer); km: { source } | null;
// busFor: { 'FILE:ROW' or ROW: bus_no } to place a line the office has sorted out. Nothing is saved here.
export async function planFuelImport({ service, school, statements, km = null, busFor = {} }) {
  const buses = await service.listBuses();
  const findBus = makeFinder(buses);
  const kmRows = km ? await readKm(km.source, buses) : [];
  const usedKm = new Set();
  const fuel = [];
  const extras = [];
  const skipped = [];
  const guesses = [];
  const perFile = [];
  if (!statements.length && km) return planKmOnly({ service, kmRows, name: km.name || 'km sheet' });
  for (const st of statements) {
    const { lines, sheetTotal } = await readStatement(st.source, st.name);
    // the fuel each price belongs to in this statement, to name the fuel on a line that does not say it
    const rateFuel = new Map();
    for (const l of lines) {
      const w = (l.details.match(/\b(Petrol|Diesel|Power)\b/i) || [])[1];
      const r = (l.details.match(/Rate:\s*([\d.]+)/i) || [])[1];
      if (w && r) { const set = rateFuel.get(r) || new Set(); set.add(fuelName(w)); rateFuel.set(r, set); }
    }
    let loaded = 0;
    let notLoaded = 0;
    for (const l of lines) {
      const d = l.details;
      const bill = (d.match(/Bill:\s*([^,]+?)\s*,/i) || [])[1] || '';
      const rate = d.match(/Rate:\s*([\d.]+)\s*x\s*([\d.]+)/i);
      const wordFuel = (d.match(/\b(Petrol|Diesel|Power)\b/i) || [])[1];
      const kind = /DISTILLED/i.test(d) ? 'Distilled water' : /MILCY|\bOIL\b/i.test(d) ? 'Engine oil' : /\bACID\b/i.test(d) ? 'Acid' : /AD\s*-?BLUE/i.test(d) ? 'AdBlue' : rate ? 'fuel' : 'other';
      const forced = busFor[`${l.file}:${l.row}`] ?? busFor[l.row];
      const what = d.replace(/Rate:.*$/i, '').replace(/Cr\.Bill:\s*[^,]+,?/i, '');
      const found = forced ? { bus: forced, how: `chosen: bus ${forced}` } : findBus(what) || findBus(d);
      const base = { ...l, bill };
      const skip = (reason) => { skipped.push({ ...base, litres: rate ? Number(rate[2]) : undefined, reason }); notLoaded += l.amount; };
      if (kind === 'other' || !rate) { skip('not a fuel bill that could be read'); continue; }
      if (!found || !found.bus) { skip(found?.reason || 'no bus registration on the line (car, auto, can or unknown)'); continue; }
      if (found.how !== 'registration') guesses.push({ ...base, bus: found.bus, how: found.how });
      if (kind !== 'fuel') { extras.push({ ...base, kind, bus: found.bus }); loaded += l.amount; continue; }
      let fuelType = wordFuel ? fuelName(wordFuel) : null;
      if (!fuelType) { const s = rateFuel.get(rate[1]); if (s && s.size === 1) fuelType = [...s][0]; }
      if (!fuelType) { skip('cannot tell petrol from diesel'); continue; }
      const litres = Number(rate[2]);
      const k = kmRows.find((x) => !usedKm.has(x.row) && x.bus === found.bus && x.date === l.date && Math.abs(x.litres - litres) < 0.05);
      if (k) usedKm.add(k.row);
      fuel.push({ ...base, bus: found.bus, fuel_type: fuelType, litres, odo: k?.close || null, km_found: !!k });
      loaded += l.amount;
    }
    perFile.push({ name: st.name, lines: lines.length, to_load: loaded, not_loaded: notLoaded, sheet_total: sheetTotal });
  }

  // what is already in the app: the same bill number on the same bus, or the same bus, day, litres and amount (a bill typed in by hand)
  const have = new Set();
  const haveFill = new Set();
  const recOf = new Map(); // the record already in the app, by bill or by fill, to give it an odometer reading from the km sheet
  const fillKey = (bus, date, litres, amount) => `${bus}|${date}|${Number(litres)}|${Number(amount)}`;
  for (const bus of new Set(fuel.map((r) => r.bus))) for (const f of (await service.getFuel(bus)).records || []) {
    if (f.bill_no) { have.add(`${bus}|${f.bill_no}`); recOf.set(`${bus}|${f.bill_no}`, f); }
    haveFill.add(fillKey(bus, f.fuel_date, f.litres, f.amount));
    recOf.set(fillKey(bus, f.fuel_date, f.litres, f.amount), f);
  }
  const items = await school.read('Expense items');
  const noteOf = (x) => `${x.kind} · bill ${x.bill}`;
  const seen = new Set(); // the same bill twice in the files given
  for (const r of fuel) {
    const k = `${r.bus}|${r.bill}`;
    r.already = have.has(k) ? 'bill already in the app' : haveFill.has(fillKey(r.bus, r.date, r.litres, r.amount)) ? 'same bus, day, litres and amount already in the app' : r.bill && seen.has(k) ? 'same bill twice in the files' : '';
    if (r.bill) seen.add(k);
    // already in the app without an odometer reading, and the km sheet has it: give the record its reading
    const rec = have.has(k) ? recOf.get(k) : haveFill.has(fillKey(r.bus, r.date, r.litres, r.amount)) ? recOf.get(fillKey(r.bus, r.date, r.litres, r.amount)) : null;
    if (r.already && r.already !== 'same bill twice in the files' && rec && r.odo && (rec.odometer_km === '' || rec.odometer_km == null)) r.update = { fuel_id: rec.fuel_id, record: rec };
  }
  const seenX = new Set();
  for (const x of extras) {
    x.note = noteOf(x);
    const live = items.filter((i) => i.bus_no === x.bus && i.category === x.kind && i.record_status !== 'Removed');
    const k = `${x.bus}|${x.kind}|${x.bill}|${x.amount}`;
    x.already = live.some((i) => i.note === x.note) ? 'bill already in the app' : live.some((i) => i.report_date === x.date && Number(i.amount) === Number(x.amount)) ? 'same bus, day and amount already in the app' : seenX.has(k) ? 'same bill twice in the files' : '';
    seenX.add(k);
  }

  const fresh = fuel.filter((r) => !r.already);
  const perBus = {};
  for (const r of fresh) { const p = perBus[r.bus] || (perBus[r.bus] = { bus_no: r.bus, bills: 0, litres: 0, amount: 0, odometer: 0, fuels: new Set() }); p.bills++; p.litres += r.litres; p.amount += r.amount; if (r.odo) p.odometer++; p.fuels.add(r.fuel_type); }
  const r2 = (n) => Math.round(n * 100) / 100;
  return {
    statements: perFile,
    fuel, extras, guesses, skipped,
    duplicates: [...fuel.filter((r) => r.already).map((r) => ({ ...r, what: r.fuel_type })), ...extras.filter((x) => x.already).map((x) => ({ ...x, what: x.kind }))],
    summary: {
      fuel_new: fresh.length, fuel_already: fuel.length - fresh.length, amount_new: r2(fresh.reduce((s, r) => s + r.amount, 0)),
      extras_new: extras.filter((x) => !x.already).length, extras_already: extras.filter((x) => x.already).length,
      odometer_updates: fuel.filter((r) => r.update).length,
      odometer_found: fresh.filter((r) => r.odo).length, odometer_unusable: fresh.filter((r) => r.km_found && !r.odo).length, km_sheet: Boolean(km),
      skipped: skipped.length,
      per_bus: Object.values(perBus).sort((a, b) => a.bus_no.localeCompare(b.bus_no)).map((p) => ({ ...p, litres: r2(p.litres), amount: r2(p.amount), fuels: [...p.fuels] })),
    },
  };
}

// ---- the km sheet on its own: each of its fills is looked up among the fuel bills already in the app (same bus, day and litres) and gives that bill its odometer reading
// (and a full tank). A fill with no such bill in the app is listed, so the statement can be loaded first.
async function planKmOnly({ service, kmRows, name }) {
  const fuel = [];
  const skipped = [];
  const used = new Set();
  const recs = new Map();
  for (const bus of new Set(kmRows.map((k) => k.bus))) recs.set(bus, ((await service.getFuel(bus)).records || []).filter((f) => !f.record_type || f.record_type === 'Refuelling'));
  for (const k of kmRows) {
    const base = { file: name, row: k.row, date: k.date, bill: '', amount: 0, details: `bus ${k.bus}, ${k.litres} litres`, litres: k.litres, bus: k.bus };
    const hits = (recs.get(k.bus) || []).filter((f) => f.fuel_date === k.date && Math.abs(Number(f.litres) - k.litres) < 0.05 && !used.has(f.fuel_id));
    const rec = hits.find((f) => f.odometer_km === '' || f.odometer_km == null) || hits[0];
    if (!rec) { skipped.push({ ...base, reason: 'no fuel bill in the app for this bus on this day with these litres: load the fuel statement first' }); continue; }
    used.add(rec.fuel_id);
    const row = { ...base, bill: rec.bill_no || '', amount: Number(rec.amount) || 0, fuel_type: rec.fuel_type, odo: k.close, km_found: true };
    if (!k.close) { skipped.push({ ...base, bill: row.bill, amount: row.amount, reason: 'the closing km is missing or not larger than the opening km' }); continue; }
    if (rec.odometer_km !== '' && rec.odometer_km != null) fuel.push({ ...row, already: 'the bill already has an odometer reading' });
    else fuel.push({ ...row, already: 'in the app: its odometer reading is added', update: { fuel_id: rec.fuel_id, record: rec } });
  }
  const updates = fuel.filter((r) => r.update);
  return {
    statements: [], fuel, extras: [], guesses: [], skipped,
    duplicates: fuel.filter((r) => !r.update).map((r) => ({ ...r, what: r.fuel_type })),
    summary: { fuel_new: 0, fuel_already: fuel.length - updates.length, amount_new: 0, extras_new: 0, extras_already: 0, odometer_updates: updates.length, odometer_found: 0, odometer_unusable: 0, km_sheet: true, km_only: true, skipped: skipped.length, per_bus: [] },
  };
}

// ---- save what a plan says is new
export async function applyFuelImport({ service, plan }) {
  let added = 0;
  let updated = 0;
  const failed = [];
  for (const r of plan.fuel.filter((x) => !x.already)) {
    try { await service.addFuel(r.bus, { record_type: 'Refuelling', fuel_type: r.fuel_type, fuel_date: r.date, litres: r.litres, amount: r.amount, bill_no: r.bill, ...(r.odo ? { odometer_km: r.odo, full_tank: true } : {}) }); added++; }
    catch (e) { failed.push(`${r.file} row ${r.row} (bill ${r.bill}): ${e.message}`); }
  }
  for (const r of plan.fuel.filter((x) => x.update)) { // a bill already in the app: only its odometer reading and full tank are added
    const o = r.update.record;
    try { await service.updateFuel(r.update.fuel_id, { record_type: o.record_type, fuel_type: o.fuel_type, fuel_date: o.fuel_date, litres: o.litres, amount: o.amount, bill_no: o.bill_no, station: o.station, odometer_km: r.odo, full_tank: true }); updated++; }
    catch (e) { failed.push(`${r.file} row ${r.row} (bill ${r.bill}): odometer not added: ${e.message}`); }
  }
  for (const x of plan.extras.filter((e) => !e.already)) {
    try { await service.saveExpense({ bus_no: x.bus, report_date: x.date, category: x.kind, amount: x.amount, note: x.note }); added++; }
    catch (e) { failed.push(`${x.file} row ${x.row} (${x.kind}): ${e.message}`); }
  }
  return { added, updated, failed };
}

// the lines that were not loaded, as CSV text for the office to take to the staff
export function skippedCsv(skipped) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['File,Row,Date,Bill no,Litres,Amount,What is written,Why it was not loaded', ...skipped.map((s) => [s.file, s.row, s.date, s.bill, s.litres ?? '', s.amount, s.details, s.reason].map(q).join(','))].join('\n') + '\n';
}

// ---- sample files, shaped like the ones the importer reads (the sample figures are made up)
export const STATEMENT_SAMPLE = [
  ['1', new Date(Date.UTC(2026, 4, 2)), 'Cr.Bill:100, TN01AB1234, Diesel, Rate:100.35x50.00 lt/nos', 5017.5],
  ['2', new Date(Date.UTC(2026, 4, 5)), 'Cr.Bill:101, TN01AB1234, Rate:100.35x40.00 lt/nos', 4014],
  ['3', new Date(Date.UTC(2026, 4, 9)), 'Cr.Bill:102, TN01AB1234, MILCY TURBO 15/40 1 ltr, Rate:300x1.00 lt/nos', 300],
];
export async function statementTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['Sl.No', 'Date', 'Details', 'Debit']).font = { bold: true };
  STATEMENT_SAMPLE.forEach((r) => ws.addRow(r));
  ws.getColumn(2).numFmt = 'dd/mm/yyyy';
  ws.addRow(['Total Amount', '', '', STATEMENT_SAMPLE.reduce((a, r) => a + r[3], 0)]);
  ws.columns.forEach((c, i) => { c.width = [14, 12, 70, 12][i]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
export const KM_SAMPLE_HEAD = ['DATE', 'BILL NO.', 'LITRE', 'QTY', 'OPENING K.M', 'CLOSING  K.M'];
export const KM_SAMPLE_ROWS = [['02/05/2026', 100, 50, 50, 41000, 41310], ['05/05/2026', 101, 40, 40, 41310, 41590]];
export async function kmSheetTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['BUS NO : 1']);
  ws.addRow(['VECHILE NO.    TN01 AB1234']).font = { bold: true };
  ws.addRow(KM_SAMPLE_HEAD).font = { bold: true };
  KM_SAMPLE_ROWS.forEach((r) => ws.addRow(r));
  ws.addRow([]);
  ws.addRow(['BUS NO : 2']);
  ws.addRow(['VECHILE NO.    (the next bus\'s registration, then its own rows)']);
  ws.columns.forEach((c) => { c.width = 16; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
