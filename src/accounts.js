// Organisations (stored as "schools"), users and login sessions for the Postgres version.
// Every user belongs to exactly one organisation and can see and edit all of its data.
// An organisation is 'pending' (signed up, waiting for payment and approval), 'approved' or 'suspended'.
// A blank status counts as approved, so organisations that existed before approval was added keep working.
// Passwords are stored as scrypt hashes; session tokens are stored only as SHA-256 hashes.

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { DEFAULT_LISTS, DEFAULT_SETTINGS, TABS, LIVE_TABS, columnsOf } from './schema.js';
import { SCHOOL_ID_PATTERN, tableName } from './storage/postgres.js';
import { UserError } from './ai.js';
import { ROLES, normaliseRole, needsApproval } from './permissions.js';

const scrypt = promisify(crypto.scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1 };
const KEY_LENGTH = 64;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200; // scrypt is slow on purpose, so very long input is refused
export const SESSION_HOURS = 24;

export const ORG_STATUSES = ['pending', 'approved', 'suspended'];
export const orgStatus = (raw) => (raw === 'pending' || raw === 'suspended' ? raw : 'approved');

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, { ...COST, maxmem: 128 * 1024 * 1024 });
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  const [scheme, n, r, p, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: +n, r: +r, p: +p, maxmem: 128 * 1024 * 1024 });
  return crypto.timingSafeEqual(key, expected);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const normaliseEmail = (email) => String(email || '').trim().toLowerCase();

// A phone number as it is stored: digits with a country code, like +919876543210. A 10-digit number is taken as Indian. Returns '' when it is not a phone number.
export function normalisePhone(raw) {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `91${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? `+${digits}` : '';
}

// Email and/or phone, and a password: at least one way to log in is needed.
export function checkNewIdentity({ email, phone, password }) {
  const hasEmail = String(email ?? '').trim() !== '';
  const hasPhone = String(phone ?? '').trim() !== '';
  if (!hasEmail && !hasPhone) throw new UserError('Enter a phone number or an email address.');
  if (hasEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normaliseEmail(email))) throw new UserError('Enter a valid email address.');
  if (hasPhone && !normalisePhone(phone)) throw new UserError('Enter a valid phone number, like 98765 43210.');
  if (String(password || '').length < MIN_PASSWORD) throw new UserError(`The password must be at least ${MIN_PASSWORD} characters.`);
  if (String(password).length > MAX_PASSWORD) throw new UserError(`The password must be at most ${MAX_PASSWORD} characters.`);
}

export function checkNewCredentials(email, password) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normaliseEmail(email))) throw new UserError('Enter a valid email address.');
  if (String(password || '').length < MIN_PASSWORD) throw new UserError(`The password must be at least ${MIN_PASSWORD} characters.`);
  if (String(password).length > MAX_PASSWORD) throw new UserError(`The password must be at most ${MAX_PASSWORD} characters.`);
}

export function createAccounts(storage) {
  const { pool, schema } = storage;
  const t = (name) => `"${schema}"."${name}"`;
  let dummyHash = null; // checked when the email is unknown, so unknown and wrong-password logins take equally long

  async function init() {
    await pool.query(`CREATE TABLE IF NOT EXISTS ${t('app_users')} (
      user_id bigserial PRIMARY KEY,
      school_id text NOT NULL,
      email text NOT NULL,
      name text,
      password_hash text NOT NULL,
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now())`);
    // roles, phone login, approval, a linked bus (drivers) and last login. Logins made before roles existed become management.
    await pool.query(`ALTER TABLE ${t('app_users')} ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'management', ADD COLUMN IF NOT EXISTS phone text, ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT true, ADD COLUMN IF NOT EXISTS bus_no text, ADD COLUMN IF NOT EXISTS last_login_at timestamptz`);
    await pool.query(`ALTER TABLE ${t('app_users')} ALTER COLUMN email DROP NOT NULL`);
    await pool.query(`ALTER TABLE ${t('app_users')} ADD COLUMN IF NOT EXISTS rejected boolean NOT NULL DEFAULT false`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ${t('password_resets')} (
      request_id bigserial PRIMARY KEY,
      user_id bigint NOT NULL REFERENCES ${t('app_users')} (user_id) ON DELETE CASCADE,
      password_hash text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      requested_at timestamptz NOT NULL DEFAULT now(),
      decided_at timestamptz,
      decided_by text)`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS app_users_phone ON ${t('app_users')} (phone) WHERE phone IS NOT NULL`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS app_users_email ON ${t('app_users')} (lower(email))`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ${t('app_sessions')} (
      token_hash text PRIMARY KEY,
      user_id bigint NOT NULL REFERENCES ${t('app_users')} (user_id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL)`);
  }

  // ---------- schools

  async function createSchool({ name, shortName = '', region = '', id = null, status = 'approved' }) {
    if (!String(name || '').trim()) throw new UserError('The organisation needs a name.');
    const schoolId = id || (await nextSchoolId());
    if (!SCHOOL_ID_PATTERN.test(schoolId)) throw new UserError('An organisation id uses lowercase letters, digits and dashes, e.g. school-001.');
    const own = storage.forSchool(schoolId);
    if ((await own.read('Schools')).length) throw new UserError(`Organisation ${schoolId} already exists.`);
    await own.transact((tx) => {
      if (tx.read('Schools').length) throw new UserError(`Organisation ${schoolId} already exists.`); // two creations at once
      tx.append('Schools', [{
        school_name: name.trim(), short_name: shortName, region, active: true, status,
        created_at: new Date().toISOString().slice(0, 16).replace('T', ' '),
      }]);
      const longest = Math.max(...Object.values(DEFAULT_LISTS).map((l) => l.length));
      tx.append('Lists', Array.from({ length: longest }, (_, i) => Object.fromEntries(
        columnsOf('Lists').map((c) => [c, DEFAULT_LISTS[c][i] ?? '']),
      )));
      tx.append('Settings', DEFAULT_SETTINGS.map(([key, value]) => ({ key, value })));
    });
    return schoolId;
  }

  async function nextSchoolId() {
    const { rows } = await pool.query(`SELECT school_id FROM ${t('schools')} WHERE school_id ~ '^school-[0-9]+$'`);
    const highest = Math.max(0, ...rows.map((r) => Number(r.school_id.slice(7))));
    return `school-${String(highest + 1).padStart(3, '0')}`;
  }

  async function listSchools() {
    const { rows } = await pool.query(`
      SELECT s.school_id, s.school_name, s.status, s.created_at,
             (SELECT count(*)::int FROM ${t('app_users')} u WHERE u.school_id = s.school_id AND u.active) AS users
      FROM ${t('schools')} s ORDER BY s.school_id`);
    return rows;
  }

  async function removeSchool(schoolId) {
    for (const tab of [...Object.keys(TABS), ...Object.keys(LIVE_TABS)]) await pool.query(`DELETE FROM ${t(tableName(tab))} WHERE school_id = $1`, [schoolId]);
  }

  async function setStatus(schoolId, status) {
    if (!ORG_STATUSES.includes(status)) throw new UserError(`Status must be one of: ${ORG_STATUSES.join(', ')}.`);
    const changed = await storage.forSchool(schoolId).transact((tx) => tx.update('Schools', () => true, { status }));
    if (!changed.length) throw new UserError(`Organisation ${schoolId} does not exist.`);
  }

  // Self-service signup: an organisation and its first user, created together. The organisation
  // starts 'pending' and cannot use the app until it has paid and been approved.
  async function signUp({ organisationName, email, password }) {
    const name = String(organisationName || '').trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 120) throw new UserError('Enter the organisation name (2 to 120 characters).');
    checkNewCredentials(email, password);
    const taken = await pool.query(`SELECT 1 FROM ${t('app_users')} WHERE lower(email) = $1`, [normaliseEmail(email)]);
    if (taken.rows.length) throw new UserError('That email already has an account. Log in instead.', 409);

    const schoolId = `school-${crypto.randomBytes(4).toString('hex')}`; // random, so ids do not reveal how many schools exist
    await createSchool({ name, id: schoolId, status: 'pending' });
    try {
      const userId = await createUser({ schoolId, email, password });
      return { user_id: userId, school_id: schoolId, email: normaliseEmail(email) };
    } catch (err) {
      await removeSchool(schoolId); // do not leave an empty school behind
      throw err;
    }
  }

  // ---------- users

  const lastManagerGuard = async (schoolId, userId, what) => {
    // an organisation must keep at least one active, approved manager, or nobody could manage it
    const { rows } = await pool.query(`SELECT user_id FROM ${t('app_users')} WHERE school_id = $1 AND role = 'management' AND active AND approved AND user_id <> $2`, [schoolId, userId]);
    if (!rows.length) throw new UserError(`The organisation needs at least one active manager, so this account cannot be ${what}.`);
  };

  async function createUser({ schoolId, email = '', phone = '', password, name = '', role = 'management', busNo = '', approved = true }) {
    checkNewIdentity({ email, phone, password });
    if (!ROLES.includes(role)) throw new UserError(`The role must be one of: ${ROLES.join(', ')}.`);
    if (!(await storage.forSchool(schoolId).read('Schools')).length) throw new UserError(`Organisation ${schoolId} does not exist.`);
    const hash = await hashPassword(password);
    const mail = String(email).trim() ? normaliseEmail(email) : null;
    const tel = String(phone).trim() ? normalisePhone(phone) : null;
    try {
      const { rows } = await pool.query(
        `INSERT INTO ${t('app_users')} (school_id, email, phone, name, password_hash, role, bus_no, approved) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING user_id`,
        [schoolId, mail, tel, String(name || '').trim(), hash, role, String(busNo || '').trim() || null, approved],
      );
      return rows[0].user_id;
    } catch (err) {
      if (err.code === '23505') throw new UserError(err.constraint === 'app_users_phone' ? `A user with the phone number ${tel} already exists.` : `A user with the email ${mail} already exists.`);
      throw err;
    }
  }

  async function setPassword(email, password) {
    checkNewCredentials(email, password);
    const { rows } = await pool.query(
      `UPDATE ${t('app_users')} SET password_hash = $2 WHERE lower(email) = $1 RETURNING user_id`,
      [normaliseEmail(email), await hashPassword(password)],
    );
    if (!rows.length) throw new UserError(`No user with the email ${normaliseEmail(email)}.`);
    await pool.query(`DELETE FROM ${t('app_sessions')} WHERE user_id = $1`, [rows[0].user_id]); // sign out everywhere
  }

  async function setActive(email, active) {
    const { rows } = await pool.query(
      `UPDATE ${t('app_users')} SET active = $2 WHERE lower(email) = $1 RETURNING user_id`,
      [normaliseEmail(email), active],
    );
    if (!rows.length) throw new UserError(`No user with the email ${normaliseEmail(email)}.`);
    if (!active) await pool.query(`DELETE FROM ${t('app_sessions')} WHERE user_id = $1`, [rows[0].user_id]);
  }

  async function setRole(identifier, role) {
    if (!ROLES.includes(role)) throw new UserError(`The role must be one of: ${ROLES.join(', ')}.`);
    const id = String(identifier || '').trim();
    const { rows } = await pool.query(
      `UPDATE ${t('app_users')} SET role = $2 WHERE lower(email) = $1 OR phone = $3 RETURNING user_id`,
      [normaliseEmail(id), role, normalisePhone(id) || null],
    );
    if (!rows.length) throw new UserError(`No user with the email or phone ${id}.`);
  }

  // Everyone, across organisations: for the admin script.
  async function listUsers() {
    const { rows } = await pool.query(`SELECT user_id, school_id, email, phone, name, role, bus_no, active, approved FROM ${t('app_users')} ORDER BY school_id, email, phone`);
    return rows;
  }

  // The users page of one organisation.
  async function listSchoolUsers(schoolId) {
    const { rows } = await pool.query(
      `SELECT user_id, name, email, phone, role, bus_no, active, approved, rejected, created_at, last_login_at FROM ${t('app_users')} WHERE school_id = $1
       ORDER BY (approved) ASC, CASE role WHEN 'management' THEN 0 WHEN 'staff' THEN 1 ELSE 2 END, lower(coalesce(name, '')), user_id`,
      [schoolId],
    );
    return rows.map((r) => ({ ...r, role: normaliseRole(r.role), status: r.rejected ? 'rejected' : !r.approved ? 'pending' : r.active ? 'active' : 'disabled' }));
  }

  async function ownUser(schoolId, userId) {
    const { rows } = await pool.query(`SELECT user_id, role, active, approved FROM ${t('app_users')} WHERE school_id = $1 AND user_id = $2`, [schoolId, userId]);
    if (!rows.length) throw new UserError('That user was not found.', 404);
    return rows[0];
  }

  // A manager changes a user of their own organisation: name, role, linked bus, on or off, approved.
  async function updateUser(schoolId, userId, changes = {}) {
    const cur = await ownUser(schoolId, userId);
    const set = [];
    const values = [];
    const add = (col, val) => { values.push(val); set.push(`${col} = $${values.length}`); };
    if ('name' in changes) {
      const name = String(changes.name ?? '').trim().replace(/\s+/g, ' ');
      if (name.length > 80) throw new UserError('Keep the name to 80 characters or less.');
      add('name', name);
    }
    if ('role' in changes) {
      if (!ROLES.includes(changes.role)) throw new UserError(`The role must be one of: ${ROLES.join(', ')}.`);
      if (changes.role !== 'management' && normaliseRole(cur.role) === 'management') await lastManagerGuard(schoolId, userId, 'changed to another role');
      add('role', changes.role);
    }
    if ('bus_no' in changes) add('bus_no', String(changes.bus_no ?? '').trim() || null);
    if ('approved' in changes) {
      add('approved', Boolean(changes.approved));
      if (changes.approved) add('rejected', false);
    }
    if ('active' in changes) {
      if (!changes.active && normaliseRole(cur.role) === 'management') await lastManagerGuard(schoolId, userId, 'disabled');
      add('active', Boolean(changes.active));
    }
    if (!set.length) return { changed: false };
    values.push(userId, schoolId);
    await pool.query(`UPDATE ${t('app_users')} SET ${set.join(', ')} WHERE user_id = $${values.length - 1} AND school_id = $${values.length}`, values);
    if (('active' in changes && !changes.active) || ('role' in changes) || ('approved' in changes && !changes.approved)) {
      await pool.query(`DELETE FROM ${t('app_sessions')} WHERE user_id = $1`, [userId]); // the new access starts at the next login
    }
    return { changed: true };
  }

  async function resetUserPassword(schoolId, userId, password) {
    await ownUser(schoolId, userId);
    if (String(password || '').length < MIN_PASSWORD) throw new UserError(`The password must be at least ${MIN_PASSWORD} characters.`);
    if (String(password).length > MAX_PASSWORD) throw new UserError(`The password must be at most ${MAX_PASSWORD} characters.`);
    await pool.query(`UPDATE ${t('app_users')} SET password_hash = $2 WHERE user_id = $1`, [userId, await hashPassword(password)]);
    await pool.query(`DELETE FROM ${t('app_sessions')} WHERE user_id = $1`, [userId]); // sign out everywhere
  }

  async function removeUser(schoolId, userId) {
    const cur = await ownUser(schoolId, userId);
    if (normaliseRole(cur.role) === 'management' && cur.active && cur.approved) await lastManagerGuard(schoolId, userId, 'deleted');
    await pool.query(`DELETE FROM ${t('app_users')} WHERE user_id = $1 AND school_id = $2`, [userId, schoolId]); // sessions go with it
  }

  // Returns the user once the password is right (check its status before letting them in), or null when the phone/email or password is wrong.
  async function login(identifier, password) {
    const id = String(identifier ?? '').trim();
    const isEmail = id.includes('@');
    const phone = isEmail ? '' : normalisePhone(id);
    const { rows } = await pool.query(
      `SELECT user_id, school_id, email, phone, name, role, bus_no, password_hash, active, approved, rejected FROM ${t('app_users')} WHERE ${isEmail ? 'lower(email) = $1' : 'phone = $1'}`,
      [isEmail ? normaliseEmail(id) : phone || '-'],
    );
    const user = rows[0];
    if (!user) {
      dummyHash ||= await hashPassword('not-a-real-password');
      await verifyPassword(String(password), dummyHash);
      return null;
    }
    if (!(await verifyPassword(String(password), user.password_hash))) return null;
    const status = user.rejected ? 'rejected' : !user.approved ? 'pending' : user.active ? 'active' : 'disabled';
    if (status === 'active') await pool.query(`UPDATE ${t('app_users')} SET last_login_at = now() WHERE user_id = $1`, [user.user_id]);
    return { user_id: user.user_id, school_id: user.school_id, email: user.email, phone: user.phone, name: user.name, role: normaliseRole(user.role), bus_no: user.bus_no || '', identifier: user.email || user.phone, status };
  }

  // ---------- forgotten passwords (a manager approves each request) and the approvals page

  async function findByIdentifier(identifier) {
    const id = String(identifier ?? '').trim();
    const isEmail = id.includes('@');
    const phone = isEmail ? '' : normalisePhone(id);
    const { rows } = await pool.query(
      `SELECT user_id, school_id, email, phone, name, role, bus_no, active, approved, rejected FROM ${t('app_users')} WHERE ${isEmail ? 'lower(email) = $1' : 'phone = $1'}`,
      [isEmail ? normaliseEmail(id) : phone || '-'],
    );
    return rows[0];
  }

  // Someone who forgot their password asks for a new one, with the same phone number or email as their account. The new password
  // is kept (hashed) with the request and only takes effect when a manager approves it. The answer never says whether the account exists.
  async function requestPasswordReset(identifier, password) {
    if (String(password || '').length < MIN_PASSWORD) throw new UserError(`The new password must be at least ${MIN_PASSWORD} characters.`);
    if (String(password).length > MAX_PASSWORD) throw new UserError(`The new password must be at most ${MAX_PASSWORD} characters.`);
    const hash = await hashPassword(password); // always done, so a known and an unknown account take equally long
    const user = await findByIdentifier(identifier);
    if (!user || !user.active || !user.approved) return { requested: false };
    await pool.query(`DELETE FROM ${t('password_resets')} WHERE user_id = $1 AND status = 'pending'`, [user.user_id]); // a new request replaces an older waiting one
    await pool.query(`INSERT INTO ${t('password_resets')} (user_id, password_hash) VALUES ($1, $2)`, [user.user_id, hash]);
    return { requested: true };
  }

  // After a failed login: does this phone/email have a reset request that has not been approved, and is this the password they asked for?
  // Returns 'pending', 'rejected' or null.
  async function resetRequestStatus(identifier, password) {
    const user = await findByIdentifier(identifier);
    if (!user) return null;
    const { rows } = await pool.query(`SELECT password_hash, status FROM ${t('password_resets')} WHERE user_id = $1 AND status IN ('pending', 'rejected') ORDER BY request_id DESC LIMIT 1`, [user.user_id]);
    if (!rows[0]) return null;
    return (await verifyPassword(String(password), rows[0].password_hash)) ? rows[0].status : null;
  }

  // Everything waiting for a manager: new accounts and password resets, plus what was decided lately.
  async function listApprovals(schoolId) {
    const { rows: accountRows } = await pool.query(
      `SELECT user_id, name, email, phone, role, bus_no, created_at, rejected FROM ${t('app_users')} WHERE school_id = $1 AND NOT approved ORDER BY rejected ASC, created_at ASC, user_id`,
      [schoolId],
    );
    const { rows: resetRows } = await pool.query(
      `SELECT r.request_id, r.status, r.requested_at, r.decided_at, r.decided_by, u.user_id, u.name, u.email, u.phone, u.role, u.bus_no
       FROM ${t('password_resets')} r JOIN ${t('app_users')} u USING (user_id)
       WHERE u.school_id = $1 AND (r.status = 'pending' OR r.decided_at > now() - interval '30 days')
       ORDER BY (r.status = 'pending') DESC, coalesce(r.decided_at, r.requested_at) DESC LIMIT 100`,
      [schoolId],
    );
    return {
      accounts: accountRows.map((r) => ({ ...r, role: normaliseRole(r.role), status: r.rejected ? 'rejected' : 'pending' })),
      resets: resetRows.map((r) => ({ ...r, role: normaliseRole(r.role) })),
      pending: accountRows.filter((r) => !r.rejected).length + resetRows.filter((r) => r.status === 'pending').length,
    };
  }

  async function countApprovals(schoolId) {
    const a = await pool.query(`SELECT count(*)::int AS n FROM ${t('app_users')} WHERE school_id = $1 AND NOT approved AND NOT rejected`, [schoolId]);
    const r = await pool.query(`SELECT count(*)::int AS n FROM ${t('password_resets')} r JOIN ${t('app_users')} u USING (user_id) WHERE u.school_id = $1 AND r.status = 'pending'`, [schoolId]);
    return a.rows[0].n + r.rows[0].n;
  }

  // Approve a new account; a driver gets their bus linked here (or already had one).
  async function approveAccount(schoolId, userId, { busNo = '' } = {}) {
    const { rows } = await pool.query(`SELECT user_id, role, approved, bus_no FROM ${t('app_users')} WHERE school_id = $1 AND user_id = $2`, [schoolId, userId]);
    const cur = rows[0];
    if (!cur) throw new UserError('That account was not found.', 404);
    if (cur.approved) throw new UserError('That account is already approved.');
    const bus = String(busNo || '').trim() || cur.bus_no || null;
    if (normaliseRole(cur.role) === 'driver' && !bus) throw new UserError('Choose the bus for this driver before approving.');
    await pool.query(`UPDATE ${t('app_users')} SET approved = true, rejected = false, bus_no = $3 WHERE user_id = $1 AND school_id = $2`, [userId, schoolId, normaliseRole(cur.role) === 'driver' ? bus : cur.bus_no]);
  }

  async function rejectAccount(schoolId, userId) {
    const { rows } = await pool.query(`SELECT approved FROM ${t('app_users')} WHERE school_id = $1 AND user_id = $2`, [schoolId, userId]);
    if (!rows.length) throw new UserError('That account was not found.', 404);
    if (rows[0].approved) throw new UserError('That account is already approved. Disable or delete it on the Users page instead.');
    await pool.query(`UPDATE ${t('app_users')} SET rejected = true WHERE user_id = $1 AND school_id = $2`, [userId, schoolId]);
  }

  // Approve or reject a password reset. Approving makes the password they asked for work and logs them out everywhere.
  async function decidePasswordReset(schoolId, requestId, approve, { userId = null, name = '' } = {}) {
    const { rows } = await pool.query(
      `SELECT r.request_id, r.status, r.password_hash, u.user_id FROM ${t('password_resets')} r JOIN ${t('app_users')} u USING (user_id) WHERE r.request_id = $1 AND u.school_id = $2`,
      [requestId, schoolId],
    );
    const req = rows[0];
    if (!req) throw new UserError('That request was not found.', 404);
    if (req.status !== 'pending') throw new UserError(`That request was already ${req.status}.`);
    if (userId !== null && String(req.user_id) === String(userId)) throw new UserError('You cannot decide your own request. Ask another manager.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (approve) {
        await client.query(`UPDATE ${t('app_users')} SET password_hash = $2 WHERE user_id = $1`, [req.user_id, req.password_hash]);
        await client.query(`DELETE FROM ${t('app_sessions')} WHERE user_id = $1`, [req.user_id]);
      }
      await client.query(`UPDATE ${t('password_resets')} SET status = $2, decided_at = now(), decided_by = $3 WHERE request_id = $1`, [requestId, approve ? 'approved' : 'rejected', String(name || '')]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // ---------- joining an organisation: a code, then a self-made account

  const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes (0/O, 1/I/L)
  const newJoinCode = () => Array.from(crypto.randomBytes(8), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

  async function getJoinCode(schoolId) {
    const own = storage.forSchool(schoolId);
    const existing = (await own.read('Settings')).find((r) => r.key === 'join_code' && r.value);
    if (existing) return String(existing.value);
    return own.transact((tx) => {
      const again = tx.read('Settings').find((r) => r.key === 'join_code' && r.value);
      if (again) return String(again.value); // two requests at once
      const code = newJoinCode();
      if (tx.read('Settings').some((r) => r.key === 'join_code')) tx.update('Settings', (r) => r.key === 'join_code', { value: code });
      else tx.append('Settings', [{ key: 'join_code', value: code }]);
      return code;
    });
  }

  async function regenerateJoinCode(schoolId) {
    const code = newJoinCode();
    await storage.forSchool(schoolId).transact((tx) => {
      if (tx.read('Settings').some((r) => r.key === 'join_code')) tx.update('Settings', (r) => r.key === 'join_code', { value: code });
      else tx.append('Settings', [{ key: 'join_code', value: code }]);
    });
    return code;
  }

  async function schoolForJoinCode(code) {
    const clean = String(code ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
    if (clean.length < 6) return null;
    const { rows } = await pool.query(`SELECT school_id FROM ${t('settings')} WHERE key = 'join_code' AND upper(value) = $1 LIMIT 1`, [clean]);
    return rows[0]?.school_id || null;
  }

  // A person makes their own account in an organisation they have the code for. Staff can log in at once;
  // drivers and managers wait until a manager approves them.
  async function register({ code, name, email, phone, password, role }) {
    const schoolId = await schoolForJoinCode(code);
    if (!schoolId) throw new UserError('That organisation code is not right. Ask your manager for the code.', 403);
    const cleanName = String(name ?? '').trim().replace(/\s+/g, ' ');
    if (cleanName.length < 2 || cleanName.length > 80) throw new UserError('Enter your name (2 to 80 characters).');
    if (!ROLES.includes(role)) throw new UserError(`Choose your role: ${ROLES.join(', ')}.`);
    const approved = !needsApproval(role);
    const userId = await createUser({ schoolId, email, phone, password, name: cleanName, role, approved });
    return { user_id: userId, school_id: schoolId, role, approved };
  }

  // ---------- sessions

  async function createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO ${t('app_sessions')} (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`,
      [sha256(token), userId, SESSION_HOURS],
    );
    await pool.query(`DELETE FROM ${t('app_sessions')} WHERE expires_at < now()`);
    return token;
  }

  async function getSession(token) {
    if (!token) return null;
    const { rows } = await pool.query(
      `SELECT u.user_id, u.school_id, u.email, u.phone, u.name, u.role, u.bus_no, sc.status AS school_status
       FROM ${t('app_sessions')} s JOIN ${t('app_users')} u USING (user_id)
       LEFT JOIN ${t('schools')} sc ON sc.school_id = u.school_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active AND u.approved`,
      [sha256(token)],
    );
    if (!rows[0]) return null;
    const { school_status: status, ...user } = rows[0];
    return { ...user, role: normaliseRole(user.role), bus_no: user.bus_no || '', identifier: user.email || user.phone, org_status: orgStatus(status) };
  }

  async function deleteSession(token) {
    if (token) await pool.query(`DELETE FROM ${t('app_sessions')} WHERE token_hash = $1`, [sha256(token)]);
  }

  return {
    init, createSchool, signUp, setStatus, listSchools,
    createUser, setPassword, setActive, setRole, listUsers, listSchoolUsers, updateUser, resetUserPassword, removeUser, login,
    getJoinCode, regenerateJoinCode, schoolForJoinCode, register,
    requestPasswordReset, resetRequestStatus, listApprovals, countApprovals, approveAccount, rejectAccount, decidePasswordReset,
    createSession, getSession, deleteSession,
  };
}
