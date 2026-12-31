// A student's bus through an academic year (April to March), worked out from the permanent moves and the temporary bus changes.
//   A permanent move (table 'Bus moves') changes the student's usual bus, stop and village from its date; it keeps where the student came from,
//   so the history can be read back. fee_term is the term the move was made in: the fees of the terms before it use the old village, the fee of that
//   term is decided by management (term_fee_amount, blank = the old village's fee) and the terms after it use the new village.

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nice = (d) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const dayBefore = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

export const yearStartOf = (date) => { const y = Number(String(date).slice(0, 4)); return Number(String(date).slice(5, 7)) >= 4 ? y : y - 1; };
export const yearBounds = (start) => ({ from: `${start}-04-01`, to: `${Number(start) + 1}-03-31` });

// a move for a later day is only a plan until the day comes (applied_on is blank)
export const isPending = (m) => m.applied_on === '' || m.applied_on === null;

// the moves of one student that fall in an academic year, oldest first
export const movesInYear = (moves, studentId, start) => {
  const { from, to } = yearBounds(start);
  return (moves || []).filter((m) => m.record_status !== 'Removed' && !isPending(m) && m.student_id === studentId && m.move_date >= from && m.move_date <= to)
    .sort((a, b) => String(a.move_date).localeCompare(String(b.move_date)) || String(a.entered_at || '').localeCompare(String(b.entered_at || '')));
};

// the village the fee of each term is taken from, and the amount management set for a term (null when none): { villages: [t1, t2, t3], overrides: [..], moved }
export function termVillages(student, moves) {
  const original = moves.length ? moves[0].from_village || student.village : student.village;
  const villages = [1, 2, 3].map((t) => moves.reduce((v, m) => (Number(m.fee_term) < t ? m.to_village || v : v), original));
  const overrides = [1, 2, 3].map((t) => {
    const m = moves.filter((x) => Number(x.fee_term) === t && x.term_fee_amount !== '' && x.term_fee_amount != null && Number(x.term_fee_amount) > 0).at(-1);
    return m ? Number(m.term_fee_amount) : null;
  });
  return { villages, overrides, moved: moves.length > 0 };
}

// the periods of the academic year: [{ kind: 'Regular' | 'Temporary', bus_no, village, from, to }] ('to' is '' while it goes on)
export function busPeriods(student, moves, changes, start, today) {
  const { from: yFrom, to: yTo } = yearBounds(start);
  const out = [];
  if (!moves.length) out.push({ kind: 'Regular', bus_no: student.bus_no, village: student.village || '', from: yFrom, to: '' });
  else {
    let cursor = yFrom;
    let bus = moves[0].from_bus_no;
    let village = moves[0].from_village || '';
    for (const m of moves) {
      out.push({ kind: 'Regular', bus_no: bus, village, from: cursor, to: dayBefore(m.move_date) });
      cursor = m.move_date; bus = m.to_bus_no; village = m.to_village || '';
    }
    out.push({ kind: 'Regular', bus_no: bus, village, from: cursor, to: '' });
  }
  for (const c of (changes || []).filter((x) => x.record_status !== 'Removed' && x.student_id === student.student_id && x.from_date <= yTo && (!x.to_date || x.to_date >= yFrom))) {
    out.push({ kind: 'Temporary', bus_no: c.to_bus_no, village: '', from: c.from_date < yFrom ? yFrom : c.from_date, to: c.to_date || '' });
  }
  return out.filter((p) => !p.to || p.to >= p.from).sort((a, b) => a.from.localeCompare(b.from) || (a.kind === 'Temporary') - (b.kind === 'Temporary'));
}

export function historyText(periods) {
  const when = (p) => `${nice(p.from)} – ${p.to ? nice(p.to) : 'now'}`;
  return periods.map((p) => (p.kind === 'Temporary' ? `temporarily Bus ${p.bus_no}: ${when(p)}` : `Bus ${p.bus_no}${p.village ? ` (${p.village})` : ''}: ${when(p)}`)).join('; ');
}
