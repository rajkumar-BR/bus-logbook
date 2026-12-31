// JourneyHub web server.
// Serves the screens in public/ and a JSON API. Data is in Postgres, files are in a folder or an S3 bucket,
// and every request runs as a signed-in user of one organisation.

import './src/timezone.js'; // first: the server's dates are Indian time, whatever zone the host runs in
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import express from 'express';
import multer from 'multer';
import { createPostgresStorage } from './src/storage/postgres.js';
import { createService } from './src/service.js';
import { createLive } from './src/live.js';
import { createAttendance } from './src/attendance.js';
import { createStaff, betaWorkbook, staffWorkbook } from './src/staff.js';
import { planFuelImport, applyFuelImport } from './src/fuel-import.js';
import { planFeeImport, applyFeeImport, feeTemplate } from './src/fee-import.js';
import { statementTemplate, kmSheetTemplate } from './src/fuel-import.js';
import { planStudentImport, applyStudentImport, studentTemplate } from './src/student-import.js';
import { movementWorkbook } from './src/movement.js';
import { studentReportWorkbook, filterDetail, detailWorkbook, villageFeesWorkbook } from './src/students-export.js';
import { salaryTemplate, planSalaryImport, applySalaryImport } from './src/salary-import.js';
import { leftTemplate, planLeftImport, applyLeftImport } from './src/left-import.js';
import { parseFilters, DETAIL_COLUMNS } from './src/column-filters.js';
import { createSavedFilters } from './src/saved-filters.js';
import { createAccounts } from './src/accounts.js';
import { createEmailSettings } from './src/email-settings.js';
import { createMailer } from './src/mailer.js';
import { runReminders, indiaToday } from './src/reminders.js';
import { contentTypeFor, isSafeLink } from './src/storage/files.js';
import { createBillReader, UserError } from './src/ai.js';
import { mayCall, isManagement, needsApproval, ACCESS, ROLES, ROLE_LABELS } from './src/permissions.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_FILE_MB = 10;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'application/pdf'];
const SESSION_COOKIE = 'buslogbook_session';

const storage = createPostgresStorage(process.env);
await storage.init();
const accounts = createAccounts(storage);
await accounts.init();
// New organisations can sign themselves up. Set SIGNUP_CODE to require a code, or ALLOW_SIGNUP=false to close signup.
const SIGNUP_ENABLED = String(process.env.ALLOW_SIGNUP ?? 'true').toLowerCase() !== 'false';
const SIGNUP_CODE = (process.env.SIGNUP_CODE || '').trim();
// New organisations wait for payment and approval. These are shown to them while they wait.
const PAYMENT_URL = /^https:\/\//.test(process.env.PAYMENT_URL || '') ? process.env.PAYMENT_URL.trim() : '';
const PAYMENT_NOTE = (process.env.PAYMENT_NOTE || '').trim();
const SUPPORT_EMAIL = (process.env.SUPPORT_EMAIL || '').trim();
const readBill = createBillReader(process.env.ANTHROPIC_API_KEY);
// Renewal reminder emails (insurance, road tax, permit): one sender address for the whole app (a Gmail account: SMTP_USER and SMTP_PASS; or Resend: RESEND_API_KEY and MAIL_FROM), each school's
// name shown as the sender and its own reply-to address set on the Users page. REMINDER_KEY lets a daily scheduler start the check.
const mailer = createMailer(process.env);
const movesAppliedOn = new Map(); // school id -> the day its due bus moves were last applied
const REMINDER_KEY = (process.env.REMINDER_KEY || '').trim();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 11 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_TYPES.includes(file.mimetype)) cb(null, true);
    else cb(new UserError(`"${file.originalname}" is not a supported file. Upload a JPG, PNG or PDF.`));
  },
});
// Excel files for the import page: .xlsx only (the older .xls format cannot be read safely).
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (/\.xlsx$/i.test(file.originalname)) cb(null, true);
    else cb(new UserError(`"${file.originalname}" is not an .xlsx workbook. In Excel, use File > Save As > Excel Workbook (.xlsx).`));
  },
});
const entryFiles = upload.fields([{ name: 'bill', maxCount: 1 }, { name: 'photos', maxCount: 10 }]);
const tripPhotos = upload.array('photos', 6);

const app = express();
app.set('trust proxy', 1); // behind Render/Railway so req.secure and req.ip are right
app.use(compression()); // smaller pages and data over the network
app.use(express.json({ limit: '1mb' }));

function getSessionToken(req) {
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(SESSION_COOKIE.length + 1)) : null;
}

async function currentUser(req) {
  const token = getSessionToken(req);
  return token ? accounts.getSession(token) : null;
}

function sessionCookie(req, token, maxAge) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.secure ? '; Secure' : ''}`;
}

// Slows down password guessing: 10 wrong tries per address and email in 15 minutes.
const failedLogins = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
function loginBlocked(key) {
  const f = failedLogins.get(key);
  if (f && Date.now() - f.since > LOGIN_WINDOW_MS) failedLogins.delete(key);
  return (failedLogins.get(key)?.count || 0) >= LOGIN_MAX_FAILS;
}
function loginFailed(key) {
  const f = failedLogins.get(key) || { count: 0, since: Date.now() };
  failedLogins.set(key, { ...f, count: f.count + 1 });
}

const SIGNUPS_PER_HOUR = 5;
const signups = new Map(); // ip -> times of recent signups
function signupsBlocked(ip) {
  const recent = (signups.get(ip) || []).filter((at) => Date.now() - at < 3600000);
  signups.set(ip, recent);
  return recent.length >= SIGNUPS_PER_HOUR;
}
const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();

// For the host's health check: answers only when the database does.
app.get('/healthz', async (req, res) => {
  try {
    await storage.pool.query('SELECT 1');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// What the login and signup pages may show. Nothing secret.
app.get('/api/public-config', (req, res) => {
  res.json({ signup: SIGNUP_ENABLED, needsCode: SIGNUP_ENABLED && Boolean(SIGNUP_CODE), join: true });
});

// People make their own account in an organisation by entering its code. Staff can log in at once;
// drivers and managers wait for a manager to approve them on the Users page.
const JOINS_PER_HOUR = 10;
const joins = new Map(); // ip -> times of recent joins
app.post('/api/join', async (req, res, next) => {
  try {
    const codeKey = `${req.ip}|join-code`;
    if (loginBlocked(codeKey)) return res.status(429).json({ error: 'Too many wrong codes. Try again in 15 minutes.' });
    const recent = (joins.get(req.ip) || []).filter((at) => Date.now() - at < 3600000);
    if (recent.length >= JOINS_PER_HOUR) return res.status(429).json({ error: 'Too many accounts were created from this connection. Try again in an hour.' });
    let user;
    try {
      user = await accounts.register({ code: req.body?.code, name: req.body?.name, email: req.body?.email, phone: req.body?.phone, password: req.body?.password, role: req.body?.role });
    } catch (err) {
      if (err instanceof UserError && err.status === 403) loginFailed(codeKey); // a wrong code counts as a failed try
      throw err;
    }
    joins.set(req.ip, [...recent, Date.now()]);
    if (!user.approved) return res.status(201).json({ ok: true, approved: false, role: user.role });
    const token = await accounts.createSession(user.user_id);
    res.setHeader('Set-Cookie', sessionCookie(req, token, 86400));
    return res.status(201).json({ ok: true, approved: true, role: user.role });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/signup', async (req, res, next) => {
  try {
    if (!SIGNUP_ENABLED) return res.status(404).json({ error: 'Signup is not available here. Ask your administrator for an account.' });
    if (SIGNUP_CODE) {
      const key = `${req.ip}|signup-code`;
      if (loginBlocked(key)) return res.status(429).json({ error: 'Too many wrong codes. Try again in 15 minutes.' });
      if (!crypto.timingSafeEqual(digest(req.body?.code ?? ''), digest(SIGNUP_CODE))) {
        loginFailed(key);
        return res.status(403).json({ error: 'That signup code is not right. Ask the person who gave you this link.' });
      }
    }
    if (signupsBlocked(req.ip)) return res.status(429).json({ error: 'Too many accounts were created from this connection. Try again in an hour.' });
    const user = await accounts.signUp({ organisationName: req.body?.organisationName, email: req.body?.email, password: req.body?.password });
    signups.get(req.ip).push(Date.now());
    const token = await accounts.createSession(user.user_id);
    res.setHeader('Set-Cookie', sessionCookie(req, token, 86400));
    return res.status(201).json({ ok: true, email: user.email });
  } catch (err) {
    return next(err);
  }
});

// Forgot the password: ask for a new one with the same phone number or email. A manager has to approve it before it works.
// The answer is the same whether or not the account exists.
const RESETS_PER_HOUR = 10;
const resetAsks = new Map(); // ip -> times of recent requests
app.post('/api/forgot-password', async (req, res, next) => {
  try {
    const recent = (resetAsks.get(req.ip) || []).filter((at) => Date.now() - at < 3600000);
    if (recent.length >= RESETS_PER_HOUR) return res.status(429).json({ error: 'Too many requests from this connection. Try again in an hour.' });
    const identifier = String(req.body?.identifier ?? '').trim();
    if (!identifier) return res.status(400).json({ error: 'Enter your phone number or email.' });
    resetAsks.set(req.ip, [...recent, Date.now()]);
    await accounts.requestPasswordReset(identifier, String(req.body?.password ?? ''));
    return res.json({ ok: true, message: 'If that phone number or email has an account, a request was sent to management. Once a manager approves it, log in with the new password.' });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/login', async (req, res, next) => {
  try {
    const identifier = String(req.body?.identifier ?? req.body?.email ?? '').trim(); // a phone number or an email
    const password = String(req.body?.password || '');
    const key = `${req.ip}|${identifier.toLowerCase()}`;
    if (loginBlocked(key)) return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
    const user = await accounts.login(identifier, password);
    if (!user) {
      // the password they asked for in a "forgot password" request is recognised, so they are told where it stands
      const reset = await accounts.resetRequestStatus(identifier, password);
      if (reset === 'pending') return res.status(403).json({ error: 'Your new password is waiting for approval by management. Until then, log in with your old password.' });
      if (reset === 'rejected') return res.status(403).json({ error: 'Management did not approve the password change. Log in with your old password, or ask management for help.' });
      loginFailed(key);
      return res.status(401).json({ error: 'Wrong phone number, email or password.' });
    }
    failedLogins.delete(key);
    // the password was right, so it is fine to say why they cannot come in yet
    if (user.status === 'rejected') return res.status(403).json({ error: 'Management did not approve this account. Please contact management.' });
    if (user.status === 'pending') return res.status(403).json({ error: 'Your account is waiting for approval by management. You can log in after it is approved.' });
    if (user.status === 'disabled') return res.status(403).json({ error: 'This account has been disabled. Please contact management.' });
    const token = await accounts.createSession(user.user_id);
    res.setHeader('Set-Cookie', sessionCookie(req, token, 86400));
    return res.json({ ok: true, identifier: user.identifier, role: user.role });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/logout', async (req, res, next) => {
  try {
    await accounts.deleteSession(getSessionToken(req));
    res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

const WAITING_PATHS = ['/pending.html', '/pending.js', '/api/account'];

app.use(async (req, res, next) => {
  try {
    const publicPaths = ['/healthz', '/login.html', '/login.js', '/signup.html', '/signup.js', '/join.html', '/join.js', '/forgot.html', '/forgot.js', '/api/login', '/api/logout', '/api/signup', '/api/join', '/api/forgot-password', '/api/public-config', '/api/reminders/run'];
    if (publicPaths.includes(req.path)) return next();
    req.user = await currentUser(req);
    if (!req.user) {
      if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Please log in.' });
      return res.redirect('/login.html');
    }
    // Organisations that have not been approved yet (or were suspended) can sign in, but only see their status.
    if (req.user.org_status !== 'approved') {
      if (WAITING_PATHS.includes(req.path)) return next();
      if (req.path.startsWith('/api/')) {
        const message = req.user.org_status === 'suspended'
          ? 'This account is suspended. Please contact support.'
          : 'Your account is waiting for payment and approval.';
        return res.status(403).json({ error: message, code: req.user.org_status });
      }
      return res.redirect('/pending.html');
    }
    if (req.path === '/pending.html') return res.redirect('/');
    // what this login may do: management everything, staff add data, drivers their own bus (see src/permissions.js)
    if (!mayCall(req.user, req.method, req.path)) {
      if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'Your login does not have access to this. Ask management if you need it.' });
      return res.status(403).send('Not available.');
    }
    // every request gets a service that can only see its own organisation's data
    req.service = createService(storage.forSchool(req.user.school_id), { readBill, user: req.user.identifier });
    // a permanent bus move planned for a later day takes effect on its day: the first request of the day applies the moves that are due
    const day = indiaToday();
    if (movesAppliedOn.get(req.user.school_id) !== day) {
      try { await req.service.applyDueBusMoves(); movesAppliedOn.set(req.user.school_id, day); } catch (err) { console.error('Bus moves due today could not be applied:', err.message); }
    }
    req.attendance = createAttendance(storage.forSchool(req.user.school_id), { user: req.user.identifier }); // who was on a bus on a trip
    req.savedFilters = createSavedFilters(storage.forSchool(req.user.school_id), { user: req.user.identifier }); // filters saved on a report
    req.staff = createStaff(storage.forSchool(req.user.school_id), { user: req.user.identifier }); // drivers and cleaners: buses, attendance, weekly beta
    req.emailSettings = createEmailSettings(storage.forSchool(req.user.school_id), { user: req.user.identifier, mailer });
    req.live = createLive(storage.forSchool(req.user.school_id), { user: req.user.identifier }); // the driver's phone app: trips, stops reached, bus positions
    return next();
  } catch (err) {
    return next(err);
  }
});

// Called once a day by a scheduler (for example cron-job.org) with the header  Authorization: Bearer <REMINDER_KEY>.
// Add ?dry=1 to see what would be sent without sending anything. Every reminder is sent once, so calling it more often is harmless.
app.post('/api/reminders/run', async (req, res, next) => {
  try {
    const given = Buffer.from(String(req.get('authorization') || '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(REMINDER_KEY);
    if (!REMINDER_KEY || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(401).json({ error: 'Not allowed.' });
    res.json(await runReminders({ storage, accounts, mailer, dryRun: req.query.dry === '1', log: console.log }));
  } catch (err) {
    next(err);
  }
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((out) => res.json(out)).catch(next);
const entryFromForm = (req) => {
  try { return JSON.parse(req.body.entry || '{}'); } catch { throw new UserError('The form data could not be read. Reload the page and try again.'); }
};
const filesFrom = (req) => ({ bill: req.files?.bill?.[0], photos: req.files?.photos || [] });

app.get('/api/account', wrap(async (req) => {
  const [org] = await storage.forSchool(req.user.school_id).read('Schools');
  return {
    email: req.user.email || '',
    phone: req.user.phone || '',
    identifier: req.user.identifier,
    name: req.user.name || '',
    role: req.user.role,
    bus_no: req.user.bus_no || '',
    pending_approvals: isManagement(req.user.role) ? await accounts.countApprovals(req.user.school_id) : 0, // for the badge on the Approvals page
    organisation: org?.school_name || '',
    status: req.user.org_status,
    paymentUrl: PAYMENT_URL,
    paymentNote: PAYMENT_NOTE,
    supportEmail: SUPPORT_EMAIL,
  };
}));
// ---------- Users (management only: the permission check refuses everyone else)
const userIdOf = (req) => {
  const id = String(req.params.id || '');
  if (!/^\d{1,18}$/.test(id)) throw new UserError('That user was not found.', 404);
  return id;
};
const notSelf = (req, what) => {
  if (userIdOf(req) === String(req.user.user_id)) throw new UserError(`You cannot ${what} your own account. Ask another manager.`);
};
app.get('/api/users', wrap(async (req) => {
  const school = req.user.school_id;
  const buses = (await req.service.listBusRoutes()).filter((b) => b.active !== false).map((b) => ({ bus_no: b.bus_no, route: b.route || '' }));
  return {
    users: await accounts.listSchoolUsers(school),
    ...(isManagement(req.user.role) ? { join_code: await accounts.getJoinCode(school) } : {}), // only management gives out the organisation code
    roles: ROLES.map((role) => ({ role, label: ROLE_LABELS[role], ...ACCESS[role] })),
    buses,
    me: String(req.user.user_id),
  };
}));
app.post('/api/users', wrap(async (req) => {
  const body = req.body || {};
  const role = String(body.role || '');
  if (!ROLES.includes(role)) throw new UserError('Choose a role.');
  // Staff may add staff and drivers, never a manager. What they add follows the rules of creating your own account:
  // staff work at once, a driver waits for management's approval. Management's accounts work at once.
  const byManager = isManagement(req.user.role);
  if (!byManager && role === 'management') throw new UserError('Only management can add a management account.', 403);
  if (!String(body.name || '').trim()) throw new UserError('Enter the name.');
  let busNo = '';
  if (role === 'driver') {
    busNo = String(body.bus_no || '');
    const buses = await req.service.listBusRoutes();
    if (!buses.some((b) => b.bus_no === busNo && b.active !== false)) throw new UserError('Choose the bus this driver drives.');
  }
    const id = await accounts.createUser({ schoolId: req.user.school_id, email: body.email || '', phone: body.phone || '', password: String(body.password || ''), name: body.name, role, busNo, approved: byManager || !needsApproval(role) });
  return { user_id: String(id), approved: byManager || !needsApproval(role) };
}));
app.put('/api/users/:id', wrap(async (req) => {
  const body = req.body || {};
  const changes = {};
  for (const k of ['name', 'role', 'bus_no', 'active', 'approved']) if (k in body) changes[k] = body[k];
  if ('role' in changes || ('active' in changes && !changes.active)) notSelf(req, 'change the role of or disable');
  if (changes.bus_no) {
    const buses = await req.service.listBusRoutes();
    if (!buses.some((b) => b.bus_no === String(changes.bus_no) && b.active !== false)) throw new UserError('Choose an active bus.');
  }
  return accounts.updateUser(req.user.school_id, userIdOf(req), changes);
}));
app.post('/api/users/:id/approve', wrap((req) => accounts.updateUser(req.user.school_id, userIdOf(req), { approved: true })));
app.post('/api/users/:id/reset-password', wrap(async (req) => {
  await accounts.resetUserPassword(req.user.school_id, userIdOf(req), String(req.body?.password ?? ''));
  return { ok: true };
}));
app.delete('/api/users/:id', wrap(async (req) => {
  notSelf(req, 'delete');
  await accounts.removeUser(req.user.school_id, userIdOf(req));
  return { removed: 1 };
}));
// ---------- Approvals (management): new accounts and password resets waiting for a decision
const idOf = (req, name = 'id') => {
  const id = String(req.params[name] || '');
  if (!/^\d{1,18}$/.test(id)) throw new UserError('That request was not found.', 404);
  return id;
};
app.get('/api/approvals', wrap(async (req) => ({
  ...(await accounts.listApprovals(req.user.school_id)),
  buses: (await req.service.listBusRoutes()).filter((b) => b.active !== false).map((b) => ({ bus_no: b.bus_no, route: b.route || '' })),
  me: String(req.user.user_id),
})));
app.post('/api/approvals/accounts/:id/approve', wrap(async (req) => {
  const bus = String(req.body?.bus_no ?? '').trim();
  if (bus && !(await req.service.listBusRoutes()).some((b) => b.bus_no === bus && b.active !== false)) throw new UserError('Choose an active bus.');
  await accounts.approveAccount(req.user.school_id, idOf(req), { busNo: bus });
  return { ok: true };
}));
app.post('/api/approvals/accounts/:id/reject', wrap(async (req) => { await accounts.rejectAccount(req.user.school_id, idOf(req)); return { ok: true }; }));
app.post('/api/approvals/resets/:id/approve', wrap(async (req) => { await accounts.decidePasswordReset(req.user.school_id, idOf(req), true, { userId: req.user.user_id, name: req.user.name || req.user.identifier }); return { ok: true }; }));
app.post('/api/approvals/resets/:id/reject', wrap(async (req) => { await accounts.decidePasswordReset(req.user.school_id, idOf(req), false, { userId: req.user.user_id, name: req.user.name || req.user.identifier }); return { ok: true }; }));
app.post('/api/join-code/regenerate', wrap(async (req) => ({ join_code: await accounts.regenerateJoinCode(req.user.school_id) })));

// A driver sees only the bus linked to their account.
const isDriver = (req) => req.user.role === 'driver';
const onlyOwnBus = (req, rows) => (isDriver(req) ? rows.filter((b) => b.bus_no === req.user.bus_no) : rows);
app.get('/api/lists', wrap(async (req) => {
  const lists = await req.service.getLists();
  return isDriver(req) ? { ...lists, buses: onlyOwnBus(req, lists.buses) } : lists;
}));
app.get('/api/email-settings', wrap((req) => req.emailSettings.get()));
app.put('/api/email-settings', wrap((req) => req.emailSettings.save(req.body || {})));
app.post('/api/email-settings/test', wrap((req) => req.emailSettings.sendTest((req.body || {}).to || req.user.email)));
app.get('/api/fleet', wrap((req) => req.service.getFleet()));
app.get('/api/buses', wrap(async (req) => onlyOwnBus(req, await req.service.listBuses())));
app.post('/api/buses', wrap((req) => req.service.addBus(req.body)));
// Management gets the bus page with its service history; staff and drivers get the bus without it.
app.get('/api/buses/:busNo', wrap((req) => (isManagement(req.user.role) ? req.service.getBus(req.params.busNo) : req.service.getBusBasic(req.params.busNo))));
app.post('/api/buses/:busNo/documents', upload.single('file'), wrap((req) => req.service.addBusDocument(req.params.busNo, req.body || {}, req.file || null)));
app.post('/api/buses/:busNo/documents/remove', wrap((req) => req.service.removeBusDocument(req.params.busNo, req.body || {})));
app.put('/api/buses/:busNo', wrap((req) => req.service.updateBus(req.params.busNo, req.body || {})));
app.get('/api/buses/:busNo/fees', wrap((req) => req.service.getFees(req.params.busNo)));
app.post('/api/buses/:busNo/fees', wrap((req) => req.service.addFee(req.params.busNo, req.body || {})));
app.put('/api/fees/:feeId', wrap((req) => req.service.updateFee(req.params.feeId, req.body || {})));
app.delete('/api/fees/:feeId', wrap((req) => req.service.removeFee(req.params.feeId)));
app.get('/api/outpasses', wrap((req) => req.service.listOutpasses()));
app.post('/api/outpasses', wrap((req) => req.service.addOutpass(req.body || {})));
app.put('/api/outpasses/:id', wrap((req) => req.service.updateOutpass(req.params.id, req.body || {})));
app.post('/api/outpasses/:id/return', wrap((req) => req.service.returnOutpass(req.params.id, req.body || {})));
app.delete('/api/outpasses/:id', wrap((req) => req.service.removeOutpass(req.params.id)));
app.get('/api/buses/:busNo/fuel', wrap((req) => req.service.getFuel(req.params.busNo)));
app.post('/api/buses/:busNo/fuel', wrap((req) => req.service.addFuel(req.params.busNo, req.body || {})));
app.put('/api/fuel/:fuelId', wrap((req) => req.service.updateFuel(req.params.fuelId, req.body || {})));
// ---------- The driver's phone app: a trip (run), the stops reached and where the bus is. A driver can only use their own bus.
const ownBus = (req, busNo) => {
  if (isDriver(req) && String(busNo) !== req.user.bus_no) throw new UserError('You can only use your own bus.', 403);
};
const ownRun = async (req) => {
  const run = await req.live.getRun(req.params.runId);
  ownBus(req, run.bus_no);
  return run;
};
app.get('/api/buses/:busNo/run', wrap((req) => { ownBus(req, req.params.busNo); return req.live.currentRun(req.params.busNo).then((r) => r || { run: null }); }));
app.post('/api/buses/:busNo/runs', wrap(async (req) => {
  ownBus(req, req.params.busNo);
  const run = await req.live.startRun(req.params.busNo, req.body || {});
  // pressing START marks the driver present that day (the person linked to this login); a problem here never stops the trip
  if (isDriver(req)) await req.staff.markFromStart({ user_id: req.user.user_id, bus_no: req.params.busNo, date: run?.run?.run_date || run?.run_date }).catch(() => null);
  return run;
}));
app.post('/api/runs/:runId/end', wrap(async (req) => { await ownRun(req); return req.live.endRun(req.params.runId); }));
app.post('/api/runs/:runId/events', wrap(async (req) => { await ownRun(req); return req.live.recordEvent(req.params.runId, req.body || {}); }));
app.post('/api/runs/:runId/positions', wrap(async (req) => { await ownRun(req); return req.live.addPositions(req.params.runId, req.body?.points); }));
app.get('/api/buses/:busNo/gps-day', wrap((req) => { ownBus(req, req.params.busNo); return req.live.getGpsDay(req.params.busNo, String(req.query.date || '')); })); // the times the GPS recorded, for Record a bus day
app.get('/api/live', wrap((req) => req.live.getLive()));
app.get('/api/runs', wrap((req) => req.live.getRuns({ date: String(req.query.date || ''), bus_no: String(req.query.bus_no || '') })));
app.get('/api/runs/:runId/trail', wrap((req) => req.live.getTrail(req.params.runId)));
app.delete('/api/fuel/:fuelId', wrap((req) => req.service.removeFuel(req.params.fuelId)));
app.post('/api/diesel-prices', wrap((req) => req.service.addDieselPrice(req.body || {})));
app.delete('/api/diesel-prices/:date', wrap((req) => req.service.removeDieselPrice(req.params.date)));
// ---------- Students (the attendance page): management and admin staff see, add and edit; a driver sees only the students of their own bus; only management removes
app.get('/api/students', wrap((req) => {
  if (isDriver(req)) {
    if (!req.user.bus_no) throw new UserError('Your account is not linked to a bus.', 403);
    return req.service.getStudents(req.user.bus_no);
  }
  return req.service.getStudents(String(req.query.bus_no || ''));
}));
// ---------- Attendance: who was on a bus on a trip (management, admin staff and staff in charge mark it)
app.get('/api/attendance', wrap((req) => req.attendance.getAttendance({ bus_no: req.query.bus_no, date: req.query.date, session: req.query.session })));
app.put('/api/attendance', wrap((req) => req.attendance.saveAttendance(req.body || {})));
// ---------- Settings (management only): the late evening classes, the bus change reminder days and the repeat repair window
app.get('/api/settings', wrap((req) => req.service.getSettings()));
app.put('/api/settings', wrap((req) => req.service.saveSettings(req.body || {})));
// ---------- Bus changes: a student rides another bus for some days (management and admin staff; only management removes one)
app.get('/api/bus-changes', wrap((req) => req.service.listBusChanges()));
app.post('/api/bus-changes', wrap((req) => req.service.addBusChange(req.body || {})));
app.put('/api/bus-changes/:changeId', wrap((req) => req.service.updateBusChange(req.params.changeId, req.body || {})));
app.post('/api/bus-changes/:changeId/fee-noted', wrap((req) => req.service.noteBusChangeFee(req.params.changeId)));
app.delete('/api/bus-changes/:changeId', wrap((req) => req.service.removeBusChange(req.params.changeId)));
app.post('/api/buses/:busNo/late-trip', wrap((req) => req.service.addLateTrip(req.params.busNo, req.body || {})));
app.post('/api/students/assign', wrap((req) => req.service.assignVillage(req.body || {})));
app.post('/api/students', wrap((req) => req.service.addStudent(req.body || {})));
app.put('/api/students/:studentId', wrap((req) => req.service.updateStudent(req.params.studentId, req.body || {})));
app.delete('/api/students/:studentId', wrap((req) => req.service.removeStudent(req.params.studentId)));
app.get('/api/buses/:busNo/timetable', wrap((req) => req.service.getTimetable(req.params.busNo)));
app.post('/api/buses/:busNo/stops', wrap((req) => req.service.addStop(req.params.busNo, req.body || {})));
app.put('/api/buses/:busNo/trips/:tripNo/km', wrap((req) => req.service.setTripKm(req.params.busNo, req.params.tripNo, req.body || {})));
app.delete('/api/buses/:busNo/trips/:tripNo', wrap((req) => req.service.removeTrip(req.params.busNo, req.params.tripNo)));
app.put('/api/stops/:stopId/location', wrap((req) => req.service.updateStopLocation(req.params.stopId, req.body || {})));
app.put('/api/stops/:stopId', wrap((req) => req.service.updateStop(req.params.stopId, req.body || {})));
app.delete('/api/stops/:stopId', wrap((req) => req.service.removeStop(req.params.stopId)));
app.put('/api/routes/:routeId/times', wrap((req) => req.service.setTripTimes(req.params.routeId, req.body || {})));
app.get('/api/trip-plans', wrap((req) => {
  const bus = String(req.query.bus_no || '');
  if (isDriver(req) && bus !== req.user.bus_no) throw new UserError('You can only see your own bus.', 403);
  return req.service.getTripPlans(bus, String(req.query.date || ''));
}));
app.put('/api/trips/:tripId', wrap((req) => req.service.updateTrip(req.params.tripId, req.body || {})));
app.get('/api/tyres', wrap((req) => req.service.getTyres()));
app.post('/api/tyres', wrap((req) => req.service.addTyres(req.body || {})));
app.post('/api/tyres/retread-return', upload.single('bill'), wrap((req) => req.service.returnRetread(req.body || {}, req.file || null)));
app.put('/api/tyres/:tyreNo/costs', wrap((req) => req.service.updateTyreCosts(req.params.tyreNo, req.body || {})));
app.post('/api/tyres/move', wrap((req) => req.service.moveTyres(req.body || {})));
app.get('/api/changelog', wrap((req) => req.service.getChangeLog({ action: String(req.query.action || ''), q: String(req.query.q || ''), page: Number(req.query.page) || 1 })));
app.get('/api/repeats', wrap((req) => req.service.getRepeats()));
app.get('/api/reports/daily', wrap((req) => req.service.getDailyReport(String(req.query.start_date || ''), String(req.query.end_date || req.query.start_date || ''), String(req.query.bus_no || ''), { status: String(req.query.status || ''), late: String(req.query.late || ''), extra: String(req.query.extra || '') })));
app.get('/api/reports/students', wrap((req) => req.service.getStudentReport()));
// The detailed student report: every student with all the details (and the students who left), with the filters of the page
app.get('/api/reports/students/detail', wrap(async (req) => { const r = await req.service.getStudentReport({ detail: true }); return { students: r.detail, columns: DETAIL_COLUMNS.map(({ key, label, type, kind }) => ({ key, label, type, kind })), fee_terms_due: r.fee_terms_due }; }));
app.get('/api/reports/students/detail.xlsx', async (req, res, next) => {
  try {
    const r = await req.service.getStudentReport({ detail: true });
    const q = req.query;
    const rows = filterDetail(r.detail, { status: String(q.status || ''), transport: String(q.transport || ''), class: String(q.class || ''), bus: String(q.bus || ''), village: String(q.village || ''), fee: String(q.fee || ''), q: String(q.q || ''), filters: parseFilters(q.filters) });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Detailed student report.xlsx"' });
    res.send(await detailWorkbook(rows, { busName: (b) => `Bus ${b}` }));
  } catch (err) { next(err); }
});
// The bus fee of each village (admin staff and management): set it, and check which fee each student is linked to
// Drivers and cleaners (admin staff and management)
app.get('/api/staff', wrap((req) => req.staff.getStaff()));
app.post('/api/staff', wrap((req) => req.staff.saveStaff(req.body || {})));
app.post('/api/staff/remove', wrap((req) => req.staff.removeStaff(String((req.body || {}).staff_id || ''))));
app.post('/api/staff/allocations', wrap((req) => req.staff.allocate(req.body || {})));
app.post('/api/staff/allocations/remove', wrap((req) => req.staff.removeAllocation(String((req.body || {}).allocation_id || ''))));
app.get('/api/staff/attendance', wrap((req) => req.staff.getAttendance(String(req.query.week || ''))));
app.post('/api/staff/attendance', wrap((req) => req.staff.setAttendance(req.body || {})));
app.post('/api/staff/attendance/all', wrap((req) => req.staff.markAllPresent(req.body || {})));
app.post('/api/staff/attendance/clear', wrap((req) => req.staff.clearAttendance(req.body || {})));
app.post('/api/staff/extra-pay', wrap((req) => req.staff.setExtraPay(req.body || {})));
// the weekly beta paid is booked as a bus expense (Driver beta / Cleaner beta)
app.post('/api/staff/paid', wrap((req) => req.staff.setPaid(req.body || {})));
app.post('/api/staff/paid/all', wrap((req) => req.staff.markAllPaid(req.body || {})));
app.get('/api/staff/beta', wrap((req) => req.staff.getBeta(String(req.query.week || ''))));
app.get('/api/staff/beta.xlsx', async (req, res, next) => {
  try {
    const report = await req.staff.getBeta(String(req.query.week || ''));
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="Beta ${report.week_start} to ${report.week_end}.xlsx"` });
    res.send(await betaWorkbook(report));
  } catch (err) { next(err); }
});
app.get('/api/staff.xlsx', async (req, res, next) => {
  try {
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Drivers and cleaners.xlsx"' });
    res.send(await staffWorkbook(await req.staff.getStaff()));
  } catch (err) { next(err); }
});
app.get('/api/village-fees', wrap((req) => req.service.getVillageFees({ year: String(req.query.year || '') })));
app.post('/api/village-fees/copy', wrap((req) => req.service.copyVillageFees(req.body || {})));
app.get('/api/village-fees.xlsx', async (req, res, next) => {
  try {
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Village fees.xlsx"' });
    res.send(await villageFeesWorkbook(await req.service.getVillageFees({ year: String(req.query.year || '') }), { show: String(req.query.show || ''), q: String(req.query.q || '') }));
  } catch (err) { next(err); }
});
app.post('/api/village-fees', wrap((req) => req.service.setVillageFee(req.body || {})));
app.get('/api/village-fees/check', wrap((req) => req.service.getStudentReport()));
app.get('/api/village-fees/check.xlsx', async (req, res, next) => {
  try {
    const report = await req.service.getStudentReport();
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Village fees check.xlsx"' });
    res.send(await studentReportWorkbook(report, { list: true, check: true, village: String(req.query.village || ''), fee: String(req.query.fee || ''), class: String(req.query.class || ''), q: String(req.query.q || ''), source: String(req.query.source || ''), busName: (b) => `Bus ${b}` }));
  } catch (err) { next(err); }
});
app.get('/api/reports/students.xlsx', async (req, res, next) => {
  try {
    const report = await req.service.getStudentReport();
    const village = String(req.query.village || '');
    const name = village ? (report.villages.find((v) => v.key === village)?.village || 'village') : req.query.list === '1' ? 'fee status' : 'by village';
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="Students report ${name.replace(/[^\w .-]/g, '')}.xlsx"` });
    res.send(await studentReportWorkbook(report, { village, fee: String(req.query.fee || ''), class: String(req.query.class || ''), q: String(req.query.q || ''), source: String(req.query.source || ''), filters: parseFilters(req.query.filters), list: req.query.list === '1', busName: (b) => `Bus ${b}` }));
  } catch (err) { next(err); }
});
app.get('/api/saved-filters', wrap((req) => req.savedFilters.list(String(req.query.report || ''))));
app.post('/api/saved-filters', wrap((req) => req.savedFilters.save(req.body || {})));
app.post('/api/saved-filters/remove', wrap((req) => req.savedFilters.remove(String((req.body || {}).filter_id || ''))));
app.get('/api/reports/admissions', wrap((req) => req.service.getAdmissionReport({ year: String(req.query.year || ''), compare: String(req.query.compare || '') })));
app.get('/api/reports/movement', wrap((req) => req.service.getMovementReport({ year: String(req.query.year || ''), compare: String(req.query.compare || ''), group: String(req.query.group || ''), village: String(req.query.village || ''), class: String(req.query.class || '') })));
app.get('/api/reports/movement.xlsx', async (req, res, next) => {
  try {
    const q = { year: String(req.query.year || ''), compare: String(req.query.compare || ''), group: String(req.query.group || ''), village: String(req.query.village || ''), class: String(req.query.class || '') };
    const report = await req.service.getMovementReport(q);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="Movement report ${report.year === 'now' ? 'now' : report.year} vs ${report.compare || report.previous_year}.xlsx"` });
    res.send(await movementWorkbook(report, { year: report.year === 'now' ? `now (${new Date().toLocaleDateString('en-CA')})` : report.year, compare: report.compare || report.previous_year, no_compare: report.no_compare, group: report.group, filter: [report.class && `class ${report.class}`, report.village && (report.village_options.find((v) => v.key === report.village)?.village || report.village)].filter(Boolean).join(', ') }));
  } catch (err) { next(err); }
});
app.post('/api/reports/admissions/snapshot', wrap((req) => req.service.saveStrength(req.body || {})));
app.get('/api/reports/fuel', wrap((req) => req.service.getFuelReport(String(req.query.start_date || ''), String(req.query.end_date || ''), String(req.query.bus_no || ''))));
app.get('/api/reports/monthly-expenses', wrap((req) => req.service.getMonthlyExpenses(String(req.query.year || ''))));
app.get('/api/reports/expense-detail', wrap((req) => req.service.getExpenseDetail(String(req.query.bus_no || ''), String(req.query.start_date || ''), String(req.query.end_date || ''))));
app.post('/api/reports/daily', tripPhotos, wrap((req) => {
  let report;
  try { report = JSON.parse(req.body.report || '{}'); } catch { throw new UserError('The form data could not be read. Reload the page and try again.'); }
  if (isDriver(req) && String(report.bus_no || '') !== req.user.bus_no) throw new UserError('You can only record bus days for your own bus.', 403);
  return req.service.saveDailyReport(report, req.files || []);
}));
app.post('/api/buses/:busNo/categories', wrap((req) => req.service.addExpenseCategory({ ...(req.body || {}), bus_no: req.params.busNo })));
app.post('/api/reports/expense', wrap((req) => req.service.saveExpense(req.body || {})));
app.get('/api/import/template', async (req, res, next) => {
  try {
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="JourneyHub import template.xlsx"',
    });
    res.send(await req.service.importTemplate());
  } catch (err) {
    next(err);
  }
});
// Fuel expense: the fuel station's monthly statements (and optionally the km sheet), checked first and saved on commit=1
const fuelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 13 },
  fileFilter: (req, file, cb) => {
    if (/\.xlsx$/i.test(file.originalname)) cb(null, true);
    else cb(new UserError(`"${file.originalname}" is not an .xlsx workbook. In Excel, use File > Save As > Excel Workbook (.xlsx).`));
  },
}).fields([{ name: 'files', maxCount: 12 }, { name: 'km', maxCount: 1 }]);
app.post('/api/import/fuel', fuelUpload, wrap(async (req) => {
  const files = (req.files && req.files.files) || [];
  const km = req.files.km && req.files.km[0] ? { source: req.files.km[0].buffer, name: req.files.km[0].originalname } : null;
  if (!files.length && !km) throw new UserError('Choose at least one fuel statement or the km sheet (.xlsx).');
  const plan = await planFuelImport({ service: req.service, school: storage.forSchool(req.user.school_id), statements: files.map((f) => ({ name: f.originalname, source: f.buffer })), km });
  if (req.body.commit !== '1') return plan;
  return { ...plan, ...(await applyFuelImport({ service: req.service, plan })) };
}));
const xlsxDownload = (name, make) => async (req, res, next) => {
  try {
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"` });
    res.send(await make());
  } catch (err) { next(err); }
};
app.get('/api/import/fuel/statement-template', xlsxDownload('Fuel statement template.xlsx', statementTemplate));
app.get('/api/import/fuel/km-template', xlsxDownload('Fuel km sheet template.xlsx', kmSheetTemplate));
app.get('/api/import/students/template', xlsxDownload('New students template.xlsx', studentTemplate));
// Students who left (Excel: Sl, Student Name, Admn No, Class - Sec, Left Date, Reason): checked first, saved on commit=1
app.get('/api/import/left/template', xlsxDownload('Students who left template.xlsx', leftTemplate));
app.post('/api/import/left', importUpload.single('file'), wrap(async (req) => {
  if (!req.file) throw new UserError('Choose the file of the students who left (.xlsx).');
  const plan = await planLeftImport({ service: req.service, source: req.file.buffer, today: new Date().toLocaleDateString('en-CA') });
  if (req.body.commit !== '1') return plan;
  return { ...plan, ...(await applyLeftImport({ service: req.service, plan })) };
}));
app.get('/api/students/left', wrap((req) => req.service.getLeftStudents()));
// The salary of the drivers and cleaners (Excel: BUS NO., BUSPLATE NO., role, NAME, April to March): checked first, saved on commit=1
app.get('/api/import/salary/template', xlsxDownload('Driver and cleaner salary template.xlsx', () => salaryTemplate()));
app.post('/api/import/salary', importUpload.single('file'), wrap(async (req) => {
  if (!req.file) throw new UserError('Choose the salary file (.xlsx).');
  const plan = await planSalaryImport({ staffSvc: req.staff, school: storage.forSchool(req.user.school_id), source: req.file.buffer, today: new Date().toLocaleDateString('en-CA') });
  if (req.body.commit !== '1') return plan;
  return { ...plan, ...(await applySalaryImport({ staffSvc: req.staff, plan })) };
}));
app.get('/api/staff/salary', wrap((req) => req.staff.getSalary(req.query.year)));
app.post('/api/import/students', importUpload.single('file'), wrap(async (req) => {
  if (!req.file) throw new UserError('Choose the students file (.xlsx).');
  const plan = await planStudentImport({ service: req.service, source: req.file.buffer });
  if (req.body.commit !== '1') return plan;
  return { ...plan, ...(await applyStudentImport({ service: req.service, plan })) };
}));
// The new academic year (management): students move up a class; without commit it only shows the plan
app.get('/api/academic-year', wrap((req) => req.service.startAcademicYear({ year: String(req.query.year || '') })));
app.post('/api/academic-year', wrap((req) => req.service.startAcademicYear({ year: String((req.body || {}).year || ''), commit: true })));
app.get('/api/import/fees/template', async (req, res, next) => {
  try {
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Bus fees collection template.xlsx"' });
    res.send(await feeTemplate());
  } catch (err) { next(err); }
});
// Fee collection: the fee receipt report(s), checked first and saved on commit=1
const feeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 12 },
  fileFilter: (req, file, cb) => {
    if (/\.xlsx$/i.test(file.originalname)) cb(null, true);
    else cb(new UserError(`"${file.originalname}" is not an .xlsx workbook. In Excel, use File > Save As > Excel Workbook (.xlsx).`));
  },
}).array('files', 12);
app.post('/api/import/fees', feeUpload, wrap(async (req) => {
  const files = req.files || [];
  if (!files.length) throw new UserError('Choose at least one fee collection report (.xlsx).');
  const plan = await planFeeImport({ school: storage.forSchool(req.user.school_id), files: files.map((f) => ({ name: f.originalname, source: f.buffer })), today: new Date().toLocaleDateString('en-CA') });
  if (req.body.commit !== '1') return plan;
  return { ...plan, ...(await applyFeeImport({ service: req.service, plan })) };
}));
app.post('/api/import', importUpload.single('file'), wrap((req) => req.service.importWorkbook(req.file, { commit: req.body.commit === '1' })));
app.get('/api/entries/:id', wrap((req) => req.service.getEntry(req.params.id)));
app.post('/api/check-repeat', wrap((req) => req.service.checkRepeat(req.body)));
app.post('/api/bills/read', upload.single('bill'), wrap((req) => req.service.readBillFields(req.file)));
app.post('/api/entries', entryFiles, wrap((req) => req.service.saveEntry(entryFromForm(req), filesFrom(req))));
app.post('/api/entries/:id/void', wrap((req) => req.service.voidEntry(req.params.id, req.body?.reason)));
app.post('/api/entries/:id/correct', entryFiles, wrap((req) => req.service.saveEntry(entryFromForm(req), filesFrom(req), { correctsId: req.params.id })));

// Each organisation's files live under schools/<its id>/ and only its users can open them.
const mayOpen = (user, link) => {
  const owner = /^schools\/([a-z0-9-]+)\//.exec(link);
  return Boolean(owner) && owner[1] === user.school_id;
};
app.get(/^\/files\/(.+)$/, async (req, res, next) => {
  try {
    const link = req.params[0];
    if (!isSafeLink(link)) return res.status(404).send('File not found.');
    if (!mayOpen(req.user, link)) return res.status(403).send('Not available.');
    const file = await storage.files.read(link);
    if (!file) return res.status(404).send('File not found.');
    // Only known image and PDF types are shown in the browser; anything else downloads.
    const type = contentTypeFor(link);
    res.set({
      'Content-Type': type || 'application/octet-stream',
      'Content-Disposition': type ? 'inline' : 'attachment',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=300',
      ...(file.size ? { 'Content-Length': String(file.size) } : {}),
    });
    file.stream.on('error', next);
    return file.stream.pipe(res);
  } catch (err) {
    return next(err);
  }
});
app.use(express.static(path.join(here, 'public')));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `Files must be ${MAX_FILE_MB} MB or smaller. Take a smaller photo or compress the PDF.` : 'The upload could not be read. Try again.';
    return res.status(400).json({ error: msg });
  }
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
  if (err?.status && err?.error) { // Anthropic API error
    console.error('AI error:', err.status, err.message);
    return res.status(502).json({ error: `AI bill reading failed (${err.status}). You can still type the details in.` });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server. Check the terminal window for details.' });
});

app.listen(PORT, HOST, () => {
  const files = storage.files.kind === 's3' ? `S3 bucket ${storage.files.bucket}` : `folder ${storage.files.root}`;
  console.log(`\n  JourneyHub is running:  http://localhost:${PORT}`);
  console.log('  Database:                Postgres');
  console.log(`  Files:                   ${files}`);
  console.log(`  Signup:                  ${!SIGNUP_ENABLED ? 'closed' : SIGNUP_CODE ? 'needs a signup code' : 'open to anyone'}`);
  console.log(`  AI bill reading:         ${process.env.ANTHROPIC_API_KEY ? 'on' : 'off (add ANTHROPIC_API_KEY to .env)'}`);
  console.log(`  Renewal reminders:       ${mailer ? `on, sent from ${mailer.from}` : 'off (add SMTP_USER and SMTP_PASS, or RESEND_API_KEY and MAIL_FROM)'}${REMINDER_KEY ? '' : '; add REMINDER_KEY so a daily scheduler can start the check'}`);
  console.log('\n  Press Ctrl+C to stop.\n');
  // While the server is awake, also check once a day after 8 am (India time). Each reminder is sent once, so a restart does no harm.
  if (mailer) {
    let checkedOn = '';
    const check = async () => {
      const day = indiaToday();
      const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
      if (checkedOn === day || hour < 8) return;
      checkedOn = day;
      try { await runReminders({ storage, accounts, mailer, today: day, log: console.log }); } catch (err) { checkedOn = ''; console.error('Reminder check failed:', err.message); }
    };
    setTimeout(check, 30 * 1000).unref();
    setInterval(check, 30 * 60 * 1000).unref();
  }
});
