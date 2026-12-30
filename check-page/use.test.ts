// The public page without JavaScript, with a keyboard, with large text, without motion and without traces.
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { address, notes, services } from '../src/config.ts';
import { DAY, read } from '../src/store.ts';
import { day, duration, time } from '../src/words.ts';
import { look, watch } from './look.ts';
import { serve } from './serve.ts';
import { env, states } from './states.ts';
import { keyboard, motion, overlaps, textSize, traces, unread } from './use.ts';

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

/** Opens a public address, hands it to `use` and closes it again. */
async function open<T>(path: string, options: BrowserContextOptions & { db?: D1Database }, use: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext(options);
  try {
    await serve(context, { db: options.db });
    const page = await context.newPage();
    await page.goto(`${address}${path}`);
    return await use(page);
  } finally {
    await context.close();
  }
}

const gone = () => { throw new Error('gone'); };
const unreadable = { prepare: gone, batch: gone } as unknown as D1Database;

/** Each state of the public page, and the page for when the results can't be read. */
async function eachPage(context: TestContext, check: (context: TestContext, db?: D1Database) => Promise<void>) {
  for (const state of states) {
    await state.set();
    await context.test(state.name, (inner) => check(inner));
  }
  context.mock.method(console, 'error', () => undefined);
  await context.test('the results can’t be read', (inner) => check(inner, unreadable));
}

test('everything can be read without JavaScript', (context) => eachPage(context, async (_, db) => {
  await open('/', { javaScriptEnabled: false, db }, async (page) => {
    if (db) return assert.deepEqual(await unread(page, 'body', ['Status unavailable', 'Please try again in a few minutes.']), []);
    const now = Math.floor(Date.now() / 1000);
    const history = await read(env.DB, now);
    const problems = await unread(page, 'body', [
      await page.title().then((title) => title.split(' · ')[0]!),
      ...notes.map(({ text }) => text),
      ...history.outages.flatMap(({ service, started, ended }) => [
        services.find(({ id }) => id === service)!.name,
        ended === null ? `since ${time(started)}` : `${time(started)}, for ${duration(ended - started)}`,
      ]),
    ]);
    assert.equal(await page.locator('.service').count(), services.length);
    for (const [index, { id, name }] of services.entries()) {
      const part = `.service >> nth=${index}`;
      const days = history.days.filter((slot) => slot.service === id);
      problems.push(...await unread(page, part, [name, 'Uptime', '90 days ago', 'Today']));
      // The days that weren't perfect are listed, the newest first. So every other day since the first was.
      const today = now - (now % DAY);
      const first = Math.min(...days.map(({ at }) => at));
      const expected: string[] = [];
      for (let at = today; at >= first; at -= DAY) {
        const slot = days.find((candidate) => candidate.at === at);
        if (!slot) expected.push(`${day(at)}: no data`);
        else if (slot.good < slot.checks) expected.push(`${day(at)}: ${Math.floor((slot.good * 10_000) / slot.checks) / 100}%`);
      }
      assert.ok(expected.length, 'the made-up results have days that weren’t perfect');
      assert.deepEqual(await page.locator(part).locator('details li').allInnerTexts(), expected, `the days of ${name}`);
      assert.equal(await page.locator(part).locator('rect title').count(), 90);
    }
    assert.deepEqual(problems, []);
  });
}));

test('the keyboard reaches and uses everything', (context) => eachPage(context, async (inner, db) => {
  for (const width of [1280, 320]) {
    await inner.test(`at ${width} pixels`, () => open('/', { viewport: { width, height: 800 }, db }, async (page) => {
      assert.deepEqual(await keyboard(page), []);
    }));
  }
}));

// Zoom makes the window smaller in the units of the page: 200% of 1280 by 800 pixels leaves 640 by 400.
const LARGE: [string, { width: number; height: number }, number][] = [
  ['200% zoom of a window of 1280 pixels', { width: 640, height: 400 }, 16],
  ['200% zoom of a window of 768 pixels', { width: 384, height: 512 }, 16],
  ['text twice as large at 1280 pixels', { width: 1280, height: 800 }, 32],
  ['text twice as large at 390 pixels', { width: 390, height: 800 }, 32],
  ['text twice as large at 320 pixels', { width: 320, height: 640 }, 32],
];

test('nothing is cut off or covered when everything is larger', (context) => eachPage(context, async (inner, db) => {
  for (const [name, viewport, pixels] of LARGE) {
    await inner.test(name, () => open('/', { viewport, deviceScaleFactor: 2, db }, async (page) => {
      await textSize(page, pixels);
      // The size of the text of the page follows the one of the browser.
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), `${pixels * 1.0625}px`);
      assert.deepEqual([...await look(page), ...await overlaps(page)], []);
    }));
  }
}));

test('nothing moves with reduced motion', (context) => eachPage(context, async (_, db) => {
  await open('/', { reducedMotion: 'reduce', db }, async (page) => {
    assert.deepEqual(await motion(page), []);
    for (const summary of await page.locator('summary').all()) await summary.press('Enter');
    assert.deepEqual(await motion(page), []);
  });
}));

test('no cookie, nothing stored and no other host', (context) => eachPage(context, async (inner, db) => {
  for (const path of ['/', '/feed.xml', '/status.json']) {
    await inner.test(path, async () => {
      const visit = await browser.newContext();
      try {
        await serve(visit, { db });
        const found = traces(visit, address);
        const page = await visit.newPage();
        const errors = watch(page);
        const response = await page.goto(`${address}${path}`);
        // The feed has no page of its own for when the results can't be read: the answer is that page.
        assert.equal(response!.status(), db ? 503 : 200);
        for (const summary of await page.locator('summary').all()) await summary.press('Enter');
        // The browser shows the data of the other two in a view of its own, which the policy of the answer holds back.
        const expected = (error: string) => path !== '/' || (!!db && error.includes('status of 503'));
        assert.deepEqual([...errors.filter((error) => !expected(error)), ...await found(page)], []);
      } finally {
        await visit.close();
      }
    });
  }
}));
