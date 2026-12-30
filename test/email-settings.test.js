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
    assert.deepEqual(await a.get(), { reply_to: '', school_name: 'School A Transport', sender_address: 'transportreminders@buslogbook.com', configured: true, updated_by: '', updated_at: '' });
    await assert.rejects(() => a.save({ reply_to: 'nope' }), /valid email/);
    assert.equal((await a.save({ reply_to: ' Office@A.org ' })).reply_to, 'office@a.org');
    await a.save({ reply_to: 'front@a.org' }); // a second save changes the same row
    assert.equal((await storage.forSchool('school-a').live.find('Email settings')).length, 1);
    await a.send({ to: 'x@y.org', subject: 'S', text: 'T' });
    await b.send({ to: 'x@y.org', subject: 'S', text: 'T' });
    assert.deepEqual(sent.map((m) => [m.fromName, m.replyTo]), [['School A Transport', 'front@a.org'], ['School B Transport', '']]);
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

test('the Gmail web API sender trades the refresh token for an access token once, sends the message as base64url, and retries a busy Gmail', async () => {
  const calls = [];
  let sends = 0;
  const fetchFn = async (url, init) => {
    calls.push(url);
    if (url.includes('oauth2')) return { ok: true, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    sends++;
    if (sends === 1) return { ok: false, status: 503, json: async () => ({ error: { message: 'busy' } }) };
    return { ok: true, status: 200, json: async () => ({ id: 'm1' }) };
  };
  const env = { GMAIL_USER: 'journeyhub.reminders@gmail.com', GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'sec', GMAIL_REFRESH_TOKEN: 'ref' };
  const m = createMailer(env, fetchFn);
  assert.equal(m.from, 'journeyhub.reminders@gmail.com');
  const r = await m.send({ to: 'boss@school.org', subject: 'Hello', text: 'Plain text', html: '<p>Hi</p>', fromName: 'Test School', replyTo: 'office@school.org' });
  assert.equal(r.id, 'm1');
  assert.equal(calls.filter((u) => u.includes('oauth2')).length, 1); // one access token for both tries
  assert.equal(sends, 2);
  await m.send({ to: 'boss@school.org', subject: 'Again', text: 't', html: 'h' });
  assert.equal(calls.filter((u) => u.includes('oauth2')).length, 1); // and the next email reuses it
  const bodies = [];
  const m2 = createMailer(env, async (url, init) => { if (url.includes('oauth2')) return { ok: true, json: async () => ({ access_token: 't', expires_in: 3600 }) }; bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({}) }; });
  await m2.send({ to: 'boss@school.org', subject: 'Hello', text: 'Plain text', html: '<p>Hi</p>', fromName: 'Test School', replyTo: 'office@school.org' });
  const mime = Buffer.from(bodies[0].raw, 'base64url').toString();
  assert.match(mime, /From: "?Test School"? <journeyhub\.reminders@gmail\.com>/);
  assert.match(mime, /To: boss@school\.org/);
  assert.match(mime, /Reply-To: office@school\.org/);
  assert.match(mime, /Subject: Hello/);
  // a refused sign-in is reported, not retried
  let tries = 0;
  const bad = createMailer(env, async () => { tries++; return { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) }; });
  await assert.rejects(bad.send({ to: 'a@b.org', subject: 's', text: 't', html: 'h' }), /run scripts\/gmail-token\.js again/);
  assert.equal(tries, 1);
  // Resend still wins when both are set, and nothing set means no mailer
  assert.equal(createMailer({ ...env, RESEND_API_KEY: 'k', MAIL_FROM: 'a@b.org' }).from, 'a@b.org');
  assert.equal(createMailer({ GMAIL_USER: 'a@gmail.com' }), null);
});

test('emails come from "<school> Transport", unless the name already says Transport', async () => {
  const { transportName } = await import('../src/email-settings.js');
  assert.deepEqual(['Little Flower School', 'Sun Transport Services', '  ', undefined].map(transportName), ['Little Flower School Transport', 'Sun Transport Services', '', '']);
});
