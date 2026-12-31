// Excel files of the Students report: the table of villages, or the students of one village (with the bus fee filter, class and search chosen on the page).

import ExcelJS from 'exceljs';
import { applyFilters, STUDENT_COLUMNS, VILLAGE_COLUMNS, DETAIL_COLUMNS } from './column-filters.js';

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
    ws.addRow(['Student', 'Admission no', 'Class', 'Bus', 'Village', 'Stop', 'Term 1 fee', 'Term 2 fee', 'Term 3 fee', 'Fee from', 'Due so far', 'Paid', 'Pending this academic year', 'From earlier academic years', 'Total pending', 'Bus fee', 'Comments']).font = { bold: true };
    const students = filterVillageStudents(report, { village, fee, class: cls, q, source, filters });
    for (const x of students) ws.addRow([x.name, x.admission_no, x.class_sec, x.bus_no ? busName(x.bus_no) : '', x.village, x.stop, x.fee_terms?.[0] ?? '', x.fee_terms?.[1] ?? '', x.fee_terms?.[2] ?? '', x.rate_source || 'No fee', x.fee_due ?? '', x.fee_paid ?? '', x.fee_pending ?? '', x.fee_prev_pending || '', x.fee_total_pending ?? '', x.fee, x.comment]);
    const total = (k) => students.reduce((a, x) => a + (Number(x[k]) || 0), 0);
    ws.addRow(['Total', '', '', '', '', '', '', '', '', '', total('fee_due'), total('fee_paid'), total('fee_pending'), total('fee_prev_pending'), total('fee_total_pending'), '', '']).font = { bold: true };
    ws.columns.forEach((c, i) => { c.width = [28, 14, 10, 10, 20, 20, 13, 13, 12, 12, 15, 10, 60][i]; });
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const ws = wb.addWorksheet('By village');
  ws.addRow([`Students report by village · bus fee terms due so far: ${report.fee_terms_due}`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  ws.addRow(['Village', 'Boarding time', 'Students', 'School bus', 'Outbus', 'Hostel', 'KG', 'Fees paid', 'Fees pending', 'Amount pending', 'Not placed yet']).font = { bold: true };
  const rows = applyFilters(fee === 'Pending' ? report.villages.filter((v) => v.fee_unpaid > 0) : fee === 'Paid' ? report.villages.filter((v) => v.fee_unpaid === 0 && v.fee_paid > 0) : report.villages, VILLAGE_COLUMNS, filters);
  for (const v of rows) ws.addRow([v.village || 'No village', (v.boarding || []).map((b) => `${b.time} (bus ${b.bus_no})`).join(', '), v.total, v.bus, v.outbus, v.hostel, v.kg, v.fee_paid, v.fee_unpaid, v.amount_pending, v.pending]);
  const sum = (k) => rows.reduce((a, v) => a + v[k], 0);
  ws.addRow(['Total', '', sum('total'), sum('bus'), sum('outbus'), sum('hostel'), sum('kg'), sum('fee_paid'), sum('fee_unpaid'), sum('amount_pending'), sum('pending')]).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = i === 0 ? 26 : i === 1 ? 24 : 14; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// the Detailed student report: the choices made on the page (status, transport, class, bus, village, fee status, search) and its column filters
export function filterDetail(rows, { status = '', transport = '', class: cls = '', bus = '', village = '', fee = '', q = '', filters = [] } = {}) {
  const f = String(q || '').trim().toLowerCase();
  return applyFilters(rows, DETAIL_COLUMNS, filters).filter((x) => (!status || x.status === status) && (!transport || x.transport === transport) && (!cls || x.class === cls) && (!bus || x.bus_no === bus || x.evening_bus_no === bus) && (!village || x.village === village) && (!fee || x.fee_status === fee)
    && (!f || `${x.name} ${x.admission_no} ${x.village} ${x.boarding_stop}`.toLowerCase().includes(f)));
}
export async function detailWorkbook(rows, { busName = (b) => `Bus ${b}`, note = '' } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Detailed student report');
  ws.addRow([`Detailed student report${note ? ` (${note})` : ''} · ${rows.length} students`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  ws.addRow(DETAIL_COLUMNS.map((c) => c.label)).font = { bold: true };
  const cellOf = (c, x) => { const v = x[c.key]; return v === '' || v == null ? '' : c.kind === 'bus' ? busName(v) : v; };
  for (const x of rows) ws.addRow(DETAIL_COLUMNS.map((c) => cellOf(c, x)));
  const total = (k) => rows.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  ws.addRow(DETAIL_COLUMNS.map((c) => (c.key === 'name' ? 'Total' : c.kind === 'money' && !/^term\d_fee$/.test(c.key) ? total(c.key) : ''))).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = DETAIL_COLUMNS[i].width; });
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 3 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// The Village fees page: every village with its students, the fee of each term, the year's total, the special fee and who entered it (filtered like the page: show = set / missing, q = village text)
export async function villageFeesWorkbook(data, { show = '', q = '' } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Village fees');
  const rows = data.villages.filter((v) => (!show || (show === 'missing') === (v.term1_fee === '')) && (!q || v.village.toLowerCase().includes(q.toLowerCase())));
  ws.addRow([`Village fees ${data.year || ''}: the bus fee of each village for each term${show === 'missing' ? ' (fee not set)' : show === 'set' ? ' (fee set)' : ''}${q ? ` · "${q}"` : ''} · terms due so far: ${data.fee_terms_due}`]).font = { bold: true, size: 13 };
  ws.addRow([]);
  ws.addRow(['Village', 'Students paying', 'in X and XII', 'Term 1 fee', 'Term 2 fee', 'Term 3 fee', 'Total of the 3 terms', 'Special term 1 fee, X and XII', 'Special term 2 fee', 'Special term 3 fee', 'Fee set', 'Last entered by', 'Entered on']).font = { bold: true };
  for (const v of rows) {
    const t = [v.term1_fee, v.term2_fee, v.term3_fee];
    ws.addRow([v.village, v.students, v.special_students, ...t, t.every((x) => x !== '') ? t.reduce((a, x) => a + x, 0) : '', v.special1_fee ?? v.special_fee, v.special2_fee ?? v.special_fee, v.special3_fee ?? v.special_fee, v.term1_fee === '' ? 'No' : 'Yes', v.entered_by, String(v.entered_at || '').slice(0, 10)]);
  }
  ws.addRow(['Total', rows.reduce((a, v) => a + v.students, 0), rows.reduce((a, v) => a + v.special_students, 0), '', '', '', '', '', '', '', `${rows.filter((v) => v.term1_fee !== '').length} of ${rows.length}`, '', '']).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = [26, 15, 13, 12, 12, 12, 18, 16, 14, 14, 10, 18, 13][i]; });
  ws.views = [{ state: 'frozen', ySplit: 3 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}
