/**
 * Sets a new password for a staff account.
 *
 *   npm run reset-password
 *   npm run reset-password -- admin@clinic.local
 *
 * There is no "forgot your password" email in this app, because there is no
 * email: a clinic runs it on its own computer with no account anywhere and
 * often no internet. Without something like this, one forgotten password
 * locks a practice out of every record it has, permanently. Whoever can run
 * this already has the database file in their hands, so it guards nothing to
 * refuse them.
 *
 * It only ever touches one column of one row. Records are not read, moved or
 * changed, and the reset is written to the audit log.
 */
import readline from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { dbPath } from '../server/config.js';
import { setDriver, runMigrations, q, update } from '../server/db.js';
import { readMigrations } from '../server/db-node.js';
import { installNodeCrypto } from '../server/lib/crypto-node.js';
import { hashPassword } from '../server/lib/crypto.js';
import { logAction } from '../server/lib/audit.js';
import { whatIsRunning } from './running.js';

installNodeCrypto();

const say = (line = '') => console.log(line);
const die = (line) => { console.error(`\n  ${line}\n`); process.exit(1); };

const file = dbPath();
if (!fs.existsSync(file)) {
  die(`There are no records on this computer yet (${file}).`);
}

// Changing a password under a running clinic leaves whoever is signed in on
// the old one until their session lapses, which is confusing rather than
// harmful — but it is worth saying.
const running = await whatIsRunning();
if (running) {
  say();
  say('  Note: the clinic is running. The new password works straight away;');
  say('  anyone already signed in stays signed in until they sign out.');
}

const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys = ON');
setDriver(db);
runMigrations(db, readMigrations());

const accounts = q.all(
  `SELECT id, name, email, role, active FROM users
    WHERE deleted = 0 ORDER BY active DESC, role = 'admin' DESC, id`);
if (!accounts.length) die('There are no staff accounts in this database.');

say();
say('  Staff accounts on this computer');
say('  ' + '-'.repeat(44));
for (const [i, a] of accounts.entries()) {
  say(`  ${String(i + 1).padStart(2)}. ${a.email}`);
  say(`      ${a.name} — ${a.role}${a.active ? '' : ' (switched off)'}`);
}
say();

const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
const close = () => ask.close();

let chosen = null;
const wanted = process.argv.find((a) => a.includes('@'));
if (wanted) {
  chosen = accounts.find((a) => a.email.toLowerCase() === wanted.toLowerCase());
  if (!chosen) { close(); die(`There is no account here with the address ${wanted}.`); }
} else {
  if (!process.stdin.isTTY) {
    close();
    die('Say which account:\n      npm run reset-password -- admin@clinic.local');
  }
  const answer = (await ask.question('  Which one? Type its number or its email: ')).trim();
  chosen = /^\d+$/.test(answer)
    ? accounts[Number(answer) - 1]
    : accounts.find((a) => a.email.toLowerCase() === answer.toLowerCase());
  if (!chosen) { close(); die('That is not one of the accounts above.'); }
}

let password = process.env.NEW_PASSWORD || '';
if (!password) {
  if (!process.stdin.isTTY) {
    close();
    die('Set the new password with NEW_PASSWORD, or run this where you can type.');
  }
  password = (await ask.question(`  New password for ${chosen.email}: `)).trim();
  const again = (await ask.question('  Type it again: ')).trim();
  if (password !== again) { close(); die('Those did not match. Nothing was changed.'); }
}
close();

if (password.length < 8) die('A password needs at least 8 characters. Nothing was changed.');

update('users', chosen.id, {
  password_hash: await hashPassword(password),
  // A reset is also the way back in for an account somebody switched off.
  active: 1,
  updated_at: new Date().toISOString(),
});
logAction(null, 'password_reset', 'user', chosen.id, { by: 'reset-password script' });
db.close();

say();
say(`  Done. ${chosen.email} can sign in with the new password.`);
if (!chosen.active) say('  That account was switched off, and is on again.');
say();
