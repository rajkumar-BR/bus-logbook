// Renewal reminder emails: which documents are due, the wording, and that each stage is sent once.

import test from 'node:test';
import assert from 'node:assert/strict';
import { dueDocuments, stageOf, emailFor, runReminders, daysBetween } from '../src/reminders.js';
import { createService } from '../src/service.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

test('reminder stages: 30 days, 7 days, the day, then weekly once it has run out', () => {
  assert.deepEqual([40, 31, 30, 8, 7, 1, 0, -1, -6, -7, -15].map((d) => stageOf(d)), ['', '', '30', '30', '7', '7', 'day', 'late-0', 'late-0', 'late-1', 'late-2']);
  assert.equal(daysBetween('2026-12-14', '2027-01-13'), 30);
});

test('only active buses and the three documents with a date are listed, soonest first', () => {
  const buses = [
    { bus_no: '01', reg_no: 'TN 01', insurance_until: '2026-12-20', tax_until: '2027-06-01', permit_until: '2026-12-14', fc_until: '2026-12-15' },
    { bus_no: '02', insurance_until: '2026-12-01' },
    { bus_no: '03', active: false, insurance_until: '2026-12-01' },
    { bus_no: '11', school_trips: false, make_model: 'Omni', permit_until: '' },
  ];
  const due = dueDocuments(buses, '2026-12-14');
  assert.deepEqual(due.map((d) => [d.bus_no, d.doc_type, d.stage]), [['02', 'Insurance', 'late-1'], ['01', 'Permit', 'day'], ['01', 'Insurance', '7']]); // no fitness certificate, no far-off tax
  const mail = emailFor('Little Flower School', due);
  assert.match(mail.subject, /3 bus documents to renew \(1 already expired\)/);
  assert.match(mail.text, /Bus 01 \(TN 01\): Permit expires on 14-12-2026 \(today\)/);
  assert.match(mail.html, /Expired 13 days ago/);
});

test('each reminder goes out once, to management users with an email, and a new valid-until date stops them', opts, async () => {
  const storage = await freshStorage();
  try {
    const own = storage.forSchool('school-t');
    const svc = createService(own, { user: 'test', today: () => '2026-12-14' });
    await svc.addBus({ bus_no: '01', reg_no: 'TN 01' });
    await svc.addBus({ bus_no: '02' });
    await svc.addBusDocument('01', { doc_type: 'Insurance', valid_until: '2026-12-20' }, null);
    await svc.addBusDocument('01', { doc_type: 'Road tax', valid_until: '2027-12-20' }, null);
    await svc.addBusDocument('02', { doc_type: 'Permit', valid_until: '2026-12-10' }, null);
    const users = [
      { role: 'management', active: true, approved: true, email: 'boss@school.org' },
      { role: 'management', active: true, approved: true, email: '' },
      { role: 'management', active: false, approved: true, email: 'gone@school.org' },
      { role: 'staff', active: true, approved: true, email: 'clerk@school.org' },
    ];
    const accounts = { listSchools: async () => [{ school_id: 'school-t', school_name: 'Test School', status: 'approved' }, { school_id: 'school-w', school_name: 'Waiting', status: 'pending' }], listSchoolUsers: async () => users };
    const sent = [];
    const mailer = { send: async (m) => { sent.push(m); } };
    const run = (today, extra = {}) => runReminders({ storage, accounts, mailer, today, ...extra });

    let r = await run('2026-12-14', { dryRun: true });
    assert.equal(sent.length, 0);
    assert.equal(r.schools[0].items.length, 2);

    r = await run('2026-12-14');
    assert.equal(r.sent, 2);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'boss@school.org');
    assert.match(sent[0].subject, /Test School: 2 bus documents/);
    assert.equal(sent[0].fromName, ''); // this test school has no name row; real ones send under the school's name

    await run('2026-12-14'); // the same day again, and the next day: still the same stages, nothing new
    await run('2026-12-15');
    assert.equal(sent.length, 1);

    await run('2026-12-17'); // the permit has been out a week: its weekly stage
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /Bus 02: Permit expired on 10-12-2026/);
    assert.ok(!/Insurance expire/.test(sent[1].text));

    await run('2026-12-20'); // insurance reaches its day
    assert.equal(sent.length, 3);
    assert.match(sent[2].text, /Insurance expires on 20-12-2026 \(today\)/);

    await svc.addBusDocument('02', { doc_type: 'Permit', valid_until: '2027-11-30' }, null); // the permit is renewed
    await run('2026-12-27');
    assert.equal(sent.length, 4); // only the insurance, a week out of date
    assert.ok(!/Permit expire/.test(sent[3].text));
    // no mailbox set up, or nobody with an email: nothing is sent and nothing is marked as sent
    users.length = 0;
    const after = sent.length;
    r = await run('2027-01-20');
    assert.equal(r.schools[0].note, 'no management user has an email address');
    assert.equal(sent.length, after);
  } finally { await storage.drop(); }
});
