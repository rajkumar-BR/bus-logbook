// The browser scripts: they must at least start. A mistake near the top of public/app.js (a variable used before it is declared, a missing
// name) stops the whole page on "Loading…", and the server tests cannot see that. This runs each script against a stand-in for the browser.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (name) => fs.readFileSync(path.join(pub, name), 'utf8');

// An object that answers any property, call or assignment, so page code can touch the page without a real browser.
const anything = () => new Proxy(function () {}, {
  get: (t, k) => (k === 'style' ? {} : k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'dataset' ? {} : k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : anything()),
  apply: () => anything(),
  set: () => true,
});

async function startPage(file, hash) {
  const source = read(file).replace(/^import .*$/gm, '').replace(/\bexport\b/g, '');
  const calls = [];
  const errors = [];
  const onRejection = (err) => errors.push(err);
  process.on('unhandledRejection', onRejection);
  const location = { hash, href: '', origin: 'http://localhost', pathname: '/' };
  const context = {
    document: { querySelector: () => anything(), querySelectorAll: () => [], getElementById: () => anything(), createElement: () => anything(), body: anything(), addEventListener() {}, documentElement: anything() },
    window: { addEventListener() {}, location, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    location, history: { replaceState() {} }, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} },
    navigator: { geolocation: {}, serviceWorker: undefined }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: async (url) => { calls.push(String(url)); return { status: 200, ok: true, json: async () => ({ role: 'management', name: 'Test', buses: [], users: [], roles: [], students: [], villages: [], totals: {}, trips: [], today: '2026-01-01' }) }; },
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, URL, Date, Intl, FormData: class {}, AbortController, Promise, Map, Set,
  };
  context.globalThis = context;
  try {
    const result = new vm.Script(`(async () => {${source}\n})()`, { filename: file }).runInNewContext(context);
    await result;
    await new Promise((resolve) => setTimeout(resolve, 300)); // let the start-up requests and the first page draw
  } finally { process.off('unhandledRejection', onRejection); }
  return { calls, errors };
}

test('the main page script starts, asks who is logged in and loads the lists and the first page', async () => {
  const { calls, errors } = await startPage('app.js', '#fleet');
  assert.deepEqual(errors.map((e) => e.message), []);
  assert.ok(calls.includes('/api/account'), `calls: ${calls}`);
  assert.ok(calls.includes('/api/lists'), `calls: ${calls}`);
});

test('every page of the Reports, Attendance and Users sections draws without an error', async () => {
  for (const hash of ['#attendance', '#studentreport', '#monthlyyearlyreport', '#users', '#timetable']) {
    const { errors } = await startPage('app.js', hash);
    assert.deepEqual(errors.map((e) => e.message), [], hash);
  }
});

test('the other page scripts are at least valid code', () => {
  for (const file of fs.readdirSync(pub).filter((f) => f.endsWith('.js'))) {
    const source = read(file).replace(/^import .*$/gm, '').replace(/\bexport\b/g, '');
    assert.doesNotThrow(() => new vm.Script(`(async () => {${source}\n})`, { filename: file }), file);
  }
});
