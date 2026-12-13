// One-time load of the vehicle list (make, model year, seats and the FC, insurance, tax and permit dates) from the school's sheet.
//   node --env-file=.env scripts/load-vehicle-details.js <org-id> [--commit]
//
// Without --commit it only shows what would change (a preview; nothing is saved).
// With --commit it uses the app's own rules (so the change log is filled in): it fills the make, year and seats of each bus
// and adds the four documents. A document that is already there with the same date is skipped, so it is safe to run again.
// Rows 11-15 of the sheet (the Omni, the cars and the auto) are added as buses 11 to 15, with the insurance only (FC "not need", no tax or permit).

import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';

const commit = process.argv.includes('--commit');
const orgId = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!orgId) {
  console.error('Usage: node --env-file=.env scripts/load-vehicle-details.js <org-id> [--commit]\nFind the organisation id with: node --env-file=.env scripts/admin.js list');
  process.exit(1);
}

// reg no, make, model year, seats, FC, insurance, tax, permit (dates as dd-mm-yyyy on the sheet)
const SHEET = [
  ['TN49M4365', 'Leyland', 2005, 61, '09-12-2026', '18-11-2027', '30-03-2027', '19-05-2031'],
  ['TN19A6071', 'Leyland', 2010, 61, '26-05-2027', '18-11-2027', '30-03-2027', '30-07-2028'],
  ['TN50T4455', 'Leyland', 2013, 61, '05-06-2027', '15-06-2027', '30-03-2027', '26-06-2029'],
  ['TN646655', 'Tata', 2009, 41, '28-12-2027', '10-02-2027', '30-03-2027', '02-02-2031'],
  ['TN46T6385', 'Eicher', 2016, 42, '28-12-2026', '10-02-2027', '30-03-2027', '27-06-2031'],
  ['TN61A2775', 'Swaraj Mastha', 2010, 42, '14-06-2027', '04-07-2027', '30-03-2027', '19-09-2027'],
  ['TN45BE6087', 'Leyland', 2014, 61, '18-12-2026', '10-02-2027', '30-03-2027', '26-06-2031'],
  ['TN20AJ1512', 'Swaraj Mastha', 2008, 33, '28-12-2026', '10-12-2026', '30-03-2027', '08-10-2028'],
  ['TN46AE3271', 'Mahindra', 2024, 41, '26-05-2028', '17-06-2027', '30-03-2027', '25-06-2029'],
  ['TN46AE3287', 'Mahindra', 2024, 31, '26-05-2028', '17-06-2027', '30-03-2027', '25-06-2029'],
];
// the other vehicles: sheet number, reg no, name, model year, insurance
const OTHERS = [
  ['11', 'TN46V0510', 'Omni Maruthi', 2017, '27-10-2027'],
  ['12', 'TN46P3555', 'Car Nissan', 2013, '13-03-2027'],
  ['13', 'TN46AB2266', 'Car Ciaz', 2021, '23-12-2026'],
  ['14', 'TN46AB7926', 'Tata Auto', 2022, '05-07-2027'],
  ['15', 'TN46AD8581', 'Car Skoda', 2024, '22-02-2027'],
];
for (const [no, reg, make, year, ins] of OTHERS) SHEET.push([reg, make, year, null, null, ins, null, null, no]);
const iso = (d) => d.split('-').reverse().join('-');
const DOCS = [['Fitness certificate', 4], ['Insurance', 5], ['Road tax', 6], ['Permit', 7]];

const storage = createPostgresStorage(process.env);
try {
  await storage.init();
  const service = createService(storage.forSchool(orgId), { user: 'vehicle list load' });
  let changed = 0;
  let added = 0;
  let created = 0;
  for (const [reg, make, year, seats, ...dates] of SHEET) {
    const newNo = dates[4]; // only the other vehicles carry a number: they are added as buses
    const list = await service.listBuses();
    let bus = list.find((b) => String(b.reg_no || '').replace(/\s/g, '').toUpperCase() === reg);
    if (!bus && !newNo) { console.log(`${reg}: no bus with this registration number: skipped.`); continue; }
    if (!bus) {
      console.log(`Bus ${newNo} · ${reg} · ${make} ${year}   (new)`);
      if (commit) { await service.addBus({ bus_no: newNo, reg_no: reg, make_model: make, year }); created++; }
      bus = { bus_no: newNo };
    } else console.log(`Bus ${bus.bus_no} · ${reg} · ${make} ${year} · ${seats} seats`);
    const have = new Set(commit || list.some((b) => b.bus_no === bus.bus_no) ? ((await service.getBus(bus.bus_no)).documents || []).map((x) => `${x.doc_type}|${x.valid_until}`) : []);
    for (const [type, i] of DOCS) {
      if (!dates[i - 4]) continue;
      const date = iso(dates[i - 4]);
      const skip = have.has(`${type}|${date}`);
      console.log(`    ${type.padEnd(20)} valid until ${date}${skip ? '   (already there)' : ''}`);
      if (commit && !skip) { await service.addBusDocument(bus.bus_no, { doc_type: type, valid_until: date }); added++; }
    }
    if (commit) { await service.updateBus(bus.bus_no, { make_model: make, year, ...(seats ? { seats } : {}) }); changed++; }
  }
  console.log(commit ? `\nDone: ${created} bus${created === 1 ? '' : 'es'} created, ${changed} bus${changed === 1 ? '' : 'es'} checked for make, year and seats, ${added} document${added === 1 ? '' : 's'} added.` : '\nPreview only; nothing was saved. Run again with --commit to load it.');
} finally {
  await storage.close();
}
