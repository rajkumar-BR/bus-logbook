// Which bus a student is on, for a date and a trip. Pure rules, used by attendance and the students list.
//   1. a temporary bus change in force on the date (both morning and evening)  -> the bus of the change
//   2. a student of a late-evening class with an evening bus                    -> the usual bus in the morning, the late evening trip in the evening
//   3. otherwise                                                                -> the usual bus
// The late evening trip is its own trip ("Late evening"): the students who take it are NOT on their usual bus's evening trip.

export const LATE = 'Late evening';
export const SESSIONS = ['Morning', 'Evening', LATE];

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
// "X - A", "XII - B", "10th", "12" -> "X", "XII", "X", "XII"; anything else -> ''
export function classOf(classSec) {
  const first = String(classSec || '').trim().toUpperCase().replace(/^(CLASS|STD|STANDARD)\.?\s*/, '').split(/[\s\-–./,]+/)[0] || '';
  const digits = first.match(/^(\d{1,2})(ST|ND|RD|TH)?$/);
  if (digits) return ROMAN[Number(digits[1])] || '';
  return /^[IVX]{1,4}$/.test(first) && ROMAN.includes(first) ? first : '';
}
// "X, 12" -> ["X", "XII"]
// A KG student (LKG, UKG, KG, Pre-KG, Nursery) rides the usual bus but pays no bus fee: the app lists and counts them on their own too.
export const isKg = (classSec) => /^\s*(l\.?\s*kg|u\.?\s*kg|pre[\s-]*kg|kg|nursery)\b/i.test(String(classSec || ''));
export const parseClasses = (text) => [...new Set(String(text ?? '').split(/[,;\s]+/).map((c) => classOf(c)).filter(Boolean))];
export const lateClassesOf = (settings) => parseClasses(settings?.late_evening_classes ?? 'X,XII');
export const hasLateEvening = (student, classes) => Boolean(student.evening_bus_no) && classes.includes(classOf(student.class_sec));

const inForce = (c, date) => c.record_status !== 'Removed' && c.from_date <= date && (!c.to_date || c.to_date >= date);
export const changeOn = (changes, studentId, date) => (changes || []).filter((c) => c.student_id === studentId && inForce(c, date)).sort((a, b) => String(b.from_date).localeCompare(String(a.from_date)))[0] || null;

// Where a student is on a date and trip: { bus_no, stop, tag } or null when they are on no bus for it.
export function placementOn(student, changes, date, session, classes) {
  if (!student.bus_no || student.bus_no === 'Outbus' || student.bus_no === 'Hostel') return null;
  const change = changeOn(changes, student.student_id, date);
  if (change) return session === LATE ? null : { bus_no: change.to_bus_no, stop: change.to_stop || '', tag: 'change' }; // on the other bus's usual trips; the late evening trip is not theirs then
  const late = hasLateEvening(student, classes);
  if (session === LATE) return late ? { bus_no: student.evening_bus_no, stop: student.evening_stop || '', tag: 'late' } : null;
  if (session === 'Evening' && late) return null; // they take the late evening trip instead
  return { bus_no: student.bus_no, stop: student.stop || '', tag: '' };
}

// The students of one bus on a date and trip: [{ student_id, stop, tag }]
export function tripRoster(students, changes, { bus_no, date, session, classes }) {
  const out = [];
  for (const s of students) {
    const p = placementOn(s, changes, date, session, classes);
    if (p && p.bus_no === bus_no) out.push({ student_id: s.student_id, stop: p.stop, tag: p.tag });
  }
  return out;
}

// Students whose usual bus is this one but who ride another bus on this date (a bus change): [{ student_id, stop, tag: 'away', to_bus_no }]
// They are shown greyed out on their usual bus's list and cannot be marked present there.
export function awayRoster(students, changes, { bus_no, date, session }) {
  if (session === LATE) return [];
  const out = [];
  for (const s of students) {
    if (s.bus_no !== bus_no) continue;
    const c = changeOn(changes, s.student_id, date);
    if (c && c.to_bus_no !== bus_no) out.push({ student_id: s.student_id, stop: s.stop || '', tag: 'away', to_bus_no: c.to_bus_no });
  }
  return out;
}

// Days a bus change lasts: from its first day to its last day (or to today while it is still open), both counted.
const dayNumber = (d) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86400000);
export const changeDays = (change, today) => Math.max(1, dayNumber(change.to_date || today) - dayNumber(change.from_date) + 1);
// the extra bus fee reminder: the change is long enough and the office has not yet marked it seen
export const feeDue = (change, today, limit = 15) => changeDays(change, today) >= limit && !change.fee_noted_at;
