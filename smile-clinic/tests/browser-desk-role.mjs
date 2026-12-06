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
// 'appointments' = the diary and nothing else.
// 'no_books'     = everything a desk does, minus the practice's own figures.
const ROLE = process.env.ROLE || 'appointments';
// A fresh address each run, so a second run against the same clinic does not
// trip over the account the first one made.
const EMAIL = `${ROLE}-${Date.now().toString(36)}@clinic.local`;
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
await admin.fill('.modal input[name="email"]', EMAIL);
await admin.selectOption('.modal select[name="role"]', ROLE);
await admin.fill('.modal input[name="password"]', 'deskonly12345');
await admin.click('.modal-foot .btn-primary');
await admin.waitForSelector('.modal', { state: 'detached', timeout: 20000 })
  .catch(async () => {
    const why = (await admin.textContent('body')).replace(/\s+/g, ' ').slice(-200);
    throw new Error(`the account was not created -> ${why}`);
  });
note(true, `the administrator can create a "${ROLE}" account`);

const listed = await admin.textContent('tbody');
note(/appointments only/i.test(listed), 'the staff list says the account is limited');

// ---- and that account signs in -------------------------------------------
const desk = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await signIn(desk, EMAIL, 'deskonly12345');
note(true, 'it can sign in');

const nav = await desk.$$eval('.nav-item', (items) => items.map((i) => i.dataset.nav));

if (ROLE === 'no_books') {
  // She chases debts, so the money a patient owes must be there — and the
  // practice's own figures must not.
  await desk.waitForSelector('.content', { timeout: 20000 });
  await desk.waitForTimeout(1500);
  const home = await desk.textContent('.content');
  note(/Outstanding/i.test(home), 'the dashboard shows what is outstanding');
  note(!/Collected today|Latest payments|Cash flow|This month/i.test(home),
    'and none of the practice\u2019s own figures');

  await desk.click('[data-nav="patients"]');
  await desk.waitForSelector('.content table tbody tr', { timeout: 20000 });
  await desk.waitForTimeout(800);
  const heads = await desk.$$eval('.content th', (th) => th.map((h) => h.textContent.trim()));
  note(heads.includes('Balance'), `she can see who owes (${heads.join(', ')})`);

  await desk.click('[data-nav="reports"]');
  await desk.waitForSelector('.tabs', { timeout: 20000 });
  await desk.waitForTimeout(1200);
  const reportTabs = await desk.$$eval('.tab', (t) => t.map((x) => x.textContent.trim()));
  note(reportTabs.some((x) => /owes/i.test(x)), `"Who owes us" is there (${reportTabs.join(', ')})`);
  note(!reportTabs.some((x) => /financial/i.test(x)), 'the financial summary is not');

  note(!nav.includes('expenses'), `no expenses in the menu (${nav.join(', ')})`);

  await desk.click('[data-nav="patients"]');
  await desk.waitForSelector('.content table tbody tr', { timeout: 20000 });
  await desk.click('.content tbody tr');
  await desk.waitForSelector('.tabs', { timeout: 20000 });
  await desk.waitForTimeout(1200);
  const fileTabs2 = await desk.$$eval('.tab', (t) => t.map((x) => x.textContent.trim()));
  note(fileTabs2.some((x) => /treatment/i.test(x)),
    `she can open the record to write it up (${fileTabs2.join(', ')})`);

  // Seeing a debt is the job; changing one is not, and the buttons for it
  // should not be sitting there waiting for the server to refuse them.
  // The file's actions sit in the top bar, not in the page body.
  const onFile = await desk.textContent('body');
  note(/Take payment/i.test(onFile), 'she can take a payment at the desk');

  // And the dialog offers one kind of payment: money coming in.
  await desk.click('button:has-text("Take payment")');
  await desk.waitForSelector('.modal', { timeout: 15000 });
  await desk.waitForTimeout(600);
  const dialog = await desk.textContent('.modal');
  note(/Amount|Method/i.test(dialog), 'the payment dialog opens');
  note(!/Refund to patient/i.test(dialog), 'with no way to hand money back');
  await desk.keyboard.press('Escape');
  await desk.waitForTimeout(500);

  await desk.click('[data-nav="billing"]');
  await desk.waitForSelector('.content', { timeout: 20000 });
  await desk.waitForTimeout(1200);
  const billing = await desk.textContent('.content');
  note(/\$|invoice/i.test(billing), 'she can see the bills');
  note(!/New invoice/i.test(billing), 'but cannot raise one');



  await browser.close();
  console.log(fails.length ? `\n${fails.length} failure(s):\n` + fails.map((f) => '  - ' + f).join('\n') : '\nall good');
  process.exit(fails.length ? 1 : 0);
}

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
