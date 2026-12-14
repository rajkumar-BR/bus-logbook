// Sends email through Resend (resend.com), with one sender address for the whole app, for example transportreminders@buslogbook.com.
// The domain of that address is verified once in Resend (a few DNS records); after that no mailbox or password is needed.
// Settings of the server:  RESEND_API_KEY  (from the Resend dashboard)   MAIL_FROM  (the sender address, on the verified domain)
// Without both, the app sends no email.

const isEmail = (v) => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(v);

export function createMailer(env = process.env, fetchFn = fetch) {
  const key = String(env.RESEND_API_KEY || '').trim();
  const address = String(env.MAIL_FROM || '').trim();
  if (!key || !address) return null;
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
