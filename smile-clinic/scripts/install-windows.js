/**
 * Installing the clinic on a Windows PC, once Node.js is there.
 *
 *   node scripts/install-windows.js            install, start, open it
 *   node scripts/install-windows.js --here     install without copying anywhere
 *
 * "Install on Windows.cmd" runs this. The batch file's whole job is to find a
 * Node that works and hand over; everything that makes a decision is here,
 * where it can be tested on any machine.
 *
 * What it does, and why each part earns its place:
 *
 *   - Copies the app out of wherever the zip was opened and into
 *     %LOCALAPPDATA%\Smile Clinic. A clinic left running from the Downloads
 *     folder is the worst failure this app has: Windows hands some archive
 *     openers a temporary copy, so the records are written somewhere that is
 *     swept away, and the first anybody knows of it is an empty patient list.
 *     Nothing is installed system-wide and no administrator is needed.
 *   - Never touches an existing data folder. Running it twice is an upgrade,
 *     not a reset.
 *   - Puts a launcher on the Desktop and in the Start menu, because a folder
 *     under AppData is not somewhere anybody will go looking.
 *   - Starts it on login, so the clinic is up before anybody asks for it.
 *   - Prints the address the phones need, and the one-time password, before
 *     the window closes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROOT, SHOW_AND_WAIT, startServer, openBrowser, enableAutostart, firstRunNotice,
} from './windows.js';
import { whatIsRunning, waitForHealth } from './running.js';
import { localAddresses } from '../server/lib/network.js';

const say = (line = '') => console.log(line);

/** Carried to the new copy, or not. */
export const SKIP = new Set([
  'node_modules', '.git', '.github', 'logs', 'backups', 'tests',
  '.gitignore', '.gitattributes', '.dockerignore', 'Dockerfile', 'docker-compose.yml',
]);

/**
 * The records are the one thing never copied over an existing copy.
 *
 * `data` holds the clinic. Overwriting it with the empty one out of a fresh
 * zip would replace every patient with nothing, which is not an upgrade.
 */
export const NEVER_OVERWRITE = new Set(['data']);

/** Where a per-user install goes: no administrator, and not in Downloads. */
export function installFolder(env = process.env) {
  const base = env.LOCALAPPDATA || env.APPDATA
    || (env.USERPROFILE ? path.join(env.USERPROFILE, 'AppData', 'Local') : null)
    || env.HOME;
  if (!base) return null;
  return path.join(base, 'Smile Clinic');
}

/**
 * Whether this copy is already the installed one.
 *
 * Re-running the installer from inside the install folder must not try to
 * copy the folder into itself.
 */
export function alreadyInstalled(from, to) {
  if (!to) return false;
  const a = path.resolve(from).toLowerCase();
  const b = path.resolve(to).toLowerCase();
  return a === b;
}

/** Whether `child` sits inside `parent`, so a copy would eat its own tail. */
export function isInside(child, parent) {
  const a = path.resolve(parent).toLowerCase() + path.sep;
  const b = path.resolve(child).toLowerCase() + path.sep;
  return b.startsWith(a);
}

/**
 * Copies the app, leaving the records alone.
 *
 * Returns what it did, so the screen can say "installed" or "updated" rather
 * than guessing.
 */
export function copyApp(from, to, { skip = SKIP, keep = NEVER_OVERWRITE } = {}) {
  if (isInside(to, from) && !alreadyInstalled(from, to)) {
    throw new Error('The install folder is inside the app folder, which would copy '
      + 'the app into itself. Move the app somewhere else first.');
  }
  const existed = fs.existsSync(path.join(to, 'server', 'index.js'));
  const kept = [];
  fs.mkdirSync(to, { recursive: true });

  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (keep.has(entry.name) && fs.existsSync(target)) {
      kept.push(entry.name);
      continue;
    }
    fs.cpSync(source, target, { recursive: true, force: true });
  }
  return { upgraded: existed, kept };
}

/**
 * A launcher anybody can find.
 *
 * A .cmd rather than a shortcut: a .lnk has to be built through a COM object
 * from PowerShell, and the quoting broke on an apostrophe in a name like
 * O'Brien. This is a file a person can open and read.
 */
export function launcher(root) {
  return [
    '@echo off',
    'rem  Opens Smile Clinic. Made by the installer; safe to delete.',
    `cd /d "${root}" || exit /b 1`,
    'node --no-warnings scripts\\windows.js start',
    'if errorlevel 1 pause',
    '',
  ].join('\r\n');
}

/** The Desktop and the Start menu, as far as each exists on this computer. */
export function launcherTargets(env = process.env) {
  const places = [];
  if (env.USERPROFILE) places.push(path.join(env.USERPROFILE, 'Desktop'));
  if (env.APPDATA) {
    places.push(path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  }
  return places.filter((dir) => fs.existsSync(dir))
    .map((dir) => path.join(dir, 'Smile Clinic.cmd'));
}

export function writeLaunchers(root, env = process.env) {
  const written = [];
  for (const target of launcherTargets(env)) {
    try {
      fs.writeFileSync(target, launcher(root));
      written.push(target);
    } catch {
      // A locked Desktop folder is not a reason to fail the install.
    }
  }
  return written;
}

async function run(argv = process.argv.slice(2)) {
  const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const port = Number(process.env.PORT || 4000);

  say();
  say('  Smile Clinic — installing on this computer');
  say('  ' + '-'.repeat(44));
  say();

  if (!fs.existsSync(path.join(here, 'server', 'index.js'))) {
    say('  This is not the app folder, so there is nothing to install.');
    say();
    say('  If you opened the zip by double-clicking it, Windows only showed');
    say('  you what is inside. Right-click the zip, choose "Extract All...",');
    say('  and run this again from the folder it makes.');
    say();
    return 1;
  }

  // ---- where it is going to live -----------------------------------------
  let root = here;
  const wanted = installFolder();
  const copyIt = !argv.includes('--here') && wanted && !alreadyInstalled(here, wanted);

  if (copyIt) {
    say(`  Copying the app to ${wanted}`);
    say('  (not Downloads — Windows can sweep that away, records and all)');
    try {
      const { upgraded, kept } = copyApp(here, wanted);
      root = wanted;
      say(upgraded ? '  Updated the copy that was already there.' : '  Copied.');
      if (kept.length) say(`  Left the existing records alone (${kept.join(', ')}).`);
    } catch (err) {
      say();
      say(`  The copy did not work: ${err.message}`);
      say('  Carrying on from where the app is now.');
      root = here;
    }
  } else if (wanted && alreadyInstalled(here, wanted)) {
    say('  Already installed here. Checking everything over.');
  }
  say();

  // ---- the ways in --------------------------------------------------------
  const shortcuts = writeLaunchers(root);
  if (shortcuts.length) {
    say('  Put "Smile Clinic" on:');
    for (const target of shortcuts) say(`    ${path.dirname(target)}`);
  } else {
    say('  To open it later, double-click "Start Smile Clinic" in '
      + path.join(root, 'windows'));
  }

  try {
    enableAutostart({ root });
    say('  It will start by itself whenever this computer is switched on.');
  } catch (err) {
    say(`  Could not set it to start by itself: ${err.message}`);
  }
  say();

  // ---- start it ----------------------------------------------------------
  const already = await whatIsRunning(port);
  let firstRun = null;
  if (already) {
    say(`  Already running — version ${already.version}.`);
  } else {
    say('  Starting it...');
    const logWas = (() => {
      try { return fs.statSync(path.join(root, 'logs', 'clinic.log')).size; } catch { return 0; }
    })();
    startServer({ root, port });
    const version = await waitForHealth(port, 40);
    if (!version) {
      say();
      say('  It did not answer. The end of the log:');
      say();
      try {
        const log = fs.readFileSync(path.join(root, 'logs', 'clinic.log'), 'utf8');
        say(log.split('\n').slice(-20).join('\n'));
      } catch {
        say('  (no log at all, so it did not get far enough to write one)');
      }
      return 1;
    }
    say(`  Running — version ${version}.`);
    firstRun = firstRunNotice(logWas, root);
  }
  say();

  // ---- how to reach it ----------------------------------------------------
  say('  ' + '='.repeat(56));
  say(`  On this computer:   http://localhost:${port}`);
  for (const found of localAddresses(port).addresses || []) {
    say(`  On phones:          ${found.url}   (${found.label})`);
  }
  say('  ' + '='.repeat(56));
  say();
  say('  To put the phones on this clinic: Settings → Devices → Add a device');
  say('  here, then on each phone Settings → Clinic, and type that address');
  say('  and the code.');
  say();

  openBrowser(`http://localhost:${port}`);

  if (firstRun) {
    say('  ' + '='.repeat(56));
    for (const line of firstRun.split('\n')) say('  ' + line.trim());
    say('  ' + '='.repeat(56));
    say();
    say('  Write that password down before closing this window.');
    say('  It is never shown again.');
    say();
    return SHOW_AND_WAIT;
  }
  return 0;
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(await run());

export { run, ROOT };
