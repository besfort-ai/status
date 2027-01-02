import assert from 'node:assert/strict';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { links } from '../src/config.ts';
import worker, { type Env } from '../src/index.ts';
import { bars, escape } from '../src/layout.ts';
import { database } from './d1.ts';

// Part of the Workers runtime, but not of Node.
Object.assign(crypto.subtle, { timingSafeEqual });

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'strict-transport-security': 'max-age=31536000',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
};

beforeEach(() => {
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } });
});

const visit = async (path: string, settings: Partial<Env> = {}, headers: Record<string, string> = {}): Promise<Response> =>
  await worker.fetch!(new Request(`https://status.example.com${path}`, { headers }) as never, { DB: database(), ...settings } as Env, { waitUntil: () => undefined } as never) as unknown as Response;

const gone = () => { throw new Error('gone'); };

const secure = (response: Response, what: string) => {
  for (const [name, value] of Object.entries(SECURITY)) assert.equal(response.headers.get(name), value, `${name} on ${what}`);
};

test('the public page has the security headers, also when the results can’t be read', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  secure(await visit('/'), 'the page');
  secure(await visit('/', { DB: { prepare: gone, batch: gone } as unknown as D1Database }), 'the page without results');
});

test('the pages behind the sign-in have the security headers', async (context) => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = [{ ...(await exportJWK(publicKey)), kid: '1', alg: 'RS256' }];
  context.mock.method(globalThis, 'fetch', async () => Response.json({ keys }));
  const jwt = await new SignJWT({ email: 'me@example.com' }).setProtectedHeader({ alg: 'RS256', kid: '1' })
    .setIssuer('https://team.cloudflareaccess.com').setAudience('checks').setIssuedAt().setExpirationTime('1h').sign(privateKey);
  const settings = { ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com' };
  for (const path of ['/checks', '/checks/results.json']) {
    const response = await visit(path, settings, { 'cf-access-jwt-assertion': jwt });
    assert.equal(response.status, 200, path);
    secure(response, path);
  }
});

test('the files have the same security headers', () => {
  const rules = readFileSync(join(import.meta.dirname, '../public/_headers'), 'utf8').split('\n\n')[0]!.toLowerCase();
  assert.ok(rules.startsWith('/*\n'));
  for (const [name, value] of Object.entries(SECURITY)) assert.ok(rules.includes(`\n  ${name}: ${value.toLowerCase()}`), name);
});

test('the page runs its theme script before the style sheet, and the policy allows just that one', async () => {
  const response = await visit('/');
  const html = await response.text();
  const [before, after, ...more] = html.split('<script>');
  assert.ok(after);
  assert.deepEqual(more, []);
  assert.ok(!before!.includes('/style.css') && after.includes('/style.css'));
  const hash = createHash('sha256').update(after.split('</script>')[0]!).digest('base64');
  assert.ok(response.headers.get('content-security-policy')!.endsWith(`; script-src 'sha256-${hash}'`), hash);
});

test('the theme switch is hidden until the script shows it', async () => {
  const html = await (await visit('/')).text();
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /<div class="theme" role="group" aria-label="Theme" hidden>/);
  for (const [value, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
    assert.match(html, new RegExp(`<button type="button" value="${value}" aria-pressed="(true|false)">${label}</button>`));
  }
});

test('the bottom of the page leads to the feed, the data and your links', async () => {
  const footer = (await (await visit('/')).text()).match(/<footer>[\s\S]*<\/footer>/)![0];
  // From src/config.ts, so the test also passes with your links.
  for (const [text, url] of [['RSS / Atom', '/feed.xml'], ['JSON', '/status.json'], ...Object.entries(links)]) {
    assert.ok(footer.includes(`<a href="${escape(url!)}">${escape(text!)}</a>`), text);
  }
});

test('the public style sheet has nothing of the checks page', () => {
  const style = readFileSync(join(import.meta.dirname, '../public/style.css'), 'utf8');
  for (const selector of ['.checks', '.kpi', '.tabs', '.badge', '.attention', '.mute ', '.meter', '.amounts', '.messages', 'table', '.old']) {
    assert.ok(!style.includes(selector), selector);
  }
});

test('the bars are drawn without stretching, so their corners stay round', async () => {
  const svg = bars([], 0);
  assert.ok(!svg.includes('viewBox') && !svg.includes('preserveAspectRatio'));
  const rects = [...svg.matchAll(/<rect class="none" x="([\d.]+)%" width="([\d.]+)%" height="100%" rx="1.5">/g)];
  assert.equal(rects.length, 90);
  assert.equal(Number(rects[0]![1]), 0);
  const [, x, width] = rects[89]!;
  assert.ok(Math.abs(Number(x) + Number(width) - 100) < 0.25);
});

test('the footer names the current year', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2031-05-01T00:00:00Z') });
  assert.match(await (await visit('/')).text(), /© 2031 Besfort ·/);
});
