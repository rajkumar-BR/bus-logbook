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
  { key: 'fee_due', label: 'Due so far', type: 'number', get: (x) => x.fee_due },
  { key: 'fee_paid', label: 'Paid', type: 'number', get: (x) => x.fee_paid },
  { key: 'fee_pending', label: 'Pending amount', type: 'number', get: (x) => x.fee_pending },
  { key: 'fee', label: 'Bus fee status', type: 'select', get: (x) => x.fee },
  { key: 'rate_source', label: 'Fee from', type: 'select', get: (x) => x.rate_source || 'No fee' },
  { key: 'comment', label: 'Comments', type: 'text', get: (x) => x.comment },
];
// the columns of the By village report
export const VILLAGE_COLUMNS = [
  { key: 'village', label: 'Village', type: 'text', get: (v) => v.village },
  { key: 'boarding', label: 'Boarding time', type: 'text', get: (v) => (v.boarding || []).map((b) => `${b.time} bus ${b.bus_no}`).join(' ') },
  ...[['total', 'Students'], ['bus', 'School bus'], ['outbus', 'Outbus'], ['hostel', 'Hostel'], ['kg', 'KG (no fee)'], ['fee_paid', 'Fees paid'], ['fee_unpaid', 'Fees pending'], ['amount_pending', 'Amount pending'], ['pending', 'Not placed yet']]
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
