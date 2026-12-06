/**
 * What an account limited to appointments actually sees.
 *
 * The permissions are checked on the server by the API tests; this is the
 * other half — that the screen does not offer a door the server will slam,
 * and that no figure anybody is not allowed to read is sitting in the page.
 *
 *   npm run seed && PORT=4700 npm start
 *   BASE=http://localhost:4700 node tests/browser-desk-role.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:4700';
const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const fails = [];
const note = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails.push(what); };

const signIn = async (page, email, password) => {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('input[name="email"]', { timeout: 30000 });
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForSelector('.sidebar', { timeout: 30000 });
};

// ---- the administrator makes the account ---------------------------------
const admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await signIn(admin, 'admin@clinic.local', 'demo1234');
await admin.click('[data-nav="settings"]');
await admin.waitForSelector('.tabs', { timeout: 15000 });
await admin.click('.tab:has-text("Staff")');
await admin.waitForSelector('button:has-text("Add user")', { timeout: 15000 });
await admin.click('button:has-text("Add user")');
await admin.waitForSelector('.modal input[name="name"]', { timeout: 15000 });
await admin.fill('.modal input[name="name"]', 'Desk Only');
await admin.fill('.modal input[name="email"]', 'desk@clinic.local');
await admin.selectOption('.modal select[name="role"]', 'appointments');
await admin.fill('.modal input[name="password"]', 'deskonly12345');
await admin.click('.modal-foot .btn-primary');
await admin.waitForSelector('.modal', { state: 'detached', timeout: 20000 });
note(true, 'the administrator can create an "Appointments only" account');

const listed = await admin.textContent('tbody');
note(/appointments only/i.test(listed), 'the staff list says the account is limited');

// ---- and that account signs in -------------------------------------------
const desk = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await signIn(desk, 'desk@clinic.local', 'deskonly12345');
note(true, 'it can sign in');

const nav = await desk.$$eval('.nav-item', (items) => items.map((i) => i.dataset.nav));
note(!nav.includes('billing') && !nav.includes('expenses') && !nav.includes('reports')
  && !nav.includes('stock'),
  `the money screens are not in the menu (${nav.join(', ')})`);
note(nav.includes('calendar') && nav.includes('patients'),
  'the diary and the patients are');

// ---- the dashboard: the screen it lands on, and the one that leaked ------
// Before this was fixed the home screen showed the day's takings, the
// outstanding total, a cashflow chart and the latest payments to anybody who
// could read an appointment.
await desk.waitForSelector('.content', { timeout: 20000 });
await desk.waitForTimeout(1500);
const home = await desk.textContent('.content');
note(!/Collected today|Outstanding|Latest payments|Cash flow|This month/i.test(home),
  'the dashboard shows no money');
note(!/\$[\d,]/.test(home),
  `and no amounts (${(home.match(/\$[\d,.]+/g) || []).slice(0, 3).join(' ')})`);
note(/schedule|Nothing booked/i.test(home), 'but it still shows the day\u2019s diary');

// ---- no figure anywhere else either ---------------------------------------
await desk.click('[data-nav="patients"]');
await desk.waitForSelector('.content table tbody tr', { timeout: 20000 });
await desk.waitForTimeout(800);
const headings = await desk.$$eval('.content th', (th) => th.map((h) => h.textContent.trim()));
note(headings.includes('File') && headings.includes('Name'),
  `the patients list is on screen (${headings.join(', ')})`);
note(!headings.some((h) => /balance|amount/i.test(h)),
  `no balance column (${headings.join(', ')})`);
note(!/\$[\d,]/.test(await desk.textContent('.content')), 'and no amounts in the list');

await desk.click('tbody tr');
await desk.waitForSelector('.tabs', { timeout: 20000 });
await desk.waitForTimeout(1200);
const file = await desk.textContent('.content');
note(!/Outstanding|Paid to date/i.test(file), 'the patient file shows no money');
note(!/\$\d/.test(file), `and no figures at all (${(file.match(/\$[\d,.]+/g) || []).slice(0, 3).join(' ')})`);

const fileTabs = await desk.$$eval('.tab', (t) => t.map((x) => x.textContent.trim()));
note(!fileTabs.some((x) => /billing|odontogram/i.test(x)),
  `no billing or clinical tabs (${fileTabs.join(', ')})`);

// ---- but it can do its job ------------------------------------------------
await desk.click('[data-nav="calendar"]');
await desk.waitForSelector('.cal-grid', { timeout: 20000 });
note(await desk.locator('.topbar-actions .btn-primary').count() > 0,
  'it can start a new appointment');

await browser.close();
console.log(fails.length ? `\n${fails.length} failure(s):\n` + fails.map((f) => '  - ' + f).join('\n') : '\nall good');
process.exit(fails.length ? 1 : 0);
