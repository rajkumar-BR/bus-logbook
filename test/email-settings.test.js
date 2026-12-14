// Each school's own sender mailbox for the reminder emails.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmailSettings } from '../src/email-settings.js';
import { encrypt, decrypt } from '../src/secrets.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

test('a password is stored as unreadable text and comes back only with the same key', () => {
  const a = encrypt('abcd efgh', 'key-one');
  assert.ok(!a.includes('abcd'));
  assert.notEqual(a, encrypt('abcd efgh', 'key-one')); // a fresh random start each time
  assert.equal(decrypt(a, 'key-one'), 'abcd efgh');
  assert.equal(decrypt(a, 'key-two'), '');
  assert.equal(decrypt('rubbish', 'key-one'), '');
  assert.throws(() => encrypt('x', ''));
});

test('each school keeps its own mailbox; the password is never shown; a blank password keeps the old one', opts, async () => {
  const storage = await freshStorage();
  try {
    const a = createEmailSettings(storage.forSchool('school-a'), { secret: 'k', user: 'amy', fallback: () => null });
    const b = createEmailSettings(storage.forSchool('school-b'), { secret: 'k', user: 'bob', fallback: () => null });
    assert.equal((await a.get()).configured, false);
    assert.equal(await a.mailer(), null);
    const good = { smtp_host: 'SMTP.Gmail.com', smtp_port: 465, from_email: 'Office@A.org', from_name: 'School "A"', smtp_pass: 'secret pass' };
    const saved = await a.save(good);
    assert.deepEqual([saved.smtp_host, saved.from_email, saved.from_name, saved.smtp_user, saved.has_password, saved.configured], ['smtp.gmail.com', 'office@a.org', 'School A', 'office@a.org', true, true]);
    assert.ok(!JSON.stringify(saved).includes('secret pass'));
    const own = storage.forSchool('school-a');
    const raw = (await own.live.find('Email settings'))[0];
    assert.ok(!raw.smtp_pass.includes('secret pass'));
    assert.equal((await a.mailer()).from, 'office@a.org');
    assert.equal((await b.get()).configured, false); // another school sees nothing of it
    await a.save({ ...good, smtp_host: 'smtp.zoho.in', smtp_pass: '' }); // blank = keep
    const rows = await own.live.find('Email settings');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].smtp_pass, raw.smtp_pass);
    assert.equal((await a.get()).smtp_host, 'smtp.zoho.in');
    await b.save({ ...good, from_email: 'office@b.org' });
    assert.equal((await b.mailer()).from, 'office@b.org');
    assert.equal((await a.mailer()).from, 'office@a.org');
  } finally { await storage.drop(); }
});

test('mailbox settings are checked', opts, async () => {
  const storage = await freshStorage();
  try {
    const s = createEmailSettings(storage.forSchool('school-a'), { secret: 'k', fallback: () => null });
    const ok = { smtp_host: 'smtp.gmail.com', smtp_port: 465, from_email: 'o@a.org', smtp_pass: 'p' };
    const cases = [[{ smtp_host: '' }, /mail server/], [{ smtp_host: 'localhost' }, /public name/], [{ smtp_host: '10.0.0.5' }, /public name/], [{ smtp_host: '169.254.169.254' }, /public name/], [{ smtp_host: 'db.internal' }, /public name/], [{ smtp_port: 5432 }, /port/], [{ from_email: 'nope' }, /sender email/], [{ smtp_pass: '' }, /password/]];
    for (const [bad, why] of cases) await assert.rejects(() => s.save({ ...ok, ...bad }), why);
    const noKey = createEmailSettings(storage.forSchool('school-a'), { secret: '', fallback: () => null });
    await assert.rejects(() => noKey.save(ok), /SECRETS_KEY/);
    assert.equal((await s.get()).configured, false);
    await assert.rejects(() => s.sendTest('x@y.org'), /Save the mailbox/);
  } finally { await storage.drop(); }
});
