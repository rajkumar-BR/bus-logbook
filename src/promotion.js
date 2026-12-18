// The new academic year: every student moves up one class. LKG -> UKG -> I -> II ... -> XII, and XII leaves the school.
// Pure rules; the service applies them. A class it cannot read (a plain "KG", "Nursery", or something else) is left as it is and listed for the office.

import { classOf } from './placement.js';

export const LADDER = ['LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

// where the class word ends: "X - A" -> "X", "L.K.G-B" -> "L.K.G"
const wordEnd = (s, start) => { const i = s.slice(start).search(/[\s\-–/,]/); return i < 0 ? s.length : start + i; };

// "LKG - A" -> "LKG", "10th" -> "X", "plain KG" -> ''
export function rungOf(classSec) {
  const s = String(classSec || '');
  const start = s.length - s.trimStart().length;
  const word = s.slice(start, wordEnd(s, start)).replace(/\./g, '').toLowerCase();
  if (word === 'lkg') return 'LKG';
  if (word === 'ukg') return 'UKG';
  return classOf(classSec);
}

// { to: 'II' | null (leaves), class_sec: 'II - A' | '' (leaves) } or null when the class cannot be read. The section after the class is kept as written.
export function promote(classSec) {
  const rung = rungOf(classSec);
  const at = LADDER.indexOf(rung);
  if (at < 0) return null;
  if (at === LADDER.length - 1) return { from: rung, to: null, class_sec: '' };
  const to = LADDER[at + 1];
  const s = String(classSec);
  const start = s.length - s.trimStart().length;
  return { from: rung, to, class_sec: s.slice(0, start) + to + s.slice(wordEnd(s, start)) };
}

// The plan for a list of students: [{ student, from, to, class_sec }], with the ones that cannot be moved listed apart.
export function planPromotion(students, lateClasses = []) {
  const items = [];
  const unreadable = [];
  for (const student of students) {
    const p = promote(student.class_sec);
    if (!p) { unreadable.push(student); continue; }
    items.push({ student, ...p });
  }
  const order = (c) => LADDER.indexOf(c);
  const counts = new Map();
  for (const i of items) { const k = `${i.from}>${i.to || ''}`; counts.set(k, (counts.get(k) || 0) + 1); }
  const steps = [...counts].map(([k, count]) => { const [from, to] = k.split('>'); return { from, to: to || null, count }; }).sort((a, b) => order(a.from) - order(b.from));
  return {
    items, unreadable, steps,
    leaving: items.filter((i) => !i.to).length,
    entering_late: items.filter((i) => i.to && lateClasses.includes(i.to) && !lateClasses.includes(i.from)), // they can now have a late evening bus: the office sets it
    losing_late: items.filter((i) => i.to && !lateClasses.includes(i.to) && i.student.evening_bus_no), // their late evening bus is cleared
  };
}
