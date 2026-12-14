// Postgres storage: one table per tab in schema.js. The interface service.js uses is
// read(tab), transact(tx.read / tx.append / tx.update), saveFile and fileUrl.
//
// Many schools share these tables. storage.forSchool(id) returns the same interface
// limited to one school: reads only see that school's rows, appended rows are stamped
// with its id, updates can only touch its rows, and uploaded files go under
// schools/<id>/. The plain storage object (no school) sees every row; only scripts use it.
//
// Values come back in the shapes the app expects: empty is '', dates and datetimes
// are strings, numbers are numbers, bools are booleans.
//
// service.js calls tx.read / tx.append / tx.update synchronously, so transact()
// loads the school's tables into memory inside a database transaction, runs the
// function against that snapshot, then writes the differences back before committing.
// A transaction-level advisory lock serialises writers within one school.
//
// Bills and photos are kept by the file store (src/storage/files.js): local disk or an S3 bucket.

import pg from 'pg';
import { TABS, LIVE_TABS, EXTRA_INDEXES, columnsOf, typeOf } from '../schema.js';

const ALL_TABS = { ...TABS, ...LIVE_TABS }; // every table; only TABS are loaded into a transaction
import { createFiles } from './files.js';

// Dates stay as 'YYYY-MM-DD' strings instead of JS Date objects.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

const SQL_TYPE = { text: 'text', datetime: 'text', date: 'date', number: 'double precision', bool: 'boolean' };
const WRITE_LOCK = 727001;
const WRITE_ONLY = ['Change log']; // never read inside a save, only added to
export const SCHOOL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,40}$/;

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;
export const tableName = (tab) => tab.toLowerCase().replace(/[^a-z0-9]+/g, '_');

export function createPostgresStorage(env = process.env) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set. It looks like postgres://user:password@localhost:5432/buslog');
  const schema = env.DB_SCHEMA || 'public';
  // Hosted databases need SSL (DATABASE_SSL=require). Their certificates are signed by the provider's own authority, so the
  // certificate is not verified. The search_path option is only sent for a non-default schema (tests), because connection
  // poolers such as Supabase's refuse unknown startup options.
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    // keep a few connections open between requests: a new one to a faraway database costs several round trips (TCP, TLS, login)
    idleTimeoutMillis: 5 * 60 * 1000,
    keepAlive: true,
    ssl: String(env.DATABASE_SSL || '').toLowerCase() === 'require' ? { rejectUnauthorized: false } : undefined,
    options: schema === 'public' ? undefined : `-c search_path=${schema}`,
  });
  const files = createFiles(env); // bills and photos

  const table = (tab) => `${ident(schema)}.${ident(tableName(tab))}`;

  // Creates the tables and adds columns and indexes that schema.js gained since. It first looks at what exists in just two
  // queries and then changes only what is missing, so a normal start does almost no work (the old way ran one query per
  // column, about 300, which took over a minute against a faraway database and could make a host give up waiting).
  async function init() {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS ${ident(schema)}`);
    const { rows: columns } = await pool.query('SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1', [schema]);
    const { rows: indexes } = await pool.query('SELECT indexname FROM pg_catalog.pg_indexes WHERE schemaname = $1', [schema]);
    const haveColumns = new Map();
    for (const { table_name: t, column_name: c } of columns) haveColumns.set(t, (haveColumns.get(t) || new Set()).add(c));
    const haveIndexes = new Set(indexes.map((i) => i.indexname));
    for (const tab of Object.keys(ALL_TABS)) {
      const name = tableName(tab);
      const have = haveColumns.get(name);
      if (!have) {
        const cols = ALL_TABS[tab].map(([col, type]) => `${ident(col)} ${SQL_TYPE[type]}`);
        await pool.query(`CREATE TABLE IF NOT EXISTS ${table(tab)} (_id bigserial PRIMARY KEY, ${cols.join(', ')})`);
      }
      for (const [col, type] of ALL_TABS[tab]) {
        if (have && have.has(col)) continue; // already there
        await pool.query(`ALTER TABLE ${table(tab)} ADD COLUMN IF NOT EXISTS ${ident(col)} ${SQL_TYPE[type]}`);
      }
      if (!haveIndexes.has(`${name}_school`)) await pool.query(`CREATE INDEX IF NOT EXISTS ${ident(`${name}_school`)} ON ${table(tab)} (school_id)`);
      const extra = EXTRA_INDEXES[tab];
      if (extra && !haveIndexes.has(`${name}_lookup`)) await pool.query(`CREATE INDEX IF NOT EXISTS ${ident(`${name}_lookup`)} ON ${table(tab)} (${extra.map(ident).join(', ')})`);
    }
    await files.init();
  }

  // The data operations for one school, or for all rows when schoolId is null.
  function operations(schoolId) {
    const scoped = schoolId !== null;
    const filter = scoped ? ' WHERE school_id = $1' : '';
    const params = scoped ? [schoolId] : [];
    const select = (client, tab) => client.query(`SELECT * FROM ${table(tab)}${filter} ORDER BY _id`, params);

    async function read(tab) {
      const { rows } = await select(pool, tab);
      return rows.map((r) => fromRow(tab, r));
    }

    // Several tables in ONE round trip. Against a faraway database every query costs a round trip, so reading 27 tables one after
    // another took seconds; sent together they cost about one. The school id was checked against SCHOOL_ID_PATTERN (letters, digits
    // and dashes) in forSchool, so it is safe to write into the text of the query.
    const selectAll = (tab) => `SELECT * FROM ${table(tab)}${scoped ? ` WHERE school_id = '${schoolId}'` : ''} ORDER BY _id`;
    async function readMany(tabs) {
      if (!tabs.length) return [];
      const res = await pool.query(tabs.map(selectAll).join('; '));
      const results = Array.isArray(res) ? res : [res];
      return tabs.map((tab, i) => results[i].rows.map((r) => fromRow(tab, r)));
    }

    async function transact(fn) {
      const client = await pool.connect();
      try {
        // start the transaction, take the school's write lock and read every table: all in one round trip
        // The change log is only ever added to inside a save, and it is the table that grows fastest, so it is not loaded: rows added to it
        // are inserted at the end. (Reading it is the Change log page's own query.)
        const tabs = Object.keys(TABS).filter((tab) => !WRITE_ONLY.includes(tab));
        const res = await client.query(`BEGIN; SELECT pg_advisory_xact_lock(${WRITE_LOCK}, hashtext('${scoped ? schoolId : ''}')); ${tabs.map(selectAll).join('; ')}`);
        const mem = Object.fromEntries(WRITE_ONLY.map((tab) => [tab, []]));
        tabs.forEach((tab, i) => { mem[tab] = res[i + 2].rows.map((r) => tracked(fromRow(tab, r), r._id)); });
        const snapshot = (tab) => {
          if (WRITE_ONLY.includes(tab)) throw new Error(`${tab} can only be added to inside a save.`);
          return mem[tab].map((r) => ({ ...r }));
        };

        const tx = {
          read: snapshot,
          append(tab, rows) {
            for (const obj of rows) {
              const row = fromObject(tab, obj);
              if (scoped) row.school_id = schoolId;
              mem[tab].push(tracked(row, null));
            }
          },
          // patch is applied to every row where match(row) is true; returns [{before, after}]
          update(tab, match, patch) {
            if (WRITE_ONLY.includes(tab)) throw new Error(`${tab} can only be added to inside a save.`);
            const cols = columnsOf(tab);
            const changes = [];
            for (const row of mem[tab]) {
              const before = { ...row };
              if (!match(before)) continue;
              for (const [k, v] of Object.entries(patch)) {
                if (cols.includes(k) && !(scoped && k === 'school_id')) row[k] = normalise(tab, k, v);
              }
              row[DIRTY] = true;
              changes.push({ before, after: { ...before, ...patch } });
            }
            return changes;
          },
        };

        const result = await fn(tx);

        // every write and the commit go out as ONE query (two round trips for the whole save: the read above and this)
        const script = [];
        for (const tab of Object.keys(TABS)) {
          const added = mem[tab].filter((row) => row[ROW_ID] === null);
          if (added.length) script.push(...insertScript(client, tab, added));
          for (const row of mem[tab]) if (row[ROW_ID] !== null && row[DIRTY]) script.push(updateScript(client, tab, row));
        }
        script.push('COMMIT');
        await client.query(script.join(';\n'));
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // Single queries for the live tables (trip runs, stop events, bus positions), without loading the whole school like transact does.
    const liveTab = (tab) => { if (!LIVE_TABS[tab]) throw new Error(`${tab} is not a live table.`); return tab; };
    const liveCol = (tab, col) => { if (!columnsOf(tab).includes(col)) throw new Error(`${tab} has no column ${col}.`); return ident(col); };
    function where(tab, equals = {}, after = null, start = 0) {
      const conds = [];
      const params = [];
      if (scoped) { params.push(schoolId); conds.push(`school_id = $${start + params.length}`); }
      for (const [col, v] of Object.entries(equals)) {
        // a list of values matches any of them
        if (Array.isArray(v)) { params.push(v.map((x) => toDb(normalise(tab, col, x)))); conds.push(`${liveCol(tab, col)} = ANY($${start + params.length})`); continue; }
        params.push(toDb(normalise(tab, col, v))); conds.push(`${liveCol(tab, col)} = $${start + params.length}`);
      }
      if (after) { params.push(after[1]); conds.push(`${liveCol(tab, after[0])} > $${start + params.length}`); }
      return { sql: conds.length ? ` WHERE ${conds.join(' AND ')}` : '', params };
    }
    const live = {
      // rows where every column in `equals` matches (and `after` = [column, value] is later), newest first when asked, at most `limit`
      async find(tab, { equals = {}, after = null, newestFirst = false, orderBy = '_id', limit = 0 } = {}) {
        liveTab(tab);
        const w = where(tab, equals, after);
        const order = orderBy === '_id' ? '_id' : liveCol(tab, orderBy);
        const { rows } = await pool.query(`SELECT * FROM ${table(tab)}${w.sql} ORDER BY ${order} ${newestFirst ? 'DESC' : 'ASC'}${limit ? ` LIMIT ${Math.floor(limit)}` : ''}`, w.params);
        return rows.map((r) => fromRow(tab, r));
      },
      async append(tab, objs) {
        liveTab(tab);
        if (!objs.length) return 0;
        const cols = columnsOf(tab);
        const params = [];
        const tuples = objs.map((obj) => {
          const row = fromObject(tab, obj);
          if (scoped) row.school_id = schoolId;
          return `(${cols.map((c) => { params.push(toDb(row[c])); return `$${params.length}`; }).join(', ')})`;
        });
        await pool.query(`INSERT INTO ${table(tab)} (${cols.map(ident).join(', ')}) VALUES ${tuples.join(', ')}`, params);
        return objs.length;
      },
      // set the columns in `patch` on the rows where `equals` matches; returns how many rows
      async patch(tab, equals, patch) {
        liveTab(tab);
        const sets = [];
        const params = [];
        for (const [col, v] of Object.entries(patch)) { if (col === 'school_id') continue; params.push(toDb(normalise(tab, col, v))); sets.push(`${liveCol(tab, col)} = $${params.length}`); }
        if (!sets.length) return 0;
        const w = where(tab, equals, null, params.length);
        const res = await pool.query(`UPDATE ${table(tab)} SET ${sets.join(', ')}${w.sql}`, [...params, ...w.params]);
        return res.rowCount;
      },
      // remove the rows whose column is earlier than `before`; returns how many
      async prune(tab, column, before) {
        liveTab(tab);
        const params = [before];
        let sql = `DELETE FROM ${table(tab)} WHERE ${liveCol(tab, column)} < $1`;
        if (scoped) { params.push(schoolId); sql += ' AND school_id = $2'; }
        return (await pool.query(sql, params)).rowCount;
      },
    };

    return { read, readMany, transact, live };
  }

  const base = operations(null);

  function forSchool(schoolId) {
    if (!SCHOOL_ID_PATTERN.test(String(schoolId))) throw new Error(`"${schoolId}" is not a valid school id.`);
    const own = operations(schoolId);
    return {
      kind: 'postgres',
      files,
      schoolId,
      read: own.read,
      readMany: own.readMany,
      transact: own.transact,
      live: own.live,
      saveFile: (folder, fileName, buffer) => files.save(`schools/${schoolId}/${folder}`, fileName, buffer),
      fileUrl: files.url,
    };
  }

  const close = () => pool.end();

  return {
    kind: 'postgres', root: files.root, files, schema, pool,
    init, close, forSchool,
    read: base.read, readMany: base.readMany, transact: base.transact, live: base.live,
    saveFile: files.save, fileUrl: files.url,
  };
}

// ---------- helpers

// Bookkeeping lives under symbols, non-enumerable, so it never shows up when rows are spread or serialised.
const ROW_ID = Symbol('rowId');
const DIRTY = Symbol('dirty');

function tracked(obj, id) {
  Object.defineProperty(obj, ROW_ID, { value: id, writable: true });
  Object.defineProperty(obj, DIRTY, { value: false, writable: true });
  return obj;
}

// The writes of a save are sent as plain text in one query, so the values are written into the text with the driver's own
// escaping (escapeLiteral); a number or true/false is written as itself, an empty value as NULL.
const literal = (client, v) => {
  const x = toDb(v);
  if (x === null) return 'NULL';
  if (typeof x === 'number') return Number.isFinite(x) ? String(x) : 'NULL';
  if (typeof x === 'boolean') return x ? 'TRUE' : 'FALSE';
  return client.escapeLiteral(String(x));
};

// Many rows in one INSERT per chunk of 500 rows.
function insertScript(client, tab, rows) {
  const cols = columnsOf(tab);
  const out = [];
  for (let i = 0; i < rows.length; i += 500) {
    const tuples = rows.slice(i, i + 500).map((row) => `(${cols.map((c) => literal(client, row[c])).join(', ')})`);
    out.push(`INSERT INTO ${ident(tableName(tab))} (${cols.map(ident).join(', ')}) VALUES ${tuples.join(', ')}`);
  }
  return out;
}

function updateScript(client, tab, row) {
  const sets = columnsOf(tab).map((c) => `${ident(c)} = ${literal(client, row[c])}`);
  return `UPDATE ${ident(tableName(tab))} SET ${sets.join(', ')} WHERE _id = ${Number(row[ROW_ID])}`;
}

// database row -> app row ('' for empty)
function fromRow(tab, r) {
  const obj = {};
  for (const col of columnsOf(tab)) obj[col] = r[col] === null || r[col] === undefined ? '' : r[col];
  return obj;
}

// app row -> in-memory row, cleaned the same way on every write
function fromObject(tab, obj) {
  const out = {};
  for (const col of columnsOf(tab)) out[col] = normalise(tab, col, obj[col]);
  return out;
}

function normalise(tab, col, v) {
  const type = typeOf(tab, col);
  if (v === null || v === undefined || v === '') return '';
  if (type === 'number') { const n = Number(v); return Number.isFinite(n) ? n : ''; }
  if (type === 'bool') return Boolean(v);
  if (type === 'date') return String(v).slice(0, 10);
  return String(v);
}

function toDb(v) {
  return v === '' || v === undefined ? null : v;
}
