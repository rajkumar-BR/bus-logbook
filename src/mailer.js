// Sends email through an SMTP mailbox (Gmail with an app password, Zoho, Brevo, your host's mail...).
// Each school sets its own mailbox on the Users page (src/email-settings.js). The server's SMTP_* settings are only a fallback for
// schools that have not set one: SMTP_HOST, SMTP_PORT (587 or 465), SMTP_USER, SMTP_PASS, MAIL_FROM.

import nodemailer from 'nodemailer';

// config: { host, port, user, pass, from_email, from_name }. Returns null when there is no host.
export function createMailer({ host, port, user, pass, from_email, from_name } = {}) {
  if (!host) return null;
  const p = Number(port) || 587;
  const from = String(from_email || user || '').trim();
  if (!from) throw new Error('There is no sender address.');
  const transport = nodemailer.createTransport({
    host, port: p, secure: p === 465,
    auth: user ? { user, pass: pass || '' } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
  });
  const sender = from_name ? { name: String(from_name), address: from } : from;
  return { from, send: ({ to, subject, text, html }) => transport.sendMail({ from: sender, to, subject, text, html }) };
}

export function mailerFromEnv(env = process.env) {
  if (!env.SMTP_HOST) return null;
  const m = String(env.MAIL_FROM || '').match(/^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/);
  return createMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS, from_email: m ? m[2] : (env.MAIL_FROM || env.SMTP_USER), from_name: m ? (m[1] || '') : '' });
}
