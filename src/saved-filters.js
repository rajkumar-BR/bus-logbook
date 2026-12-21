// Filters a user has saved on a report, by name. They belong to the person who saved them.

import { randomUUID } from 'node:crypto';
import { UserError } from './ai.js';

const REPORTS = ['feestatus', 'byvillage'];

export function createSavedFilters(storage, { user = '', now = () => new Date() } = {}) {
  const mine = (rows, report) => rows.filter((r) => r.record_status !== 'Removed' && r.owner === user && r.report === report);

  async function list(report) {
    if (!REPORTS.includes(report)) throw new UserError('Unknown report.');
    return (await storage.read('Saved filters')).filter((r) => r.record_status !== 'Removed' && r.owner === user && r.report === report)
      .map((r) => { let filters = []; try { filters = JSON.parse(r.filters || '[]'); } catch { /* an unreadable one is shown empty */ } return { filter_id: r.filter_id, name: r.name, filters }; })
      .sort((a, z) => a.name.localeCompare(z.name));
  }
  // Saves a set of filters under a name; the same name replaces the earlier one.
  async function save({ report, name, filters } = {}) {
    if (!REPORTS.includes(report)) throw new UserError('Unknown report.');
    const n = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!n) throw new UserError('Give the filters a name.');
    const clean = (Array.isArray(filters) ? filters : []).filter((f) => f && typeof f.key === 'string').slice(0, 20);
    if (!clean.length) throw new UserError('Choose at least one filter to save.');
    const stamp = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return storage.transact((tx) => {
      const cur = mine(tx.read('Saved filters'), report).find((r) => r.name.toLowerCase() === n.toLowerCase());
      if (cur) { tx.update('Saved filters', (r) => r.filter_id === cur.filter_id, { name: n, filters: JSON.stringify(clean), created_at: stamp }); return { filter_id: cur.filter_id, name: n }; }
      const filter_id = `FL-${randomUUID().slice(0, 8)}`;
      tx.append('Saved filters', [{ filter_id, report, name: n, filters: JSON.stringify(clean), owner: user, record_status: 'Active', created_at: stamp }]);
      return { filter_id, name: n };
    });
  }
  async function remove(filterId) {
    return storage.transact((tx) => {
      const cur = tx.read('Saved filters').find((r) => r.filter_id === filterId && r.record_status !== 'Removed' && r.owner === user);
      if (!cur) throw new UserError('That saved filter was not found.', 404);
      tx.update('Saved filters', (r) => r.filter_id === filterId, { record_status: 'Removed' });
      return { removed: 1 };
    });
  }
  return { list, save, remove };
}
