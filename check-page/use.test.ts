// The public page without JavaScript, with a keyboard, with large text, without motion, without traces and in each theme.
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
      await page.title().then((title) => title.split(' status: ')[1]!),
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
  // In both, because the contrast of the outline around the focus differs.
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const width of [1280, 320]) {
      await inner.test(`${colorScheme} at ${width} pixels`, () => open('/', { viewport: { width, height: 800 }, colorScheme, db }, async (page) => {
        assert.deepEqual(await keyboard(page), []);
      }));
    }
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

const color = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).press('Enter');

/** The browser of this test puts no page aside, so this sends the event of a page that comes back. */
const comeBack = (page: Page) => page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));

/** What the visitor sees of the theme, and what the browser keeps of it. */
const theme = async (page: Page) => ({
  page: await color(page),
  ...await page.evaluate(() => ({
    chosen: document.documentElement.dataset.theme ?? null,
    kept: localStorage.getItem('theme'),
    pressed: [...document.querySelectorAll('.theme [aria-pressed="true"]')].map((button) => button.textContent),
  })),
});

/** The colours of the page on a light and on a dark system. A choice has to look the same as a system that is set to it. */
async function colors() {
  await states[0]!.set();
  const light = await open('/', { colorScheme: 'light' }, color);
  const dark = await open('/', { colorScheme: 'dark' }, color);
  assert.notEqual(light, dark);
  return { light, dark };
}

for (const [system, other, name] of [['light', 'dark', 'Dark'], ['dark', 'light', 'Light']] as const) {
  test(`on a ${system} system, “${name}” stays after loading again, and “System” forgets it`, async () => {
    const shades = await colors();
    await open('/', { colorScheme: system }, async (page) => {
      const errors = watch(page);
      const follows = { chosen: null, kept: null, page: shades[system], pressed: ['System'] };
      const chosen = { chosen: other, kept: other, page: shades[other], pressed: [name] };
      assert.deepEqual(await theme(page), follows);
      await press(page, name);
      assert.deepEqual(await theme(page), chosen);
      await page.reload();
      assert.deepEqual(await theme(page), chosen);
      // Paper is white, so a print is light whatever is chosen.
      await page.emulateMedia({ media: 'print' });
      assert.deepEqual(await theme(page), { ...chosen, page: shades.light });
      await page.emulateMedia({ media: 'screen' });
      assert.deepEqual(await theme(page), chosen);
      await page.getByRole('button', { name: 'System' }).press('Space');
      assert.deepEqual(await theme(page), follows);
      assert.deepEqual(errors, []);
    });
  });
}

test('an open page follows a theme chosen or forgotten in another tab', async () => {
  const shades = await colors();
  await open('/', { colorScheme: 'light' }, async (page) => {
    const tab = await page.context().newPage();
    await tab.goto(page.url());
    for (const [name, chosen, shade] of [['Dark', 'dark', shades.dark], ['Light', 'light', shades.light], ['System', null, shades.light]] as const) {
      await press(tab, name);
      // The browser tells the other tab a moment later.
      await page.locator('.theme [aria-pressed="true"]', { hasText: name }).waitFor({ timeout: 5000 });
      assert.deepEqual(await theme(page), { chosen, kept: chosen, page: shade, pressed: [name] });
    }
  });
});

test('a page that comes back with the back button reads the chosen theme again', async () => {
  const shades = await colors();
  await open('/', { colorScheme: 'light' }, async (page) => {
    // A page the browser had put aside hears nothing of a choice made meanwhile. Like a change by the page itself,
    // which sends no event to it either. The browser of this test puts no page aside, so the test sends the event.
    const back = (kept: string | null) => page.evaluate((value) => {
      if (value === null) localStorage.removeItem('theme');
      else localStorage.setItem('theme', value);
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    }, kept);
    await back('dark');
    assert.deepEqual(await theme(page), { chosen: 'dark', kept: 'dark', page: shades.dark, pressed: ['Dark'] });
    await back(null);
    assert.deepEqual(await theme(page), { chosen: null, kept: null, page: shades.light, pressed: ['System'] });
  });
});

test('the theme switch also works when the browser keeps nothing', async () => {
  const shades = await colors();
  await open('/', { colorScheme: 'light' }, async (page) => {
    const errors = watch(page);
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('refused', 'SecurityError'); } });
    });
    await page.reload();
    assert.equal(await page.evaluate(() => { try { return !!localStorage; } catch { return 'refused'; } }), 'refused');
    const pressed = page.locator('.theme [aria-pressed="true"]');
    for (const [name, shade] of [['System', shades.light], ['Dark', shades.dark], ['Light', shades.light], ['System', shades.light]] as const) {
      await press(page, name);
      assert.deepEqual([await color(page), await pressed.allInnerTexts()], [shade, [name]]);
    }
    // The choice lasts until the page closes, also when it comes back with the back button.
    await press(page, 'Dark');
    await comeBack(page);
    assert.deepEqual([await color(page), await pressed.allInnerTexts()], [shades.dark, ['Dark']]);
    await page.reload();
    assert.deepEqual([await color(page), await pressed.allInnerTexts()], [shades.light, ['System']]);
    assert.deepEqual(errors, []);
  });
});

test('a choice the browser can’t save stays when the page comes back', async () => {
  const shades = await colors();
  await open('/', { colorScheme: 'light' }, async (page) => {
    // As when the storage is full: what was saved before can still be read.
    await page.evaluate(() => {
      localStorage.setItem('theme', 'light');
      Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
    });
    await press(page, 'Dark');
    await comeBack(page);
    assert.deepEqual(await theme(page), { chosen: 'dark', kept: 'light', page: shades.dark, pressed: ['Dark'] });
  });
});

test('forced colours keep what only a fill shows', (context) => eachPage(context, async (_, db) => {
  await open('/', { forcedColors: 'active', db }, async (page) => {
    const styles = (selector: string, pseudo?: string) => page.locator(selector).evaluateAll((elements, part) => elements.map((element) => {
      const { backgroundColor, color, borderTopColor, borderTopStyle, borderTopWidth } = getComputedStyle(element, part);
      // What can be seen: a transparent part shows the colour behind it.
      const clear = (fill: string) => /^rgba\(.*, 0\)$/.test(fill);
      let fill = backgroundColor;
      for (let behind: Element | null = element; behind && clear(fill); behind = behind.parentElement) fill = getComputedStyle(behind).backgroundColor;
      return { fill, text: color, edge: borderTopColor, border: borderTopStyle !== 'none' && parseFloat(borderTopWidth) >= 1 };
    }), pseudo);
    const behind = (await styles('body'))[0]!.fill;

    // The panel, and the label of a service that is down or in maintenance.
    const framed = await styles('.intro, .state.down, .state.work');
    assert.ok(framed.length);
    for (const { border, edge } of framed) assert.ok(border && edge !== behind, 'no border that can be seen');

    // The dot of a service that works.
    const dots = await styles('.service .state.up', '::before');
    if (await page.title().then((title) => title.endsWith(': All systems operational'))) assert.equal(dots.length, services.length);
    for (const { fill } of dots) assert.notEqual(fill, behind, 'the dot can’t be seen');

    // The chosen theme, also after another choice.
    for (const name of ['System', 'Dark']) {
      await page.getByRole('button', { name }).click();
      const [chosen, ...more] = await styles('.theme [aria-pressed="true"]');
      const others = await styles('.theme [aria-pressed="false"]');
      assert.deepEqual([more.length, others.length], [0, 2]);
      assert.notEqual(chosen!.fill, chosen!.text);
      for (const { fill } of others) assert.notEqual(fill, chosen!.fill, `“${name}” doesn’t look chosen`);
    }
  });
}));
