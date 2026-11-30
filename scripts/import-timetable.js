// One-time load of the bus timetables from the "BUS DETAILS WITH TIMINGS" workbook.
//   node --env-file=.env scripts/import-timetable.js <org-id> [--file "path.xlsx"] [--commit]
//
// Without --commit it only shows what would be loaded (a preview; nothing is saved).
// With --commit it adds each bus's trips, stops and trip km through the app's own rules, so the
// change log is filled in too. A bus that already has a timetable is skipped, so the script is safe to run again.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';
import { parseTimetableRows } from '../src/timetable-import.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--commit') flags.commit = true;
  else if (args[i] === '--file') flags.file = args[++i];
  else positional.push(args[i]);
}
const orgId = positional[0];
if (!orgId) {
  console.error('Usage: node --env-file=.env scripts/import-timetable.js <org-id> [--file "path.xlsx"] [--commit]\nFind the organisation id with: node --env-file=.env scripts/admin.js list');
  process.exit(1);
}
const file = path.resolve(flags.file || path.join(root, 'data', 'Bus documents', 'BUS DETAILS WITH TIMINGS (2).xlsx'));

const workbook = new ExcelJS.Workbook();
await workbook.xlsx.readFile(file);
const sheet = workbook.worksheets.find((ws) => ws.rowCount > 0);
const rows = [];
sheet.eachRow({ includeEmpty: true }, (row, n) => { rows[n - 1] = row.values.slice(1); });
for (let i = 0; i < rows.length; i++) rows[i] ||= [];
const { buses, warnings } = parseTimetableRows(rows);

const km = (v) => (v === '' ? '—' : `${v} km`);
console.log(`\nRead ${path.basename(file)}: ${buses.length} buses, ${buses.reduce((a, b) => a + b.trips.reduce((x, t) => x + t.stops.length, 0), 0)} stops.\n`);

// Which app bus a sheet bus number is: 1 -> "01", or exactly as written.
const appBusFor = (sheetNo, known) => [sheetNo, sheetNo.padStart(2, '0'), String(Number(sheetNo))].find((c) => known.has(c)) || null;

let service = null;
let storage = null;
let known = null;
try {
  storage = createPostgresStorage(process.env);
  await storage.init();
  service = createService(storage.forSchool(orgId), { user: 'timetable import' });
  known = new Set((await service.getLists()).buses.map((b) => b.bus_no));
} catch (err) {
  if (flags.commit) { console.error(`Cannot reach the database: ${err.message}`); process.exit(1); }
  console.log(`(Database not reachable, so the buses were not matched to the app: ${err.message || err.code || err.errors?.[0]?.message || "connection refused"})\n`);
}

let loaded = 0;
let skipped = 0;
try {
  for (const b of buses) {
    const appBus = known ? appBusFor(b.bus, known) : b.bus;
    const stops = b.trips.reduce((a, t) => a + t.stops.length, 0);
    console.log(`Bus ${b.bus}${b.driver ? ` · ${b.driver}` : ''} · ${b.trips.length} trip${b.trips.length === 1 ? '' : 's'}, ${stops} stops${known && !appBus ? '   <-- NOT FOUND in the app, will be skipped' : ''}`);
    b.trips.forEach((t, i) => {
      console.log(`  Trip ${i + 1}   morning ${km(t.morning_km)} · evening ${km(t.evening_km)}`);
      for (const s of t.stops) console.log(`    ${s.stop.padEnd(24)} pickup ${s.pickup_time || '—'.padEnd(5)}  drop ${s.drop_time || '—'.padEnd(5)}  students ${s.students === '' ? '—' : s.students}`);
    });
    if (!flags.commit) continue;
    if (!appBus) { skipped++; continue; }
    if ((await service.getTimetable(appBus)).trips.length) { console.log(`  -> Bus ${appBus} already has a timetable: skipped.`); skipped++; continue; }
    try {
      for (const [i, t] of b.trips.entries()) {
        for (const [j, s] of t.stops.entries()) await service.addStop(appBus, { ...s, trip_number: i === 0 ? 1 : (j === 0 ? 'new' : i + 1) });
        await service.setTripKm(appBus, i + 1, { morning_km: t.morning_km, evening_km: t.evening_km });
      }
      loaded++;
    } catch (err) { // do not leave half a timetable behind: take its trips off again
      console.error(`  -> Bus ${appBus} failed (${err.message}); its partly added trips were taken off again.`);
      while ((await service.getTimetable(appBus)).trips.length) await service.removeTrip(appBus, 1);
      skipped++;
    }
  }
} finally {
  await storage?.close();
}

if (warnings.length) console.log(`\nThings the import corrected or could not read (${warnings.length}):\n${warnings.map((w) => `  - ${w}`).join('\n')}`);
console.log(flags.commit ? `\nDone: ${loaded} bus timetable${loaded === 1 ? '' : 's'} loaded, ${skipped} skipped.` : '\nPreview only; nothing was saved. Run again with --commit to load it.');
