// A school's side of the reminder emails. All schools send from the app's one sender address (src/mailer.js); each school sets only
// the address that replies go to, and the emails show the school's name as the sender. Only management can see or change it.

import { UserError } from './ai.js';

const TAB = 'Email settings';
// the name the emails come from: "Little Flower School" sends as "Little Flower School Transport" (a name that already says Transport is kept)
export const transportName = (name) => { const n = String(name || '').trim(); return !n || /transport/i.test(n) ? n : `${n} Transport`; };
const AUTOMATED = 'This is an automated email from JourneyHub. Please do not reply to it.';
const isEmail = (v) => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(v);

export function createEmailSettings(storage, { user = '', now = () => new Date(), mailer = null } = {}) {
  const live = storage.live;
  const row = async () => (await live.find(TAB))[0] || null;
  const schoolName = async () => { const s = (await storage.read('Schools'))[0]; return transportName(s?.school_name || s?.short_name || ''); };

  async function get() {
    const r = await row();
    return { reply_to: r?.reply_to || '', school_name: await schoolName(), sender_address: mailer?.from || '', configured: Boolean(mailer), updated_by: r?.updated_by || '', updated_at: r?.updated_at || '' };
  }

  async function save(input = {}) {
    const reply_to = String(input.reply_to ?? '').trim().toLowerCase().slice(0, 120);
    if (reply_to && !isEmail(reply_to)) throw new UserError('Enter a valid email address for replies, or leave it blank.');
    const next = { reply_to, updated_by: user, updated_at: now().toISOString().replace(/\.\d{3}Z$/, 'Z') };
    const have = await row();
    if (have) await live.patch(TAB, { school_id: have.school_id }, next); else await live.append(TAB, [next]);
    return get();
  }

  // Sends one email as this school: its name as the sender, replies to its own address. Null mailer = nothing can be sent.
  async function send({ to, subject, text, html }) {
    if (!mailer) throw new UserError('This server cannot send email yet.', 503);
    const [r, fromName] = await Promise.all([row(), schoolName()]);
    return mailer.send({ to, subject, text, html, fromName, replyTo: r?.reply_to || '' });
  }

  async function sendTest(to) {
    const address = String(to || '').trim();
    if (!isEmail(address)) throw new UserError('Enter the address to send the test to.');
    try {
      await send({ to: address, subject: 'Test email from JourneyHub', text: `This is a test. Renewal reminders for the fitness certificate (FC), pollution certificate (PUC), insurance, road tax and permit will arrive like this.\n\n${AUTOMATED}`, html: `<p>This is a test. Renewal reminders for the fitness certificate (FC), pollution certificate (PUC), insurance, road tax and permit will arrive like this.</p><p style="color:#667;font-size:12px">${AUTOMATED}</p>` });
    } catch (err) {
      if (err.status) throw err;
      throw new UserError(`The email could not be sent: ${String(err.message || err).slice(0, 200)}`, 502);
    }
    return { sent_to: address, from: mailer.from };
  }

  return { get, save, send, sendTest };
}
