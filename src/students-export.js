// Excel files of the Students report: the table of villages, or the students of one village (with the bus fee filter, class and search chosen on the page).

import ExcelJS from 'exceljs';
import { applyFilters, STUDENT_COLUMNS, VILLAGE_COLUMNS } from './column-filters.js';

const classWord = (c) => String(c || '').split(/[\s-]+/)[0];

// the students of a village that match the page's filters: fee ('' = all, Pending, Paid, No fee, No bus), class ('' = all), q (name or admission no)
export function filterVillageStudents(report, { village = '', fee = '', class: cls = '', q = '', source = '', filters = [] } = {}) {
  const f = String(q || '').trim().toLowerCase();
  return applyFilters(report.students, STUDENT_COLUMNS, filters).filter((x) => (!village || x.village_key === village) && (!fee || x.fee === fee) && (!source || (x.rate_source || 'No fee') === source) && (!cls || classWord(x.class_sec) === cls) && (!f || `${x.name} ${x.admission_no}`.toLowerCase().includes(f)));
}

export async function studentReportWorkbook(report, { village = '', fee = '', class: cls = '', q = '', source = '', filters = [], list = false, check = false, busName = (b) => `Bus ${b}` } = {}) {
  const wb = new ExcelJS.Workbook();
  if (village || list) { // the students (of one village, or of all) with the filters chosen on the Fee status report
    const v = report.villages.find((x) => x.key === village);
    const ws = wb.addWorksheet('Students');
    const note = [fee && `bus fee: ${fee}`, source && `fee from: ${source}`, cls && `class ${cls}`, q && `search "${q}"`].filter(Boolean).join(', ');
    ws.addRow([`${v?.village || 'All villages'}: students and bus fee${note ? ` (${note})` : ''} · terms due so far: ${report.fee_terms_due}`]).font = { bold: true, size: 13 };
    ws.addRow([]);
    ws.addRow(['Student', 'Admission no', 'Class', 'Bus', 'Village', 'Stop', 'Fee per term', 'Fee from', 'Due so far', 'Paid', 'Amount pending', 'Bus fee', 'Comments']).font = { bold: true };
    const students = filterVillageStudents(report, { village, fee, class: cls, q, source, filters });
    for (const x of students) ws.addRow([x.name, x.admission_no, x.class_sec, x.bus_no ? busName(x.bus_no) : '', x.village, x.stop, x.fee_rate ?? '', x.rate_source || 'No fee', x.fee_due ?? '', x.fee_paid ?? '', x.fee_pending ?? '', x.fee, x.comment]);
    const total = (k) => students.reduce((a, x) => a + (Number(x[k]) || 0), 0);
    ws.addRow(['Total', '', '', '', '', '', '', '', total('fee_due'), total('fee_paid'), total('fee_pending'), '', '']).font = { bold: true };
    ws.columns.forEach((c, i) => { c.width = [28, 14, 10, 10, 20, 20, 13, 13, 12, 12, 15, 10, 60][i]; });
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const ws = wb.addWorksheet('By village');
  ws.addRow([`Students report by village · bus fee terms due so far: ${report.fee_terms_due}`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  ws.addRow(['Village', 'Boarding time', 'Students', 'School bus', 'Outbus', 'Hostel', 'KG (no fee)', 'Fees paid', 'Fees pending', 'Amount pending', 'Not placed yet']).font = { bold: true };
  const rows = applyFilters(fee === 'Pending' ? report.villages.filter((v) => v.fee_unpaid > 0) : fee === 'Paid' ? report.villages.filter((v) => v.fee_unpaid === 0 && v.fee_paid > 0) : report.villages, VILLAGE_COLUMNS, filters);
  for (const v of rows) ws.addRow([v.village || 'No village', (v.boarding || []).map((b) => `${b.time} (bus ${b.bus_no})`).join(', '), v.total, v.bus, v.outbus, v.hostel, v.kg, v.fee_paid, v.fee_unpaid, v.amount_pending, v.pending]);
  const sum = (k) => rows.reduce((a, v) => a + v[k], 0);
  ws.addRow(['Total', '', sum('total'), sum('bus'), sum('outbus'), sum('hostel'), sum('kg'), sum('fee_paid'), sum('fee_unpaid'), sum('amount_pending'), sum('pending')]).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = i === 0 ? 26 : i === 1 ? 24 : 14; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
