// One-time: lets the app send email through a Gmail account's web API, and prints the refresh token to put in Render as GMAIL_REFRESH_TOKEN.
//   node scripts/gmail-token.js
// It asks for the OAuth client id and secret (Google Cloud Console > APIs & Services > Credentials > OAuth client ID, type "Desktop app"),
// shows an address to open in the browser, you sign in as the sending Gmail account and allow "send email", and the token is printed here.
// Nothing is saved on disk. Keep the token private: whoever has it can send email as that account.

import http from 'node:http';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const PORT = 8085;
const REDIRECT = `http://localhost:${PORT}/`;
const rl = readline.createInterface({ input: stdin, output: stdout });
const clientId = (process.env.GMAIL_CLIENT_ID || await rl.question('OAuth client id: ')).trim();
const clientSecret = (process.env.GMAIL_CLIENT_SECRET || await rl.question('OAuth client secret: ')).trim();
const who = (await rl.question('The sending Gmail address (for the sign-in hint, optional): ')).trim();
rl.close();

const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', access_type: 'offline', prompt: 'consent',
  scope: 'https://www.googleapis.com/auth/gmail.send', ...(who ? { login_hint: who } : {}),
})}`;
console.log(`\nOpen this address in your browser, sign in as the sending Gmail account and allow it:\n\n${url}\n\nWaiting for Google to answer on ${REDIRECT} ...`);

const code = await new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => {
    const q = new URL(req.url, REDIRECT).searchParams;
    if (!q.get('code') && !q.get('error')) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(q.get('code') ? 'Done. You can close this tab and go back to the terminal.' : `Google said: ${q.get('error')}`);
    server.close();
    q.get('code') ? resolve(q.get('code')) : reject(new Error(`Google said: ${q.get('error')}`));
  });
  server.listen(PORT);
});

const res = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }).toString(),
});
const info = await res.json();
if (!info.refresh_token) { console.error('No refresh token came back:', info.error_description || info.error || JSON.stringify(info)); process.exit(1); }
console.log(`\nGMAIL_REFRESH_TOKEN (put this in Render, with GMAIL_USER, GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET):\n\n${info.refresh_token}\n`);
process.exit(0);
