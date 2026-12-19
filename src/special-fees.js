// The special bus fee (classes X and XII, paid as "Sp. Bus Fee") covers the morning bus and the late evening bus. Its money is shared:
// two thirds to the morning bus, one third to the evening bus. A student with no evening bus of their own (or the same bus) keeps all of it on the morning bus.

const r2 = (n) => Math.round(n * 100) / 100;

// the shares of one payment: [{ bus, amount }]
export function specialShares(amount, morningBus, eveningBus) {
  if (!eveningBus || eveningBus === morningBus) return [{ bus: morningBus, amount: r2(amount) }];
  const morning = r2((amount * 2) / 3);
  return [{ bus: morningBus, amount: morning }, { bus: eveningBus, amount: r2(amount - morning) }];
}

// payments: the student-wise special bus fee payments [{ admission_no, term, amount, paid_date }]
// students: live students; countedBy: Map(admission_no lower -> the bus the payment was counted on until now; default = the student's morning bus)
// Returns the moves to make to the income of each bus and day: { reduce: [{ bus, date, amount }], add: [{ bus, date, term, amount, note }], payments }
export function planSpecialSplit({ payments, students, countedBy = new Map() }) {
  const byAdm = new Map(students.map((s) => [String(s.admission_no).toLowerCase(), s]));
  const net = new Map(); // bus|date -> change in that day's income
  const adds = [];
  const lines = [];
  const skipped = [];
  for (const p of payments) {
    const s = byAdm.get(String(p.admission_no).toLowerCase());
    if (!s || !s.bus_no || s.bus_no === 'Outbus' || s.bus_no === 'Hostel') { skipped.push({ ...p, why: 'the student is not on a bus' }); continue; }
    const counted = countedBy.get(String(p.admission_no).toLowerCase()) || s.bus_no;
    const shares = specialShares(Number(p.amount), s.bus_no, s.evening_bus_no);
    const delta = new Map([[counted, -Number(p.amount)]]);
    for (const x of shares) delta.set(x.bus, r2((delta.get(x.bus) || 0) + x.amount));
    for (const [bus, d] of delta) {
      if (!d) continue;
      const k = `${bus}|${p.paid_date}`;
      net.set(k, r2((net.get(k) || 0) + d));
    }
    for (const x of shares) {
      const dd = r2((delta.get(x.bus) || 0));
      if (dd > 0 && x.bus !== counted) adds.push({ bus: x.bus, date: p.paid_date, term: p.term, amount: dd, note: `Special bus fee share · ${s.name} (${s.admission_no}) · ${x.bus === s.bus_no ? 'morning' : 'evening'} bus` });
    }
    lines.push({ admission_no: s.admission_no, name: s.name, term: p.term, date: p.paid_date, amount: Number(p.amount), counted, shares });
  }
  // what must come off a bus's day (the bus the payment was counted on), after the shares that stay there
  const reduce = [];
  const addByKey = new Map();
  for (const a of adds) addByKey.set(`${a.bus}|${a.date}`, r2((addByKey.get(`${a.bus}|${a.date}`) || 0) + a.amount));
  for (const [k, d] of net) {
    const [bus, date] = k.split('|');
    const gained = addByKey.get(k) || 0; // added as new entries, so the day's own row only loses what is left over
    const fromRow = r2(d - gained);
    if (fromRow < 0) reduce.push({ bus, date, amount: -fromRow });
  }
  return { reduce, add: adds, payments: lines, skipped };
}
