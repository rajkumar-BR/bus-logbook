// One-time load of the students from the school's "bus pass students" sheet (name, admission number, class, village).
//   node --env-file=.env scripts/import-students.js <org-id> [--file "path.xlsx"] [--commit]
//
// The sheet has no bus number, so each student's village (the "Route" column) is matched to the stops of the timetables:
//   - the village is a stop of exactly one bus  -> the student is put on that bus and stop
//   - the village is a stop of several buses, or of none -> the student is added with no bus, for the office to assign on the Attendance page
// Names are matched ignoring capitals, spaces and dots; a prefix such as "SP." is NOT guessed at, so those students wait for the office.
// Without --commit it only shows what would be loaded (a preview; nothing is saved). With --commit it adds the students through the app's
// own rules (so the change log is filled in). A student whose admission number is already there is skipped, so it is safe to run again.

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
if (!orgId) {
  console.error('Usage: node --env-file=.env scripts/import-students.js <org-id> [--file "path.xlsx"] [--commit]\nFind the organisation id with: node --env-file=.env scripts/admin.js list');
  process.exit(1);
}
const file = path.resolve(flags.file || path.join(root, 'data', 'Bus documents', 'bus pass students.xlsx'));

const workbook = new ExcelJS.Workbook();
await workbook.xlsx.readFile(file);
const sheet = workbook.worksheets.find((ws) => ws.rowCount > 0);
const cell = (v) => String(v && typeof v === 'object' ? (v.result ?? v.text ?? '') : v ?? '').trim();
const rows = [];
sheet.eachRow({ includeEmpty: false }, (row) => rows.push(row.values.slice(1).map(cell)));
const header = rows[0].map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
const col = (...names) => header.findIndex((h) => names.some((n) => h.includes(n)));
const at = { name: col('studentname', 'name'), adm: col('admn', 'admission'), cls: col('class'), village: col('route', 'village') };
if (Object.values(at).some((i) => i < 0)) { console.error(`Could not find the columns (name, admission number, class, route) in the first row: ${rows[0].join(' | ')}`); process.exit(1); }
const students = rows.slice(1).filter((r) => r[at.name] || r[at.adm]).map((r) => ({ name: r[at.name], admission_no: r[at.adm], class_sec: r[at.cls], village: r[at.village] }));

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const service = createService(storage.forSchool(orgId), { user: 'student import' });
  const { buses } = await service.getStudents();
  // village -> the buses and the stop's own spelling
  const byVillage = new Map();
  for (const b of buses) for (const stop of b.stops) {
    const k = norm(stop);
    if (!byVillage.has(k)) byVillage.set(k, new Map());
    byVillage.get(k).set(b.bus_no, stop);
  }
  const perBus = {};
  const waiting = new Map(); // village -> { count, why }
  const list = students.map((s) => {
    const hit = byVillage.get(norm(s.village));
    if (hit && hit.size === 1) {
      const [[bus_no, stop]] = hit;
      perBus[bus_no] = (perBus[bus_no] || 0) + 1;
      return { ...s, bus_no, stop };
    }
    const w = waiting.get(s.village) || { count: 0, why: hit ? `a stop of buses ${[...hit.keys()].join(' and ')}` : 'not a stop of any bus' };
    w.count++;
    waiting.set(s.village, w);
    return s;
  });
  const placed = list.filter((s) => s.bus_no).length;
  console.log(`\nRead ${path.basename(file)}: ${students.length} students.`);
  console.log(`  ${placed} matched to one bus and stop:  ${Object.entries(perBus).sort().map(([b, n]) => `Bus ${b}: ${n}`).join(', ')}`);
  console.log(`  ${students.length - placed} will have no bus yet (the office assigns them on the Attendance page).\n`);
  console.log('Villages waiting for the office:');
  for (const [v, w] of [...waiting].sort((a, b) => b[1].count - a[1].count)) console.log(`  ${String(w.count).padStart(3)}  ${v || '(blank)'}  — ${w.why}`);
  if (!flags.commit) { console.log('\nPreview only; nothing was saved. Run again with --commit to load it.'); }
  else {
    const r = await service.addStudents(list);
    console.log(`\nDone: ${r.added} students added (${r.on_a_bus} on a bus, ${r.not_on_a_bus} not yet), ${r.skipped.length} skipped.`);
    for (const s of r.skipped.slice(0, 10)) console.log(`  skipped row ${s.row}${s.admission_no ? ` (${s.admission_no})` : ''}: ${s.reason}`);
  }
} finally {
  await storage.close();
}
