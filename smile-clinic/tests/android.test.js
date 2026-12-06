/**
 * The few things the Android app must do for the web app to work at all.
 *
 * A WebView is not a browser. Several ordinary things the page does — opening
 * a file chooser, saving a download — do nothing whatsoever unless the app
 * that hosts the WebView implements them, and they fail by being silently
 * swallowed rather than by raising anything. Each one below was shipped
 * broken at least once, with no sign of it anywhere but a person's phone.
 *
 * These read the Java as text. That is a weak test of behaviour and a strong
 * test of presence, and presence is exactly what went missing.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const activity = fs.readFileSync(
  new URL('../android/java/com/smileclinic/app/MainActivity.java', import.meta.url), 'utf8');

describe('what the Android app has to provide', () => {
  test('a file chooser, or every file input is dead', () => {
    // Without this, "Restore a backup file" and "+ Add image" do nothing when
    // tapped: no chooser, no error, no hint that anything happened.
    assert.match(activity, /setWebChromeClient/,
      'no WebChromeClient: a file input cannot open anything');
    assert.match(activity, /onShowFileChooser/,
      'no onShowFileChooser: a file input cannot open anything');
  });

  test('an answer to the chooser, however it ends', () => {
    // A callback that is never answered leaves the input broken until the app
    // is restarted — including when somebody simply presses back.
    assert.match(activity, /onActivityResult/, 'the chosen file never reaches the page');
    assert.match(activity, /onReceiveValue\(null\)/,
      'a cancelled chooser must still answer, or the input never works again');
  });

  test('a way to save what the page hands back', () => {
    // The page builds the backup as a blob; DownloadManager cannot fetch one.
    assert.match(activity, /setDownloadListener/, 'downloads do nothing');
    assert.match(activity, /blob:/, 'a blob download has to be read in the page');
    assert.match(activity, /addJavascriptInterface/, 'nothing carries the bytes back');
  });

  test('the local network is reachable', () => {
    const manifest = fs.readFileSync(
      new URL('../android/AndroidManifest.xml', import.meta.url), 'utf8');
    // The clinic server is plain http on the clinic's own network.
    assert.match(manifest, /usesCleartextTraffic="true"/);
    assert.match(manifest, /android.permission.INTERNET/);
  });

  test('it asks for nothing it does not need', () => {
    const manifest = fs.readFileSync(
      new URL('../android/AndroidManifest.xml', import.meta.url), 'utf8');
    // Taking a photograph through the camera app needs no permission of ours,
    // and asking for one would make Android demand it before the camera opens.
    for (const unwanted of ['CAMERA', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE',
      'ACCESS_FINE_LOCATION', 'READ_CONTACTS']) {
      assert.ok(!manifest.includes(unwanted), `the app should not ask for ${unwanted}`);
    }
  });
});

/*
 * The Java that can be run, run.
 *
 * Two of this app's Android features shipped broken because they could only
 * be tried on a phone. The socket a phone opens so another phone can join it
 * is the third, and it was written to avoid that: ClinicServer and HttpWire
 * import nothing from Android, so the accept loop, the parsing, the timeouts
 * and the replies are all exercised here on an ordinary JVM. Only the few
 * lines that hand a request to the WebView are untested, and the page's half
 * of that is covered by tests/browser-phone-server.mjs.
 */
describe('the Java that runs on a plain JVM', () => {
  const haveJava = (() => {
    const probe = spawnSync('javac', ['-version'], { encoding: 'utf8' });
    return probe.status === 0;
  })();

  test('the socket, the parsing and the replies all behave', { skip: haveJava
    ? false : 'no JDK here — run android/test.sh where there is one' }, () => {
    const run = spawnSync('bash', [fileURLToPath(new URL('../android/test.sh', import.meta.url))],
      { encoding: 'utf8', timeout: 240000 });
    const output = `${run.stdout || ''}${run.stderr || ''}`;
    assert.equal(run.status, 0, output);
    // A script that compiled nothing and ran nothing also exits zero.
    assert.match(output, /ClinicServer: all good/, output);
    assert.match(output, /SavedFile: all checks passed/, output);
  });
});
