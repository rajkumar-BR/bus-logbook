// Manage organisations and users (Postgres mode).
//   node --env-file=.env scripts/admin.js <command> [options]
//
//   create-org "Little Flower School" [--short LFS] [--region Kerala] [--id school-001]   (create-school also works)
//   create-user <org-id> <email-or-phone> [--name "Office"] [--role management|staff|security|staff_in_charge|driver] [--bus 01]   asks for the password
//                                                         (default role: management; created users are approved and can log in at once)
//   set-role <email-or-phone> management|staff|security|staff_in_charge|driver
//   approve <org-id>                                      switch on an organisation that signed up and paid
//   suspend <org-id>                                      block an organisation (its users can still log in to see why)
//   set-password <email>                                  asks for the new password; signs the user out everywhere
//   disable-user <email> | enable-user <email>
//   list                                                  organisations (waiting ones first) and users

import readline from 'node:readline';
import { createPostgresStorage } from '../src/storage/postgres.js';
import { createAccounts, orgStatus } from '../src/accounts.js';

const [command, ...rest] = process.argv.slice(2);
const positional = [];
const flags = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
  else positional.push(rest[i]);
}

const usage = () => {
  console.error('Commands: create-org, create-user, set-role, approve, suspend, set-password, disable-user, enable-user, list.\nSee the top of scripts/admin.js.');
  process.exit(1);
};

// One readline session serves both prompts, so piped input works as well as typing.
let rl = null;
const lines = [];
const waiting = [];
function askPassword(label) {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    rl._writeToOutput = () => {}; // hide what is typed; the labels are printed below
    rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
    rl.on('close', () => { while (waiting.length) waiting.shift()(''); });
  }
  process.stdout.write(label);
  return new Promise((resolve) => {
    if (lines.length) resolve(lines.shift());
    else waiting.push(resolve);
  }).then((answer) => { process.stdout.write('\n'); return answer; });
}

async function newPassword() {
  const first = await askPassword('Password (at least 8 characters): ');
  const again = await askPassword('Type it again: ');
  rl?.close();
  if (first !== again) throw new Error('The two passwords are different.');
  return first;
}

const storage = createPostgresStorage(process.env);
const accounts = createAccounts(storage);

try {
  await storage.init();
  await accounts.init();

  if (command === 'create-org' || command === 'create-school') {
    const id = await accounts.createSchool({ name: positional[0], shortName: flags.short, region: flags.region, id: flags.id });
    console.log(`Created ${id}. Next: node --env-file=.env scripts/admin.js create-user ${id} <email>`);
  } else if (command === 'create-user') {
    const [schoolId, who] = positional; // an email address, or a phone number
    if (!schoolId || !who) usage();
    const role = flags.role || 'management';
    const isEmail = who.includes('@');
    await accounts.createUser({ schoolId, email: isEmail ? who : '', phone: isEmail ? '' : who, name: flags.name, role, busNo: flags.bus, password: await newPassword() });
    console.log(`${isEmail ? who.toLowerCase() : who} (${role}) can now sign in and see ${schoolId}.`);
  } else if (command === 'set-role') {
    const [who, role] = positional;
    if (!who || !role) usage();
    await accounts.setRole(who, role);
    console.log(`${who} is now ${role}.`);
  } else if (command === 'set-password') {
    if (!positional[0]) usage();
    await accounts.setPassword(positional[0], await newPassword());
    console.log('Password changed. The user was signed out everywhere.');
  } else if (command === 'approve' || command === 'suspend') {
    if (!positional[0]) usage();
    await accounts.setStatus(positional[0], command === 'approve' ? 'approved' : 'suspended');
    console.log(`${positional[0]} ${command === 'approve' ? 'approved. Its users can use the app now' : 'suspended. Its users are blocked immediately'}.`);
  } else if (command === 'disable-user' || command === 'enable-user') {
    if (!positional[0]) usage();
    await accounts.setActive(positional[0], command === 'enable-user');
    console.log(`${positional[0].toLowerCase()} ${command === 'enable-user' ? 'enabled' : 'disabled'}.`);
  } else if (command === 'list') {
    const users = await accounts.listUsers();
    const rank = { pending: 0, suspended: 1 };
    const schools = (await accounts.listSchools()).sort((a, b) => (rank[orgStatus(a.status)] ?? 2) - (rank[orgStatus(b.status)] ?? 2) || a.school_id.localeCompare(b.school_id));
    for (const s of schools) {
      const status = orgStatus(s.status);
      const tag = status === 'pending' ? '   <-- WAITING FOR APPROVAL' : status === 'suspended' ? '   (suspended)' : '';
      console.log(`${s.school_id}  ${s.school_name}${s.created_at ? `  [signed up ${s.created_at}]` : ''}${tag}`);
      for (const u of users.filter((x) => x.school_id === s.school_id)) console.log(`    ${[u.email, u.phone].filter(Boolean).join(' / ')}  [${u.role || 'management'}${u.bus_no ? `, bus ${u.bus_no}` : ''}]${u.approved === false ? '  (waiting for approval)' : ''}${u.active ? '' : '  (disabled)'}${u.name ? `  ${u.name}` : ''}`);
    }
  } else {
    usage();
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
} finally {
  await storage.close();
}
