// Load a month of fuel purchases from the fuel station's statement (for example "Apr_Fuel_Expense.xlsx").
//   node --env-file=.env scripts/import-fuel.js <org-id> [--file "path.xlsx"] [--bus-for 9=13,29=15] [--water-bus 15] [--commit]
//
// The sheet has Sl.No, Date, Details, Credit, Debit. Details looks like
//   Cr.Bill:19913, TN46AB2266, Petrol, Rate:101.57x38.9 lt/nos
// = bill number, registration number, Petrol or Diesel, price per litre x litres. Debit is the bill amount.
// Each row becomes a Refuelling on the bus with that registration number (so it is also posted as a fuel expense).
//   - a registration that is not one of the school's buses (a car, say) is NOT loaded unless --bus-for names the bus for that sheet row
//   - a Distilled water line is loaded as a Distilled water expense on the --water-bus bus (else listed, not loaded)
//   - any other line that is not a fuel bill is listed, not loaded
//   - a bill already loaded for that bus is skipped, so it is safe to run again
// Without --commit it only shows what would be loaded (a preview; nothing is saved).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--commit') flags.commit = true;
  else if (args[i] === '--file') flags.file = args[++i];
  else if (args[i] === '--bus-for') flags.busFor = args[++i]; // sheet row = bus, for a row whose registration is not a bus: 9=13,29=15
  else if (args[i] === '--water-bus') flags.waterBus = args[++i]; // the bus that gets a Distilled water line
  else positional.push(args[i]);
}
const orgId = positional[0];
if (!orgId) {
  console.error('Usage: node --env-file=.env scripts/import-fuel.js <org-id> [--file "path.xlsx"] [--bus-for 9=13,29=15] [--water-bus 15] [--commit]\nFind the organisation id with: node --env-file=.env scripts/admin.js list');
  process.exit(1);
}
const file = path.resolve(flags.file || path.join(root, 'data', 'Bus documents', 'Apr_Fuel_Expense.xlsx'));

const workbook = new ExcelJS.Workbook();
await workbook.xlsx.readFile(file);
const sheet = workbook.worksheets.find((ws) => ws.rowCount > 0);
const plain = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '');
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Excel dates are stored at midnight; read them in UTC so the day is the one typed in the sheet
const isoDay = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : '');

const busFor = Object.fromEntries(String(flags.busFor || '').split(',').filter(Boolean).map((p) => p.split('=').map((x) => x.trim())));
const rows = [];
const unclear = [];
const water = [];
sheet.eachRow({ includeEmpty: false }, (row, n) => {
  const date = plain(row.getCell(2).value);
  const details = String(plain(row.getCell(3).value) || '').trim();
  const debit = Number(plain(row.getCell(5).value));
  if (!(date instanceof Date) || !details) return; // the heading and the total row
  const m = details.match(/Bill:\s*([^,]+),\s*(.*?),\s*(Petrol|Diesel)\s*,\s*Rate:\s*([\d.]+)\s*x\s*([\d.]+)/i);
  const w = details.match(/Bill:\s*([^,]+),\s*DISTILLED WATER/i);
  if (w) { water.push({ row: n, date: isoDay(date), bill_no: w[1].trim(), amount: debit }); return; }
  if (!m) { unclear.push({ row: n, date: isoDay(date), details, amount: debit }); return; }
  rows.push({ row: n, date: isoDay(date), bill_no: m[1].trim(), reg: m[2].trim(), fuel: m[3][0].toUpperCase() + m[3].slice(1).toLowerCase(), rate: Number(m[4]), litres: Number(m[5]), amount: debit });
});

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const service = createService(storage.forSchool(orgId), { user: 'fuel import' });
  const buses = await service.listBuses();
  const byReg = new Map(buses.filter((b) => b.reg_no).map((b) => [norm(b.reg_no), b.bus_no]));

  const load = [];
  const notBuses = [];
  for (const r of rows) {
    const bus_no = busFor[r.row] || byReg.get(norm(r.reg));
    if (bus_no) load.push({ ...r, bus_no }); else notBuses.push(r);
  }

  // bills already saved for a bus
  const have = new Set();
  for (const bus_no of new Set(load.map((r) => r.bus_no))) {
    for (const f of (await service.getFuel(bus_no)).records || []) if (f.bill_no) have.add(`${bus_no}|${f.bill_no}`);
  }
  const fresh = load.filter((r) => !have.has(`${r.bus_no}|${r.bill_no}`));

  // distilled water already saved (same bus and bill number in the note)
  const noteOf = (x) => `Distilled water · bill ${x.bill_no}`;
  const items = await storage.forSchool(orgId).read('Expense items');
  const waterFresh = flags.waterBus ? water.filter((x) => !items.some((i) => i.bus_no === flags.waterBus && i.category === 'Distilled water' && i.record_status !== 'Removed' && i.note === noteOf(x))) : [];
  const money = (n) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  console.log(`\nRead ${path.basename(file)}: ${rows.length} fuel bills.`);
  console.log(`  ${load.length} are for a bus of the school (${load.length - fresh.length} already loaded, ${fresh.length} to add): ₹${money(fresh.reduce((s, r) => s + r.amount, 0))}`);
  const perBus = {};
  for (const r of fresh) { const p = perBus[r.bus_no] || (perBus[r.bus_no] = { n: 0, litres: 0, amount: 0, fuel: new Set() }); p.n++; p.litres += r.litres; p.amount += r.amount; p.fuel.add(r.fuel); }
  for (const [b, p] of Object.entries(perBus).sort()) console.log(`    Bus ${b}: ${p.n} bills, ${money(p.litres)} L, ₹${money(p.amount)} (${[...p.fuel].join('/')})`);
  if (flags.waterBus) console.log(`\n  Distilled water: ${waterFresh.length} to add on bus ${flags.waterBus}${water.length - waterFresh.length ? `, ${water.length - waterFresh.length} already there` : ''}: ${waterFresh.map((x) => `${x.date} bill ${x.bill_no} ₹${money(x.amount)}`).join('; ')}`);
  if (notBuses.length) {
    console.log(`\n  ${notBuses.length} bills are for a registration that is not a bus here (NOT loaded; use --bus-for ROW=BUS):`);
    for (const r of notBuses) console.log(`    row ${r.row}  ${r.date}  bill ${r.bill_no}  "${r.reg}"  ${r.fuel}  ₹${money(r.amount)}`);
  }
  if (unclear.length) {
    console.log(`\n  ${unclear.length} lines could not be read as a fuel bill (NOT loaded):`);
    for (const u of unclear) console.log(`    row ${u.row}  ${u.date}  "${u.details}"  ₹${money(u.amount)}`);
  }

  if (!flags.commit) console.log('\nPreview only; nothing was saved. Run again with --commit to load it.');
  else {
    let added = 0;
    const failed = [];
    for (const r of fresh) {
      try {
        await service.addFuel(r.bus_no, { record_type: 'Refuelling', fuel_date: r.date, fuel_type: r.fuel, litres: r.litres, amount: r.amount, bill_no: r.bill_no });
        added++;
      } catch (e) { failed.push(`row ${r.row} (bill ${r.bill_no}): ${e.message}`); }
    }
    for (const x of waterFresh) {
      try { await service.saveExpense({ bus_no: flags.waterBus, report_date: x.date, category: 'Distilled water', amount: x.amount, note: noteOf(x) }); added++; }
      catch (e) { failed.push(`row ${x.row} (distilled water): ${e.message}`); }
    }
    console.log(`\nDone: ${added} records added, ${failed.length} failed.`);
    for (const f of failed) console.log(`  ${f}`);
  }
} finally {
  await storage.close();
}
