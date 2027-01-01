// The pages as the Worker makes them, from made-up results. Nothing is read from the network.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { chromium, type Browser, type Page } from 'playwright';
import { address, notes } from '../src/config.ts';
import { look, watch } from './look.ts';
import { PUBLIC, serve } from './serve.ts';
import { env, states } from './states.ts';

const WIDTHS = [1440, 1280, 390, 320];
const HEIGHTS: Record<number, number> = { 1440: 900, 390: 844 };
let browser: Browser;
/** A dark theme is checked as soon as the style sheet has one. */
let schemes: ('light' | 'dark')[];
let token: string;

before(async () => {
  browser = await chromium.launch();
  const style = await readFile(join(PUBLIC, 'style.css'), 'utf8');
  schemes = /prefers-color-scheme|light-dark\(/.test(style) ? ['light', 'dark'] : ['light'];

  // A sign-in with a key of its own, which the Worker is told is the key of the team.
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = [{ ...(await exportJWK(publicKey)), kid: '1', alg: 'RS256' }];
  token = await new SignJWT({ email: env.ACCESS_EMAIL })
    .setProtectedHeader({ alg: 'RS256', kid: '1' }).setIssuer(`https://${env.ACCESS_TEAM}.cloudflareaccess.com`)
    .setAudience(env.ACCESS_AUD!).setExpirationTime('1h').sign(privateKey);
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/cdn-cgi/access/certs')) return Response.json({ keys });
    // The free amounts at Cloudflare.
    return Response.json({ data: { viewer: { accounts: [{
      storage: [{ max: { payloadSize: 8.5e9, metadataSize: 0 } }],
      operations: [{ sum: { requests: 600_000 }, dimensions: { actionType: 'PutObject' } }],
      workers: [{ sum: { requests: 1200 } }],
      database: [{ sum: { rowsRead: 40_000, rowsWritten: 900 } }],
    }] } } });
  };
});
after(() => browser.close());

/** Opens one address in a browser and fails with everything that is wrong with it. */
async function check(path: string, width: number, scheme: 'light' | 'dark', { heading, db = env.DB, status = 200 }: {
  heading: string; db?: D1Database; status?: number;
}) {
  const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] ?? 800 }, colorScheme: scheme });
  try {
    await serve(context, { db, token });
    const page = await context.newPage();
    const errors = watch(page);
    const response = await page.goto(`${address}${path}`);
    assert.equal(response!.status(), status);
    // The made-up results really lead to the state that is meant to be checked.
    assert.equal(await page.locator('h1').innerText(), heading);
    const found = await look(page);
    // The page with all checks shows one view at a time, so each of them is looked at.
    for (const tab of await page.getByRole('tab').all()) {
      await tab.click();
      found.push(...await look(page));
    }
    // Chromium writes the status of the page itself into the console too.
    const expected = (error: string) => status !== 200 && error.includes(`status of ${status}`);
    assert.deepEqual([...errors.filter((error) => !expected(error)), ...found], []);
  } finally {
    await context.close();
  }
}

/** Every width and theme of one address. */
async function everywhere(context: import('node:test').TestContext, path: string, wanted: Parameters<typeof check>[3]) {
  await Promise.all(schemes.flatMap((scheme) => WIDTHS.map((width) =>
    context.test(`${path} at ${width} pixels, ${scheme}`, () => check(path, width, scheme, wanted)))));
}

for (const state of states) {
  // The widths of one address run side by side. The states can't, because they share the made-up results.
  test(state.name, { concurrency: true }, async (context) => {
    await state.set();
    await everywhere(context, '/', { heading: state.public });
    await everywhere(context, state.path ?? '/checks', { heading: state.checks });
  });
}

test('the results can’t be read', { concurrency: true }, async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const gone = () => { throw new Error('gone'); };
  await everywhere(context, '/', { heading: 'Status unavailable', status: 503, db: { prepare: gone, batch: gone } as unknown as D1Database });
});

test('a line parts the list of services on the public page from what stands above it', async () => {
  const line = async () => {
    const context = await browser.newContext({ colorScheme: 'light' });
    try {
      await serve(context);
      const page = await context.newPage();
      await page.goto(`${address}/`);
      return await page.locator('.services').evaluate((list) => {
        const { borderTopWidth, borderTopStyle, borderTopColor } = getComputedStyle(list);
        return [list.previousElementSibling?.querySelector('h2')?.textContent, borderTopWidth, borderTopStyle, borderTopColor];
      });
    } finally {
      await context.close();
    }
  };
  const set = (name: string) => states.find((state) => state.name === name)!.set();
  const drawn = ['1px', 'solid', 'rgb(220, 220, 212)'];
  await set('one outage with notes');
  assert.deepEqual(await line(), ['Current outage', ...drawn]);
  await set('planned maintenance');
  assert.deepEqual(await line(), ['Planned maintenance', ...drawn]);
  await set('all fine');
  assert.deepEqual((await line()).slice(0, 2), [undefined, '0px']);
  notes.push({ at: new Date(Date.now() - 600_000).toISOString().replace(/:\d\d\.\d+/, ''), services: ['shop'], text: 'Orders can take longer today.' });
  assert.deepEqual(await line(), ['Notice', ...drawn]);
});

/** Opens the page with all checks in the state with this name. */
async function signedIn(name: string, width: number, use: (page: Page) => Promise<void>) {
  await states.find((state) => state.name === name)!.set();
  const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] ?? 800 } });
  try {
    await serve(context, { token });
    const page = await context.newPage();
    const errors = watch(page);
    await page.clock.install();
    await page.goto(`${address}/checks`);
    await use(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const selected = (page: Page) => page.getByRole('tab', { selected: true }).innerText();

test('when all is well, the overview fits into one window', () => signedIn('all green', 1440, async (page) => {
  assert.equal(await selected(page), 'Overview');
  assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
}));

test('the arrow keys move between the views, and the address says which one is shown', () => signedIn('all green', 390, async (page) => {
  await page.getByRole('tab', { name: 'Overview' }).focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await selected(page), 'Alerts & History');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.deepEqual([await selected(page), new URL(page.url()).hash], ['Health & Infra', '#tab-health']);
  assert.equal(await page.getByRole('tabpanel').count(), 1);
  // Each tab comes into sight when it is chosen, although not all of them fit side by side.
  await page.keyboard.press('Home');
  for (let index = 0; index < 5; index++) {
    assert.ok(await page.getByRole('tab', { selected: true }).evaluate((tab) => {
      const box = tab.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth;
    }));
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('ArrowRight');
  await page.reload();
  assert.equal(await selected(page), 'Health & Infra');
}));

test('the view, an open list and the place on the page stay when new results arrive', () => signedIn('all green', 390, async (page) => {
  await page.getByRole('tab', { name: 'Health & Infra' }).click();
  const list = page.locator('#tab-health details').first();
  await list.locator('summary').click();
  await page.evaluate(() => scrollTo(0, 400));
  await env.DB.prepare('UPDATE services SET ms = 4321').run();
  await page.clock.fastForward(61_000);
  await page.locator('#tab-health', { hasText: '4321 ms' }).waitFor();
  assert.equal(await selected(page), 'Health & Infra');
  assert.equal(await page.getByRole('tabpanel').count(), 1);
  assert.equal(await list.evaluate((element) => (element as HTMLDetailsElement).open), true);
  assert.equal(await page.evaluate(() => scrollY), 400);
}));

test('tiles with old telemetry are grey, and the one with the services is not', () => signedIn('stale telemetry', 1440, async (page) => {
  const colours = (tile: string) => page.locator('.kpi', { hasText: tile }).first().locator('.value, dd')
    .evaluateAll((values) => [...new Set(values.map((value) => getComputedStyle(value).color))]);
  const [mute, ink] = ['rgb(74, 74, 69)', 'rgb(10, 10, 10)'];
  for (const tile of ['5h window', 'Weekly window', 'Worker pool', 'Queue', 'CI / Actions']) assert.deepEqual(await colours(tile), [mute], tile);
  assert.deepEqual(await colours('Services'), [ink]);
}));

test('Show more and Show less keep the view, also after a reload', () => signedIn('all green', 390, async (page) => {
  const insert = env.DB.prepare('INSERT INTO messages (sent, kind, text, accepted) VALUES (?1, ?2, ?3, 1)');
  await env.DB.batch([1, 2, 3, 4, 5].map((index) => insert.bind(index, 'test', `Note ${index}`)));
  await page.reload();
  await page.getByRole('tab', { name: 'Alerts & History' }).click();
  for (const [link, next, query] of [['Show more', 'Show less', '?messages=all'], ['Show less', 'Show more', '']] as const) {
    await page.getByRole('link', { name: link }).click();
    await page.getByRole('link', { name: next }).waitFor();
    for (const again of [false, true]) {
      if (again) await page.reload();
      const { search, hash } = new URL(page.url());
      assert.deepEqual([await selected(page), search, hash], ['Alerts & History', query, '#tab-alerts']);
      assert.equal(await page.getByRole('link', { name: next }).isVisible(), true);
    }
  }
}));

test('a page that was left open says from which day its results are', () => signedIn('all green', 1440, async (page) => {
  const from = await page.locator('.from').innerText();
  assert.match(from, /^\d+ \w+, \d\d:\d\d$/);
  await page.route('**/checks', (route) => route.fulfill({ body: '' }));
  await page.clock.fastForward(200_000);
  await page.getByText(`The results below are from ${from}.`).waitFor();
}));
