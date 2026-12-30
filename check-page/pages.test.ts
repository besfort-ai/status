// The pages as the Worker makes them, from made-up results. Nothing is read from the network.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { chromium, type Browser } from 'playwright';
import { address } from '../src/config.ts';
import { look, watch } from './look.ts';
import { PUBLIC, serve } from './serve.ts';
import { env, states } from './states.ts';

const WIDTHS = [1280, 390, 320];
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
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme });
  try {
    await serve(context, { db, token });
    const page = await context.newPage();
    const errors = watch(page);
    const response = await page.goto(`${address}${path}`);
    assert.equal(response!.status(), status);
    // The made-up results really lead to the state that is meant to be checked.
    assert.equal(await page.locator('h1').innerText(), heading);
    const found = await look(page);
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
