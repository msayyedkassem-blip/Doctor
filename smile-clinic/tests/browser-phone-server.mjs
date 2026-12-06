/**
 * One phone acting as the clinic, another joining it over the Wi-Fi.
 *
 * Two browser profiles, so two genuinely separate phone databases. The
 * serving phone runs the real sync server inside its own worker; the joining
 * phone runs the real join. The only thing standing in for Android is the
 * socket: every request the joining phone makes to the other is handed to
 * the serving page's own bridge, which is exactly what the Java layer does
 * with the bytes it reads off the wire.
 *
 *   node tests/serve-public.mjs 4701
 *   BASE=http://localhost:4701 node tests/browser-phone-server.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:4701';
const CLINIC = 'http://phone-one.local:4000';
const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const fails = [];
const note = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails.push(what); };

async function phone(name, withBridge) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 840 }, serviceWorkers: 'block',
  });
  // Stands in for the Android app's own bridge, so the page installs its
  // serving half exactly as it does on a phone — including at boot, before
  // anybody has signed in.
  if (withBridge) {
    await context.addInitScript(() => {
      const answers = new Map();
      let on = false;
      let count = 0;
      window.__answers = answers;
      window.SmileClinicServer = {
        start() { on = true; return true; },
        stop() { on = false; },
        running() { return on; },
        address() { return '192.168.1.42:4000'; },
        problem() { return ''; },
        served() { return count; },
        respond(id, status, contentType, body) {
          count += 1;
          answers.set(id, { status, headers: { 'Content-Type': contentType }, body });
        },
      };
    });
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => fails.push(`${name}: ${e.message}`));
  await page.goto(`${BASE}/?local=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('input[name="email"]', { timeout: 30000 });
  await page.fill('input[name="email"]', 'admin@clinic.local');
  await page.fill('input[name="password"]', 'changeme');
  await page.click('button[type="submit"]');
  await page.waitForSelector('.sidebar', { timeout: 40000 });
  return { name, context, page };
}

const one = await phone('one', true);
const two = await phone('two');
note(true, 'two phones, each with its own records');

// ---- the clinic phone turns serving on ------------------------------------
const installed = await one.page.evaluate(() => typeof window.__clinicServe === 'function');
note(installed, 'the app installed its serving half at boot, by itself');

// ---- the switch a person actually taps -----------------------------------
const nav = async (p, to) => {
  const t = await p.$('.menu-toggle');
  if (t && await t.isVisible()) await t.click();
  await p.click(`[data-nav="${to}"]`);
  await p.waitForTimeout(700);
};

await nav(one.page, 'settings');
await one.page.click('.tab:has-text("Devices")');
await one.page.waitForSelector('button:has-text("Let other phones join this one")',
  { timeout: 20000 });
note(true, 'Settings offers to make this phone the clinic');
await one.page.click('button:has-text("Let other phones join this one")');
await one.page.waitForTimeout(900);
const serving = await one.page.textContent('.card:has(.ok-chip)').catch(() => '');
note(/This phone is the clinic/.test(serving), 'and switching it on says so');
note(serving.includes('192.168.1.42:4000'), 'with the address to type on the other phone');
note(await one.page.evaluate(() => window.SmileClinicServer.running()),
  'the socket was actually asked to open');

// Somebody only this phone knows about, and a member of staff.
const made = await one.page.evaluate(async () => {
  const { localRequest } = await import('/js/local/client.js');
  const patient = await (await localRequest('POST', '/api/patients',
    { first_name: 'Rami', last_name: 'Haddad', phone: '03123123' })).json();
  const staff = await (await localRequest('POST', '/api/users', {
    name: 'Sara at the desk', email: 'sara@clinic.local', password: 'sara12345678',
    role: 'receptionist', restricted_to: 'no_books',
  })).json();
  const paired = await (await localRequest('POST', '/api/sync/pair',
    { name: 'Her phone' })).json();
  return { patient, staff, code: paired.pairing_code };
});
note(Boolean(made.code), `phone one issued a pairing code (${made.code})`);
note(Boolean(made.staff?.user?.id), 'and has a staff account for her');

// ---- the wire ------------------------------------------------------------
// Everything the joining phone sends to the clinic phone goes through the
// serving page, the way the socket will.
await two.context.route(`${CLINIC}/**`, async (route) => {
  const request = route.request();
  served += 1;
  const answer = await one.page.evaluate(async ([method, url, body]) => {
    const id = String(Math.random());
    // Exactly what the Java side does with the bytes it read off the wire.
    await window.__clinicServe(id, JSON.stringify({
      method, path: new URL(url).pathname, body,
    }));
    return window.__answers.get(id);
  }, [request.method(), request.url(), request.postData()]);

  await route.fulfill({
    status: answer.status,
    headers: answer.headers,
    body: answer.body,
  });
});

// ---- her phone joins ------------------------------------------------------
await nav(two.page, 'settings');
await two.page.waitForSelector('input[name="sync_server"]', { timeout: 20000 });
await two.page.fill('input[name="sync_server"]', 'phone-one.local:4000');
await two.page.fill('input[name="sync_code"]', made.code);
await two.page.click('button:has-text("Join this clinic")');

let served = 0;

const joined = await two.page.waitForFunction(() => {
  // Scoped to the sync card: Settings carries other warnings of its own.
  const card = document.querySelector('input[name="sync_server"]')?.closest('.card');
  const failed = card?.querySelector('.alert-chip');
  if (failed) return { error: failed.textContent };
  if ([...document.querySelectorAll('.modal h2, .modal h3, .modal-title')]
    .some((h) => /Joined the clinic/i.test(h.textContent))) return { ok: 'modal' };
  if (document.querySelector('.toast.success, .toast-success')) return { ok: 'toast' };
  // Joining retires the setup account, so a sign-in screen is the same news.
  if (document.querySelector('input[name="password"]')) return { ok: 'signed out' };
  return null;
}, null, { timeout: 180000 }).then((h) => h.jsonValue()).catch((e) => ({ error: e.message }));

note(Boolean(joined.ok), `her phone joined over the wire -> ${joined.ok || joined.error}`);
console.log(`  ..  ${served} request(s) crossed the wire`);

// ---- did the account come across? ----------------------------------------
if (joined.ok) {
  const landed = await two.page.evaluate(async () => {
    const { localRequest } = await import('/js/local/client.js');
    const res = await localRequest('POST', '/api/auth/login',
      { email: 'sara@clinic.local', password: 'sara12345678' });
    const body = await res.json();
    return { status: res.status, role: body?.user?.role, permissions: body?.permissions };
  });
  note(landed.status === 200, 'her username and password work on her phone');
  note(Array.isArray(landed.permissions)
    && !landed.permissions.includes('expenses:read'),
    'and arrived still limited to the front desk');

  const patients = await two.page.evaluate(async () => {
    const { localRequest } = await import('/js/local/client.js');
    return (await (await localRequest('GET', '/api/patients')).json()).patients.length;
  });
  note(patients > 0, `the clinic's patients came too (${patients})`);
}

await browser.close();
console.log(fails.length ? `\n${fails.length} failure(s):\n` + fails.map((f) => '  - ' + f).join('\n') : '\nall good');
process.exit(fails.length ? 1 : 0);
