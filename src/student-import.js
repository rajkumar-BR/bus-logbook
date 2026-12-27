// New admissions from an Excel file shaped like the school's bus pass list: Sl, Student Name, Admn No, Class - Sec, Route.
// (The Bus Boarding point list - Sl, Student Name, Admn No, Class - Sec, Route, Village, Boarding Point - works too: its Village column is used, not the Route letter.)
// A student whose admission number is already in the app is skipped. The Route (village) is matched to the stops of the buses:
// a village that is a stop of exactly one bus puts the student on that bus and stop; any other village leaves the student with no bus, for the office to place.

import ExcelJS from 'exceljs';

const cell = (v) => String(v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '').trim();
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export const STUDENT_SAMPLE_HEAD = ['Sl', 'Student Name', 'Admn No', 'Class - Sec', 'Route'];
export const STUDENT_SAMPLE_ROWS = [[1, 'ANU.R', 'MS5001', 'LKG - A', 'Kurur'], [2, 'BABU.M', 'MS5002', 'I - B', 'Puthur']];
export async function studentTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(STUDENT_SAMPLE_HEAD).font = { bold: true };
  STUDENT_SAMPLE_ROWS.forEach((r) => ws.addRow(r));
  ws.columns.forEach((c, i) => { c.width = [6, 28, 12, 14, 20][i]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function readStudentSheet(source) {
  const wb = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await wb.xlsx.load(source); else await wb.xlsx.readFile(source);
  const ws = wb.worksheets.find((s) => s.rowCount > 0);
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => rows.push({ n, v: row.values.slice(1).map(cell) }));
  const hr = rows.findIndex((r) => r.v.some((c) => /admn|admission/i.test(c)));
  if (hr < 0) return [];
  const head = rows[hr].v.map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  const col = (...names) => head.findIndex((h) => names.some((x) => h.includes(x)));
  const at = { name: col('studentname', 'name'), adm: col('admn', 'admission'), cls: col('class'), village: col('village') >= 0 ? col('village') : col('route') }; // a sheet with both a Route letter and a Village column: the village is the place
  return rows.slice(hr + 1).filter((r) => r.v[at.name] || r.v[at.adm]).map((r) => ({ row: r.n, name: r.v[at.name] || '', admission_no: r.v[at.adm] || '', class_sec: at.cls >= 0 ? r.v[at.cls] : '', village: at.village >= 0 ? r.v[at.village] || '' : '' }));
}

export async function planStudentImport({ service, source }) {
  const students = await readStudentSheet(source);
  const { students: have, buses } = await service.getStudents();
  const known = new Set(have.map((s) => s.admission_no.toLowerCase()));
  const byVillage = new Map();
  for (const b of buses) for (const stop of b.stops) { const k = norm(stop); if (!byVillage.has(k)) byVillage.set(k, new Map()); byVillage.get(k).set(b.bus_no, stop); }
  const fresh = [];
  const already = [];
  const problems = [];
  const seen = new Set();
  for (const s of students) {
    const k = s.admission_no.toLowerCase();
    if (!s.name || !s.admission_no) { problems.push({ ...s, why: 'needs a name and an admission number' }); continue; }
    if (known.has(k)) { already.push({ ...s, why: 'already in the app' }); continue; }
    if (seen.has(k)) { already.push({ ...s, why: 'the same admission number twice in the file' }); continue; }
    seen.add(k);
    const hit = byVillage.get(norm(s.village));
    if (hit && hit.size === 1) { const [[bus_no, stop]] = hit; fresh.push({ ...s, bus_no, stop }); } else fresh.push({ ...s });
  }
  const perBus = {};
  for (const s of fresh) if (s.bus_no) perBus[s.bus_no] = (perBus[s.bus_no] || 0) + 1;
  return {
    students: fresh, already, problems,
    summary: { rows: students.length, new: fresh.length, already: already.length, problems: problems.length, on_a_bus: fresh.filter((s) => s.bus_no).length, no_bus: fresh.filter((s) => !s.bus_no).length, per_bus: Object.entries(perBus).sort().map(([bus_no, count]) => ({ bus_no, count })) },
  };
}

export async function applyStudentImport({ service, plan }) {
  if (!plan.students.length) return { added: 0, on_a_bus: 0, not_on_a_bus: 0, skipped: [] };
  return service.addStudents(plan.students.map((s) => ({ name: s.name, admission_no: s.admission_no, class_sec: s.class_sec, village: s.village, bus_no: s.bus_no || '', stop: s.stop || '' })));
}
