/**
 * The Windows double-click files, minus the batch.
 *
 * Everything these cover used to live in .cmd files, where it could not be
 * run on anything but a Windows machine — and the version that shipped had a
 * line-continuation bug that would have left "Run at startup" doing nothing
 * at all. It lives in Node now so it can be checked here.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  startupFolder, autostartPath, enableAutostart, disableAutostart, autostartState,
  startupScript, firstRunNotice, STARTUP_FILE,
} from '../scripts/windows.js';
import { versionProblem, sqliteProblem } from '../scripts/node-ok.js';
import {
  installFolder, alreadyInstalled, isInside, copyApp, launcher, launcherTargets,
  writeTools, toolLauncher, TOOLS,
} from '../scripts/install-windows.js';
import {
  stage, layout, zipName, SHIP, LEAVE_BEHIND,
} from '../scripts/package-windows.js';

/** A stand-in for a Windows profile, wherever this happens to be running. */
function fakeWindows(name = 'Hiba') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-win-'));
  return { env: { APPDATA: path.join(home, 'Users', name, 'AppData', 'Roaming') }, home };
}

describe('starting with Windows', () => {
  test('it looks in the folder Windows actually runs things from', () => {
    const { env } = fakeWindows();
    const folder = startupFolder(env);
    assert.match(folder.replace(/\\/g, '/'),
      /AppData\/Roaming\/Microsoft\/Windows\/Start Menu\/Programs\/Startup$/);
    assert.equal(path.basename(autostartPath(env)), STARTUP_FILE);
  });

  test('a profile Windows has not told us about is an error, not a crash', () => {
    assert.equal(startupFolder({}), null);
    assert.equal(autostartPath({}), null);
    assert.throws(() => enableAutostart({ env: {} }), /Startup folder/);
    assert.equal(autostartState({ env: {} }).enabled, false);
  });

  test('turning it on, off, and on again', () => {
    const { env } = fakeWindows();
    assert.equal(autostartState({ env }).enabled, false);

    const written = enableAutostart({ env, root: 'C:\\Users\\Hiba\\Documents\\Smile Clinic' });
    assert.ok(fs.existsSync(written), 'nothing was written to the Startup folder');
    assert.equal(autostartState({ env }).enabled, true);

    // Doing it twice is somebody double-clicking twice, not an error.
    enableAutostart({ env, root: 'C:\\Users\\Hiba\\Documents\\Smile Clinic' });
    assert.equal(autostartState({ env }).enabled, true);

    assert.equal(disableAutostart({ env }), written);
    assert.equal(autostartState({ env }).enabled, false);
    // And turning it off when it is already off says so rather than throwing.
    assert.equal(disableAutostart({ env }), null);
  });

  test('what it writes is a batch file Windows will run', () => {
    const root = 'C:\\Users\\Hiba\\Documents\\Smile Clinic';
    const script = startupScript(root);

    assert.match(script, /^@echo off/, 'it must not echo every line at login');
    assert.ok(script.includes(`cd /d "${root}"`),
      'it has to move to the clinic folder before anything else');
    assert.match(script, /scripts\\windows\.js serve/,
      'at login it starts the clinic quietly');
    assert.ok(!/windows\.js start\b/.test(script),
      'starting at login must not throw a browser window at somebody');

    // Batch needs Windows line endings, and every line must have them.
    const lines = script.split('\n').slice(0, -1);
    assert.deepEqual(lines.filter((l) => !l.endsWith('\r')), [],
      'a line without a carriage return makes the whole file misbehave');
  });

  test('a folder with a space or an apostrophe in it is still fine', () => {
    // The previous version built a PowerShell command by pasting the path into
    // a single-quoted string, so a name like O'Brien broke it.
    for (const root of [
      "C:\\Users\\O'Brien\\Documents\\Smile Clinic",
      'C:\\Users\\Dr Hiba\\My Documents\\Smile Clinic',
      'D:\\عيادة\\Smile Clinic',
    ]) {
      const script = startupScript(root);
      assert.ok(script.includes(`cd /d "${root}"`), `broke on ${root}`);
      // One cd line, so the path cannot have been split across lines.
      assert.equal(script.split('\r\n').filter((l) => l.startsWith('cd /d')).length, 1);
    }
  });
});

describe('the password a new clinic prints once', () => {
  // Started from a double-click there is no terminal, so the server's first-run
  // message goes to the log and nobody sees it — leaving somebody staring at a
  // sign-in screen with credentials they were never given.
  const withLog = (contents) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-log-'));
    fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'logs', 'clinic.log'), contents);
    return root;
  };

  const BANNER = [
    '========================================================',
    '  First run — an administrator account was created:',
    '    email:    admin@clinic.local',
    '    password: kP3nQ7xR',
    '  Change this password after you sign in.',
    '========================================================',
    '',
    'Smile Clinic is running at http://localhost:4000',
  ].join('\n');

  test('it is found and handed back', () => {
    const root = withLog(BANNER);
    const notice = firstRunNotice(0, root);
    assert.ok(notice, 'the first-run message was not found');
    assert.match(notice, /password: kP3nQ7xR/);
    assert.match(notice, /admin@clinic\.local/);
    assert.ok(!notice.includes('===='), 'the rules around it are drawn here instead');
  });

  test('only what this start wrote counts', () => {
    // The clinic has been started a hundred times since; the banner from
    // months ago must not be waved at somebody as though it were new.
    const root = withLog(BANNER);
    const size = fs.statSync(path.join(root, 'logs', 'clinic.log')).size;
    fs.appendFileSync(path.join(root, 'logs', 'clinic.log'),
      '\nSmile Clinic is running at http://localhost:4000\n');
    assert.equal(firstRunNotice(size, root), null);
  });

  test('an ordinary start says nothing', () => {
    const root = withLog('Smile Clinic is running at http://localhost:4000\n');
    assert.equal(firstRunNotice(0, root), null);
  });

  test('no log at all is not a crash', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-nolog-'));
    assert.equal(firstRunNotice(0, root), null);
  });
});

describe('the double-click files', () => {
  const dir = new URL('../windows/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.cmd'));

  test('the ones a clinic needs are all there', () => {
    for (const expected of [
      'Start Smile Clinic.cmd', 'Run at startup.cmd', 'Stop running at startup.cmd',
      'Back up the records.cmd', 'Restore from a backup.cmd',
    ]) {
      assert.ok(files.includes(expected), `${expected} is missing`);
    }
  });

  for (const name of files) {
    test(`${name} is a thin wrapper around tested code`, () => {
      const text = fs.readFileSync(new URL(name, dir), 'utf8');

      // The bug that shipped: joining lines with ^ pasted two quoted strings
      // together with nothing between them. Nothing here continues a line.
      assert.ok(!/\^\r?\n/.test(text),
        'line continuation in batch is how the last version broke');
      assert.ok(!/powershell/i.test(text) || /Get-Content/.test(text),
        'anything beyond reading a log belongs in Node, where it can be tested');

      // Every one must move to the clinic folder first — a .cmd run from
      // Explorer starts in whatever folder Explorer felt like.
      assert.match(text, /cd \/d "%~dp0\.\."/,
        'it must cd to the app folder, and %~dp0 already ends in a backslash');
      assert.match(text, /^@echo off/, 'it should not print itself');

      // Finding *a* node is not the same as finding one that works. Node 22.5
      // to 22.12 have node:sqlite only behind a flag the clinic does not
      // pass, so they start and then die in a log nobody reads.
      if (/\bnode --no-warnings scripts\\windows\.js/.test(text)) {
        assert.match(text, /node-ok\.js/,
          'it runs the clinic without checking this Node can store a record');
      }

      const labels = new Set([...text.matchAll(/^:(\w+)/gm)].map((m) => m[1]));
      for (const [, target] of text.matchAll(/goto (\w+)/g)) {
        assert.ok(labels.has(target), `goto ${target} has no :${target} label`);
      }
    });
  }
});

// ---------- installing it in the first place -------------------------------

describe('whether this computer can run the clinic at all', () => {
  test('a Node too old to have built-in SQLite is rejected', () => {
    // 22.5 to 22.12 are the awkward ones: node:sqlite exists but only behind
    // --experimental-sqlite, which the clinic does not pass. They look modern
    // and fail anyway, which is exactly the case a `where node` check misses.
    for (const old of ['v18.19.0', 'v20.11.1', 'v22.5.0', 'v22.12.0', '22.9.4']) {
      const problem = versionProblem(old);
      assert.ok(problem, `${old} should have been rejected`);
      assert.match(problem, /needs v22\.13\.0 or newer/);
      assert.ok(problem.includes(old.replace(/^v/, '')),
        'it has to say which version this computer has');
    }
  });

  test('the version it was built against, and newer, are accepted', () => {
    for (const fine of ['v22.13.0', 'v22.23.5', 'v23.4.0', 'v24.0.1', 'v30.0.0']) {
      assert.equal(versionProblem(fine), null, `${fine} should have been accepted`);
    }
  });

  test('a version string that makes no sense is a problem, not a pass', () => {
    for (const junk of ['', null, 'banana', 'v']) {
      assert.ok(versionProblem(junk), `${JSON.stringify(junk)} should not pass`);
    }
  });

  test('and it asks SQLite itself, not just the version number', async () => {
    // A Node built without SQLite passes the version check and still cannot
    // store a patient, so the check opens a database to be sure.
    assert.equal(await sqliteProblem(), null);
  });
});

describe('installing on Windows', () => {
  const profile = () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-install-'));
    return {
      home,
      env: {
        LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        USERPROFILE: home,
      },
    };
  };

  test('it installs where no administrator is needed, and not in Downloads', () => {
    const { env } = profile();
    assert.equal(installFolder(env), path.join(env.LOCALAPPDATA, 'Smile Clinic'));
  });

  test('and still finds somewhere on a profile missing LOCALAPPDATA', () => {
    assert.match(installFolder({ APPDATA: '/u/r' }).replace(/\\/g, '/'), /^\/u\/r\//);
    assert.match(installFolder({ USERPROFILE: '/u' }).replace(/\\/g, '/'),
      /^\/u\/AppData\/Local\//);
    assert.equal(installFolder({}), null);
  });

  test('a second run is an upgrade and leaves the records alone', () => {
    const { home } = profile();
    const from = path.join(home, 'zip');
    const to = path.join(home, 'installed');
    fs.mkdirSync(path.join(from, 'server'), { recursive: true });
    fs.mkdirSync(path.join(from, 'data'), { recursive: true });
    fs.writeFileSync(path.join(from, 'server', 'index.js'), 'the new version');
    // A zip that carries an empty data folder: the case that would wipe a
    // clinic if the copy were a plain overwrite.
    fs.writeFileSync(path.join(from, 'data', 'clinic.db'), 'empty');

    const first = copyApp(from, to);
    assert.equal(first.upgraded, false);
    assert.deepEqual(first.kept, []);

    fs.writeFileSync(path.join(to, 'data', 'clinic.db'), '86 patients');
    fs.writeFileSync(path.join(from, 'server', 'index.js'), 'a newer version still');

    const second = copyApp(from, to);
    assert.equal(second.upgraded, true, 'it should know it had been installed');
    assert.deepEqual(second.kept, ['data'], 'the records were not reported as kept');
    assert.equal(fs.readFileSync(path.join(to, 'data', 'clinic.db'), 'utf8'), '86 patients',
      'the installer overwrote the clinic');
    assert.equal(fs.readFileSync(path.join(to, 'server', 'index.js'), 'utf8'),
      'a newer version still', 'the app was not updated');
  });

  test('what a clinic does not need is left behind', () => {
    const { home } = profile();
    const from = path.join(home, 'zip');
    const to = path.join(home, 'installed');
    fs.mkdirSync(path.join(from, 'server'), { recursive: true });
    fs.writeFileSync(path.join(from, 'server', 'index.js'), 'x');
    for (const junk of ['node_modules', 'logs', 'backups', 'tests', '.git']) {
      fs.mkdirSync(path.join(from, junk), { recursive: true });
      fs.writeFileSync(path.join(from, junk, 'thing'), 'x');
    }
    copyApp(from, to);
    for (const junk of ['node_modules', 'logs', 'backups', 'tests', '.git']) {
      assert.equal(fs.existsSync(path.join(to, junk)), false, `${junk} was copied`);
    }
  });

  test('it refuses to copy the app into itself', () => {
    const { home } = profile();
    const from = path.join(home, 'zip');
    fs.mkdirSync(path.join(from, 'server'), { recursive: true });
    fs.writeFileSync(path.join(from, 'server', 'index.js'), 'x');
    assert.throws(() => copyApp(from, path.join(from, 'inside')), /into itself/);
  });

  test('a copy that is already in the right place is recognised', () => {
    assert.equal(alreadyInstalled('/a/b', '/a/b'), true);
    assert.equal(alreadyInstalled('/a/b', '/a/b/c'), false);
    assert.equal(alreadyInstalled('/a/b', null), false);
    assert.equal(isInside('/a/b/c', '/a/b'), true);
    assert.equal(isInside('/a/bb', '/a/b'), false, 'a prefix is not a parent');
  });

  test('the launcher it leaves on the Desktop runs the clinic', () => {
    const text = launcher('C:\\Users\\Hiba\\AppData\\Local\\Smile Clinic');
    assert.match(text, /^@echo off\r\n/, 'a launcher must not print itself');
    assert.ok(text.split('\n').every((line) => line === '' || line.endsWith('\r')),
      'Unix line endings in a .cmd fail by doing nothing at all');
    assert.match(text, /cd \/d "C:\\Users\\Hiba\\AppData\\Local\\Smile Clinic"/,
      'the path must be quoted — "Smile Clinic" has a space in it');
    assert.match(text, /scripts\\windows\.js start/);
  });

  test('it only writes launchers where the folder exists', () => {
    const { home, env } = profile();
    assert.deepEqual(launcherTargets(env), [], 'a profile with no Desktop yet');
    fs.mkdirSync(path.join(home, 'Desktop'), { recursive: true });
    assert.deepEqual(launcherTargets(env),
      [path.join(home, 'Desktop', 'Smile Clinic.cmd')]);
  });
});

describe('the file somebody double-clicks to install it', () => {
  const file = new URL('../Install on Windows.cmd', import.meta.url);
  const text = fs.readFileSync(file, 'utf8');

  test('it is where somebody opening the folder will see it', () => {
    assert.ok(fs.existsSync(file), 'the installer is not at the top of the app folder');
  });

  test('every line ends the way Windows needs', () => {
    assert.ok(text.split('\n').every((line) => line === '' || line.endsWith('\r')),
      'a .cmd with Unix line endings opens a window and closes it again');
  });

  test('nothing continues a line', () => {
    // The bug that shipped once already: ^ at the end of a batch line.
    assert.ok(!/\^\r?\n/.test(text), 'line continuation is how the last one broke');
  });

  test('every goto has somewhere to go', () => {
    // A goto to a label that does not exist does not fail: batch runs on to
    // the end of the file and the window shuts with nothing said.
    const labels = new Set([...text.matchAll(/^:(\w+)/gm)].map((m) => m[1]));
    for (const [, target] of text.matchAll(/goto (\w+)/g)) {
      assert.ok(labels.has(target), `goto ${target} has no :${target} label`);
    }
  });

  test('it runs only scripts that are actually there', () => {
    for (const [, script] of text.matchAll(/scripts\\([\w-]+\.js)/g)) {
      assert.ok(fs.existsSync(new URL(`../scripts/${script}`, import.meta.url)),
        `it runs scripts\\${script}, which does not exist`);
    }
  });

  test('it checks the Node it found can do the job', () => {
    assert.match(text, /node-ok\.js/,
      'without this it starts the clinic on a Node that cannot store a record');
    assert.match(text, /if errorlevel 1 goto needsnode/);
  });

  test('and always leaves a way forward if it cannot install Node itself', () => {
    assert.match(text, /nodejs\.org/, 'there must be a link to do it by hand');
    assert.match(text, /winget/, 'it should offer to do it for them first');
    assert.match(text, /Extract All/,
      'running it from inside the zip is the commonest way this goes wrong');
  });

  test('it waits before closing, so a message can be read', () => {
    assert.match(text, /^pause/m);
  });
});

describe('the zip a clinic downloads', () => {
  const staged = () => {
    const into = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-zip-'));
    return { into, top: stage(into) };
  };

  test('three things at the top, not eighteen', () => {
    // The whole point: a dentist opening the folder sees one thing to click,
    // one thing to read, and one folder to ignore. The repository's own top
    // level has a Dockerfile, a test suite and four dotfiles in it.
    const { top } = staged();
    assert.deepEqual(fs.readdirSync(top).sort(),
      ['Install on Windows.cmd', 'Read me first.txt', 'app']);
  });

  test('what the clinic needs is in there', () => {
    const { top } = staged();
    for (const needed of [
      'app/server/index.js',
      'app/public/index.html',
      'app/scripts/install-windows.js',
      'app/scripts/node-ok.js',
      'app/windows/Start Smile Clinic.cmd',
      // type:module and the version number both live here; without it every
      // import in the app fails.
      'app/package.json',
      'app/LICENSE',
    ]) {
      assert.ok(fs.existsSync(path.join(top, needed)), `${needed} did not travel`);
    }
  });

  test('and nothing a clinic has no use for', () => {
    const { top } = staged();
    for (const name of Object.keys(LEAVE_BEHIND)) {
      assert.equal(fs.existsSync(path.join(top, 'app', name)), false,
        `${name} travelled, and the reason it should not is: ${LEAVE_BEHIND[name]}`);
      assert.equal(fs.existsSync(path.join(top, name)), false, `${name} is at the top level`);
    }
  });

  test('records, logs and a licence key can never travel', () => {
    // A working copy that has been used has all three sitting in it. Shipping
    // somebody else's patients would be the worst bug in the project.
    const into = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-zip-'));
    const fake = path.join(into, 'checkout');
    for (const dir of ['server', 'public', 'scripts', 'windows', 'data', 'logs', 'backups']) {
      fs.mkdirSync(path.join(fake, dir), { recursive: true });
      fs.writeFileSync(path.join(fake, dir, 'thing'), 'x');
    }
    fs.writeFileSync(path.join(fake, 'package.json'), '{"version":"9.9.9"}');
    fs.writeFileSync(path.join(fake, 'LICENSE'), 'x');
    fs.writeFileSync(path.join(fake, '.licence-key'), 'secret');
    fs.writeFileSync(path.join(fake, 'Install on Windows.cmd'), '@echo off');

    // Named in SHIP on purpose: the guard has to hold even if someone adds
    // one of these to the list by accident.
    const top = stage(into, fake, [...SHIP, 'data', 'logs', 'backups']);
    for (const never of ['data', 'logs', 'backups', '.licence-key']) {
      assert.equal(fs.existsSync(path.join(top, 'app', never)), false,
        `${never} would have been shipped to a clinic`);
    }
  });

  test('the file to read is readable on Windows', () => {
    const { top } = staged();
    const text = fs.readFileSync(path.join(top, 'Read me first.txt'), 'utf8');
    assert.ok(text.split('\n').every((line) => line === '' || line.endsWith('\r')),
      'Notepad shows a file with Unix endings as one unbroken line');
    assert.match(text, /Install on Windows/, 'it must say what to double-click');
    assert.match(text, /Extract All/, 'and what to do if they are still inside the zip');
    assert.ok(text.split('\n').length < 30, 'nobody reads a long one');
  });

  test('the zip is named after the version, plainly', () => {
    // No spaces, no brackets: the name has to get through a browser, a phone
    // and a chat app without being rewritten, and a name that loses its .zip
    // leaves Windows with nothing to open it with.
    assert.match(zipName(), /^smile-clinic-\d+\.\d+\.\d+-windows\.zip$/);
    assert.ok(!/[\s()]/.test(zipName()), 'a space or a bracket invites mangling');
  });

  test('packaging fails loudly if something it needs has moved', () => {
    const into = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-zip-'));
    assert.throws(() => layout(into), /missing/);
  });
});

describe('the Start menu it leaves behind', () => {
  test('one folder with the jobs a clinic does on a bad day', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-tools-'));
    const env = {
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      USERPROFILE: home,
    };
    const programs = path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    fs.mkdirSync(programs, { recursive: true });

    const folder = writeTools('C:\\Users\\Hiba\\AppData\\Local\\Smile Clinic', env);
    assert.equal(folder, path.join(programs, 'Smile Clinic'));
    assert.deepEqual(fs.readdirSync(folder).sort(), [
      'Back up the records.cmd', 'Reset a password.cmd', 'Restore from a backup.cmd',
      'Smile Clinic.cmd', 'Stop starting with Windows.cmd',
    ]);
  });

  test('and every one of them runs a file the app really has', () => {
    for (const [, file] of TOOLS) {
      assert.ok(fs.existsSync(new URL(`../windows/${file}`, import.meta.url)),
        `the Start menu would offer "${file}", which does not exist`);
    }
  });

  test('a profile with no Start menu is not a failed install', () => {
    assert.equal(writeTools('C:\\x', {}), null);
  });

  test('the tool launcher quotes a path with a space in it', () => {
    const text = toolLauncher('C:\\Program Files\\Smile Clinic', 'Reset a password.cmd');
    assert.match(text, /call "C:\\Program Files\\Smile Clinic\\windows\\Reset a password\.cmd"/);
    assert.ok(text.split('\n').every((line) => line === '' || line.endsWith('\r')));
  });
});

describe('finding the app from the installer', () => {
  const text = fs.readFileSync(new URL('../Install on Windows.cmd', import.meta.url), 'utf8');

  test('it looks in app\\ first, because that is where the zip puts it', () => {
    assert.match(text, /set "APP=%~dp0app"/);
    assert.match(text, /if exist "%APP%\\server\\index\.js" goto gotapp/);
  });

  test('and still works in a checkout, where the app is right there', () => {
    assert.match(text, /set "APP=%~dp0\."/);
  });

  test('and says so plainly when it cannot find it at all', () => {
    assert.match(text, /goto notheapp/);
    assert.match(text, /^:notheapp/m);
  });
});
