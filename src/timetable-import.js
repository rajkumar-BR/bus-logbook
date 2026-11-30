// Turns the "BUS DETAILS WITH TIMINGS" sheet (one row per stop) into trips per bus, ready for the Timetable.
//
// Sheet columns: Bus No | Vec. No | Driver name | PICK UP TIMINGS | DROP TIMINGS | Village Name | Students Strength | KMS MORNING | KMS EVENING
//  - times are written like "7.40 AM" / "5.10 PM" and become 07:40 / 17:10
//  - a drop time can only be in the afternoon, so "5.10 AM" is read as 17:10 (and reported)
//  - a trip ends at a stop called SCHOOL; the next stop starts the next trip
//  - the km columns are the km of the whole trip, repeated on its rows: the first filled value of a trip is used

const clean = (v) => (v && typeof v === 'object' ? (v.text ?? v.result ?? '') : v);
const text = (v) => String(clean(v) ?? '').replace(/\s+/g, ' ').trim();
const blank = (v) => text(v) === '';

// "7.40 AM", "8.00AM", "4.30 pm", "17:10" -> { time: '07:40' } or { error } ; a drop time before noon is read as afternoon
export function parseTime(raw, kind) {
  const s = text(raw);
  if (!s) return { time: '' };
  const m = /^(\d{1,2})\s*[.:]\s*(\d{2})\s*([ap]\.?m\.?)?$/i.exec(s);
  if (!m) return { error: `cannot read the time "${s}"` };
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3] ? m[3][0].toLowerCase() : '';
  if (min > 59 || h > 23 || (ap && (h < 1 || h > 12))) return { error: `"${s}" is not a valid time` };
  let note = '';
  if (ap === 'p' && h < 12) h += 12;
  else if (ap === 'a' && h === 12) h = 0;
  else if (kind === 'drop' && h < 12) { // a school bus does not drop children before noon
    h += 12;
    note = `drop time "${s}" read as ${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }
  return { time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`, note };
}

const toKm = (v) => {
  const s = text(v);
  if (!s) return '';
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

// rows: the sheet as an array of arrays. Returns { buses: [{ bus, driver, vehicle, trips: [{ stops, morning_km, evening_km }] }], warnings }
export function parseTimetableRows(rows) {
  const warnings = [];
  const headerAt = rows.findIndex((r) => r.some((c) => /^bus\s*no/i.test(text(c))));
  if (headerAt < 0) throw new Error('Could not find the header row (a column called "Bus No").');
  const header = rows[headerAt].map((c) => text(c).toLowerCase());
  const col = (re, label) => {
    const i = header.findIndex((h) => re.test(h));
    if (i < 0) throw new Error(`Could not find the "${label}" column.`);
    return i;
  };
  const C = {
    bus: col(/^bus\s*no/, 'Bus No'), vehicle: header.findIndex((h) => /^(vec|veh)/.test(h)), driver: header.findIndex((h) => /driver/.test(h)),
    pick: col(/pick/, 'PICK UP TIMINGS'), drop: col(/drop/, 'DROP TIMINGS'), stop: col(/village|stop/, 'Village Name'),
    students: col(/student/, 'Students Strength'), kmM: col(/km.*morning/, 'KMS MORNING'), kmE: col(/km.*evening/, 'KMS EVENING'),
  };

  const buses = new Map();
  rows.slice(headerAt + 1).forEach((row, i) => {
    const line = headerAt + 2 + i; // the row number in the sheet
    if (row.every(blank)) return;
    const busNo = text(row[C.bus]);
    const stop = text(row[C.stop]);
    if (!busNo || !stop) { warnings.push(`Row ${line}: skipped, it has no ${busNo ? 'stop name' : 'bus number'}.`); return; }
    const entry = buses.get(busNo) || { bus: busNo, driver: '', vehicle: '', rows: [] };
    buses.set(busNo, entry);
    if (!entry.driver && C.driver >= 0) entry.driver = text(row[C.driver]);
    if (!entry.vehicle && C.vehicle >= 0) entry.vehicle = text(row[C.vehicle]);
    entry.rows.push({ line, stop, pickRaw: row[C.pick], dropRaw: row[C.drop], studentsRaw: row[C.students], kmM: row[C.kmM], kmE: row[C.kmE] });
  });

  const out = [];
  for (const entry of buses.values()) {
    const trips = [];
    let current = null;
    for (const r of entry.rows) {
      current ||= { stops: [], km: { morning: new Set(), evening: new Set() } };
      const where = `Bus ${entry.bus}, row ${r.line} (${r.stop})`;
      const pick = parseTime(r.pickRaw, 'pick');
      const drop = parseTime(r.dropRaw, 'drop');
      if (pick.error) warnings.push(`${where}: pickup ${pick.error}; left blank.`);
      if (drop.error) warnings.push(`${where}: drop ${drop.error}; left blank.`);
      if (drop.note) warnings.push(`${where}: ${drop.note}.`);
      if (!pick.error && pick.time && Number(pick.time.slice(0, 2)) >= 12) warnings.push(`${where}: pickup ${pick.time} is after noon.`);
      let students = '';
      if (!blank(r.studentsRaw)) {
        students = Number(text(r.studentsRaw));
        if (!Number.isInteger(students) || students < 0 || students > 500) { warnings.push(`${where}: students "${text(r.studentsRaw)}" is not a whole number; left blank.`); students = ''; }
      }
      for (const [which, raw] of [['morning', r.kmM], ['evening', r.kmE]]) {
        const km = toKm(raw);
        if (Number.isNaN(km)) warnings.push(`${where}: ${which} km "${text(raw)}" is not a number; ignored.`);
        else if (km !== '') current.km[which].add(km);
      }
      if (/^school$/i.test(r.stop) && students !== '') { // the school is not a pickup stop: its count repeats the stop before it
        warnings.push(`${where}: the SCHOOL stop's ${students} students were left out, so they are not counted twice.`);
        students = '';
      }
      current.stops.push({ stop: r.stop, pickup_time: pick.error ? '' : pick.time, drop_time: drop.error ? '' : drop.time, students });
      if (/^school$/i.test(r.stop)) { trips.push(current); current = null; } // SCHOOL closes a trip
    }
    if (current) trips.push(current);
    out.push({
      bus: entry.bus, driver: entry.driver, vehicle: entry.vehicle,
      trips: trips.map((t, i) => {
        for (const which of ['morning', 'evening']) {
          if (t.km[which].size > 1) warnings.push(`Bus ${entry.bus}, trip ${i + 1}: several ${which} km values (${[...t.km[which]].join(', ')}); the first is used.`);
        }
        return { stops: t.stops, morning_km: [...t.km.morning][0] ?? '', evening_km: [...t.km.evening][0] ?? '' };
      }),
    });
  }
  return { buses: out, warnings };
}
