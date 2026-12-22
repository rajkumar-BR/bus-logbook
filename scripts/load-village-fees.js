// One-time load of "bus fees 26-27.csv": the fee of each village for Term I, II and III.
//   node --env-file=.env scripts/load-village-fees.js <org-id> [--commit]
// A village of the file is linked to the students' village by its name (letters and digits only). Villages with no students are listed and left out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createService } from '../src/service.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const orgId = process.argv[2];
const commit = process.argv.includes('--commit');
if (!orgId) { console.error('Usage: node --env-file=.env scripts/load-village-fees.js <org-id> [--commit]'); process.exit(1); }
// the file's spelling -> how the students' villages are spelt (several when the village is split in the student list)
const ALIAS = { 'M. R palaiyam': ['M.R.Palayam'], Maniyankurichi: ['Maniyagukuruchi'], Mavalingai: ['Mavilangai'], Peragambi: ['Perahambi'], Edumalai: ['Edhumalai'], Thennur: ['Thenur'], Nadhakadu: ['Nathakadu'], 'Pudhu ammapalaiyam': ['Puduammapalayam'], Echampatti: ['Eachampatti'], Viralipatti: ['Viralipatti', 'Viralipatti New', 'Viralipatti Old'], Ammapalaiyam: ['Ammapalayam'], Koothanur: ['Kothanur'], Pudhukurichi: ['Puthukuruchi'], Karai: ['Kaarai'], Thampirampatti: ['Thambiranpatti'], Sriperampudhur: ['Sripurampudhur'], Naarnamangalm: ['Naarnamangalam'], Nakkaselam: ['Nakkasalem'], Velur: ['Velur', 'Velur New', 'Velur Old'] };
const key = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const rows = fs.readFileSync(path.join(root, 'data', 'Bus documents', 'bus fees 26-27.csv'), 'utf8').split(/\r?\n/).map((l) => l.split(','))
  .filter((c) => /^\d+$/.test(c[0].trim()) && c[1].trim() && Number(c[2]) > 0).map((c) => ({ village: c[1].trim(), t: [Number(c[2]), Number(c[3]), Number(c[4])] }));
const storage = createPostgresStorage(process.env);
await storage.init();
const service = createService(storage.forSchool(orgId), { user: 'data load' });
const { villages } = await service.getVillageFees();
const have = new Map(villages.map((v) => [v.key, v]));
let set = 0, same = 0;
const missing = [];
const used = new Set();
for (const r of rows) {
  const names = ALIAS[r.village] || [r.village];
  const hits = names.map((n) => have.get(key(n))).filter(Boolean);
  if (!hits.length) { missing.push(r.village); continue; }
  for (const v of hits) {
    used.add(v.key);
    if ([v.term1_fee, v.term2_fee, v.term3_fee].every((x, i) => x === r.t[i])) { same++; continue; }
    console.log(`${r.village} -> ${v.village}: ${[v.term1_fee, v.term2_fee, v.term3_fee].map((x) => x || '—').join('/')} -> ${r.t.join('/')}${v.special_fee ? ` (special ${v.special_fee} kept)` : ''}`);
    if (commit) await service.setVillageFee({ village_key: v.key, term1_fee: r.t[0], term2_fee: r.t[1], term3_fee: r.t[2], special_fee: v.special_fee });
    set++;
  }
}
console.log(`\n${rows.length} villages in the file: ${set} village entries ${commit ? 'saved' : 'to save'}, ${same} already the same, ${missing.length} not among the students' villages: ${missing.join(', ') || '—'}`);
console.log(`Students' villages not in the file: ${villages.filter((v) => !used.has(v.key)).map((v) => `${v.village} (${v.students}${v.term_fee ? `, has ${v.term_fee}` : ''})`).join(', ') || '—'}`);
process.exit(0);
