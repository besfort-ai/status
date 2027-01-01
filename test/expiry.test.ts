import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { before, beforeEach, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { expiries, maintenance, notes, services } from '../src/config.ts';
import worker, { run, type Env } from '../src/index.ts';
import { read } from '../src/store.ts';
import { database } from './d1.ts';

Object.assign(crypto.subtle, { timingSafeEqual });

const KEY = 'a-long-random-key';
const website = { id: 'website', name: 'Website', url: 'https://www.example.com/', word: 'Example' };

let env: Env;
let sent: string[];
let phone: boolean;
let key: CryptoKey;
let certs: object;

before(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  certs = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
});

beforeEach(() => {
  env = {
    DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1', NUMBERS_KEY: KEY,
    ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com',
  };
  services.splice(0, services.length, website);
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  sent = [];
  phone = true;
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } });
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith('https://api.telegram.org/')) {
      if (!phone) return new Response('', { status: 500 });
      sent.push(JSON.parse(String(init.body)).text);
      return new Response('{}');
    }
    if (url.startsWith('https://team.cloudflareaccess.com/')) return Response.json(certs);
    return new Response(website.word);
  }) as typeof fetch;
});

const request = (path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(`https://status.example.com${path}`, init) as Parameters<typeof worker.fetch>[0], env,
    { waitUntil: () => undefined } as unknown as ExecutionContext) as Promise<Response>;

const post = (body: BodyInit, headers: Record<string, string> = { authorization: `Bearer ${KEY}` }, method = 'POST') =>
  request('/expiries', { method, headers, ...(method === 'POST' && { body, duplex: 'half' }) } as RequestInit);

async function signedIn(path: string) {
  const jwt = await new SignJWT({ email: 'me@example.com' }).setProtectedHeader({ alg: 'RS256', kid: '1' })
    .setIssuer('https://team.cloudflareaccess.com').setAudience('checks').setIssuedAt().setExpirationTime('10h').sign(key);
  return request(path, { headers: { 'cf-access-jwt-assertion': jwt } });
}

const roundAt = (time: string) => run(env, Date.parse(time) / 1000, 0);
const warnings = () => sent.filter((text) => text.includes('⏳')).map((text) => text.split('\n')[0]);

test('pushing expiries without the right key looks like an unknown address', async () => {
  const body = JSON.stringify([{ what: 'API key', on: '2027-04-30' }]);
  for (const headers of [{}, { authorization: 'Bearer wrong-key' }, { authorization: KEY }] as Record<string, string>[]) {
    const response = await post(body, headers);
    assert.deepEqual([response.status, await response.text()], [404, 'Not found']);
  }
  assert.equal((await post('', undefined, 'GET')).status, 404);
  delete env.NUMBERS_KEY;
  assert.equal((await post(body)).status, 404);
});

test('a pushed expiry list with a mistake is refused, and what was stored stays', async () => {
  const valid = [{ what: 'Deploy key', on: '2027-04-30' }];
  assert.equal((await post(JSON.stringify(valid))).status, 204);

  const bad: Record<string, unknown> = {
    'not a list': { what: 'Deploy key', on: '2027-04-30' },
    'null': null,
    'unknown field': [{ what: 'Deploy key', on: '2027-04-30', extra: 1 }],
    'empty what': [{ what: ' ', on: '2027-04-30' }],
    'multiline what': [{ what: 'a\nb', on: '2027-04-30' }],
    'control char in what': [{ what: 'a\u0007b', on: '2027-04-30' }],
    'what over 100 chars': [{ what: 'a'.repeat(101), on: '2027-04-30' }],
    'non-existent date': [{ what: 'Deploy key', on: '2027-02-30' }],
    'wrong date format': [{ what: 'Deploy key', on: '2027-4-30' }],
    'timestamp instead of day': [{ what: 'Deploy key', on: '2027-04-30T00:00Z' }],
    'duplicate entry': [{ what: 'Deploy key', on: '2027-04-30' }, { what: 'Deploy key', on: '2027-04-30' }],
    'over 100 entries': Array.from({ length: 101 }, (_, i) => ({ what: `Key ${i}`, on: '2027-04-30' })),
  };
  for (const [label, payload] of Object.entries(bad)) {
    const response = await post(JSON.stringify(payload));
    assert.equal(response.status, 400, label);
  }
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post(`[${JSON.stringify({ what: 'a', on: '2027-04-30' })}${' '.repeat(17_000)}]`)).status, 400);

  const data = await (await signedIn('/checks/results.json')).json() as { expiries: { what: string; on: string }[] };
  assert.deepEqual(data.expiries.map(({ what, on }) => ({ what, on })), valid);
});

test('pushed expiries warn 14 days and 3 days before at 07:00 UTC', async () => {
  assert.equal((await post(JSON.stringify([{ what: 'Certificate of shop.example.com', on: '2027-01-31' }]))).status, 204);
  await roundAt('2027-01-17T06:58Z');
  assert.deepEqual(warnings(), []);
  await roundAt('2027-01-17T07:00Z');
  await roundAt('2027-01-17T07:02Z');
  await roundAt('2027-01-28T06:58Z');
  assert.deepEqual(warnings(), ['⏳ Certificate of shop.example.com: runs out in 14 days, on 31 Jan 2027.']);
  await roundAt('2027-01-28T07:00Z');
  await roundAt('2027-01-28T07:02Z');
  assert.deepEqual(warnings(), [
    '⏳ Certificate of shop.example.com: runs out in 14 days, on 31 Jan 2027.',
    '⏳ Certificate of shop.example.com: runs out in 3 days, on 31 Jan 2027.',
  ]);
});

test('replacing or deleting a pushed expiry clears its warning without an all-clear', async () => {
  assert.equal((await post(JSON.stringify([{ what: 'Signing key', on: '2027-01-31' }]))).status, 204);
  phone = false;
  await roundAt('2027-01-17T07:00Z');
  // Renewed to a later date.
  assert.equal((await post(JSON.stringify([{ what: 'Signing key', on: '2027-05-01' }]))).status, 204);
  phone = true;
  await roundAt('2027-01-18T12:00Z');
  assert.deepEqual(warnings(), []);
  assert.equal((await read(env.DB, Date.parse('2027-01-18T12:00Z') / 1000)).outages.length, 0);

  // Warns again 14 days before the new date.
  await roundAt('2027-04-17T07:00Z');
  assert.deepEqual(warnings(), ['⏳ Signing key: runs out in 14 days, on 1 May 2027.']);

  // Empty list removes the warning silently.
  assert.equal((await post('[]')).status, 204);
  await roundAt('2027-04-17T07:02Z');
  assert.equal((await read(env.DB, Date.parse('2027-04-17T07:02Z') / 1000)).outages.length, 0);
  assert.equal(sent.filter((text) => text.includes('🟢')).length, 0);
});

test('pushed expiries merge with config.ts on /checks and stay out of public pages', async () => {
  expiries.push({ what: 'Static key', on: '2027-06-01' }, { what: 'Shared key', on: '2027-05-01' });
  assert.equal((await post(JSON.stringify([
    { what: 'Shared key', on: '2027-05-01' },
    { what: 'Pushed key', on: '2027-04-01' },
  ]))).status, 204);

  const data = await (await signedIn('/checks/results.json')).json() as { expiries: { what: string; on: string }[] };
  assert.deepEqual(data.expiries.map(({ what, on }) => ({ what, on })), [
    { what: 'Pushed key', on: '2027-04-01' },
    { what: 'Shared key', on: '2027-05-01' },
    { what: 'Static key', on: '2027-06-01' },
  ]);

  const html = await (await signedIn('/checks')).text();
  assert.match(html, /Pushed key/);
  for (const path of ['/', '/status.json', '/feed.xml']) {
    assert.doesNotMatch(await (await request(path)).text(), /Pushed key|Static key|Shared key/, path);
  }
});
