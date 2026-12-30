// Reminder emails for bus documents that are about to run out: fitness certificate (FC), pollution certificate (PUC), insurance, road tax and permit.
//
// Each document gets a reminder at these stages, and each stage is sent once (it is written to 'Reminders sent'):
//   'first'  once, within the first reminder days (30 by default) of the valid-until date
//   'dN'     every day from the daily-before days (7) before the valid-until date to the daily-after days (10) after it (one stage for each day: d7 ... d0 ... d-10)
//   'late-N' after that, once a week (late-0 the day after the daily part ends, late-1 a week later, ...) until a new date is entered
// The days are each school's choice in Settings (src/reminder-config.js); the weekly part can be switched off, and so can the emails.
// A stage that was missed (the server was asleep) is still sent the next time the check runs. The newest stage reached is the one sent.
// A reminder stops by itself when the new valid-until date is added: the old date no longer counts as the latest one.
//
// The check goes to every approved organisation and emails each of its management users who has an email address (one email each).
// All emails leave from the app's one sender address, showing the school's name; replies go to the address the school chose.

import { createService } from './service.js';
import { createEmailSettings, transportName } from './email-settings.js';
import { REMINDER_DEFAULTS, reminderConfig } from './reminder-config.js';

export const REMINDED = [['Fitness certificate', 'FC'], ['Pollution (PUC)', 'PUC'], ['Insurance', 'Insurance'], ['Road tax', 'Road tax'], ['Permit', 'Permit']];
const FIELD = { 'Fitness certificate': 'fc_until', 'Pollution (PUC)': 'puc_until', Insurance: 'insurance_until', 'Road tax': 'tax_until', Permit: 'permit_until' };
const DAY = 86400000;

export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
export const stageOf = (days, cfg = REMINDER_DEFAULTS) => (days > cfg.first_days ? '' : days > cfg.daily_before ? 'first' : days >= -cfg.daily_after ? `d${days}` : cfg.weekly ? `late-${Math.floor((-days - cfg.daily_after - 1) / 7)}` : '');
export const indiaToday = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const busLabel = (b) => (b.school_trips === false ? [b.make_model || `Vehicle ${b.bus_no}`, b.reg_no].filter(Boolean).join(' ') : `Bus ${b.bus_no}${b.reg_no ? ` (${b.reg_no})` : ''}`);
const nice = (d) => { const [y, m, dd] = d.split('-'); return `${dd}-${m}-${y}`; };
const when = (days) => (days > 1 ? `in ${days} days` : days === 1 ? 'tomorrow' : days === 0 ? 'today' : days === -1 ? 'yesterday' : `${-days} days ago`);

// The documents whose reminder is due: [{ bus_no, label, doc_type, valid_until, days, stage }] soonest first.
export function dueDocuments(buses, today, cfg = REMINDER_DEFAULTS) {
  const out = [];
  for (const b of buses) {
    if (!b.bus_no || b.active === false) continue;
    for (const [doc_type] of REMINDED) {
      const valid_until = b[FIELD[doc_type]];
      if (!valid_until) continue;
      const days = daysBetween(today, valid_until);
      const stage = stageOf(days, cfg);
      if (stage) out.push({ bus_no: b.bus_no, label: busLabel(b), doc_type, valid_until, days, stage });
    }
  }
  return out.sort((a, z) => a.days - z.days || a.bus_no.localeCompare(z.bus_no));
}

const AUTOMATED = 'This is an automated email from JourneyHub. Please do not reply to it.';

export function emailFor(school, items) {
  const expired = items.filter((i) => i.days < 0).length;
  const subject = `${school}: ${items.length} bus document${items.length === 1 ? '' : 's'} to renew${expired ? ` (${expired} already expired)` : ''}`;
  const line = (i) => `${i.label}: ${i.doc_type} ${i.days < 0 ? 'expired' : 'expires'} on ${nice(i.valid_until)} (${when(i.days)})`;
  const text = `${school}: these bus documents need renewing.\n\n${items.map((i) => `- ${line(i)}`).join('\n')}\n\nWhen the renewal is done, add the new valid-until date on the bus page (Insurance / tax) and the reminders stop.\n\n${AUTOMATED}`;
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const html = `<p>${esc(school)}: these bus documents need renewing.</p><table cellpadding="6" style="border-collapse:collapse"><tr style="text-align:left"><th>Bus</th><th>Document</th><th>Valid until</th><th></th></tr>${items.map((i) => `<tr><td>${esc(i.label)}</td><td>${esc(i.doc_type)}</td><td>${esc(nice(i.valid_until))}</td><td style="color:${i.days < 0 ? '#B42318' : i.days <= 7 ? '#9A5B00' : 'inherit'};font-weight:600">${i.days < 0 ? 'Expired ' : ''}${esc(when(i.days))}</td></tr>`).join('')}</table><p>When the renewal is done, add the new valid-until date on the bus page (Insurance / tax) and the reminders stop.</p><p style="color:#667;font-size:12px">${AUTOMATED}</p>`;
  return { subject, text, html };
}

// Checks every approved organisation and emails what is due. dryRun lists what would be sent and sends nothing.
// mailer is the app's sender (src/mailer.js); null when the server has no email service set up.
export async function runReminders({ storage, accounts, mailer = null, today = indiaToday(), dryRun = false, log = () => {} }) {
  const result = { today, sent: 0, schools: [] };
  const schools = (await accounts.listSchools()).filter((s) => s.status === 'approved');
  for (const school of schools) {
    const own = storage.forSchool(school.school_id);
    const cfg = reminderConfig(await own.read('Settings'));
    if (!cfg.on) { result.schools.push({ school_id: school.school_id, due: 0, to: [], sent: false, note: 'reminder emails are switched off in Settings' }); continue; }
    const buses = await createService(own, { user: 'reminders' }).listBuses();
    const sentRows = await own.live.find('Reminders sent');
    const key = (r) => `${r.bus_no}|${r.doc_type}|${r.valid_until}|${r.stage}`;
    const done = new Set(sentRows.map(key));
    const items = dueDocuments(buses, today, cfg).filter((i) => !done.has(key(i)));
    const to = (await accounts.listSchoolUsers(school.school_id)).filter((u) => u.role === 'management' && u.active && u.approved && u.email).map((u) => u.email);
    const entry = { school_id: school.school_id, due: items.length, to, sent: false };
    result.schools.push(entry);
    if (!items.length || dryRun) { if (dryRun) entry.items = items; continue; }
    if (!to.length) { entry.note = 'no management user has an email address'; continue; }
    if (!mailer) { entry.note = 'the server has no email sender set up (SMTP_USER and SMTP_PASS)'; continue; }
    const mail = emailFor(transportName(school.school_name) || school.school_id, items);
    const sender = createEmailSettings(own, { mailer });
    try { for (const address of to) await sender.send({ to: address, ...mail }); } catch (err) { entry.note = `the email could not be sent: ${String(err.message || err).slice(0, 200)}`; log(`Reminder email for ${school.school_id} failed: ${entry.note}`); continue; } // the other schools still go out; this one is tried again at the next check
    const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    await own.live.append('Reminders sent', items.map((i) => ({ bus_no: i.bus_no, doc_type: i.doc_type, valid_until: i.valid_until, stage: i.stage, sent_at: stamp, sent_to: to.join(', ') })));
    entry.sent = true;
    result.sent += items.length;
    log(`Reminder email for ${school.school_id}: ${items.length} document(s) to ${to.length} address(es).`);
  }
  return result;
}
