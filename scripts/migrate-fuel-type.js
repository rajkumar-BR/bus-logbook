// One-time move to "Diesel / petrol":
//   - every expense with the old category "Diesel" becomes "Diesel / petrol"
//   - every fuel record that has no fuel yet is marked Diesel, except the bills in --petrol "BILL,BILL,..." (those are Petrol)
//   node --env-file=.env scripts/migrate-fuel-type.js <org-id> [--petrol 19913,19921,...] [--commit]
// Without --commit it only counts what would change. Safe to run again.

import { createPostgresStorage } from '../src/storage/postgres.js';
import { FUEL_CATEGORY } from '../src/schema.js';

const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--commit') flags.commit = true;
  else if (args[i] === '--petrol') flags.petrol = args[++i];
  else positional.push(args[i]);
}
const orgId = positional[0];
if (!orgId) { console.error('Usage: node --env-file=.env scripts/migrate-fuel-type.js <org-id> [--petrol BILL,BILL] [--commit]'); process.exit(1); }
const petrol = new Set(String(flags.petrol || '').split(',').map((x) => x.trim()).filter(Boolean));

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const st = storage.forSchool(orgId);
  const plan = await st.transact((tx) => {
    const items = tx.read('Expense items').filter((x) => x.category === 'Diesel');
    const fuels = tx.read('Fuel records').filter((f) => !f.fuel_type);
    const asPetrol = fuels.filter((f) => petrol.has(String(f.bill_no)));
    const summary = { expenses: items.length, fuel_records: fuels.length, petrol: asPetrol.length };
    if (!flags.commit) { return summary; }
    tx.update('Expense items', (x) => x.category === 'Diesel', { category: FUEL_CATEGORY });
    tx.update('Fuel records', (f) => !f.fuel_type && petrol.has(String(f.bill_no)), { fuel_type: 'Petrol' });
    tx.update('Fuel records', (f) => !f.fuel_type, { fuel_type: 'Diesel' });
    tx.append('Change log', [{ timestamp: new Date().toISOString(), user: 'fuel migration', action: 'Changed', tab: 'Expense items', record_id: 'Diesel', field: 'category', old_value: 'Diesel', new_value: FUEL_CATEGORY }]);
    return summary;
  });
  console.log(`${flags.commit ? 'Changed' : 'Would change'}: ${plan.expenses} expenses to "${FUEL_CATEGORY}", ${plan.fuel_records} fuel records get a fuel (${plan.petrol} Petrol, ${plan.fuel_records - plan.petrol} Diesel).`);
  if (!flags.commit) console.log('Preview only; run again with --commit.');
} finally {
  await storage.close();
}
