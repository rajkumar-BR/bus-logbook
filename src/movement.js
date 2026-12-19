// The Movement report: for two years, who was newly enrolled, who left and who continued, for each village and class.
// Students are matched by admission number. Each figure is counted where the student was:
//   Last year, Left, Continued  -> in last year's village and class
//   Newly enrolled, Now         -> in this year's village and class
// So for a row: Last year = Left + Continued. A student who moved up a class continues under last year's class and is in Now under this year's.

import ExcelJS from 'exceljs';
import { LADDER } from './promotion.js';

const classOrder = (c) => { const i = LADDER.indexOf(c); return i < 0 ? 99 : i; };

// now, before: [{ admission_no, name, class, village, key }]; group: 'village-class' | 'village' | 'class'
export function computeMovement(now, before, group = 'village-class') {
  const keyOf = (v, c) => (group === 'class' ? c : group === 'village' ? v.key : `${v.key}|${c}`);
  const rows = new Map();
  const row = (s, c) => {
    const k = keyOf(s, c);
    return rows.get(k) || rows.set(k, { village: group === 'class' ? '' : s.village, class: group === 'village' ? '' : c, last: 0, left: 0, continued: 0, added: 0, now: 0, names: { left: [], continued: [], added: [] } }).get(k);
  };
  const nowBy = new Map(now.map((s) => [String(s.admission_no).toLowerCase(), s]));
  const beforeBy = new Map(before.map((s) => [String(s.admission_no).toLowerCase(), s]));
  const label = (s) => `${s.name} (${s.admission_no})`;
  const students = [];
  for (const s of before) {
    const r = row(s, s.class);
    const a = nowBy.get(String(s.admission_no).toLowerCase());
    r.last++;
    if (a) { r.continued++; r.names.continued.push(label(s)); } else { r.left++; r.names.left.push(label(s)); }
    students.push({ admission_no: s.admission_no, name: s.name, status: a ? 'Continued' : 'Left', class_last: s.class, village_last: s.village, class_now: a ? a.class : '', village_now: a ? a.village : '' });
  }
  for (const s of now) {
    const r = row(s, s.class);
    r.now++;
    if (!beforeBy.has(String(s.admission_no).toLowerCase())) {
      r.added++; r.names.added.push(label(s));
      students.push({ admission_no: s.admission_no, name: s.name, status: 'New', class_last: '', village_last: '', class_now: s.class, village_now: s.village });
    }
  }
  // by class first, then village (class and village); a village list goes by size; a class list by class
  const byVillage = (a, z) => (a.village === '') - (z.village === '') || a.village.localeCompare(z.village);
  const list = [...rows.values()].sort((a, z) => (group === 'village' ? (a.village === '') - (z.village === '') || z.now - a.now || a.village.localeCompare(z.village) : classOrder(a.class) - classOrder(z.class) || (group === 'class' ? 0 : byVillage(a, z))));
  const total = { last: 0, left: 0, continued: 0, added: 0, now: 0 };
  for (const r of list) for (const k of Object.keys(total)) total[k] += r[k];
  const byStatus = { New: 0, Continued: 1, Left: 2 };
  students.sort((a, z) => byStatus[a.status] - byStatus[z.status] || a.name.localeCompare(z.name));
  return { rows: list, total, students };
}

export async function movementWorkbook(report, { year, compare, group }) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Movement');
  ws.addRow([`Movement report: ${year} compared with ${compare}`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  const cols = [...(group === 'village' ? [] : ['Class']), ...(group === 'class' ? [] : ['Village']), `Last year (${compare})`, 'Left', 'Continued', 'Newly enrolled', `Now (${year})`];
  ws.addRow(cols).font = { bold: true };
  const line = (r) => [...(group === 'village' ? [] : [r.class]), ...(group === 'class' ? [] : [r.village]), r.last, r.left, r.continued, r.added, r.now];
  for (const r of report.rows) ws.addRow(line(r));
  const t = report.total;
  const lead = Array(cols.length - 5).fill('');
  lead[0] = 'Total';
  const totalRow = ws.addRow([...lead, t.last, t.left, t.continued, t.added, t.now]);
  totalRow.font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = i < cols.length - 5 ? 24 : 16; });
  const sw = wb.addWorksheet('Students');
  sw.addRow(['Admission no', 'Student', 'Status', `Class ${compare}`, `Village ${compare}`, `Class ${year}`, `Village ${year}`]).font = { bold: true };
  for (const s of report.students) sw.addRow([s.admission_no, s.name, s.status, s.class_last, s.village_last, s.class_now, s.village_now]);
  sw.columns.forEach((c, i) => { c.width = [14, 28, 12, 12, 22, 12, 22][i]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
