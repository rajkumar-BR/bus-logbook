// Students who left the school, from an Excel file: Sl, Student Name, Admn No, Class - Sec, Left Date, Reason.
// Each student is found by admission number. A student who left is taken off the bus lists and counts (so the fee, strength and movement figures follow), and is kept with the
// date, the academic year (April to March) and the reason, so the detailed student report still shows them and what they paid. Left Date is optional (today when empty).

import ExcelJS from 'exceljs';

const raw = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '');
const text = (v) => (raw(v) instanceof Date ? '' : String(raw(v)).trim());
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const pad = (n) => String(n).padStart(2, '0');

// a date as an Excel date, a number of days, 2026-08-15 or 15/08/2026 (day first); '' when it is none of these
export function dateOf(v) {
  const x = raw(v);
  if (x instanceof Date) return Number.isNaN(x.getTime()) ? '' : x.toISOString().slice(0, 10);
  if (typeof x === 'number') return x > 20000 && x < 80000 ? new Date(Date.UTC(1899, 11, 30) + x * 86400000).toISOString().slice(0, 10) : '';
  const s = String(x).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(s);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return '';
}

export const LEFT_SAMPLE_HEAD = ['Sl', 'Student Name', 'Admn No', 'Class - Sec', 'Left Date', 'Reason'];
export const LEFT_SAMPLE_ROWS = [[1, 'ANU.R', 'MS5001', 'VII - A', '15/08/2026', 'Transfer to another school'], [2, 'BABU.M', 'MS5002', 'IX - B', '2026-09-01', 'Moved to another town']];
export async function leftTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(LEFT_SAMPLE_HEAD).font = { bold: true };
  LEFT_SAMPLE_ROWS.forEach((r) => ws.addRow(r));
  ws.columns.forEach((c, i) => { c.width = [6, 28, 12, 14, 14, 30][i]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function readLeftSheet(source) {
  const wb = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await wb.xlsx.load(source); else await wb.xlsx.readFile(source);
  const ws = wb.worksheets.find((s) => s.rowCount > 0);
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => rows.push({ n, v: row.values.slice(1) }));
  const hr = rows.findIndex((r) => r.v.some((c) => /admn|admission/i.test(text(c))));
  if (hr < 0) return [];
  const head = rows[hr].v.map((h) => text(h).toLowerCase().replace(/[^a-z]/g, ''));
  const col = (...names) => head.findIndex((h) => h && names.some((x) => h.includes(x)));
  const at = { name: col('studentname', 'name'), adm: col('admn', 'admission'), cls: col('class'), date: col('leftdate', 'dateofleaving', 'leaving', 'date'), reason: col('reason', 'remark', 'comment') };
  return rows.slice(hr + 1).filter((r) => text(r.v[at.name]) || text(r.v[at.adm])).map((r) => ({
    row: r.n, name: text(r.v[at.name]), admission_no: text(r.v[at.adm]), class_sec: at.cls >= 0 ? text(r.v[at.cls]) : '',
    left_date_text: at.date >= 0 ? text(r.v[at.date]) || (raw(r.v[at.date]) instanceof Date || typeof raw(r.v[at.date]) === 'number' ? 'date' : '') : '', left_date: at.date >= 0 ? dateOf(r.v[at.date]) : '', reason: at.reason >= 0 ? text(r.v[at.reason]) : '',
  }));
}

export async function planLeftImport({ service, source, today }) {
  const sheet = await readLeftSheet(source);
  const { students } = await service.getStudents();
  const known = new Map(students.map((s) => [s.admission_no.toLowerCase(), s]));
  const gone = new Set((await service.getLeftStudents()).map((s) => s.admission_no.toLowerCase()));
  const ready = [];
  const skipped = [];
  const problems = [];
  const seen = new Set();
  for (const r of sheet) {
    const k = r.admission_no.toLowerCase();
    if (!r.admission_no) { problems.push({ ...r, why: 'needs an admission number' }); continue; }
    if (seen.has(k)) { skipped.push({ ...r, why: 'the same admission number twice in the file' }); continue; }
    seen.add(k);
    const s = known.get(k);
    if (!s) { (gone.has(k) ? skipped : problems).push({ ...r, why: gone.has(k) ? 'already marked as left' : 'no student with this admission number in the app' }); continue; }
    const wrongDate = r.left_date_text && !r.left_date;
    const future = r.left_date && r.left_date > today;
    const note = [norm(r.name) && norm(s.name) !== norm(r.name) ? `the app has the name ${s.name}` : '', wrongDate ? 'the left date was not understood: today is used' : '', future ? 'the left date is in the future: today is used' : ''].filter(Boolean).join('; ');
    ready.push({ ...r, name: s.name, class_sec: s.class_sec || r.class_sec, village: s.village, bus_no: s.bus_no, left_date: r.left_date && !future ? r.left_date : today, note });
  }
  return { students: ready, skipped, problems, summary: { rows: sheet.length, leaving: ready.length, skipped: skipped.length, problems: problems.length, notes: ready.filter((s) => s.note).length } };
}

export async function applyLeftImport({ service, plan }) {
  if (!plan.students.length) return { marked: 0, skipped: [] };
  return service.markStudentsLeft(plan.students.map((s) => ({ admission_no: s.admission_no, left_date: s.left_date, reason: s.reason })));
}
