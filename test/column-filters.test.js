// The filters a user adds on a Students report, saved by name, and used for the Excel download.

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFilters, parseFilters, STUDENT_COLUMNS, VILLAGE_COLUMNS } from '../src/column-filters.js';
import { createSavedFilters } from '../src/saved-filters.js';

const students = [
  { name: 'Anu', admission_no: 'A1', class_sec: 'V - A', bus_no: '04', village_key: 'kurur', stop: 'Gate', fee: 'Pending', fee_pending: 3000, fee_paid: 0, fee_due: 3000, rate_source: 'Village fee', comment: 'Term 1 pending' },
  { name: 'Babu', admission_no: 'A2', class_sec: 'X - B', bus_no: '05', village_key: 'puthur', stop: '', fee: 'Paid', fee_pending: 0, fee_paid: 4000, fee_due: 4000, rate_source: 'Special fee', comment: 'Paid' },
  { name: 'Chitra', admission_no: 'A3', class_sec: 'LKG - A', bus_no: '04', village_key: 'kurur', stop: 'Gate', fee: 'No fee', fee_pending: null, fee_paid: null, fee_due: null, rate_source: '', comment: 'KG' },
];
const names = (filters) => applyFilters(students, STUDENT_COLUMNS, filters).map((x) => x.name);

test('a filter on any column: text contains, a choice is, a number between', () => {
  assert.deepEqual(names([{ key: 'name', value: 'bab' }]), ['Babu']);
  assert.deepEqual(names([{ key: 'class', value: 'x' }]), ['Babu']);
  assert.deepEqual(names([{ key: 'bus', value: '04' }]), ['Anu', 'Chitra']);
  assert.deepEqual(names([{ key: 'fee_pending', min: '1000' }]), ['Anu']); // a student with no figure is not in a number range
  assert.deepEqual(names([{ key: 'fee_paid', min: '', max: '0' }]), ['Anu']);
  assert.deepEqual(names([{ key: 'fee_due', min: '3500', max: '5000' }]), ['Babu']);
  assert.deepEqual(names([{ key: 'rate_source', value: 'No fee' }]), ['Chitra']); // a blank source is "No fee"
  assert.deepEqual(names([{ key: 'bus', value: '04' }, { key: 'fee', value: 'Pending' }]), ['Anu']); // every filter must pass
  assert.deepEqual(names([{ key: 'nothing', value: 'x' }, { key: 'name', value: '' }]), ['Anu', 'Babu', 'Chitra']); // unknown column and empty value: ignored
  const villages = [{ village: 'Kurur', total: 30, amount_pending: 9000 }, { village: 'Puthur', total: 5, amount_pending: 0 }];
  assert.deepEqual(applyFilters(villages, VILLAGE_COLUMNS, [{ key: 'total', min: 10 }]).map((v) => v.village), ['Kurur']);
  assert.deepEqual(parseFilters('[{"key":"name","value":"a"},5,{"x":1}]'), [{ key: 'name', value: 'a' }]);
  assert.deepEqual(parseFilters('not json'), []);
});

function memoryStorage() {
  const tables = { 'Saved filters': [] };
  return {
    tables,
    async read(tab) { return tables[tab].map((r) => ({ ...r })); },
    async transact(fn) {
      return fn({
        read(tab) { return tables[tab].map((r) => ({ ...r })); },
        append(tab, rows) { tables[tab].push(...rows.map((r) => ({ ...r }))); },
        update(tab, match, patch) { return tables[tab].filter(match).map((r) => { Object.assign(r, patch); return { ...r }; }); },
      });
    },
  };
}

test('saved filters belong to the person who saved them; the same name replaces', async () => {
  const storage = memoryStorage();
  const mine = createSavedFilters(storage, { user: 'office' });
  const other = createSavedFilters(storage, { user: 'someone' });
  await assert.rejects(mine.save({ report: 'feestatus', name: '', filters: [{ key: 'name', value: 'a' }] }), /name/);
  await assert.rejects(mine.save({ report: 'feestatus', name: 'x', filters: [] }), /at least one/);
  await assert.rejects(mine.save({ report: 'nowhere', name: 'x', filters: [{ key: 'name', value: 'a' }] }), /Unknown report/);
  await mine.save({ report: 'feestatus', name: 'Class X pending', filters: [{ key: 'class', value: 'X' }, { key: 'fee', value: 'Pending' }] });
  await mine.save({ report: 'feestatus', name: 'class x pending', filters: [{ key: 'class', value: 'X' }] }); // the same name (any capitals): replaced
  const list = await mine.list('feestatus');
  assert.deepEqual([list.length, list[0].name, list[0].filters], [1, 'class x pending', [{ key: 'class', value: 'X' }]]);
  assert.deepEqual(await other.list('feestatus'), []);
  assert.deepEqual(await mine.list('byvillage'), []);
  await assert.rejects(other.remove(list[0].filter_id), /not found/);
  await mine.remove(list[0].filter_id);
  assert.deepEqual(await mine.list('feestatus'), []);
});
