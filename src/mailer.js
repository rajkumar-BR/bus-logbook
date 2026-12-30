// Sends email from one sender address for the whole app. Every school's emails show the school's name and send replies to its own address.
// Two ways, chosen by the settings of the server (the first that is complete wins):
//   Resend (resend.com), with your own domain:   RESEND_API_KEY and MAIL_FROM (an address on the verified domain)
//   A Gmail account made for the app:            SMTP_USER (the Gmail address) and SMTP_PASS (an app password, not the normal password)
//                                                optional: SMTP_HOST (default smtp.gmail.com), SMTP_PORT (default 465; 587 uses STARTTLS), SMTP_FAMILY (4 = IPv4 only)
// With neither, the app sends no email.

import nodemailer from 'nodemailer';

const isEmail = (v) => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(v);

export function createMailer(env = process.env, fetchFn = fetch, makeTransport = nodemailer.createTransport.bind(nodemailer)) {
  const key = String(env.RESEND_API_KEY || '').trim();
  const address = String(env.MAIL_FROM || '').trim();
  if (!key || !address) return createSmtpMailer(env, makeTransport);
  if (!isEmail(address)) throw new Error('MAIL_FROM must be just an email address, like transportreminders@buslogbook.com.');
  return {
    from: address,
    // fromName is shown as the sender (the school's name); replyTo is where a reply goes (the school's own address)
    async send({ to, subject, text, html, replyTo = '', fromName = '' }) {
      const name = String(fromName).replace(/[<>"\r\n]/g, '').trim();
      const body = { from: name ? `${name} <${address}>` : address, to: [to], subject, text, html };
      if (replyTo) body.reply_to = replyTo;
      const res = await fetchFn('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) {
        const info = await res.json().catch(() => ({}));
        throw new Error(info.message || `The email service answered ${res.status}.`);
      }
      return res.json().catch(() => ({}));
    },
  };
}

// A Gmail (or other SMTP) mailbox made for the app. Gmail always sends as the signed-in address, so that is the sender address.
function createSmtpMailer(env, makeTransport) {
  const user = String(env.SMTP_USER || '').trim();
  const pass = String(env.SMTP_PASS || '').replace(/\s+/g, ''); // Google shows an app password in groups of four; the spaces are not part of it
  if (!user || !pass) return null;
  if (!isEmail(user)) throw new Error('SMTP_USER must be the email address of the sending account.');
  const port = Number(env.SMTP_PORT) || 465;
  const transport = makeTransport({ host: String(env.SMTP_HOST || 'smtp.gmail.com').trim(), port, secure: port === 465, auth: { user, pass }, ...(Number(env.SMTP_FAMILY) ? { family: Number(env.SMTP_FAMILY) } : {}), connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 30000 }); // SMTP_FAMILY=4 forces IPv4 (6: IPv6) for a host that cannot reach one of them
  return {
    from: user,
    async send({ to, subject, text, html, replyTo = '', fromName = '' }) {
      const name = String(fromName).replace(/[<>"\r\n]/g, '').trim();
      const mail = { from: name ? { name, address: user } : user, to, subject, text, html, replyTo: replyTo || undefined };
      for (let attempt = 1; ; attempt++) {
        try { return await transport.sendMail(mail); } catch (err) {
          const slow = /timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN/i.test(String(err.code || err.message));
          if (!slow || attempt >= 3) throw err; // a slow connection is tried up to 3 times; a refused login or address is not retried
        }
      }
    },
  };
}
