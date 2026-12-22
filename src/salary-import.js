// The monthly salary of the drivers and cleaners, from the school's salary sheet (Salary details 2026-27):
//   a title row, then the columns BUS NO., BUSPLATE NO., (Driver or Cleaner), NAME, then one column for each month from April to March.
// Each person is found among the drivers and cleaners already in the app (by role and name, or by a name that starts the same on the same bus);
// a person not found is added, on the bus of the sheet. Every amount is saved for that person and month, and each bus's month is booked as one expense
// (Driver weekly salary / Cleaner weekly salary, dated the last day of the month), so it shows in the Income / Expense report.

import ExcelJS from 'exceljs';

const cell = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? '') : v ?? '');
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const proper = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ').replace(/(^|[\s.-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
const monthOf = (startYear, i) => { const m = (3 + i) % 12; const y = startYear + Math.floor((3 + i) / 12); return { key: `${y}-${String(m + 1).padStart(2, '0')}`, label: `${MONTHS[i]} ${y}`, start: `${y}-${String(m + 1).padStart(2, '0')}-01` }; };

export const SALARY_SAMPLE_HEAD = ['BUS NO.', 'BUSPLATE NO.', '', 'NAME', ...MONTHS.map((m) => m.slice(0, 3))];
export async function salaryTemplate(year = new Date().getFullYear()) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow([` SALARY DETAILS  ${year}-${String(year + 1).slice(2)}`]).font = { bold: true };
  ws.addRow(SALARY_SAMPLE_HEAD).font = { bold: true };
  ws.addRow([1, 'TN00A0001', 'DRIVER', 'RAVI', 9000, 9000, 9000]);
  ws.addRow([1, 'TN00A0001', 'CLEANER', 'KALA', 6000, 6000, 6000]);
  ws.addRow([2, 'TN00B0002', 'DRIVER', 'SELVAM', 8700, 9000, '']);
  ws.columns.forEach((c, i) => { c.width = [9, 14, 10, 20][i] || 10; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function readSalarySheet(source, thisYear) {
  const wb = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await wb.xlsx.load(source); else await wb.xlsx.readFile(source);
  const ws = wb.worksheets.find((s) => s.rowCount > 0);
  if (!ws) return { year: thisYear, rows: [] };
  const all = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => all.push({ n, v: row.values.slice(1).map(cell) }));
  const title = String(all[0]?.v?.find((c) => /\d{4}/.test(String(c))) ?? '');
  const year = Number((/(\d{4})\s*-\s*\d{2}/.exec(title) || [])[1]) || thisYear;
  const rows = all.filter((r) => r.v[3] && /^(DRIVER|CLEANER)$/i.test(String(r.v[2]).trim()));
  return { year, rows: rows.map((r) => ({ row: r.n, bus: r.v[0], plate: String(r.v[1] ?? '').trim(), role: /^driver/i.test(r.v[2]) ? 'Driver' : 'Cleaner', name: proper(r.v[3]), amounts: MONTHS.map((_, i) => Number(r.v[4 + i]) || 0) })) };
}

export async function planSalaryImport({ staffSvc, school, source, today }) {
  const thisYear = Number(today.slice(5, 7)) >= 4 ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1;
  const { year, rows } = await readSalarySheet(source, thisYear);
  if (!rows.length) return { year, people: [], problems: [], summary: { people: 0, matched: 0, new: 0, months: 0, total: 0, drivers: 0, cleaners: 0, skipped_future: 0 } };
  const [{ staff }, busRows] = await Promise.all([staffSvc.getStaff(), school.read('Buses')]);
  const buses = busRows.filter((b) => b.bus_no && b.active !== false);
  const plateBus = new Map(rows.filter((r) => Number(r.bus) > 0 && Number(r.bus) < 100 && r.plate).map((r) => [r.plate, String(Number(r.bus)).padStart(2, '0')]));
  const busOf = (r) => {
    const raw = typeof r.bus === 'string' ? r.bus.trim() : r.bus;
    if (Number(raw) > 0 && Number(raw) < 100) return String(Number(raw)).padStart(2, '0');
    if (r.plate && plateBus.has(r.plate)) return plateBus.get(r.plate);
    const word = norm(raw);
    if (word.length >= 3) { const hit = buses.filter((b) => String(b.make_model || '').toLowerCase().split(/[^a-z0-9]+/).includes(word) || norm(b.reg_no) === word); if (hit.length === 1) return hit[0].bus_no; } // "OMNI", "CAR": the bus of that model
    return '';
  };
  const people = [];
  const problems = [];
  let skippedFuture = 0;
  const taken = new Set();
  for (const r of rows) {
    let bus = busOf(r);
    if (!bus) { const known = [...new Set(staff.filter((x) => norm(x.name) === norm(r.name)).flatMap((x) => x.allocations.map((y) => y.bus_no)))]; if (known.length === 1) bus = known[0]; } // a vehicle name that fits several buses (CAR): the bus the person is already on
    const months = r.amounts.map((amount, i) => ({ ...monthOf(year, i), amount })).filter((m) => m.amount > 0);
    const past = months.filter((m) => m.start <= today);
    skippedFuture += months.length - past.length;
    if (!past.length) { problems.push({ row: r.row, name: r.name, role: r.role, bus, why: 'no salary amount' }); continue; }
    if (bus && !buses.some((b) => b.bus_no === bus)) { problems.push({ row: r.row, name: r.name, role: r.role, bus, why: `Bus ${bus} is not in the app` }); continue; }
    const same = staff.filter((s) => (s.role === r.role || (r.role === 'Driver' && s.role === 'Casual leave driver')) && !taken.has(s.staff_id));
    let hit = same.find((s) => norm(s.name) === norm(r.name));
    if (!hit && bus) { const c = same.filter((s) => s.allocations.some((a) => a.bus_no === bus) && (norm(s.name).startsWith(norm(r.name)) || norm(r.name).startsWith(norm(s.name)))); if (c.length === 1) hit = c[0]; }
    if (!hit && bus) { const c = staff.filter((s) => !taken.has(s.staff_id) && s.allocations.some((x) => x.bus_no === bus) && (norm(s.name).startsWith(norm(r.name)) || norm(r.name).startsWith(norm(s.name)))); if (c.length === 1) hit = c[0]; } // the same name on the same bus, kept under another role
    if (hit) taken.add(hit.staff_id);
    people.push({ row: r.row, name: r.name, role: r.role, bus, staff_id: hit?.staff_id || '', staff_name: hit?.name || '', months: past, total: past.reduce((a, m) => a + m.amount, 0) });
  }
  const sum = (list) => list.reduce((a, p) => a + p.total, 0);
  return {
    year, people, problems,
    summary: { people: people.length, matched: people.filter((p) => p.staff_id).length, new: people.filter((p) => !p.staff_id).length, months: people.reduce((a, p) => a + p.months.length, 0), total: sum(people), drivers: sum(people.filter((p) => p.role === 'Driver')), cleaners: sum(people.filter((p) => p.role === 'Cleaner')), skipped_future: skippedFuture },
  };
}

export async function applySalaryImport({ staffSvc, plan }) {
  const items = [];
  let added = 0;
  for (const p of plan.people) {
    let id = p.staff_id;
    if (!id) {
      const first = p.months[0].start;
      id = (await staffSvc.saveStaff({ name: p.name, role: p.role })).staff_id;
      if (p.bus) await staffSvc.allocate({ staff_id: id, bus_no: p.bus, kind: 'Regular', from_date: first });
      added++;
    }
    for (const m of p.months) items.push({ staff_id: id, month: m.key, amount: m.amount, bus_no: p.bus, role: p.role });
  }
  return { people_added: added, ...(await staffSvc.loadSalaries(items, 'salary file')) };
}
