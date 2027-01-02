// What only the page behind the sign-in has: Cloud health, the Relay heartbeat, alarms about CI, the list of
// blocked work, and snoozing and muting alarms.
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { afterEach, before, beforeEach, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { services } from '../src/config.ts';
import worker, { run, type Env } from '../src/index.ts';
import { database, troubled } from './d1.ts';

Object.assign(crypto.subtle, { timingSafeEqual });

const website = { id: 'website', name: 'Website', url: 'https://www.example.com/', word: 'Example' };
const CLOUD = 'https://cloud.example.com/health';
const ORIGIN = 'https://status.example.com';

let env: Env;
let token: string;
let certs: object;
let sent: string[];
let cloudUp: boolean;
let now: number;
const realNow = Date.now;

before(async () => {
  const pair = await generateKeyPair('RS256');
  certs = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
  token = await new SignJWT({ email: 'me@example.com' }).setProtectedHeader({ alg: 'RS256', kid: '1' })
    .setIssuer('https://ops.cloudflareaccess.com').setAudience('checks').setExpirationTime('100y').sign(pair.privateKey);
});

beforeEach(() => {
  env = {
    DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1', NUMBERS_KEY: 'key', CLOUD_HEALTH_URL: CLOUD,
    ACCESS_TEAM: 'ops', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com',
  };
  services.splice(0, services.length, website);
  sent = [];
  cloudUp = true;
  // A Sunday, so no weekly summary goes out.
  now = Date.parse('2027-01-10T12:00Z') / 1000;
  Date.now = () => now * 1000;
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/cdn-cgi/access/certs')) return Response.json(certs);
    if (String(url).startsWith('https://api.telegram.org/')) {
      sent.push(JSON.parse(String(init?.body)).text);
      return new Response('{}');
    }
    if (url === CLOUD) return new Response('', { status: cloudUp ? 200 : 503 });
    return new Response('Example');
  }) as typeof fetch;
});

afterEach(() => { Date.now = realNow; });

const ask = (path: string, init: RequestInit = {}, signedIn = true) => worker.fetch!(
  new Request(`${ORIGIN}${path}`, { ...init, headers: { ...(signedIn && { 'cf-access-jwt-assertion': token }), ...init.headers as Record<string, string> } }) as never,
  env, { waitUntil: () => undefined } as never);
const page = async () => (await ask('/checks')).text();
const round = async (minutes = 2) => {
  now += minutes * 60;
  await run(env, now, 0);
};
const push = async (path: string, body?: unknown, key = 'key') => (await ask(path, {
  method: 'POST', headers: { authorization: `Bearer ${key}` }, ...(body !== undefined && { body: JSON.stringify(body) }),
}, false)).status;
const mute = async (id: string, action: string, origin = ORIGIN, signedIn = true) =>
  (await ask('/checks/mute', { method: 'POST', headers: { origin }, body: new URLSearchParams({ id, action }) }, signedIn)).status;
const telemetry = (changed: object = {}) => ({
  agents: [{ id: 'agent-a', state: 'busy', windows: [{ kind: '5h', used: 0.1 }, { kind: '7d', used: 0.1 }] }], health: [],
  queue: { ready: 0, inProgress: 1, inReview: 0, blocked: 0, open: 1, failureRate24h: 0.01 },
  ci: { minutesUsed: 10, minutesLimit: 100, runnersOnline: 2 },
  ...changed,
});

test('Cloud health is checked and alarms, and shows only behind the sign-in', async () => {
  await round();
  assert.match(await page(), /Cloud health/);
  cloudUp = false;
  await round();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Cloud health: down since/);
  for (const path of ['/', '/status.json', '/feed.xml']) {
    const text = await (await ask(path, {}, false)).text();
    assert.equal(/cloud health|cloud\.example|relay/i.test(text), false, path);
  }
});

test('without its address Cloud health says that it is not set up', async () => {
  delete env.CLOUD_HEALTH_URL;
  await round();
  assert.match(await page(), /Cloud health.*?Not set up/s);
});

test('the Relay heartbeat alarms when it stops, and when it is back', async () => {
  await round();
  assert.match(await page(), /Relay heartbeat.*?No heartbeat yet/s);
  assert.equal(await push('/heartbeat', undefined, 'wrong'), 404);
  assert.equal(await push('/heartbeat'), 204);
  await round();
  assert.deepEqual(sent, []);
  await round(10);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /🔴 Relay heartbeat: nothing received since/);
  assert.match(await page(), /Relay heartbeat has stopped/);
  await push('/heartbeat');
  await round();
  assert.match(sent[1]!, /🟢 Relay heartbeat: arriving again/);
});

test('telemetry alarms do not end the heartbeat alarm, and the other way round', async () => {
  await push('/heartbeat');
  await push('/telemetry', telemetry({ ci: { runnersOnline: 0 } }));
  await round(12);
  assert.match(sent[0]!, /Relay heartbeat/);
  assert.match(sent[0]!, /no self-hosted runner is online/);
  await round();
  assert.equal(sent.length, 1);
});

test('alarms for CI minutes from 80%, no runner online and many failed jobs', async () => {
  await push('/telemetry', telemetry({
    ci: { minutesUsed: 79, minutesLimit: 100, runnersOnline: 1 },
    queue: { ready: 0, inProgress: 1, inReview: 0, blocked: 0, open: 1, failureRate24h: 0.19 },
  }));
  await round();
  assert.deepEqual(sent, []);
  await push('/telemetry', telemetry({
    ci: { minutesUsed: 80, minutesLimit: 100, runnersOnline: 0 },
    queue: { ready: 0, inProgress: 1, inReview: 0, blocked: 0, open: 1, failureRate24h: 0.2 },
  }));
  await round();
  assert.match(sent[0]!, /CI: 80% of the minutes used/);
  assert.match(sent[0]!, /CI: no self-hosted runner is online/);
  assert.match(sent[0]!, /CI: 20% of jobs failed in 24 h/);
  const html = await page();
  assert.match(html, /No self-hosted runner is online/);
  assert.match(html, /20% of jobs failed/);
  // A payload that says nothing about CI ends none of them.
  await push('/telemetry', telemetry({ ci: undefined, queue: undefined, agents: [] }));
  await round();
  assert.equal(sent.length, 1);
  await push('/telemetry', telemetry());
  await round();
  assert.match(sent[1]!, /minutes.*under 80%/);
  assert.match(sent[1]!, /runner is online again/);
  assert.match(sent[1]!, /failure rate is back under 20%/);
});

test('blocked work is listed with links, only behind the sign-in', async () => {
  const blocked = [{ title: 'Needs <a> key', url: 'https://tracker.example.com/items/a', since: now - 3600 }];
  assert.equal(await push('/telemetry', telemetry({ blocked })), 204);
  await round();
  const html = await page();
  assert.match(html, /Blocked work.*href="https:\/\/tracker\.example\.com\/items\/a"[^>]*>Needs &#60;a&#62; key</s);
  for (const path of ['/', '/status.json', '/feed.xml']) {
    assert.equal((await (await ask(path, {}, false)).text()).includes('tracker.example.com'), false, path);
  }
  assert.equal((await ask('/checks', {}, false)).status, 404);
  assert.equal((await ask('/checks/results.json', {}, false)).status, 404);
  for (const url of ['javascript:alert(1)', 'http://tracker.example.com/a', 'nothing']) {
    assert.equal(await push('/telemetry', telemetry({ blocked: [{ title: 'x', url }] })), 400, url);
  }
});

test('only a signed-in person on our own page can snooze or mute', async () => {
  assert.equal(await mute('website', 'mute', ORIGIN, false), 404);
  assert.equal(await mute('website', 'mute', 'https://elsewhere.example.com'), 403);
  assert.equal(await mute('website', 'forever'), 400);
  assert.equal(await mute('', 'mute'), 400);
  assert.equal(await mute('website', 'mute'), 303);
  assert.match(await page(), /Muted/);
});

test('a snoozed alarm is held back and told when the snooze is over and it goes on', async () => {
  await mute('cloud', '1h');
  cloudUp = false;
  await round();
  await round();
  assert.deepEqual(sent, []);
  assert.match(await page(), /Snoozed until/);
  await round(60);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Cloud health: down since/);
});

test('what starts and ends while muted is never told', async () => {
  await mute('cloud', 'mute');
  cloudUp = false;
  await round();
  cloudUp = true;
  await round();
  assert.equal(await mute('cloud', 'unmute'), 303);
  await round();
  assert.deepEqual(sent, []);
  assert.match(await page(), /Muted, so no message/);
});

test('the end of a muted alarm is not told, and a new one is after unmuting', async () => {
  await push('/telemetry', telemetry({ ci: { runnersOnline: 0 } }));
  await round();
  assert.equal(sent.length, 1);
  await mute('telemetry/ci/runners', 'mute');
  await push('/telemetry', telemetry());
  await round();
  await mute('telemetry/ci/runners', 'unmute');
  await round();
  assert.equal(sent.length, 1);
  await push('/telemetry', telemetry({ ci: { runnersOnline: 0 } }));
  await round();
  assert.equal(sent.length, 2);
});

test('the database of the tests refuses a SELECT with more than five parts, like D1', async () => {
  const parts = (count: number) => Array(count).fill('SELECT 1 AS one').join(' UNION ALL ');
  assert.equal((await env.DB.prepare(parts(5)).all()).results.length, 5);
  await assert.rejects(async () => env.DB.prepare(parts(6)).all(), /too many terms in compound SELECT/);
});

/** Remembers what was told, like the cache of a Cloudflare location. */
const location = () => {
  const told = new Set<string>();
  Object.assign(globalThis, { caches: { default: {
    match: async ({ url }: Request) => (told.has(url) ? new Response('[]') : undefined),
    put: async ({ url }: Request) => { told.add(url); },
  } } });
};

test('a muted service is not named, and raises no new message, while the database can’t be written', async () => {
  location();
  await mute('cloud', 'mute');
  env.DB = troubled(env.DB, ([first]) => (/^(INSERT|UPDATE|DELETE)/.test(first!) ? 'fails' : undefined)).db;
  await round();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Database: not working\..*\nNo outage found in this check\.\n/);
  cloudUp = false;
  await round();
  cloudUp = true;
  await round();
  assert.equal(sent.length, 1);
});

test('the message about the database says when only something muted is down', async () => {
  await mute('cloud', 'mute');
  cloudUp = false;
  env.DB = troubled(env.DB, ([first]) => (/^(INSERT|UPDATE|DELETE)/.test(first!) ? 'fails' : undefined)).db;
  await round();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /\nNo outage found in this check, apart from what is muted\.\n/);
  assert.equal(sent[0]!.includes('Cloud'), false);
});

test('a muted service is not named when only the second look at the news fails', async () => {
  await mute('cloud', 'mute');
  cloudUp = false;
  await push('/telemetry', telemetry({ ci: { runnersOnline: 0 } }));
  let looks = 0;
  env.DB = troubled(env.DB, ([first]) => (first!.startsWith('SELECT * FROM outages WHERE (told_down') && ++looks > 1 ? 'fails' : undefined)).db;
  await round();
  assert.equal(looks, 2);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Database: not working\./);
  assert.equal(sent[0]!.includes('Cloud'), false);
});

test('a muted service is named when the database can’t say what is muted', async () => {
  await mute('cloud', 'mute');
  cloudUp = false;
  env.DB = troubled(env.DB, () => 'fails').db;
  await round();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Down in this check: Cloud health\./);
});
