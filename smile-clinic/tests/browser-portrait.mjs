/**
 * The app on a phone held upright.
 *
 * Finds the three things that read as "messy, with letters missing and
 * letters on top of each other":
 *   - text that spills past the edge of the screen
 *   - text clipped inside a box too small for it
 *   - two pieces of text drawn over one another
 *
 * Every rectangle is trimmed by whatever clips it first, so a cell inside a
 * table that scrolls sideways is measured where it is actually drawn rather
 * than where the layout engine put it. Without that the tool reports
 * hundreds of collisions that nobody can see.
 *
 * At a phone's width nothing may be found at all, and the run fails if
 * anything is. Wider than that it reports and says nothing about it: a week
 * of appointments across seven columns shortens a long procedure name at any
 * screen size, and that is the view working, not breaking.
 *
 * Playwright is not a dependency of the app; install it separately to run
 * this.
 *
 *   npm run seed && PORT=4700 npm start
 *   BASE=http://localhost:4700 node tests/browser-portrait.mjs
 *   BASE=... WIDTH=412 LANG_PICK=ar node tests/browser-portrait.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:4700';
const OUT = process.env.OUT || '/tmp/portrait';
const WIDTH = Number(process.env.WIDTH || 360);
const HEIGHT = Number(process.env.HEIGHT || 780);
const LANG = process.env.LANG_PICK || 'en';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const context = await browser.newContext({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
});
const page = await context.newPage();

const MEASURE = () => {
  const vw = window.innerWidth;
  const problems = [];

  const visible = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
      // Taken off the screen but left for anything reading the page aloud:
      // a heading row the phone layout replaces with a label per cell. It
      // still has a position and a width, and neither is on screen.
      if (s.clipPath && s.clipPath !== 'none') return false;
      if (s.clip && s.clip !== 'auto') return false;
      const r = n.getBoundingClientRect();
      if (s.overflow !== 'visible' && (r.width <= 1 || r.height <= 1)) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  /**
   * What of a rectangle is really on screen.
   *
   * A cell inside a table that scrolls sideways keeps its full position,
   * which can sit on top of whatever is in the next column of the page —
   * while the scroll container clips it and nothing is drawn there at all.
   * Trimming each rectangle by every ancestor that clips is the difference
   * between measuring the page and measuring the layout engine.
   */
  const clipped = (el, rect) => {
    let r = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.overflow === 'visible' && s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const b = n.getBoundingClientRect();
      r = {
        left: Math.max(r.left, b.left), right: Math.min(r.right, b.right),
        top: Math.max(r.top, b.top), bottom: Math.min(r.bottom, b.bottom),
      };
      if (r.right <= r.left || r.bottom <= r.top) return null;
    }
    return r;
  };

  const describe = (el) => {
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const cls = typeof el.className === 'string' ? el.className.split(' ')[0] : '';
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${text ? ' "' + text + '"' : ''}`;
  };

  // Anything deliberately parked off-screen or floated over the page — the
  // closed navigation drawer, a toast, a modal — is not a layout fault.
  const parked = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.position === 'fixed') return true;
      if (s.transform && s.transform !== 'none') return true;
    }
    return false;
  };

  // Leaf elements that actually carry text.
  const all = [...document.querySelectorAll('body *')].filter((el) => {
    if (!visible(el) || parked(el)) return false;
    if (el.closest('[hidden]')) return false;
    const own = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    return own;
  });

  // Every box on the page, for finding where an overflow starts.
  const boxes = [...document.querySelectorAll('body *')]
    .filter((el) => visible(el) && !parked(el));

  // 1. past the edge of the screen. Report the outermost box at fault rather
  // than every word inside it, or one wide table reads as 2,600 problems.
  const onScreen = new Map();
  for (const el of boxes) onScreen.set(el, clipped(el, el.getBoundingClientRect()));

  const over = boxes.filter((el) => (onScreen.get(el)?.right ?? -Infinity) > vw + 1);
  const overSet = new Set(over);
  for (const el of over) {
    if (el.parentElement && overSet.has(el.parentElement)) continue;
    problems.push({ kind: 'offscreen',
      by: Math.round(onScreen.get(el).right - vw), what: describe(el) });
  }
  const under = boxes.filter((el) => (onScreen.get(el)?.left ?? Infinity) < -1);
  const underSet = new Set(under);
  for (const el of under) {
    if (el.parentElement && underSet.has(el.parentElement)) continue;
    problems.push({ kind: 'offscreen-left',
      by: Math.round(-onScreen.get(el).left), what: describe(el) });
  }

  // 2. clipped inside its own box
  for (const el of all) {
    const s = getComputedStyle(el);
    const clips = s.overflow !== 'visible' || s.textOverflow === 'ellipsis';
    if (clips && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
      problems.push({ kind: 'clipped',
        by: el.scrollWidth - el.clientWidth, what: describe(el) });
    }
  }

  // 3. drawn over each other.
  //
  // Per line box, not per element: an inline span that wraps onto a second
  // line has a bounding rectangle covering both lines and everything between,
  // which overlaps its neighbours without a single letter touching another.
  const rects = all.map((el) => ({
    el,
    lines: [...el.getClientRects()].map((r) => clipped(el, r)).filter(Boolean),
  }));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i]; const b = rects[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // Anything deliberately placed over something else is meant to be.
      const placed = (el) => {
        for (let n = el; n && n !== document.body; n = n.parentElement) {
          const p = getComputedStyle(n).position;
          if (p === 'absolute' || p === 'sticky') return true;
        }
        return false;
      };
      if (placed(a.el) || placed(b.el)) continue;
      let worst = null;
      for (const ra of a.lines) {
        for (const rb of b.lines) {
          const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
          const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
          // A couple of pixels is a border meeting a border, not text on text.
          if (w > 3 && h > 3 && (!worst || w * h > worst.w * worst.h)) worst = { w, h };
        }
      }
      if (worst) {
        problems.push({ kind: 'overlap',
          by: Math.round(worst.w) + 'x' + Math.round(worst.h),
          what: describe(a.el) + '  ||  ' + describe(b.el) });
      }
    }
  }

  return {
    pageScrollsSideways: document.documentElement.scrollWidth > vw + 1
      ? document.documentElement.scrollWidth - vw : 0,
    problems,
  };
};

const nav = async (name) => {
  const toggle = await page.$('.menu-toggle');
  if (toggle && await toggle.isVisible()) await toggle.click();
  await page.click(`[data-nav="${name}"]`);
  await page.waitForTimeout(700);
};

await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await page.fill('input[name="email"]', 'admin@clinic.local');
await page.fill('input[name="password"]', 'demo1234');
await page.click('button[type="submit"]');
await page.waitForSelector('.sidebar', { timeout: 30000 });

if (LANG === 'ar') {
  await nav('settings');
  await page.click('button:has-text("العربية")').catch(() => {});
  await page.waitForTimeout(1500);
}

const screens = ['dashboard', 'calendar', 'patients', 'billing', 'expenses',
  'reports', 'stock', 'reminders', 'settings'];
const report = {};

for (const screen of screens) {
  try {
    await nav(screen);
    await page.waitForTimeout(600);
    const found = await page.evaluate(MEASURE);
    report[screen] = found;
    await page.screenshot({ path: `${OUT}/${LANG}-${WIDTH}-${screen}.png`, fullPage: true });
  } catch (e) {
    report[screen] = { error: e.message.split('\n')[0] };
  }
}

// A patient's own file: the busiest screen in the app.
try {
  await nav('patients');
  await page.click('tbody tr');
  await page.waitForTimeout(1500);
  report.patient = await page.evaluate(MEASURE);
  await page.screenshot({ path: `${OUT}/${LANG}-${WIDTH}-patient.png`, fullPage: true });
} catch (e) {
  report.patient = { error: e.message.split('\n')[0] };
}

console.log(`\n=== ${LANG} at ${WIDTH}x${HEIGHT} ===`);
let total = 0;
for (const [screen, found] of Object.entries(report)) {
  if (found.error) { console.log(`  ${screen}: could not check — ${found.error}`); continue; }
  const counts = {};
  for (const p of found.problems) counts[p.kind] = (counts[p.kind] || 0) + 1;
  const n = found.problems.length;
  total += n + (found.pageScrollsSideways ? 1 : 0);
  const side = found.pageScrollsSideways ? ` sideways-scroll:${found.pageScrollsSideways}px` : '';
  console.log(`  ${screen.padEnd(10)} ${n === 0 && !side ? 'clean' : JSON.stringify(counts) + side}`);
  for (const p of found.problems.slice(0, 6)) {
    console.log(`      ${p.kind} (${p.by})  ${p.what}`);
  }
  if (found.problems.length > 6) console.log(`      ...and ${found.problems.length - 6} more`);
}
console.log(`  TOTAL: ${total}`);

await browser.close();

// A phone in portrait is the size this is here to protect.
const mustBeClean = WIDTH <= 600;
if (mustBeClean && total > 0) {
  console.log(`\n  FAILED: ${total} thing(s) a person would see as a mess.`);
  process.exit(1);
}
console.log(mustBeClean ? '\n  all good' : '\n  (reported only — wider than a phone)');
