// The server's "today" is Indian time even when the host runs on UTC (Render does).

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (env, code) => execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).trim();
// 20:00 UTC on the 14th is 01:30 on the 15th in India
const code = "import './src/timezone.js'; import { localToday } from './src/service.js'; const d = new Date('2026-12-14T20:00:00Z'); console.log(d.toLocaleDateString('en-CA') + ' ' + d.toTimeString().slice(0, 5));";

test('on a UTC host the server dates are Indian time', () => {
  assert.equal(run({ TZ: 'UTC' }, code), '2026-12-15 01:30');
});

test('APP_TIMEZONE picks another zone', () => {
  assert.equal(run({ TZ: 'UTC', APP_TIMEZONE: 'Asia/Dubai' }, code), '2026-12-15 00:00');
});
