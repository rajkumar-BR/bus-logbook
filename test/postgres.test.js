// Runs only when DATABASE_URL points at a Postgres you can write to, e.g.
//   DATABASE_URL=postgres://postgres:dev@localhost:5432/buslog npm test
// Each run uses its own throw-away schema, so real data is never touched.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/service.js';
import { opts, freshStorage } from './helpers/pg-storage.js';

test('postgres: appended rows read back with the same shapes as the Excel adapter', opts, async () => {
  const storage = await freshStorage();
  try {
    await storage.transact((tx) => tx.append('Buses', [{ bus_no: '07', year: '2019', active: true, driver_name: 'Ravi' }]));
    const [bus] = await storage.read('Buses');
    assert.equal(bus.bus_no, '07');
    assert.equal(bus.year, 2019);
    assert.equal(bus.active, true);
    assert.equal(bus.reg_no, '');
    assert.equal(bus.seats, '');
  } finally { await storage.drop(); }
});

test('postgres: dates stay as YYYY-MM-DD strings', opts, async () => {
  const storage = await freshStorage();
  try {
    await storage.transact((tx) => tx.append('Entries', [{ entry_id: 'E1', bus_no: '07', date_in: '2026-10-18', record_status: 'Active' }]));
    const [e] = await storage.read('Entries');
    assert.equal(e.date_in, '2026-10-18');
  } finally { await storage.drop(); }
});

test('postgres: update patches matching rows and returns before/after', opts, async () => {
  const storage = await freshStorage();
  try {
    await storage.transact((tx) => tx.append('Entries', [
      { entry_id: 'E1', record_status: 'Active' }, { entry_id: 'E2', record_status: 'Active' },
    ]));
    const changes = await storage.transact((tx) => tx.update('Entries', (r) => r.entry_id === 'E1', { record_status: 'Corrected' }));
    assert.equal(changes.length, 1);
    assert.equal(changes[0].before.record_status, 'Active');
    assert.equal(changes[0].after.record_status, 'Corrected');
    const rows = await storage.read('Entries');
    assert.deepEqual(rows.map((r) => r.record_status), ['Corrected', 'Active']);
  } finally { await storage.drop(); }
});

test('postgres: a transaction that throws changes nothing', opts, async () => {
  const storage = await freshStorage();
  try {
    await assert.rejects(storage.transact((tx) => {
      tx.append('Workshops', [{ workshop_name: 'Sri Murugan Motors' }]);
      throw new Error('boom');
    }), /boom/);
    assert.equal((await storage.read('Workshops')).length, 0);
  } finally { await storage.drop(); }
});

test('postgres: tx.read inside a transaction sees rows appended earlier in it', opts, async () => {
  const storage = await freshStorage();
  try {
    const seen = await storage.transact((tx) => {
      tx.append('Workshops', [{ workshop_name: 'A' }]);
      tx.update('Workshops', (w) => w.workshop_name === 'A', { phone: '123' });
      return tx.read('Workshops');
    });
    assert.equal(seen[0].phone, '123');
    assert.equal((await storage.read('Workshops'))[0].phone, '123');
  } finally { await storage.drop(); }
});

test('postgres: simultaneous saves do not lose rows', opts, async () => {
  const storage = await freshStorage();
  try {
    await Promise.all(Array.from({ length: 10 }, (_, i) => storage.transact((tx) => tx.append('Workshops', [{ workshop_name: `W${i}` }]))));
    assert.equal((await storage.read('Workshops')).length, 10);
  } finally { await storage.drop(); }
});

test('postgres: the real service adds a bus and saves a repair entry', opts, async () => {
  const storage = await freshStorage();
  try {
    const service = createService(storage, { today: () => '2026-10-23', user: 'test' });
    await service.addBus({ bus_no: '04', reg_no: 'TN 01 AB 1234', make_model: 'Tata Starbus' });
    await assert.rejects(service.addBus({ bus_no: '04' }), /already exists/);
    const buses = await service.listBuses();
    assert.equal(buses.length, 1);
    const log = await storage.read('Change log');
    assert.equal(log.length, 1);
    assert.equal(log[0].action, 'Added');
  } finally { await storage.drop(); }
});

test('start-up is quick when nothing is missing, and still repairs a missing table, column or index', opts, async () => {
  const storage = await freshStorage(); // already initialised once
  try {
    const original = storage.pool.query.bind(storage.pool);
    let queries = 0;
    storage.pool.query = (...args) => { queries++; return original(...args); };
    await storage.init();
    assert.ok(queries <= 5, `a second start used ${queries} queries`); // it was about 300 before

    const schema = storage.pool.options?.options ? storage.pool.options.options.replace('-c search_path=', '') : 'public';
    storage.pool.query = original;
    await original(`ALTER TABLE "${schema}"."buses" DROP COLUMN "driver_name"`);
    await original(`DROP INDEX "${schema}"."buses_school"`);
    await original(`DROP TABLE "${schema}"."fuel_records"`);
    await storage.init();
    const cols = (await original('SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2', [schema, 'buses'])).rows.map((r) => r.column_name);
    assert.ok(cols.includes('driver_name'));
    const idx = (await original('SELECT 1 FROM pg_catalog.pg_indexes WHERE schemaname = $1 AND indexname = $2', [schema, 'buses_school'])).rows;
    assert.equal(idx.length, 1);
    const fuel = (await original('SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2', [schema, 'fuel_records'])).rows;
    assert.equal(fuel.length, 1);
  } finally { await storage.drop(); }
});

test('postgres: a table is read and written in one query each, and thousands of new rows go in together, in order', opts, async () => {
  const storage = await freshStorage();
  try {
    // more rows than one INSERT can carry values for (65,535 / columns), so the batching has to split them
    const rows = Array.from({ length: 7000 }, (_, i) => ({ entry_id: `E${String(i).padStart(5, '0')}`, bus_no: '07', record_status: 'Active', total_cost: i }));
    await storage.transact((tx) => tx.append('Entries', rows));
    const back = await storage.read('Entries');
    assert.equal(back.length, 7000);
    assert.deepEqual([back[0].entry_id, back[6999].entry_id, back[6999].total_cost], ['E00000', 'E06999', 6999]); // same order as given
    // several tables at once come back in the order asked, matching one-by-one reads
    const [many, buses] = await storage.readMany(['Entries', 'Buses']);
    assert.equal(many.length, 7000);
    assert.deepEqual(buses, await storage.read('Buses'));
    assert.deepEqual(await storage.readMany([]), []);
    assert.equal((await storage.readMany(['Entries']))[0].length, 7000); // a single table too
  } finally { await storage.drop(); }
});

test('postgres: a save is two round trips (read, then all writes and the commit), and awkward text is stored as typed', opts, async () => {
  const storage = await freshStorage();
  try {
    const awkward = `O'Brien \\ "quoted" ; DROP TABLE buses; -- ünï 日本 $1 \n second line`;
    await storage.transact((tx) => tx.append('Buses', [{ bus_no: '08', driver_name: awkward, year: 2020, active: true }, { bus_no: '09', active: false }]));
    let back = await storage.read('Buses');
    assert.equal(back[0].driver_name, awkward);
    assert.deepEqual([back[0].year, back[0].active, back[1].active, back[1].driver_name], [2020, true, false, '']);
    // an update and an insert together, counted on the connection the save uses
    const seen = [];
    const connect = storage.pool.connect.bind(storage.pool);
    storage.pool.connect = async (...a) => { const c = await connect(...a); if (!a.length && !c.counted) { c.counted = true; const q = c.query.bind(c); c.query = (...b) => { seen.push(String(b[0]).slice(0, 12)); return q(...b); }; } return c; };
    await storage.transact((tx) => { tx.update('Buses', (r) => r.bus_no === '08', { driver_name: "Ravi's", year: '' }); tx.append('Buses', [{ bus_no: '10' }]); });
    assert.equal(seen.length, 2);
    back = await storage.read('Buses');
    assert.deepEqual(back.map((b) => [b.bus_no, b.driver_name, b.year]), [['08', "Ravi's", ''], ['09', '', ''], ['10', '', '']]);
    // a failing write rolls the whole save back
    await assert.rejects(() => storage.transact((tx) => { tx.update('Buses', (r) => r.bus_no === '09', { driver_name: 'changed' }); tx.append('Buses', [{ bus_no: 'x\u0000y' }]); }));
    assert.equal((await storage.read('Buses'))[1].driver_name, '');
  } finally { await storage.drop(); }
});

test('postgres: the change log is not loaded into a save, but rows added to it are stored in order', opts, async () => {
  const storage = await freshStorage();
  try {
    await storage.transact((tx) => tx.append('Change log', [{ timestamp: '2026-01-01 10:00', user: 'a', action: 'Added', tab: 'Buses' }, { timestamp: '2026-01-01 10:01', user: 'a', action: 'Edited', tab: 'Buses' }]));
    await storage.transact((tx) => {
      assert.throws(() => tx.read('Change log'), /only be added to/);
      assert.throws(() => tx.update('Change log', () => true, { user: 'b' }), /only be added to/);
      tx.append('Change log', [{ timestamp: '2026-01-01 10:02', user: 'b', action: 'Removed', tab: 'Buses' }]);
    });
    assert.deepEqual((await storage.read('Change log')).map((r) => r.action), ['Added', 'Edited', 'Removed']);
  } finally { await storage.drop(); }
});
