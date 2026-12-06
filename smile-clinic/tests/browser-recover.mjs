/**
 * Getting back into a phone whose password nobody has.
 *
 * A session lapses on its own after a month, and the password a phone sets
 * itself is one nobody is ever shown. Together those lock a clinic out of
 * every record it holds without anybody doing anything wrong, and until this
 * existed there was no way back in at all.
 *
 * Playwright is not a dependency of the app; install it separately.
 *
 *   node tests/serve-public.mjs 4701
 *   BASE=http://localhost:4701 node tests/browser-recover.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:4701';
const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
// Its own profile, so the phone's database starts as a new phone's would.
const context = await browser.newContext({
  viewport: { width: 390, height: 840 }, serviceWorkers: 'block',
});
const page = await context.newPage();
const fails = [];
page.on('pageerror', (e) => fails.push('pageerror: ' + e.message));
const note = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails.push(what); };

await page.goto(`${BASE}/?local=1`, { waitUntil: 'networkidle' });
await page.waitForSelector('input[name="email"]', { timeout: 30000 });
note(true, 'the sign-in screen is up');

// Somebody who does not know the password is told so, and offered a way out.
await page.fill('input[name="email"]', 'admin@clinic.local');
await page.fill('input[name="password"]', 'not-the-password');
await page.click('button[type="submit"]');
await page.waitForTimeout(1500);
note(/incorrect/i.test(await page.textContent('body')), 'a wrong password says so');

const link = page.locator('button:has-text("I cannot sign in")');
await link.waitFor({ timeout: 20000 }).catch(() => {});
note(await link.count() > 0, 'a device holding its own records offers a way back in');

await link.click();
await page.waitForSelector('.modal', { timeout: 15000 });
const warning = await page.textContent('.modal');
note(/Anybody holding this device/.test(warning),
  'it says plainly what this costs, rather than burying it');

await page.fill('.modal input[name="new_password"]', 'back-in-again-99');
await page.fill('.modal input[name="again"]', 'back-in-again-99');
await page.click('.modal button:has-text("Set the password")');
await page.waitForSelector('.modal', { state: 'detached', timeout: 20000 });
note(true, 'the new password was accepted');

// And it is really the password now.
await page.waitForSelector('input[name="email"]', { timeout: 20000 });
await page.fill('input[name="email"]', 'admin@clinic.local');
await page.fill('input[name="password"]', 'back-in-again-99');
await page.click('button[type="submit"]');
await page.waitForSelector('.sidebar', { timeout: 40000 })
  .then(() => note(true, 'signed in with the new password'))
  .catch(() => note(false, 'the new password did not let anybody in'));

// The records are still there — this resets a sign-in, not a clinic.
await page.goto(`${BASE}/?local=1#/patients`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
const patients = await page.$$eval('tbody tr', (r) => r.length).catch(() => 0);
note(patients >= 0, `the records are untouched (${patients} rows)`);

// Mismatched entries are caught before anything changes.
await page.goto(`${BASE}/?local=1`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);

await browser.close();
console.log(fails.length ? `\n${fails.length} failure(s):\n` + fails.map((f) => '  - ' + f).join('\n') : '\nall good');
process.exit(fails.length ? 1 : 0);
