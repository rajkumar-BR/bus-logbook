// Filters on the columns of a Students report, chosen by the user ("Add a filter": any column), saved by name, and applied to the Excel download too.
// A filter is { key, value } for a text column (contains) or a choice column (is), and { key, min, max } for a number column (either end may be blank).

const classWord = (c) => String(c || '').split(/[\s-]+/)[0];

// the columns of the Fee status report, by student: label, kind and how to read the value from a student row of the report
export const STUDENT_COLUMNS = [
  { key: 'name', label: 'Student', type: 'text', get: (x) => x.name },
  { key: 'admission_no', label: 'Admission no', type: 'text', get: (x) => x.admission_no },
  { key: 'class', label: 'Class', type: 'select', get: (x) => classWord(x.class_sec) },
  { key: 'bus', label: 'Bus', type: 'select', get: (x) => x.bus_no || '' },
  { key: 'village', label: 'Village', type: 'select', get: (x) => x.village_key },
  { key: 'stop', label: 'Stop', type: 'text', get: (x) => x.stop },
  { key: 'fee_villages', label: 'Village by term', type: 'text', get: (x) => x.fee_villages || '' },
  { key: 'fee_due', label: 'Due so far', type: 'number', get: (x) => x.fee_due },
  { key: 'fee_paid', label: 'Paid', type: 'number', get: (x) => x.fee_paid },
  { key: 'fee_pending', label: 'Pending this academic year', type: 'number', get: (x) => x.fee_pending },
  { key: 'fee_prev_pending', label: 'Pending from earlier academic years', type: 'number', get: (x) => x.fee_prev_pending },
  { key: 'fee_total_pending', label: 'Total pending', type: 'number', get: (x) => x.fee_total_pending },
  { key: 'fee', label: 'Bus fee status', type: 'select', get: (x) => x.fee },
  { key: 'rate_source', label: 'Fee from', type: 'select', get: (x) => x.rate_source || 'No fee' },
  { key: 'comment', label: 'Comments', type: 'text', get: (x) => x.comment },
];
// the columns of the Detailed student report (every student, those who left too): the page and the Excel file are built from this list.
// kind: how a value is shown (money, date, bus, text); type: how it is filtered.
const D = (key, label, type, kind = 'text', width = 14) => ({ key, label, type, kind, width, get: (x) => x[key] });
export const DETAIL_COLUMNS = [
  D('admission_no', 'Admission no', 'text', 'text', 13), D('name', 'Student', 'text', 'text', 26), D('class_sec', 'Class', 'text', 'text', 10), D('level', 'Level', 'select', 'text', 20),
  D('status', 'Status', 'select'), D('transport', 'Transport', 'select', 'text', 14), D('bus_no', 'Bus', 'select', 'bus', 12), D('trip_no', 'Trip no', 'number', 'text', 8),
  D('boarding_stop', 'Bus stop', 'text', 'text', 22), D('boarding_time', 'Boarding time', 'text', 'text', 12), D('evening_bus_no', 'Evening bus', 'select', 'bus', 12), D('evening_stop', 'Evening stop', 'text', 'text', 20),
  D('late_trip_no', 'Late evening trip', 'number', 'text', 10), D('village', 'Village', 'select', 'text', 20),
  D('bus_history', 'Bus history (this academic year)', 'text', 'text', 52), D('fee_villages', 'Village by term', 'text', 'text', 34),
  D('term1_fee', 'Term 1 fee', 'number', 'money'), D('term2_fee', 'Term 2 fee', 'number', 'money'), D('term3_fee', 'Term 3 fee', 'number', 'money'), D('term1', 'Term 1 paid', 'number', 'money'), D('term2', 'Term 2 paid', 'number', 'money'), D('term3', 'Term 3 paid', 'number', 'money'),
  D('special_paid', 'Special bus fee paid', 'number', 'money'), D('extra_paid', 'Extra bus fee paid', 'number', 'money'),
  D('fee_due', 'Fee due so far', 'number', 'money'), D('fee_paid', 'Fee paid', 'number', 'money'), D('fee_pending', 'Fee pending (this academic year)', 'number', 'money'), D('fee_prev_pending', 'Pending from earlier academic years', 'number', 'money'), D('fee_total_pending', 'Total pending', 'number', 'money'), D('fee_prev_detail', 'Earlier academic years (by academic year)', 'text'), D('fee_status', 'Fee status', 'select'),
  D('last_payment_date', 'Last payment', 'text', 'date', 13), D('last_receipt_no', 'Last receipt no', 'text', 'text', 14),
  D('left_date', 'Left on', 'text', 'date', 13), D('left_year', 'Academic year left', 'select', 'text', 10), D('left_reason', 'Reason for leaving', 'text', 'text', 28), D('added_on', 'Added on', 'text', 'date', 13),
];
// the columns of the By village report
export const VILLAGE_COLUMNS = [
  { key: 'village', label: 'Village', type: 'text', get: (v) => v.village },
  { key: 'boarding', label: 'Boarding time', type: 'text', get: (v) => (v.boarding || []).map((b) => `${b.time} bus ${b.bus_no}`).join(' ') },
  ...[['total', 'Students'], ['bus', 'School bus'], ['outbus', 'Outbus'], ['hostel', 'Hostel'], ['kg', 'KG'], ['fee_paid', 'Fees paid'], ['fee_unpaid', 'Fees pending'], ['amount_pending', 'Amount pending'], ['pending', 'Not placed yet']]
    .map(([key, label]) => ({ key, label, type: 'number', get: (v) => v[key] })),
];

const clean = (list) => (Array.isArray(list) ? list : []).filter((f) => f && typeof f.key === 'string');

// the rows that pass every filter (a filter on an unknown column is ignored)
export function applyFilters(rows, columns, filters) {
  const active = clean(filters).map((f) => ({ f, c: columns.find((c) => c.key === f.key) })).filter((x) => x.c);
  return rows.filter((row) => active.every(({ f, c }) => {
    const v = c.get(row);
    if (c.type === 'number') {
      const n = v === '' || v == null ? null : Number(v);
      const lo = f.min === '' || f.min == null ? null : Number(f.min);
      const hi = f.max === '' || f.max == null ? null : Number(f.max);
      if (lo === null && hi === null) return true;
      if (n === null) return false; // no figure (for example a village with no fee set) is neither above nor below
      return (lo === null || n >= lo) && (hi === null || n <= hi);
    }
    const want = String(f.value ?? '').trim().toLowerCase();
    if (!want) return true;
    const have = String(v ?? '').toLowerCase();
    return c.type === 'text' ? have.includes(want) : have === want;
  }));
}

// what the browser sends: a JSON list in the `filters` parameter
export function parseFilters(text) {
  try { const list = JSON.parse(String(text || '[]')); return clean(list).slice(0, 20); } catch { return []; }
}
