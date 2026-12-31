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
// Service (maintenance) reminders come in the same email, from the service status of each bus (the last service and the km and days since it):
//   once about a month before it is due, once 2 weeks before, every day in the last week, and every day once it is overdue, until the service is recorded (the 30, 14 and 7 days are each school's choice in Settings).
//   The time left is whichever comes first: the days left, or the km left worked out in days at the bus's own km a day since its last service.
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

// The days until a bus's service is due (negative when it is overdue): the days left, or the km left at the bus's own daily km, whichever is sooner
export function daysToService(svc) {
  if (!svc) return null;
  const byKm = svc.kmLeft != null && svc.kmSince > 0 && svc.daysSince > 0 ? svc.kmLeft / (svc.kmSince / svc.daysSince) : null;
  const days = svc.daysLeft != null ? svc.daysLeft : null;
  if (svc.state === 'overdue' || (svc.kmLeft != null && svc.kmLeft <= 0)) return Math.min(0, days ?? 0, byKm ?? 0);
  const all = [days, byKm].filter((x) => x != null);
  return all.length ? Math.floor(Math.min(...all)) : null;
}

// The services whose reminder is due today: [{ kind: 'service', bus_no, label, doc_type: 'Service', valid_until: the last service date (the cycle), days, stage, kmLeft, detail }]
export function dueServices(buses, today, cfg = REMINDER_DEFAULTS) {
  const out = [];
  for (const b of buses) {
    if (!b.bus_no || b.active === false || !b.service || b.service.state === 'unknown' || !b.last_service) continue;
    const days = daysToService(b.service);
    if (days == null || days > cfg.service_first_days) continue;
    const overdue = days <= 0 && (b.service.state === 'overdue' || (b.service.kmLeft != null && b.service.kmLeft <= 0));
    const stage = overdue ? `svc-over-${today}` : days <= cfg.service_daily_before ? `svc-day-${today}` : days <= cfg.service_second_days ? 'svc-second' : 'svc-first';
    const bits = [b.service.kmLeft != null ? (b.service.kmLeft >= 0 ? `${Math.round(b.service.kmLeft).toLocaleString('en-IN')} km left` : `${Math.round(-b.service.kmLeft).toLocaleString('en-IN')} km over`) : '', b.service.daysLeft != null ? (b.service.daysLeft >= 0 ? `${b.service.daysLeft} days left` : `${-b.service.daysLeft} days over`) : ''].filter(Boolean);
    out.push({ kind: 'service', bus_no: b.bus_no, label: busLabel(b), doc_type: 'Service', valid_until: b.last_service, days: overdue ? Math.min(days, -1) : Math.max(days, 0), overdue, stage, detail: bits.join(', ') });
  }
  return out.sort((a, z) => Number(z.overdue) - Number(a.overdue) || a.days - z.days || a.bus_no.localeCompare(z.bus_no));
}

const AUTOMATED = 'This is an automated email from JourneyHub. Please do not reply to it.';

export function emailFor(school, all) {
  const docs = all.filter((i) => i.kind !== 'service');
  const svcs = all.filter((i) => i.kind === 'service');
  const expired = docs.filter((i) => i.days < 0).length;
  const overdue = svcs.filter((i) => i.overdue).length;
  const part = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const subject = `${school}: ${[docs.length ? `${part(docs.length, 'bus document')} to renew${expired ? ` (${expired} already expired)` : ''}` : '', svcs.length ? `${part(svcs.length, 'service')} due${overdue ? ` (${overdue} overdue)` : ''}` : ''].filter(Boolean).join(' and ')}`;
  const docLine = (i) => `${i.label}: ${i.doc_type} ${i.days < 0 ? 'expired' : 'expires'} on ${nice(i.valid_until)} (${when(i.days)})`;
  const svcLine = (i) => `${i.label}: service ${i.overdue ? 'overdue' : i.days <= 0 ? 'due now' : `due in about ${i.days} day${i.days === 1 ? '' : 's'}`} (last service ${nice(i.valid_until)}${i.detail ? `; ${i.detail}` : ''})`;
  const docNote = 'When the renewal is done, add the new valid-until date on the bus page (Insurance / tax) and the reminders stop.';
  const svcNote = 'When the service is done, record it on the bus page and the reminders stop.';
  const text = [
    docs.length ? `${school}: these bus documents need renewing.\n\n${docs.map((i) => `- ${docLine(i)}`).join('\n')}\n\n${docNote}` : '',
    svcs.length ? `${school}: these buses need a service.\n\n${svcs.map((i) => `- ${svcLine(i)}`).join('\n')}\n\n${svcNote}` : '',
    AUTOMATED,
  ].filter(Boolean).join('\n\n');
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const tone = (late, soon) => `color:${late ? '#B42318' : soon ? '#9A5B00' : 'inherit'};font-weight:600`;
  const docHtml = docs.length ? `<p>${esc(school)}: these bus documents need renewing.</p><table cellpadding="6" style="border-collapse:collapse"><tr style="text-align:left"><th>Bus</th><th>Document</th><th>Valid until</th><th></th></tr>${docs.map((i) => `<tr><td>${esc(i.label)}</td><td>${esc(i.doc_type)}</td><td>${esc(nice(i.valid_until))}</td><td style="${tone(i.days < 0, i.days <= 7)}">${i.days < 0 ? 'Expired ' : ''}${esc(when(i.days))}</td></tr>`).join('')}</table><p>${docNote}</p>` : '';
  const svcHtml = svcs.length ? `<p>${esc(school)}: these buses need a service.</p><table cellpadding="6" style="border-collapse:collapse"><tr style="text-align:left"><th>Bus</th><th>Last service</th><th>Left</th><th></th></tr>${svcs.map((i) => `<tr><td>${esc(i.label)}</td><td>${esc(nice(i.valid_until))}</td><td>${esc(i.detail)}</td><td style="${tone(i.overdue, i.days <= 7)}">${i.overdue ? 'Overdue' : i.days <= 0 ? 'Due now' : `Due in about ${i.days} day${i.days === 1 ? '' : 's'}`}</td></tr>`).join('')}</table><p>${svcNote}</p>` : '';
  const html = `${docHtml}${svcHtml}<p style="color:#667;font-size:12px">${AUTOMATED}</p>`;
  return { subject, text, html };
}

// Checks every approved organisation and emails what is due. dryRun lists what would be sent and sends nothing.
// mailer is the app's sender (src/mailer.js); null when the server has no email service set up.
export async function runReminders({ storage, accounts, mailer = null, today = indiaToday(), dryRun = false, log = () => {} }) {
  const result = { today, sent: 0, schools: [] };
  const schools = (await accounts.listSchools()).filter((s) => s.status === 'approved');
  for (const school of schools) {
    const own = storage.forSchool(school.school_id);
    try { await createService(own, { user: 'reminders' }).applyDueBusMoves(); } catch (err) { log(`Bus moves due today for ${school.school_id} could not be applied: ${err.message}`); } // the daily call also puts the permanent bus moves of the day into force
    const cfg = reminderConfig(await own.read('Settings'));
    if (!cfg.on) { result.schools.push({ school_id: school.school_id, due: 0, to: [], sent: false, note: 'reminder emails are switched off in Settings' }); continue; }
    const buses = await createService(own, { user: 'reminders' }).listBuses();
    const sentRows = await own.live.find('Reminders sent');
    const key = (r) => `${r.bus_no}|${r.doc_type}|${r.valid_until}|${r.stage}`;
    const done = new Set(sentRows.map(key));
    const items = [...dueDocuments(buses, today, cfg), ...dueServices(buses, today, cfg)].filter((i) => !done.has(key(i)));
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
