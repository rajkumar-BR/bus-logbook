// Load the chassis and engine numbers of the buses from a sheet with the columns BUSNO, Vehicle no, Chassis no, Engine NO.
//   node --env-file=.env scripts/import-chassis.js <org-id> [--file "CHASSIS NO.xlsx"] [--commit]
// Each row is matched to a bus by its registration ("Vehicle no"; capitals, spaces and dashes do not matter). Without --commit it only shows
// what would change. A bus whose numbers are already the same is left alone, so it is safe to run again.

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
  else positional.push(args[i]);
}
const orgId = positional[0];
if (!orgId) { console.error('Usage: node --env-file=.env scripts/import-chassis.js <org-id> [--file "CHASSIS NO.xlsx"] [--commit]'); process.exit(1); }
const file = path.resolve(flags.file || path.join(root, 'data', 'Bus documents', 'CHASSIS NO.xlsx'));

const plain = (v) => String(v && typeof v === 'object' ? (v.result ?? v.text ?? '') : v ?? '').trim();
const key = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);
const ws = wb.worksheets.find((s) => s.rowCount > 0);
const header = ws.getRow(1).values.slice(1).map((h) => key(plain(h)));
const col = (...names) => header.findIndex((h) => names.some((n) => h.includes(n.toUpperCase()))) + 1;
const at = { reg: col('vehicleno', 'registration'), chassis: col('chassis', 'chasis'), engine: col('engine') };
if (Object.values(at).some((i) => !i)) { console.error(`Could not find the columns Vehicle no, Chassis no and Engine NO in the first row: ${header.join(' | ')}`); process.exit(1); }
const rows = [];
ws.eachRow({ includeEmpty: false }, (row, n) => { if (n > 1 && plain(row.getCell(at.reg).value)) rows.push({ n, reg: plain(row.getCell(at.reg).value), chassis: plain(row.getCell(at.chassis).value), engine: plain(row.getCell(at.engine).value) }); });

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const service = createService(storage.forSchool(orgId), { user: 'chassis import' });
  const buses = await service.listBuses();
  let changed = 0;
  let same = 0;
  const problems = [];
  for (const r of rows) {
    const bus = buses.find((b) => key(b.reg_no) === key(r.reg));
    if (!bus) { problems.push(`row ${r.n}: no bus has the registration ${r.reg}`); continue; }
    const now = { chassis_no: key(r.chassis) ? r.chassis.toUpperCase() : '', engine_no: key(r.engine) ? r.engine.toUpperCase() : '' };
    if (key(bus.chassis_no) === key(now.chassis_no) && key(bus.engine_no) === key(now.engine_no)) { same++; console.log(`  bus ${bus.bus_no} ${bus.reg_no}: already set`); continue; }
    console.log(`  bus ${bus.bus_no} ${bus.reg_no}: chassis ${now.chassis_no || '—'} · engine ${now.engine_no || '—'}${bus.chassis_no || bus.engine_no ? `  (was ${bus.chassis_no || '—'} / ${bus.engine_no || '—'})` : ''}`);
    if (flags.commit) {
      try { await service.updateBus(bus.bus_no, now); changed++; } catch (e) { problems.push(`bus ${bus.bus_no}: ${e.message}`); }
    } else changed++;
  }
  console.log(`\n${rows.length} rows: ${flags.commit ? 'saved' : 'to save'} ${changed}, already set ${same}, problems ${problems.length}`);
  for (const p of problems) console.log(`  ${p}`);
  if (!flags.commit) console.log('Preview only; run again with --commit.');
} finally {
  await storage.close();
}
