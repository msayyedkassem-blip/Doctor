/**
 * Builds the zip a clinic actually downloads.
 *
 *   node scripts/package-windows.js                 -> dist/Smile Clinic 2.11.0 (Windows).zip
 *   node scripts/package-windows.js --out somewhere
 *
 * The repository is a repository: eighteen things at the top level, most of
 * them meaningless to a dentist — a Dockerfile, a test suite, an Android
 * build, four dotfiles and a README written for programmers. Handing that
 * over and saying "double-click Install on Windows" means finding one file
 * among sixteen, and the first impression of the app is a folder nobody can
 * make sense of.
 *
 * What comes out of here has three things in it:
 *
 *     Install on Windows.cmd     the one thing to double-click
 *     Read me first.txt          twelve lines
 *     app\                       everything else, out of the way
 *
 * Nothing is rewritten on the way: the files inside app\ are the files that
 * were tested. This only decides what travels and what does not.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What a clinic needs to run. Everything else stays behind. */
export const SHIP = [
  'server', 'public', 'scripts', 'windows', 'package.json', 'LICENSE',
];

/**
 * Left out on purpose, with the reason, because the next person to read this
 * will wonder about each one.
 */
export const LEAVE_BEHIND = {
  tests: 'a clinic does not run the test suite',
  android: 'the phone app is delivered as an APK, not as source',
  Dockerfile: 'not how a clinic on Windows runs it',
  'docker-compose.yml': 'the same',
  '.dockerignore': 'the same',
  '.env.example': 'every setting that matters has a sensible default',
  '.gitattributes': 'belongs to the repository, not the app',
  '.gitignore': 'the same',
  'README.md': 'written for programmers; "Read me first" is the clinic version',
  data: 'the clinic\'s own records — never shipped',
  logs: 'nothing to carry',
  backups: 'the same',
  node_modules: 'there are no dependencies to carry',
  dist: 'where this writes to',
};

export const READ_ME = [
  'Smile Clinic',
  '============',
  '',
  'To install it on this computer:',
  '',
  '   Double-click "Install on Windows".',
  '',
  'That is all. It checks what it needs, puts the app somewhere safe,',
  'puts Smile Clinic on your Desktop, and opens it.',
  '',
  'The first time, it shows an administrator password and waits.',
  'Write that password down - it is shown once.',
  '',
  'If the window closes straight away, you are probably still inside',
  'the zip. Go back, right-click it, choose "Extract All...", and open',
  'the folder it makes.',
  '',
  'Everything else lives in the "app" folder. You should not need it.',
  '',
];

/** The contents of the zip, as paths relative to its root. */
export function layout(root = ROOT, ship = SHIP) {
  const files = [['Install on Windows.cmd', path.join(root, 'Install on Windows.cmd')]];
  for (const name of ship) {
    const source = path.join(root, name);
    if (!fs.existsSync(source)) throw new Error(`${name} is missing — nothing to package`);
    files.push([path.posix.join('app', name), source]);
  }
  return files;
}

export function version(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
}

/**
 * Plain, lowercase, hyphenated — no spaces and no brackets.
 *
 * The name has to survive a browser, a phone, a chat app and a Downloads
 * folder without any of them deciding to rewrite it. A space or a bracket
 * invites exactly that, and a name that arrives without its .zip on the end
 * leaves Windows with nothing to open it with. The folder inside the archive
 * is still "Smile Clinic", which is the part anybody reads.
 */
export function zipName(root = ROOT) {
  return `smile-clinic-${version(root)}-windows.zip`;
}

/**
 * Lays the zip out in a staging folder first.
 *
 * Returns the folder, so a test can look at exactly what is about to be
 * zipped rather than at a zip.
 */
export function stage(into, root = ROOT, ship = SHIP) {
  const top = path.join(into, 'Smile Clinic');
  fs.rmSync(top, { recursive: true, force: true });
  fs.mkdirSync(top, { recursive: true });

  for (const [inside, source] of layout(root, ship)) {
    const target = path.join(top, inside);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true });
  }
  // Notepad on an older Windows shows a file with Unix endings as one long line.
  fs.writeFileSync(path.join(top, 'Read me first.txt'), READ_ME.join('\r\n'));

  // Records, logs and a licence key can be sitting in a working copy; none of
  // them may travel, whatever happens above.
  for (const never of ['data', 'logs', 'backups', 'node_modules', '.licence-key']) {
    fs.rmSync(path.join(top, 'app', never), { recursive: true, force: true });
  }
  return top;
}

function build(outDir) {
  const out = path.resolve(outDir || path.join(ROOT, 'dist'));
  const work = fs.mkdtempSync(path.join(out, '.staging-'));
  fs.mkdirSync(out, { recursive: true });

  try {
    stage(work);
    const zip = path.join(out, zipName());
    fs.rmSync(zip, { force: true });
    const run = spawnSync('zip', ['-r', '-q', '-X', zip, 'Smile Clinic'], { cwd: work });
    if (run.status !== 0) {
      throw new Error(`zip failed: ${run.stderr?.toString() || run.status}`);
    }
    const size = fs.statSync(zip).size;
    console.log(`\n  ${zip}`);
    console.log(`  ${(size / 1024 / 1024).toFixed(1)} MB\n`);
    return zip;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const at = process.argv.indexOf('--out');
  build(at > 0 ? process.argv[at + 1] : null);
}

export { build };
