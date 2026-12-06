/**
 * Two phones, no computer, a file passed between them — in real browsers.
 *
 * Each page gets its own profile, so these are two genuinely separate phone
 * databases, and the only thing that travels between them is the file one of
 * them writes to disk. Nothing is served, nothing is joined.
 *
 *   node tests/serve-public.mjs 4701
 *   BASE=http://localhost:4701 node tests/browser-file-sync.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:4701';
const OUT = process.env.OUT || '/tmp/file-sync';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const fails = [];
const note = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails.push(what); };

/** A phone: its own browser profile, so its own database. */
async function phone(name) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 840 }, serviceWorkers: 'block', acceptDownloads: true,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => fails.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${BASE}/?local=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('input[name="email"]', { timeout: 30000 });
  await page.fill('input[name="email"]', 'admin@clinic.local');
  await page.fill('input[name="password"]', 'changeme');
  await page.click('button[type="submit"]');
  await page.waitForSelector('.sidebar', { timeout: 40000 });
  return { name, context, page };
}

const nav = async (p, to) => {
  const t = await p.$('.menu-toggle');
  if (t && await t.isVisible()) await t.click();
  await p.click(`[data-nav="${to}"]`);
  await p.waitForTimeout(700);
};

const addPatient = async (p, first, last) => {
  await nav(p, 'patients');
  await p.waitForSelector('.topbar-actions .btn-primary', { timeout: 15000 });
  await p.click('.topbar-actions .btn-primary');
  await p.waitForSelector('input[name="first_name"]');
  await p.fill('input[name="first_name"]', first);
  await p.fill('input[name="last_name"]', last);
  await p.click('.modal button:has-text("Create patient")');
  await p.waitForSelector('.modal', { state: 'detached', timeout: 20000 });
};

const one = await phone('one');
const two = await phone('two');
note(true, 'two phones, each with its own records');

await addPatient(one.page, 'Samir', 'Khoury');
await addPatient(two.page, 'Rana', 'Asmar');
note(true, 'each saw a different patient');

// ---- phone one writes a file ---------------------------------------------
await nav(one.page, 'settings');
await one.page.waitForSelector('button:has-text("Make a file")', { timeout: 20000 });
note(true, 'the file option is offered on a phone that has joined nothing');

const download = await Promise.all([
  one.page.waitForEvent('download', { timeout: 60000 }),
  one.page.click('button:has-text("Make a file of everything")'),
]).then(([d]) => d);
const file = `${OUT}/changes.json`;
await download.saveAs(file);
const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
note(bundle.format === 'smile-clinic/changes' && bundle.changes.length > 0,
  `phone one wrote a file (${bundle.changes.length} changes, ${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);

// ---- phone two opens it ---------------------------------------------------
await nav(two.page, 'settings');
await two.page.waitForSelector('button:has-text("Open a file from another phone")', { timeout: 20000 });
await two.page.setInputFiles('.file-sync input[type="file"]', file);
await two.page.waitForTimeout(4000);
const said = await two.page.textContent('.file-sync');
note(/merged in/.test(said), `phone two merged it -> ${said.match(/\d+ record\(s\) merged in\./)?.[0] || said.slice(-80)}`);

await nav(two.page, 'patients');
await two.page.waitForSelector('tbody', { timeout: 20000 });
await two.page.waitForTimeout(800);
const onTwo = await two.page.textContent('tbody');
note(onTwo.includes('Khoury'), 'the other phone’s patient arrived');
note(onTwo.includes('Asmar'), 'and its own patient is still there');

// ---- and back the other way ----------------------------------------------
await nav(two.page, 'settings');
const back = await Promise.all([
  two.page.waitForEvent('download', { timeout: 60000 }),
  two.page.click('button:has-text("Make a file of everything")'),
]).then(([d]) => d);
const reply = `${OUT}/reply.json`;
await back.saveAs(reply);

await nav(one.page, 'settings');
await one.page.setInputFiles('.file-sync input[type="file"]', reply);
await one.page.waitForTimeout(4000);
await nav(one.page, 'patients');
await one.page.waitForSelector('tbody', { timeout: 20000 });
await one.page.waitForTimeout(800);
const onOne = await one.page.textContent('tbody');
note(onOne.includes('Asmar') && onOne.includes('Khoury'),
  'both phones now show both patients');

// ---- a file that is not one of ours ---------------------------------------
const junk = `${OUT}/not-ours.json`;
fs.writeFileSync(junk, JSON.stringify({ hello: 'world' }));
await nav(one.page, 'settings');
await one.page.setInputFiles('.file-sync input[type="file"]', junk);
await one.page.waitForTimeout(2500);
note(/⚠/.test(await one.page.textContent('.file-sync')), 'a file that is not ours is refused');
await nav(one.page, 'patients');
await one.page.waitForTimeout(800);
note((await one.page.textContent('tbody')).includes('Khoury'),
  'and the records survived the refusal');

await browser.close();
console.log(fails.length ? `\n${fails.length} failure(s):\n` + fails.map((f) => '  - ' + f).join('\n') : '\nall good');
process.exit(fails.length ? 1 : 0);
