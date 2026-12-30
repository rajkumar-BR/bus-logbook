// Renewal reminder emails: which documents are due, the wording, and that each stage is sent once.

import test from 'node:test';
import assert from 'node:assert/strict';
import { dueDocuments, dueServices, daysToService, stageOf, emailFor, runReminders, daysBetween } from '../src/reminders.js';
import { createService } from '../src/service.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

test('reminder stages: once at 30 days, daily from 7 days before to 10 days after, then weekly', () => {
  assert.deepEqual([40, 31, 30, 8, 7, 1, 0, -1, -10, -11, -17, -18, -25].map((d) => stageOf(d)), ['', '', 'first', 'first', 'd7', 'd1', 'd0', 'd-1', 'd-10', 'late-0', 'late-0', 'late-1', 'late-2']);
  const mine = { on: true, first_days: 14, daily_before: 3, daily_after: 2, weekly: false }; // a school's own days: no weekly part
  assert.deepEqual([20, 14, 4, 3, 0, -2, -3, -20].map((d) => stageOf(d, mine)), ['', 'first', 'first', 'd3', 'd0', 'd-2', '', '']);
  assert.equal(stageOf(-30, { ...mine, weekly: true }), 'late-3');
  assert.equal(daysBetween('2026-12-14', '2027-01-13'), 30);
});

test('only active buses and the three documents with a date are listed, soonest first', () => {
  const buses = [
    { bus_no: '01', reg_no: 'TN 01', insurance_until: '2026-12-20', tax_until: '2027-06-01', permit_until: '2026-12-14', fc_until: '2026-12-15', puc_until: '2026-12-16' },
    { bus_no: '02', insurance_until: '2026-12-01' },
    { bus_no: '03', active: false, insurance_until: '2026-12-01' },
    { bus_no: '11', school_trips: false, make_model: 'Omni', permit_until: '' },
  ];
  const due = dueDocuments(buses, '2026-12-14');
  assert.deepEqual(due.map((d) => [d.bus_no, d.doc_type, d.stage]), [['02', 'Insurance', 'late-0'], ['01', 'Permit', 'd0'], ['01', 'Fitness certificate', 'd1'], ['01', 'Pollution (PUC)', 'd2'], ['01', 'Insurance', 'd6']]); // no far-off tax, no blank dates
  const mail = emailFor('Little Flower School', due);
  assert.match(mail.subject, /5 bus documents to renew \(1 already expired\)/);
  assert.match(mail.text, /automated email from JourneyHub\. Please do not reply/);
  assert.match(mail.html, /automated email from JourneyHub/);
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
    assert.match(sent[0].subject, /Test School Transport: 2 bus documents/);
    assert.equal(sent[0].fromName, ''); // this test school has no name row; real ones send under the school's name

    await run('2026-12-14'); // the same day again: nothing new
    assert.equal(sent.length, 1);

    await run('2026-12-15'); // the next day: a daily reminder for both
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /Bus 02: Permit expired on 10-12-2026/);
    assert.match(sent[1].text, /Insurance expires on 20-12-2026 \(in 5 days\)/);

    await run('2026-12-20'); // insurance reaches its day
    assert.equal(sent.length, 3);
    assert.match(sent[2].text, /Insurance expires on 20-12-2026 \(today\)/);

    await svc.addBusDocument('02', { doc_type: 'Permit', valid_until: '2027-11-30' }, null); // the permit is renewed
    await run('2026-12-27'); // the insurance has been out a week: still daily
    assert.equal(sent.length, 4);
    assert.ok(!/Permit expire/.test(sent[3].text));
    await run('2026-12-31'); // 11 days out: weekly now, the first weekly stage
    assert.equal(sent.length, 5);
    await run('2027-01-01');
    await run('2027-01-06');
    assert.equal(sent.length, 5);
    await run('2027-01-07'); // a week after the first weekly one
    assert.equal(sent.length, 6);
    // no mailbox set up, or nobody with an email: nothing is sent and nothing is marked as sent
    users.length = 0;
    const after = sent.length;
    r = await run('2027-01-20');
    assert.equal(r.schools[0].note, 'no management user has an email address');
    assert.equal(sent.length, after);
  } finally { await storage.drop(); }
});

test('the reminder days come from the school settings, with the defaults when none are saved', async () => {
  const { reminderConfig } = await import('../src/reminder-config.js');
  assert.deepEqual(reminderConfig([]), { on: true, first_days: 30, daily_before: 7, daily_after: 10, weekly: true, service_first_days: 30, service_second_days: 14, service_daily_before: 7 });
  const c = reminderConfig([{ key: 'reminder_first_days', value: '3' }, { key: 'reminder_daily_before', value: '5' }, { key: 'reminder_weekly', value: 'FALSE' }, { key: 'reminders_on', value: 'FALSE' }, { key: 'reminder_daily_after', value: 'x' }]);
  assert.deepEqual(c, { on: false, first_days: 5, daily_before: 5, daily_after: 10, weekly: false, service_first_days: 30, service_second_days: 14, service_daily_before: 7 }); // the first reminder is never later than the daily ones
});

test('service reminders: a month and 2 weeks before, daily in the last week, daily once overdue', () => {
  const bus = (service, extra = {}) => ({ bus_no: '03', reg_no: 'TN 03', last_service: '2026-10-01', service: { state: 'ok', kmLeft: null, kmSince: null, daysLeft: null, daysSince: 60, ...service }, ...extra });
  const stage = (service) => dueServices([bus(service)], '2026-12-31')[0]?.stage;
  assert.equal(stage({ daysLeft: 45 }), undefined); // more than a month away: nothing
  assert.equal(stage({ daysLeft: 30 }), 'svc-first');
  assert.equal(stage({ daysLeft: 20 }), 'svc-first');
  assert.equal(stage({ daysLeft: 14 }), 'svc-second');
  assert.equal(stage({ daysLeft: 8 }), 'svc-second');
  assert.equal(stage({ daysLeft: 7 }), 'svc-day-2026-12-31');
  assert.equal(stage({ daysLeft: 0, state: 'due' }), 'svc-day-2026-12-31');
  assert.equal(stage({ daysLeft: -3, state: 'overdue' }), 'svc-over-2026-12-31');
  // the km can bring it sooner: 9,000 km in 60 days is 150 km a day, so 1,500 km left is 10 days
  assert.equal(daysToService({ daysLeft: 30, kmLeft: 1500, kmSince: 9000, daysSince: 60, state: 'due' }), 10);
  assert.equal(stage({ daysLeft: 30, kmLeft: 1500, kmSince: 9000, daysSince: 60, state: 'due' }), 'svc-second');
  assert.equal(stage({ daysLeft: 30, kmLeft: -200, kmSince: 10200, daysSince: 60, state: 'overdue' }), 'svc-over-2026-12-31'); // over the km
  // a bus never serviced, or a retired one, is left out
  assert.deepEqual(dueServices([bus({ daysLeft: 3 }, { last_service: '' }), bus({ daysLeft: 3 }, { active: false }), bus({ state: 'unknown' })], '2026-12-31'), []);
  const list = dueServices([bus({ daysLeft: 5 }), { ...bus({ daysLeft: -4, state: 'overdue', kmLeft: -300 }), bus_no: '04' }], '2026-12-31');
  assert.deepEqual(list.map((x) => [x.bus_no, x.overdue]), [['04', true], ['03', false]]); // overdue first
  const mail = emailFor('Little Flower School Transport', list);
  assert.match(mail.subject, /2 services due \(1 overdue\)/);
  assert.match(mail.text, /Bus 04 \(TN 03\): service overdue \(last service 01-10-2026; 300 km over, 4 days over\)/);
  assert.match(mail.text, /service due in about 5 days/);
  assert.match(mail.html, /Overdue/);
  const both = emailFor('S', [...list, { kind: 'doc', label: 'Bus 01', doc_type: 'Insurance', valid_until: '2026-12-20', days: -11 }]);
  assert.match(both.subject, /1 bus document to renew \(1 already expired\) and 2 services due \(1 overdue\)/);
});

test('a bus past its service date is in the reminder email, once a day, until the service is recorded', opts, async () => {
  const storage = await freshStorage();
  try {
    const own = storage.forSchool('school-t');
    const svc = createService(own, { user: 'test', today: () => '2026-12-14' });
    await svc.addBus({ bus_no: '01', reg_no: 'TN 01' });
    await svc.saveEntry({ bus_no: '01', kind: 'Scheduled service', date_in: '2026-08-01', date_out: '2026-08-01', odometer_km: 10000, problem_reported: 'Periodic service', total_cost: 3000, lines: [{ category: 'Brakes' }] });
    const users = [{ role: 'management', active: true, approved: true, email: 'boss@school.org' }];
    const accounts = { listSchools: async () => [{ school_id: 'school-t', school_name: 'Test School', status: 'approved' }], listSchoolUsers: async () => users };
    const sent = [];
    const run = (today) => runReminders({ storage, accounts, mailer: { send: async (m) => { sent.push(m); } }, today });
    await run('2026-12-14'); // 135 days since the last service: overdue
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /1 service due \(1 overdue\)/);
    assert.match(sent[0].text, /Bus 01 \(TN 01\): service overdue \(last service 01-08-2026/);
    await run('2026-12-14'); // the same day: nothing new
    assert.equal(sent.length, 1);
    await run('2026-12-15'); // the next day: again
    assert.equal(sent.length, 2);
    await createService(own, { user: 'test', today: () => '2026-12-16' }).saveEntry({ bus_no: '01', kind: 'Scheduled service', date_in: '2026-12-16', date_out: '2026-12-16', odometer_km: 10900, problem_reported: 'Periodic service', total_cost: 3000, lines: [{ category: 'Brakes' }] });
    await run('2026-12-17'); // serviced: it stops
    assert.equal(sent.length, 2);
  } finally { await storage.drop(); }
});
