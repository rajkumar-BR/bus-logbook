// Keeps a password in the database without storing it as readable text: AES-256-GCM with a key made from SECRETS_KEY (a setting of the
// server, never in the database). Without SECRETS_KEY a password cannot be saved. Changing the key makes saved passwords unreadable,
// and each school then has to enter its mailbox password again.

import crypto from 'node:crypto';

const keyOf = (secret) => crypto.scryptSync(String(secret), 'bus-logbook-secrets', 32);

export function encrypt(text, secret) {
  if (!secret) throw new Error('SECRETS_KEY is not set');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1.${[iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.')}`;
}

// The password, or '' when it cannot be read (no key, a different key, damaged).
export function decrypt(stored, secret) {
  try {
    const [v, iv, tag, body] = String(stored || '').split('.');
    if (v !== 'v1' || !secret) return '';
    const d = crypto.createDecipheriv('aes-256-gcm', keyOf(secret), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
  } catch { return ''; }
}
