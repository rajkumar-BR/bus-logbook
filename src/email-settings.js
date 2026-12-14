// The mailbox a school sends its reminder emails from. Each school has its own; only management can see or change it.
// The password is stored encrypted and is never sent back to the browser (the page only learns that one is saved).

import { UserError } from './ai.js';
import { createMailer, mailerFromEnv } from './mailer.js';
import { encrypt, decrypt } from './secrets.js';

const TAB = 'Email settings';
const PORTS = [25, 465, 587, 2525];
const isEmail = (v) => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(v);
// A mailbox host is a public name: no machine's own address or an address inside the hosting network.
const publicHost = (h) => {
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(h) || !h.includes('.') || h.length > 100) return false;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) { const [a, b] = [Number(v4[1]), Number(v4[2])]; return !(a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)); }
  return !/\.(local|internal|localhost)$/i.test(h);
};

export function createEmailSettings(storage, { user = '', secret = process.env.SECRETS_KEY || '', now = () => new Date(), fallback = mailerFromEnv } = {}) {
  const live = storage.live;
  const row = async () => (await live.find(TAB))[0] || null;

  // What the page shows: everything except the password.
  async function get() {
    const r = await row();
    const fromServer = !r && Boolean(fallback());
    return {
      smtp_host: r?.smtp_host || '', smtp_port: r?.smtp_port || 465, smtp_user: r?.smtp_user || '', from_email: r?.from_email || '', from_name: r?.from_name || '',
      has_password: Boolean(r?.smtp_pass), configured: Boolean(r?.smtp_host && r?.smtp_pass), can_store_password: Boolean(secret),
      uses_server_mailbox: fromServer, updated_by: r?.updated_by || '', updated_at: r?.updated_at || '',
    };
  }

  // A blank password keeps the saved one.
  async function save(input = {}) {
    const text = (v, max) => String(v ?? '').trim().slice(0, max);
    const smtp_host = text(input.smtp_host, 100).toLowerCase();
    const smtp_port = Number(input.smtp_port) || 465;
    const smtp_user = text(input.smtp_user, 120);
    const from_email = text(input.from_email, 120).toLowerCase();
    const from_name = text(input.from_name, 80).replace(/["<>\r\n]/g, '');
    const password = String(input.smtp_pass ?? '');
    if (!smtp_host) throw new UserError('Enter the mail server, for example smtp.gmail.com.');
    if (!publicHost(smtp_host)) throw new UserError('The mail server must be a public name such as smtp.gmail.com.');
    if (!PORTS.includes(smtp_port)) throw new UserError('The port is usually 465 or 587.');
    if (!isEmail(from_email)) throw new UserError('Enter the sender email address.');
    const have = await row();
    if (!password && !have?.smtp_pass) throw new UserError('Enter the mailbox password. For Gmail, use an app password.');
    if (password && !secret) throw new UserError('This server cannot keep a password yet: SECRETS_KEY is not set. Ask whoever runs the server to add it.', 503);
    const next = { smtp_host, smtp_port, smtp_user: smtp_user || from_email, from_email, from_name, smtp_pass: password ? encrypt(password, secret) : have.smtp_pass, updated_by: user, updated_at: now().toISOString().replace(/\.\d{3}Z$/, 'Z') };
    if (have) await live.patch(TAB, { school_id: have.school_id }, next); else await live.append(TAB, [next]);
    return get();
  }

  // The mailer to send this school's mail with: its own mailbox, else the server's, else none.
  async function mailer() {
    const r = await row();
    if (r?.smtp_host) {
      const pass = decrypt(r.smtp_pass, secret);
      return pass ? createMailer({ host: r.smtp_host, port: r.smtp_port, user: r.smtp_user, pass, from_email: r.from_email, from_name: r.from_name }) : null;
    }
    return fallback();
  }

  async function sendTest(to) {
    const address = String(to || '').trim();
    if (!isEmail(address)) throw new UserError('Enter the address to send the test to.');
    const m = await mailer();
    if (!m) throw new UserError('Save the mailbox settings first.');
    try {
      await m.send({ to: address, subject: 'Test email from the bus logbook', text: 'This is a test. Renewal reminders for insurance, road tax and permit will be sent from this address.' });
    } catch (err) {
      throw new UserError(`The mail server did not accept it: ${String(err.response || err.message || err).slice(0, 200)}`, 502);
    }
    return { sent_to: address, from: m.from };
  }

  return { get, save, mailer, sendTest };
}
