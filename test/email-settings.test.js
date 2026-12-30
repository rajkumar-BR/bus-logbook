// The app's one sender address, and each school's reply-to address.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailer } from '../src/mailer.js';
import { createEmailSettings } from '../src/email-settings.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

test('the mailer needs both settings, sends through the email service with the school name and reply-to, and reports its errors', async () => {
  assert.equal(createMailer({}), null);
  assert.equal(createMailer({ RESEND_API_KEY: 'k' }), null);
  assert.throws(() => createMailer({ RESEND_API_KEY: 'k', MAIL_FROM: 'not an address' }), /MAIL_FROM/);
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, ...init, body: JSON.parse(init.body) }); return calls.length === 1 ? { ok: true, json: async () => ({ id: 'e1' }) } : { ok: false, status: 403, json: async () => ({ message: 'The domain is not verified' }) }; };
  const m = createMailer({ RESEND_API_KEY: 'secret-key', MAIL_FROM: 'transportreminders@buslogbook.com' }, fetchFn);
  await m.send({ to: 'a@b.org', subject: 'S', text: 'T', html: '<p>T</p>', fromName: 'Little "Flower" <School>', replyTo: 'office@school.org' });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].headers.Authorization, 'Bearer secret-key');
  assert.deepEqual([calls[0].body.from, calls[0].body.to, calls[0].body.reply_to], ['Little Flower School <transportreminders@buslogbook.com>', ['a@b.org'], 'office@school.org']);
  await assert.rejects(() => m.send({ to: 'a@b.org', subject: 'S', text: 'T' }), /domain is not verified/);
  assert.equal(calls[1].body.reply_to, undefined);
  assert.equal(calls[1].body.from, 'transportreminders@buslogbook.com');
});

test('a Gmail account made for the app works as the sender, with the school name and reply-to; the app password may be typed with spaces', async () => {
  assert.equal(createMailer({ SMTP_USER: 'a@gmail.com' }), null); // both are needed
  assert.throws(() => createMailer({ SMTP_USER: 'not an address', SMTP_PASS: 'x' }), /SMTP_USER/);
  let config;
  const mails = [];
  const m = createMailer({ SMTP_USER: 'buslogbook.reminders@gmail.com', SMTP_PASS: 'abcd efgh ijkl mnop' }, null, (c) => { config = c; return { sendMail: async (x) => { mails.push(x); } }; });
  assert.deepEqual([config.host, config.port, config.secure, config.auth.user, config.auth.pass], ['smtp.gmail.com', 465, true, 'buslogbook.reminders@gmail.com', 'abcdefghijklmnop']);
  assert.equal(m.from, 'buslogbook.reminders@gmail.com');
  await m.send({ to: 'x@y.org', subject: 'S', text: 'T', fromName: 'Little Flower School', replyTo: 'office@school.org' });
  assert.deepEqual([mails[0].from, mails[0].replyTo], [{ name: 'Little Flower School', address: 'buslogbook.reminders@gmail.com' }, 'office@school.org']);
  await m.send({ to: 'x@y.org', subject: 'S', text: 'T' });
  assert.deepEqual([mails[1].from, mails[1].replyTo], ['buslogbook.reminders@gmail.com', undefined]);
  // Resend wins when both are set
  assert.equal(createMailer({ RESEND_API_KEY: 'k', MAIL_FROM: 'r@buslogbook.com', SMTP_USER: 'a@gmail.com', SMTP_PASS: 'x' }, async () => ({ ok: true, json: async () => ({}) })).from, 'r@buslogbook.com');
});

test('each school has its own reply-to address and sends under its own name; only the address is stored', opts, async () => {
  const storage = await freshStorage();
  try {
    const sent = [];
    const mailer = { from: 'transportreminders@buslogbook.com', send: async (m) => { sent.push(m); } };
    const mk = (id) => createEmailSettings(storage.forSchool(id), { user: id, mailer });
    await storage.forSchool('school-a').transact((tx) => tx.append('Schools', [{ school_name: 'School A', status: 'approved' }]));
    await storage.forSchool('school-b').transact((tx) => tx.append('Schools', [{ school_name: 'School B', status: 'approved' }]));
    const a = mk('school-a');
    const b = mk('school-b');
    assert.deepEqual(await a.get(), { reply_to: '', school_name: 'School A', sender_address: 'transportreminders@buslogbook.com', configured: true, updated_by: '', updated_at: '' });
    await assert.rejects(() => a.save({ reply_to: 'nope' }), /valid email/);
    assert.equal((await a.save({ reply_to: ' Office@A.org ' })).reply_to, 'office@a.org');
    await a.save({ reply_to: 'front@a.org' }); // a second save changes the same row
    assert.equal((await storage.forSchool('school-a').live.find('Email settings')).length, 1);
    await a.send({ to: 'x@y.org', subject: 'S', text: 'T' });
    await b.send({ to: 'x@y.org', subject: 'S', text: 'T' });
    assert.deepEqual(sent.map((m) => [m.fromName, m.replyTo]), [['School A', 'front@a.org'], ['School B', '']]);
    assert.deepEqual(await b.sendTest('me@y.org'), { sent_to: 'me@y.org', from: 'transportreminders@buslogbook.com' });
    await assert.rejects(() => b.sendTest('bad'), /address to send the test to/);
    const off = createEmailSettings(storage.forSchool('school-a'), { mailer: null });
    assert.equal((await off.get()).configured, false);
    await assert.rejects(() => off.sendTest('me@y.org'), /cannot send email/);
  } finally { await storage.drop(); }
});

test('the Gmail sender can be told the port and the IP version, and retries a connection timeout twice, but not a refused login', async () => {
  let opts;
  let calls = 0;
  const make = (o) => { opts = o; return { sendMail: async () => { calls++; if (calls <= 2) { const e = new Error('Connection timeout'); e.code = 'ETIMEDOUT'; throw e; } return { ok: true }; } }; };
  const m = createMailer({ SMTP_USER: 'a@gmail.com', SMTP_PASS: 'abcd efgh abcd efgh' }, fetch, make);
  assert.equal(opts.family, undefined); // the default connection, unless SMTP_FAMILY is set
  assert.equal(opts.port, 465);
  createMailer({ SMTP_USER: 'a@gmail.com', SMTP_PASS: 'abcdabcdabcdabcd', SMTP_PORT: '587', SMTP_FAMILY: '4' }, fetch, make);
  assert.deepEqual([opts.family, opts.port, opts.secure], [4, 587, false]);
  createMailer({ SMTP_USER: 'a@gmail.com', SMTP_PASS: 'abcd efgh abcd efgh' }, fetch, make);
  assert.deepEqual(await m.send({ to: 'x@y.org', subject: 's', text: 't', html: 'h' }), { ok: true });
  assert.equal(calls, 3);
  calls = 0;
  const bad = createMailer({ SMTP_USER: 'a@gmail.com', SMTP_PASS: 'abcdabcdabcdabcd' }, fetch, () => ({ sendMail: async () => { calls++; const e = new Error('Invalid login'); e.code = 'EAUTH'; throw e; } }));
  await assert.rejects(bad.send({ to: 'x@y.org', subject: 's', text: 't', html: 'h' }), /Invalid login/);
  assert.equal(calls, 1);
});
