// Load fuel purchases from the fuel station's monthly statements (Apr_Fuel_Expense.xlsx, MAY.xlsx, JUNE.xlsx ...).
//   node --env-file=.env scripts/import-fuel.js <org-id> [--files "MAY.xlsx,JUNE.xlsx"] [--km "bus km oct month.xlsx"]
//        [--bus-for 9=13,29=15] [--skipped-csv out.csv] [--commit]
// The same loading is on the Import page (Fuel expense); the rules are in src/fuel-import.js. Without --commit nothing is saved.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';
import { planFuelImport, applyFuelImport, skippedCsv } from '../src/fuel-import.js';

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
const names = String(flags.files || flags.file || 'Apr_Fuel_Expense.xlsx').split(',').map((f) => f.trim()).filter(Boolean);
const busFor = Object.fromEntries(String(flags['bus-for'] || '').split(',').filter(Boolean).map((p) => p.split('=').map((x) => x.trim())));
const money = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const school = storage.forSchool(orgId);
  const service = createService(school, { user: 'fuel import' });
  const plan = await planFuelImport({
    service, school, busFor,
    statements: names.map((n) => ({ name: n, source: path.resolve(docs, n) })),
    km: flags.km ? { source: path.resolve(docs, flags.km) } : null,
  });
  const s = plan.summary;
  console.log(`\nStatements: ${names.join(', ')}`);
  for (const f of plan.statements) console.log(`  ${f.name}: ${f.lines} lines · to be loaded ₹${money(f.to_load)} + not loaded ₹${money(f.not_loaded)} = ₹${money(f.to_load + f.not_loaded)} · the sheet's own total ${f.sheet_total === null ? 'was not found' : '₹' + money(f.sheet_total)}`);
  console.log(`\nFuel bills: ${plan.fuel.length} on a bus (${s.fuel_already} already loaded, ${s.fuel_new} to add): ₹${money(s.amount_new)}`);
  for (const p of s.per_bus) console.log(`    Bus ${p.bus_no}: ${p.bills} bills, ${money(p.litres)} L, ₹${money(p.amount)} (${p.fuels.join('/')}), ${p.odometer} with an odometer reading`);
  if (s.km_sheet) console.log(`  Odometer readings found: ${s.odometer_found} of ${s.fuel_new} (${s.odometer_unusable} matched a km row with no usable closing km)`);
  console.log(`Oil / water: ${s.extras_new} to add (${s.extras_already} already loaded)`);
  if (plan.guesses.length) {
    console.log(`\nBus worked out from a typo or a hint (${plan.guesses.length}) — please glance at these:`);
    for (const g of plan.guesses) console.log(`    ${g.file} row ${g.row}  ${g.date}  bill ${g.bill}  -> bus ${g.bus}  [${g.how}]  "${g.details.replace(/Rate:.*/i, '').trim()}"`);
  }
  console.log(`\nNOT loaded (${plan.skipped.length}):`);
  for (const k of plan.skipped) console.log(`    ${k.file} row ${k.row}  ${k.date}  bill ${k.bill}  ₹${money(k.amount)}  ${k.reason}  | ${k.details}`);
  if (flags['skipped-csv']) { fs.writeFileSync(path.resolve(flags['skipped-csv']), skippedCsv(plan.skipped)); console.log(`\nThe list of skipped lines is saved to ${flags['skipped-csv']}`); }

  if (!flags.commit) console.log('\nPreview only; nothing was saved. Run again with --commit to load it.');
  else {
    const done = await applyFuelImport({ service, plan });
    console.log(`\nDone: ${done.added} records added, ${done.failed.length} failed.`);
    for (const f of done.failed) console.log(`  ${f}`);
  }
} finally {
  await storage.close();
}
