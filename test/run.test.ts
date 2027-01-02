import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { before, beforeEach, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { expiries, maintenance, name, notes, services } from '../src/config.ts';
import worker, { planned, run, type Env } from '../src/index.ts';
import { page, unavailable } from '../src/page.ts';
import { status } from '../src/status.ts';
import { messages, note, read } from '../src/store.ts';
import { percent } from '../src/words.ts';
import { database } from './d1.ts';

// A Sunday, so no weekly summary goes out.
const START = Date.parse('2027-01-10T12:00Z') / 1000;
const MONDAY = Date.parse('2027-01-11T07:00Z') / 1000;
// Not the services in src/config.ts, so the tests also pass with yours.
const website = { id: 'website', name: 'Website', url: 'https://www.example.com/', word: 'Example' };
const shop = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' };

// Part of the Workers runtime, but not of Node.
Object.assign(crypto.subtle, { timingSafeEqual });

let env: Env;
let answers: Record<string, () => Response>;
let requests: string[];
let sent: string[];
let phone: boolean;
let key: CryptoKey;
let certs: object;
/** What Cloudflare says about the free amounts, or an error. */
let used: { storage?: number; writes?: number; reads?: number; requests?: number; gap?: boolean; stuck?: string } | undefined;

before(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  certs = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
});

const good = (word = '') => () => new Response(`<p>${word}</p>`);
const round = (minutes: number) => run(env, START + minutes * 60, 0);

beforeEach(() => {
  env = {
    DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1',
    ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com',
  };
  services.splice(0, services.length, website);
  answers = { [website.url]: good(website.word), [shop.url]: good(shop.word) };
  requests = [];
  sent = [];
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } });
  phone = true;
  used = {};
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://api.telegram.org/')) {
      if (!phone) return new Response('', { status: 500 });
      sent.push(JSON.parse(String(init?.body)).text);
      return new Response('{}');
    }
    if (String(url) === 'https://team.cloudflareaccess.com/cdn-cgi/access/certs') return Response.json(certs);
    if (String(url) === 'https://api.cloudflare.com/client/v4/graphql') {
      if (!used) return Response.json({ data: null, errors: [{ message: 'no access' }] });
      const { storage = 0, writes = 0, reads = 0, requests: calls = 0, gap, stuck } = used;
      const { now } = JSON.parse(String(init?.body)).variables;
      return Response.json({ data: { viewer: { accounts: [{
        storage: stuck && now.startsWith(stuck) ? [] : [{ max: { payloadSize: storage, metadataSize: 0 } }],
        operations: gap ? [] : Object.entries({ PutObject: writes, GetObject: reads, DeleteObject: 9e9 }).map(([actionType, count]) => ({ sum: { requests: count }, dimensions: { actionType } })),
        workers: calls ? [{ sum: { requests: calls } }] : [],
        database: [],
      }] } } });
    }
    requests.push(url);
    return answers[url]!();
  }) as typeof fetch;
});

test('says nothing while all is operational', async () => {
  await round(0);
  await round(2);
  assert.deepEqual(sent, []);
  const html = page(await read(env.DB, START + 150), START + 150);
  assert.match(html, /<h1>All systems operational<\/h1>/);
  assert.match(html, /100\.00%/);
});

test('one lost request is not an outage', async () => {
  let first = true;
  answers[website.url] = () => {
    if (!first) return good(website.word)();
    first = false;
    throw new TypeError('lost');
  };
  await round(0);
  assert.deepEqual(sent, []);
  assert.equal(requests.filter((url) => url === website.url).length, 2);
});

test('one message when it goes down, none while it stays down, one when it is back', async () => {
  answers[website.url] = () => new Response('', { status: 503 });
  await round(0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Website: down since 10 Jan.*Answered with error 503\./);
  await round(2);
  await round(4);
  assert.equal(sent.length, 1);
  assert.match(page(await read(env.DB, START + 250), START + 250), /<h1>Website outage<\/h1>/);

  answers[website.url] = good(website.word);
  await round(6);
  await round(8);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /Website: back after 6 min\./);
  const { outages } = await read(env.DB, START + 480);
  assert.equal(outages.length, 1);
  assert.equal(outages[0]!.ended, START + 360);
});

test('an answer without the word is down', async () => {
  answers[website.url] = good('something else');
  await round(0);
  assert.match(sent[0]!, /wrong content/);
});

test('several services go into one message', async () => {
  services.push(shop);
  for (const { url } of services) answers[url] = () => { throw new TypeError('gone'); };
  await round(0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.match(/: down since/g)!.length, services.length);
  assert.match(page(await read(env.DB, START), START), /<h1>Major outage<\/h1>/);
});

test('an alarm that did not go out is sent with the next round', async () => {
  phone = false;
  answers[website.url] = () => new Response('', { status: 500 });
  await round(0);
  assert.deepEqual(sent, []);
  phone = true;
  await round(2);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /: down since/);
});

test('planned maintenance raises no alarm and does not count', async () => {
  maintenance.push({ from: '2027-01-10T11:00Z', to: '2027-01-10T13:00Z', services: ['website'], text: 'Moving <house>' });
  answers[website.url] = () => new Response('', { status: 500 });
  await round(0);
  assert.deepEqual(sent, []);
  const history = await read(env.DB, START);
  assert.equal(history.days.some(({ service }) => service === 'website'), false);
  const html = page(history, START);
  assert.match(html, /Planned maintenance/);
  assert.match(html, /Moving &#60;house&#62;/);
  assert.equal(planned('website', START + 3600), false);
});

test('old checks do not look current', async () => {
  await round(0);
  assert.match(page(await read(env.DB, START + 3600), START + 3600), /No recent checks/);
});

test('one service without data does not hide the others', async () => {
  await round(0);
  services.push(shop);
  assert.match(page(await read(env.DB, START), START), /No recent checks for one service/);
});

test('uptime is rounded down to two digits', () => {
  assert.equal(percent(57, 100), '57%');
  assert.equal(percent(99_999, 100_000), '99.99%');
});

test('uptime says since when it counts', async () => {
  answers[website.url] = () => new Response('', { status: 500 });
  await run(env, START - 10 * 86400, 0);
  answers[website.url] = good(website.word);
  await round(0);
  assert.match(page(await read(env.DB, START), START), /Uptime since 31 Dec: <strong>50\.00%/);
  const later = START + 79 * 86400;
  assert.match(page(await read(env.DB, later), later), /Uptime in the last 90 days: <strong>50\.00%/);
});

test('data older than 90 days is deleted', async () => {
  await run(env, START - 120 * 86400, 0);
  await run(env, Date.parse('2027-01-10T00:00Z') / 1000, 0);
  const { results } = await env.DB.prepare('SELECT DISTINCT day FROM days').all();
  assert.equal(results.length, 1);
});

test('a service in MORE_SERVICES raises an alarm and stays off the page', async () => {
  env.MORE_SERVICES = JSON.stringify([shop]);
  maintenance.push({ from: '2027-01-11T11:00Z', to: '2027-01-11T13:00Z', services: ['shop'], text: 'New shelves' });
  answers[shop.url] = () => new Response('', { status: 503 });
  await round(0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Shop: down since/);
  const html = page(await read(env.DB, START), START);
  assert.match(html, /<h1>All systems operational<\/h1>/);
  // Your own name, description and links are outside of main and may hold these words.
  assert.equal(/shop|shelves/i.test(html.split('<main>')[1]!.split('</main>')[0]!), false);
  const data = status(await read(env.DB, START), START);
  assert.equal(JSON.parse(data).status, 'operational');
  assert.equal(/shop|shelves/i.test(data), false);
});

test('the public page shows results only, no settings and no reasons', async () => {
  env.TELEGRAM_TOKEN = 'secret-token';
  answers[website.url] = () => new Response('internal details', { status: 500 });
  await round(0);
  const history = await read(env.DB, START);
  for (const shown of [page(history, START), status(history, START)]) {
    for (const hidden of ['secret-token', 'internal details', 'TELEGRAM', 'error 500']) {
      assert.equal(shown.includes(hidden), false, hidden);
    }
  }
});

interface Claims { email?: string; audience?: string; issuer?: string; expires?: string; signedWith?: CryptoKey }

const token = ({ email = 'me@example.com', audience = 'checks', issuer = 'https://team.cloudflareaccess.com', expires = '1h', signedWith = key }: Claims = {}) =>
  new SignJWT({ email }).setProtectedHeader({ alg: 'RS256', kid: '1' })
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expires).sign(signedWith);

const visit = (path: string, { jwt, method = 'GET', origin }: { jwt?: string; method?: string; origin?: string } = {}) =>
  worker.fetch(new Request(`https://status.example.com${path}`, {
    method,
    headers: { ...(jwt && { 'cf-access-jwt-assertion': jwt }), ...(origin && { origin }) },
  }) as Parameters<typeof worker.fetch>[0], env, {} as ExecutionContext) as Promise<Response>;

test('the checks page stays closed without the right sign-in', async () => {
  const stranger = (await generateKeyPair('RS256')).privateKey;
  const wrong: Record<string, string | undefined> = {
    'no token': undefined,
    'no real token': 'abc.def.ghi',
    'another person': await token({ email: 'you@example.com' }),
    'another application': await token({ audience: 'other' }),
    'another team': await token({ issuer: 'https://other.cloudflareaccess.com' }),
    'too old': await token({ expires: '-1h' }),
    'another key': await token({ signedWith: stranger }),
  };
  for (const [what, jwt] of Object.entries(wrong)) {
    for (const path of ['/checks', '/checks/test', '/checks/results.json', '/checks/extra.js', '/checks/style.css']) {
      const response = await visit(path, { jwt, method: path === '/checks/test' ? 'POST' : 'GET', origin: 'https://status.example.com' });
      assert.equal(response.status, 404, `${what} on ${path}`);
      assert.equal(await response.text(), 'Not found');
    }
  }
  assert.deepEqual(sent, []);

  assert.equal((await visit('/checks', { jwt: await token({ email: 'Me@Example.com' }) })).status, 200);
  const jwt = await token();
  assert.equal((await visit('/checks', { jwt })).status, 200);
  for (const setting of ['ACCESS_TEAM', 'ACCESS_AUD', 'ACCESS_EMAIL'] as const) {
    const { [setting]: value } = env;
    delete env[setting];
    assert.equal((await visit('/checks', { jwt })).status, 404, `without ${setting}`);
    env[setting] = value;
  }
});

test('the keys for the sign-in belong to the team in the settings and are kept for it', async () => {
  const pair = await generateKeyPair('RS256');
  const others = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
  const reads = { team: 0, other: 0 };
  const usual = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url) === 'https://team.cloudflareaccess.com/cdn-cgi/access/certs') reads.team++;
    if (String(url) === 'https://other.cloudflareaccess.com/cdn-cgi/access/certs') {
      reads.other++;
      return Response.json(others);
    }
    return usual(url, init);
  }) as typeof fetch;

  const first = await token();
  assert.equal((await visit('/checks', { jwt: first })).status, 200);
  assert.equal((await visit('/checks', { jwt: first })).status, 200);
  assert.ok(reads.team <= 1, `${reads.team} requests for the same keys`);

  env.ACCESS_TEAM = 'other';
  const second = await token({ issuer: 'https://other.cloudflareaccess.com', signedWith: pair.privateKey });
  assert.equal((await visit('/checks', { jwt: second })).status, 200);
  assert.equal((await visit('/checks', { jwt: second })).status, 200);
  assert.equal(reads.other, 1);
  assert.equal((await visit('/checks', { jwt: first })).status, 404);
});

test('the checks page shows hidden checks, reasons and alarms, and is never stored', async () => {
  env.MORE_SERVICES = JSON.stringify([shop]);
  answers[shop.url] = () => new Response('', { status: 503 });
  await run(env, Math.floor(Date.now() / 1000), 0);
  const response = await visit('/checks', { jwt: await token() });
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const html = await response.text();
  for (const shown of ['Shop outage', 'Answered with error 503', 'Only on this page', 'On the public page', 'Alarm accepted', 'shop.example.com']) {
    assert.ok(html.includes(shown), shown);
  }
});

test('the checks page shows three messages, and all of them after Show more', async () => {
  const html = async (path = '/checks') => (await visit(path, { jwt: await token() })).text();
  for (let sent = 1; sent <= 3; sent++) await note(env.DB, { sent, kind: 'alarm', text: `Message ${sent}`, accepted: 1 });
  assert.equal((await html()).includes('Show more'), false);
  await note(env.DB, { sent: 4, kind: 'alarm', text: 'Message 4', accepted: 1 });
  assert.match(await html(), /Message 4.*Message 3.*Message 2.*href="\/checks\?messages=all#messages">Show more/s);
  assert.equal((await html()).includes('Message 1'), false);
  assert.match(await html('/checks?messages=all'), /Message 4.*Message 1.*Show less/s);
});

test('the checks page loads your own script only when there is one', async () => {
  const jwt = await token();
  const without = await visit('/checks', { jwt });
  const plain = await without.text();
  // public/checks.js looks for these.
  for (const needed of ['<meta name="version"', 'class="from"', 'id="messages"', 'id="test"']) assert.ok(plain.includes(needed), needed);
  for (const only of ['extra.js', 'id="results"']) assert.equal(plain.includes(only), false, only);
  assert.equal((await visit('/checks/extra.js', { jwt })).status, 404);

  await env.DB.prepare("INSERT INTO extras (name, body) VALUES ('checks', ?)").bind('alert(1)').all();
  const page = await visit('/checks', { jwt });
  const html = await page.text();
  assert.match(html, /<script src="\/checks\.js" defer><\/script>\s*<script src="\/checks\/extra\.js" defer blocking="render"><\/script>/);
  assert.equal(JSON.parse(/id="results">(.*?)<\/script>/.exec(html)![1]!).services[0].id, 'website');
  assert.match(page.headers.get('content-security-policy')!, /script-src 'self' 'sha256-[A-Za-z0-9+\/]{43}='; connect-src 'self'$/);
  const script = await visit('/checks/extra.js', { jwt });
  assert.equal(await script.text(), 'alert(1)');
  assert.match(script.headers.get('content-type')!, /^text\/javascript/);
  assert.equal(script.headers.get('cache-control'), 'private, no-store');
  assert.equal((await visit('/checks/extra.js')).status, 404);
});

test('the results as JSON hold the same as the page with all checks', async () => {
  const now = Math.floor(Date.now() / 1000);
  Object.assign(env, { TELEGRAM_TOKEN: 'secret-token', USAGE_TOKEN: 'usage-token', MORE_SERVICES: JSON.stringify([shop]) });
  used = { storage: 170e6, writes: 636 };
  answers[shop.url] = () => new Response('', { status: 503 });
  await run(env, now, 0);
  const response = await visit('/checks/results.json', { jwt: await token() });
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(response.headers.get('content-type')!, /^application\/json/);
  const text = await response.text();
  for (const secret of ['secret-token', 'usage-token']) assert.equal(text.includes(secret), false, secret);
  const data = JSON.parse(text);
  assert.deepEqual(data.checker, { state: 'running', lastCheck: new Date(now * 1000).toISOString(), listValid: true });
  const [first, second] = data.services;
  assert.deepEqual([first.id, first.public, first.state, first.spans.hours24.uptime, first.days.length], ['website', true, 'up', 100, 1]);
  assert.deepEqual([second.id, second.public, second.state, second.responseMs, second.spans.days90.uptime], ['shop', false, 'down', null, 0]);
  assert.match(second.reason, /503/);
  assert.deepEqual([data.outages.length, data.outages[0].name, data.outages[0].ended, data.outages[0].alarmAccepted], [1, 'Shop', null, true]);
  assert.deepEqual([data.messages[0].kind, data.messages[0].accepted], ['alarm', true]);
  assert.deepEqual(data.usage.items[0], { id: 'r2-storage', name: 'R2 storage', used: 170e6, free: 10e9, unit: 'bytes' });
});

test('the checks page says when the checker has stopped', async () => {
  await run(env, Math.floor(Date.now() / 1000) - 3600, 0);
  const html = await (await visit('/checks', { jwt: await token() })).text();
  assert.match(html, /<h1>The checker has stopped<\/h1>/);
  assert.match(html, /No recent checks/);
  assert.equal(html.includes('>Operational<'), false);
});

test('the checks page says when MORE_SERVICES is broken', async () => {
  env.MORE_SERVICES = '[{';
  await run(env, Math.floor(Date.now() / 1000), 0);
  assert.match(await (await visit('/checks', { jwt: await token() })).text(), /MORE_SERVICES has to be a JSON list/);
});

test('the button sends a test, a form on another website does not', async () => {
  const jwt = await token();
  assert.equal((await visit('/checks/test', { jwt, method: 'POST', origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await visit('/checks/test', { jwt, method: 'POST' })).status, 403);
  assert.equal((await visit('/checks/test', { jwt })).status, 403);
  assert.deepEqual(sent, []);

  const response = await visit('/checks/test', { jwt, method: 'POST', origin: 'https://status.example.com' });
  assert.equal(response.status, 303);
  assert.equal(sent.length, 1);
  assert.match(await (await visit('/checks', { jwt })).text(), /<strong>Test<\/strong>.*Accepted/);

  const inPlace = async () => (await worker.fetch(new Request('https://status.example.com/checks/test', {
    method: 'POST', headers: { 'cf-access-jwt-assertion': jwt, origin: 'https://status.example.com', accept: 'application/json' },
  }) as Parameters<typeof worker.fetch>[0], env, {} as ExecutionContext)).json();
  assert.deepEqual(await inPlace(), { accepted: true });

  phone = false;
  assert.deepEqual(await inPlace(), { accepted: false });
  await visit('/checks/test', { jwt, method: 'POST', origin: 'https://status.example.com' });
  assert.match(await (await visit('/checks', { jwt })).text(), /<strong>Test<\/strong>.*Not accepted/);
});

/** Adds full days of good checks before today. */
const history = (now: number, from: number, to: number, checks = 720) =>
  Promise.all(Array.from({ length: from - to + 1 }, (_, index) =>
    env.DB.batch([env.DB.prepare("INSERT INTO days (service, day, checks, good, ms) VALUES ('website', ?1, ?2, ?2, 0)")
      .bind(now - (now % 86400) - (to + index) * 86400, checks)])));
const morning = () => env.DB.batch([env.DB.prepare("INSERT INTO days (service, day, checks, good, ms) VALUES ('website', ?1, 210, 210, 0)").bind(MONDAY - (MONDAY % 86400))]);

test('one summary every Monday, also when the first try fails', async () => {
  await history(MONDAY, 10, 1);
  await morning();
  await run(env, MONDAY - 86400, 0);
  assert.deepEqual(sent, []);
  phone = false;
  await run(env, MONDAY, 0);
  await run(env, MONDAY + 120, 0);
  assert.equal((await messages(env.DB, 10)).length, 1);
  phone = true;
  await run(env, MONDAY + 240, 0);
  await run(env, MONDAY + 360, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^🟢 Last 7 days: the check ran, nothing was down\.$/m);
  await run(env, MONDAY + 7 * 86400, 0);
  assert.equal(sent.length, 2);
});

test('the first summary does not claim seven days', async () => {
  await run(env, MONDAY, 0);
  assert.match(sent[0]!, /^🟢 Since 11 Jan: the check ran/);
});

test('the summary names outages, maintenance and missing checks', async () => {
  await history(MONDAY, 10, 4);
  await history(MONDAY, 2, 1);
  await history(MONDAY, 3, 3, 360);
  maintenance.push({ from: '2027-01-09T10:00Z', to: '2027-01-09T12:00Z', services: ['website'], text: 'Moving' });
  await env.DB.batch([env.DB.prepare("INSERT INTO outages (service, started, ended, reason, told_down, told_up) VALUES ('website', ?1, ?2, 'No answer', 1, 1)")
    .bind(MONDAY - 3 * 86400, MONDAY - 3 * 86400 + 600)]);
  await run(env, MONDAY, 0);
  assert.deepEqual(sent[0]!.split('\n').slice(0, 5), [
    '🟠 Last 7 days:',
    'Website: down once, 10 min in total.',
    'Website: planned maintenance of 2 h, not checked.',
    'Website: no checks for 12 h on 8 Jan.',
    'Website: no checks for 6 h 58 min on 11 Jan.',
  ]);
});

test('a mistake in MORE_SERVICES raises one alarm and stops nothing else', async () => {
  const mistakes = ['[{', '"shop"', '[1]', '[null]', '[{"name":"Shop","url":"https://shop.example.com/"}]',
    '[{"id":"shop","url":"https://shop.example.com/"}]', '[{"id":"shop","name":"Shop"}]',
    '[{"id":"website","name":"Other","url":"https://shop.example.com/"}]'];
  for (const mistake of mistakes) {
    env.DB = database();
    env.MORE_SERVICES = mistake;
    sent = [];
    answers[website.url] = () => new Response('', { status: 503 });
    await round(0);
    await round(2);
    assert.equal(sent.length, 1, mistake);
    assert.match(sent[0]!, /MORE_SERVICES: down since/, mistake);
    assert.match(sent[0]!, /Website: down since/, mistake);
    assert.equal(page(await read(env.DB, START), START).includes('MORE_SERVICES'), false);
  }
  env.MORE_SERVICES = JSON.stringify([shop]);
  sent = [];
  await round(4);
  assert.match(sent[0]!, /MORE_SERVICES: back after 4 min/);
});

test('the checks page does not call maintenance a stopped checker', async () => {
  const now = Date.now();
  maintenance.push({ from: new Date(now - 3_600_000).toISOString(), to: new Date(now + 3_600_000).toISOString(), services: ['website'], text: 'Moving' });
  await run(env, Math.floor(now / 1000) - 7200, 0);
  assert.match(await (await visit('/checks', { jwt: await token() })).text(), /<h1>Planned maintenance<\/h1>/);
});

test('a free amount that is half used raises one alarm, and another one at 80%', async () => {
  env.USAGE_TOKEN = 'token';
  used = { storage: 4.9e9, writes: 499_999, reads: 4_999_999, requests: 49_999 };
  await round(0);
  assert.deepEqual(sent, []);

  used = { storage: 5.2e9, writes: 10 };
  await round(2);
  assert.deepEqual(sent, [], 'read every ten minutes only');
  await round(10);
  await round(20);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^🟠 R2 storage: 52% of the free amount used, 5\.2 GB of 10 GB\.\nhttps:.*\/checks$/);

  used = { storage: 8.1e9 };
  await round(30);
  assert.match(sent[1]!, /R2 storage: 81% of the free amount used, 8\.1 GB of 10 GB\.\n/);
  used = { storage: 1e9 };
  await round(40);
  assert.match(sent[2]!, /back under 50% of the free amount\.\n.*back under 80%/);
  assert.equal(sent.length, 3);
  assert.equal(page(await read(env.DB, START), START).includes('R2'), false);
});

test('free amounts that can not be read for an hour raise one alarm', async () => {
  env.USAGE_TOKEN = 'token';
  used = undefined;
  for (let minute = 0; minute < 60; minute += 10) await round(minute);
  assert.deepEqual(sent, []);
  await round(60);
  await round(70);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /can’t be read for an hour now/);
  used = {};
  await round(80);
  assert.match(sent[1]!, /can be read again/);
});

test('free amounts that can not be read for less than an hour are no message', async () => {
  env.USAGE_TOKEN = 'token';
  used = undefined;
  for (let minute = 0; minute < 60; minute += 10) await round(minute);
  used = {};
  for (let minute = 60; minute <= 180; minute += 10) await round(minute);
  assert.deepEqual(sent, []);
});

test('when R2 numbers are missing for one minute, the second try reads them', async () => {
  env.USAGE_TOKEN = 'token';
  used = { storage: 5.2e9, stuck: new Date(START * 1000).toISOString().slice(0, 16) };
  await round(0);
  assert.match(sent[0]!, /R2 storage: 52%/);
});

test('missing R2 numbers count as not read, not as zero', async () => {
  env.USAGE_TOKEN = 'token';
  used = { gap: true };
  for (let minute = 0; minute <= 60; minute += 10) await round(minute);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /can’t be read/);
});

test('the checks page and the summary show the free amounts', async () => {
  assert.equal((await (await visit('/checks', { jwt: await token() })).text()).includes('Free amounts'), false);
  env.USAGE_TOKEN = 'token';
  used = { storage: 170e6, writes: 636 };
  assert.match(await (await visit('/checks', { jwt: await token() })).text(), /R2 storage<br><strong>0\.17 GB of 10 GB<\/strong><\/span><span class="state up">1%/);
  await run(env, MONDAY, 0);
  assert.match(sent[0]!, /R2 storage is highest, 1% \(0\.17 GB of 10 GB\)/);
  used = undefined;
  assert.match(await (await visit('/checks', { jwt: await token() })).text(), /Can’t be read right now/);
});

/** Counts the requests for the free amounts from now on. */
function countReadings() {
  const answer = globalThis.fetch;
  const count = { value: 0 };
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    if (url === 'https://api.cloudflare.com/client/v4/graphql') count.value++;
    return answer(url, init);
  }) as typeof fetch;
  return count;
}

test('a round that watches the free amounts and sends the summary reads them once', async () => {
  env.USAGE_TOKEN = 'token';
  used = { storage: 5.2e9 };
  const readings = countReadings();
  await run(env, MONDAY, 0);
  assert.equal(readings.value, 1);
  // The alarm is written down in this round and told in it, and the summary has the same numbers.
  assert.match(sent[0]!, /^🟠 R2 storage: 52% of the free amount used/);
  assert.match(sent[1]!, /R2 storage is highest, 52%/);
});

test('a round with only the summary or only the watching reads the free amounts once', async () => {
  env.USAGE_TOKEN = 'token';
  used = { storage: 170e6 };
  const readings = countReadings();
  await run(env, MONDAY + 120, 0);
  assert.equal(readings.value, 1, 'only the summary');
  assert.match(sent[0]!, /R2 storage is highest, 1%/);
  await run(env, MONDAY + 600, 0);
  assert.equal(readings.value, 2, 'only the watching, with a new reading');
  assert.equal(sent.length, 1);
});

test('a reading that fails is told by the watching and by the summary', async () => {
  env.USAGE_TOKEN = 'token';
  used = undefined;
  const readings = countReadings();
  await run(env, MONDAY, 0);
  // One reading tries twice.
  assert.equal(readings.value, 2);
  assert.match(sent[0]!, /The free amounts at Cloudflare can’t be read\./);
  await run(env, MONDAY + 3600, 0);
  assert.match(sent[1]!, /can’t be read for an hour now/);
});

const NUMBERS_KEY = 'a-long-random-key';
const disk = { name: 'Backup disk', used: 0.42 };
const allowance = { name: 'Mobile data', used: 0.875 };

/** Sends a body to /numbers, with the right key when no other header is given. */
const post = (body: BodyInit, headers: Record<string, string> = { authorization: `Bearer ${NUMBERS_KEY}` }, method = 'POST') =>
  worker.fetch(new Request('https://status.example.com/numbers', {
    method, headers, ...(method === 'POST' && { body, duplex: 'half' }),
  } as RequestInit) as Parameters<typeof worker.fetch>[0], env, {} as ExecutionContext) as Promise<Response>;
const sendList = async (list: unknown) => (await post(JSON.stringify(list))).status;

const checksHtml = async (timezone?: string) => {
  const request = new Request('https://status.example.com/checks', { headers: { 'cf-access-jwt-assertion': await token() } });
  return (await worker.fetch(Object.assign(request, { cf: { timezone } }) as unknown as Parameters<typeof worker.fetch>[0], env, {} as ExecutionContext)).text();
};
const numbersData = async () => (await (await visit('/checks/results.json', { jwt: await token() })).json() as { numbers: unknown }).numbers;
/** The section with your numbers, or undefined when it isn't there. */
const section = (html: string) => /<section>\s*<h2>Your numbers<\/h2>.*?<\/section>/s.exec(html)?.[0];

/** The label, its text and the bar of each number, as classes and text. */
const looks = (html: string) =>
  [...section(html)!.matchAll(/<span class="state (\w+)">([^<]*)<\/span>.*?<rect class="(\w+)"/gs)].map(([, label, percent, bar]) => [label, percent, bar]);

/** A body that never ends, and how often a piece of it was read. */
function endless() {
  const read = { pieces: 0 };
  const body = new ReadableStream({
    pull(controller) {
      read.pieces++;
      controller.enqueue(new TextEncoder().encode(' '.repeat(1024)));
    },
  }, { highWaterMark: 0 });
  return { read, body };
}

test('sending numbers without the right key looks like an unknown address', async () => {
  const seen = async (response: Response) => ({ status: response.status, text: await response.text(), headers: [...response.headers] });
  const unknown = await seen(await visit('/something'));
  assert.deepEqual([unknown.status, unknown.text], [404, 'Not found']);
  const list = JSON.stringify([disk]);
  const right = { authorization: `Bearer ${NUMBERS_KEY}` };

  assert.deepEqual(await seen(await post(list, right)), unknown, 'no secret');
  assert.deepEqual(await seen(await post(list, { authorization: 'Bearer undefined' })), unknown, 'no secret, and its name as text');
  env.NUMBERS_KEY = '';
  assert.deepEqual(await seen(await post(list, { authorization: 'Bearer ' })), unknown, 'an empty secret');

  env.NUMBERS_KEY = NUMBERS_KEY;
  const wrong: Record<string, Record<string, string>> = {
    'no key': {}, 'an empty key': { authorization: 'Bearer ' }, 'another key': { authorization: 'Bearer another-long-key-' },
    'the start of the key': { authorization: `Bearer ${NUMBERS_KEY.slice(0, -1)}` }, 'no Bearer': { authorization: NUMBERS_KEY },
  };
  for (const [what, headers] of Object.entries(wrong)) assert.deepEqual(await seen(await post(list, headers)), unknown, what);
  for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) assert.deepEqual(await seen(await post('', right, method)), unknown, method);
  assert.equal(await numbersData(), null);

  const { read, body } = endless();
  assert.deepEqual(await seen(await post(body, wrong['another key'])), unknown);
  assert.equal(read.pieces, 0, 'the body is read only after the key');
  assert.equal(await sendList([disk]), 204);
});

test('the page with all checks shows the numbers you send, and the newest list replaces the one before', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START * 1000 });
  env.NUMBERS_KEY = NUMBERS_KEY;
  assert.equal(section(await checksHtml()), undefined);
  assert.equal(await numbersData(), null);

  const resets = START + 2 * 86400;
  const response = await post(JSON.stringify([{ ...disk, resets }, { name: 'Old allowance', used: 0.29, resets: START - 60 }, { name: 'Nearly nothing', used: 0.004 }]));
  assert.deepEqual([response.status, await response.text()], [204, '']);
  const html = section(await checksHtml('Asia/Tokyo'))!;
  assert.match(html, /Backup disk<\/strong><br>resets 12 Jan, 21:00<\/span><span class="state up">42%<\/span>/);
  assert.match(html, /<svg class="meter" aria-hidden="true"><rect class="good" width="42%"/);
  assert.match(html, /Old allowance<\/strong><\/span><span class="state up">29%</, 'a time in the past is left out');
  assert.match(html, /Nearly nothing.*>&#60;1%</);
  assert.equal(html.includes('Last update'), false);
  assert.equal(html.includes('style='), false);
  assert.deepEqual(await numbersData(), { received: '2027-01-10T12:00:00.000Z', items: [
    { ...disk, resets: '2027-01-12T12:00:00.000Z' },
    { name: 'Old allowance', used: 0.29, resets: '2027-01-10T11:59:00.000Z' },
    { name: 'Nearly nothing', used: 0.004, resets: null },
  ] });

  t.mock.timers.tick(60_000);
  assert.equal(await sendList([allowance]), 204);
  const next = section(await checksHtml())!;
  assert.match(next, /Mobile data.*>87%</);
  assert.equal(next.includes('Backup disk'), false);
  assert.deepEqual(await numbersData(), { received: '2027-01-10T12:01:00.000Z', items: [{ ...allowance, resets: null }] });
  assert.deepEqual(sent, []);
});

test('your numbers are amber from 50% and red from 80%, on the label and the bar', async () => {
  env.NUMBERS_KEY = NUMBERS_KEY;
  assert.equal(await sendList([0, 0.499, 0.5, 0.799, 0.8, 1].map((used) => ({ name: `Disk ${used}`, used }))), 204);
  assert.deepEqual(looks(await checksHtml()), [
    ['up', '0%', 'good'], ['up', '49%', 'good'],
    ['work', '50%', 'some'], ['work', '79%', 'some'],
    ['down', '80%', 'bad'], ['down', '100%', 'bad'],
  ]);
});

test('a list of numbers with a mistake is refused as a whole, and the one before stays', async (t) => {
  const logs = (['log', 'info', 'warn', 'error'] as const).map((name) => t.mock.method(console, name, () => undefined));
  env.NUMBERS_KEY = NUMBERS_KEY;
  assert.equal(await sendList([disk]), 204);
  const before = await numbersData();

  const lists: Record<string, unknown> = {
    '21 entries': Array.from({ length: 21 }, (_, index) => ({ name: `Disk ${index}`, used: 0 })),
    'no list': disk, 'null': null, 'an entry that is null': [null], 'an entry that is a list': [[]],
    'used of 1.1': [{ ...disk, used: 1.1 }], 'used below 0': [{ ...disk, used: -0.1 }], 'used as text': [{ ...disk, used: '0.5' }], 'no used': [{ name: 'Disk' }],
    'a name of 41 letters': [{ ...disk, name: 'a'.repeat(41) }], 'an empty name': [{ ...disk, name: '' }], 'a name of spaces': [{ ...disk, name: '  ' }],
    'a line end in a name': [{ ...disk, name: 'a\n' }], 'another line end': [{ ...disk, name: 'a\u2028b' }], 'a control character': [{ ...disk, name: 'a\u0007b' }],
    'a number as name': [{ ...disk, name: 7 }], 'no name': [{ used: 0.5 }],
    'a name twice': [disk, disk], 'an unknown field': [{ ...disk, colour: 'red' }], 'one mistake among good ones': [allowance, { ...disk, used: 2 }],
    'half a second': [{ ...disk, resets: 1.5 }], 'resets as text': [{ ...disk, resets: '1798761600' }], 'resets as null': [{ ...disk, resets: null }],
    'milliseconds': [{ ...disk, resets: 1798761600000 }], 'a time no calendar has': [{ ...disk, resets: 1e300 }], 'a time before 1970': [{ ...disk, resets: -1 }],
  };
  const long = JSON.stringify([disk]) + ' '.repeat(8192);
  const bodies: Record<string, BodyInit> = {
    ...Object.fromEntries(Object.entries(lists).map(([what, list]) => [what, JSON.stringify(list)])),
    'no JSON': '[{', 'nothing': '', 'no text': new Uint8Array([0x5b, 0xff, 0x5d]), 'more than 8 KB': long,
  };
  for (const [what, body] of Object.entries(bodies)) {
    const response = await post(body);
    assert.equal(response.status, 400, what);
    assert.match(await response.text(), /^[A-Z][^.\n]{10,150}\.$/, what);
  }
  assert.equal((await post(long, { authorization: `Bearer ${NUMBERS_KEY}`, 'content-length': '40' })).status, 400, 'a wrong content-length');
  const { read, body } = endless();
  assert.equal((await post(body)).status, 400, 'a body without an end');
  assert.ok(read.pieces <= 10, `${read.pieces} KB read`);

  assert.deepEqual(await numbersData(), before);
  assert.deepEqual(logs.map((log) => log.mock.callCount()), [0, 0, 0, 0]);

  const most = Array.from({ length: 20 }, (_, index) => ({ name: `${index}`.padEnd(40, 'ü'), used: index % 2, resets: 1798761600 }));
  assert.equal(await sendList(most), 204, 'the longest list');
});

test('when the database can’t be written, sending numbers fails and the list before stays', async () => {
  env.NUMBERS_KEY = NUMBERS_KEY;
  assert.equal(await sendList([disk]), 204);
  const before = await numbersData();
  failing(Infinity, /INSERT INTO extras/);
  assert.equal(await sendList([allowance]), 503);
  assert.deepEqual(await numbersData(), before);
});

test('a name with HTML in it stands on the page as text', async () => {
  env.NUMBERS_KEY = NUMBERS_KEY;
  await env.DB.prepare("INSERT INTO extras (name, body) VALUES ('checks', 'alert(1)')").all();
  assert.equal(await sendList([{ name: '<script>alert(2)</script>', used: 0.5 }]), 204);
  const html = await checksHtml();
  assert.equal(html.includes('<script>alert(2)'), false);
  assert.match(section(html)!, /&#60;script&#62;alert\(2\)&#60;\/script&#62;/);
});

test('numbers older than 30 minutes say when they came, with grey bars and labels without color', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START * 1000 });
  env.NUMBERS_KEY = NUMBERS_KEY;
  await sendList([disk, { name: 'Full disk', used: 0.95 }]);
  t.mock.timers.tick(30 * 60_000);
  const fresh = await checksHtml();
  assert.equal(section(fresh)!.includes('Last update'), false);
  assert.deepEqual(looks(fresh), [['up', '42%', 'good'], ['down', '95%', 'bad']]);
  t.mock.timers.tick(60_000);
  const old = await checksHtml();
  assert.match(section(old)!, /Last update 12:00</);
  assert.deepEqual(looks(old), [['unknown', '42%', 'grey'], ['unknown', '95%', 'grey']]);
  // In Auckland it was 01:00 on the next day.
  assert.match(section(await checksHtml('Pacific/Auckland'))!, /Last update 01:00</);
  t.mock.timers.tick(86400_000);
  assert.match(section(await checksHtml())!, /Last update 10 Jan, 12:00</);
  t.mock.timers.tick(364 * 86400_000);
  assert.match(section(await checksHtml())!, /Last update 10 Jan, 12:00</, 'the same day a year after');
});

test('an empty list of numbers removes the section, and your own script still loads', async () => {
  env.NUMBERS_KEY = NUMBERS_KEY;
  const jwt = await token();
  await sendList([disk]);
  assert.equal((await visit('/checks/extra.js', { jwt })).status, 404, 'the numbers are not a script');
  assert.equal((await checksHtml()).includes('extra.js'), false);
  await env.DB.prepare("INSERT INTO extras (name, body) VALUES ('checks', 'alert(1)')").all();
  assert.ok(section(await checksHtml()));
  assert.equal(await sendList([]), 204);
  const html = await checksHtml();
  assert.equal(section(html), undefined);
  assert.ok(html.includes('/checks/extra.js'));
  assert.equal(await (await visit('/checks/extra.js', { jwt })).text(), 'alert(1)');
});

test('numbers that can’t be read count like none, and the rest of the page works', async () => {
  const jwt = await token();
  for (const body of ['', '[', 'null', '[]', '{"received":1}', '{"received":1e300,"items":[]}', `{"items":${JSON.stringify([disk])}}`, '{"received":1,"items":[{"name":"Disk","used":"1"}]}']) {
    await env.DB.prepare("INSERT OR REPLACE INTO extras (name, body) VALUES ('numbers', ?)").bind(body).all();
    const response = await visit('/checks', { jwt });
    assert.equal(response.status, 200, body);
    assert.equal(section(await response.text()), undefined, body);
    assert.equal(await numbersData(), null, body);
  }
  failing(Infinity, /extras/);
  assert.equal((await visit('/checks', { jwt })).status, 200);
});

test('the numbers you send are only behind the sign-in', async () => {
  env.NUMBERS_KEY = NUMBERS_KEY;
  const open = async () => {
    const waiting = { waitUntil: () => undefined } as unknown as ExecutionContext;
    const response = await worker.fetch(new Request('https://status.example.com/') as Parameters<typeof worker.fetch>[0], env, waiting);
    assert.equal(response.status, 200);
    return response.text();
  };
  const before = await open();
  assert.equal(await sendList([disk]), 204);
  const after = await open();
  for (const html of [before, after]) for (const hidden of ['Backup disk', 'Your numbers', '42%']) assert.equal(html.includes(hidden), false, hidden);
  for (const path of ['/checks', '/checks/results.json']) {
    const response = await visit(path);
    assert.deepEqual([response.status, await response.text()], [404, 'Not found'], path);
  }
});

test('the public routes name no version to somebody who doesn’t know it', async () => {
  const id = '1234abcd-5678-90ef-1234-567890abcdef';
  env.VERSION = { id, tag: '', timestamp: '' };
  const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
  const get = (path: string, headers: Record<string, string> = {}) =>
    worker.fetch!(new Request(`https://status.example.com${path}`, { headers }) as Parameters<NonNullable<typeof worker.fetch>>[0], env, ctx);
  for (const path of ['/', '/feed.xml', '/status.json', '/unknown']) {
    for (const headers of [{}, { 'x-version': '1234abcd' }, { 'x-version': '0ld0ld00-1111-2222-3333-444444444444' }] as Record<string, string>[]) {
      assert.equal((await get(path, headers)).headers.get('x-version'), null, path);
    }
  }
});

test('the deploy check learns that its version answers, also when the page comes from the cache', async () => {
  const id = '1234abcd-5678-90ef-1234-567890abcdef';
  env.VERSION = { id, tag: '', timestamp: '' };
  const request = new Request('https://status.example.com/', { headers: { 'x-version': id } }) as Parameters<NonNullable<typeof worker.fetch>>[0];
  const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
  const fresh = await worker.fetch!(request, env, ctx);
  assert.equal(fresh.headers.get('x-version'), '1234abcd');
  assert.ok(!(await fresh.text()).includes('1234abcd'));

  // A location can still hold the page that the version before has made.
  const cached = { match: async () => new Response('page', { headers: { 'x-version': '0ld0ld00' } }) };
  Object.assign(globalThis, { caches: { default: cached } });
  assert.equal((await worker.fetch!(request, env, ctx)).headers.get('x-version'), '1234abcd');
});

test('the public page works without the version binding', async () => {
  const request = new Request('https://status.example.com/', { headers: { 'x-version': 'any' } }) as Parameters<NonNullable<typeof worker.fetch>>[0];
  const response = await worker.fetch!(request, env, { waitUntil: () => undefined } as unknown as ExecutionContext);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-version'), null);
});

test('the style sheet of the checks page is only behind the sign-in', async () => {
  const closed = await visit('/checks/style.css');
  assert.deepEqual([closed.status, await closed.text()], [404, 'Not found']);
  const jwt = await token();
  const response = await visit('/checks/style.css', { jwt });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(await response.text(), /\.kpis/);
  const page = await (await visit('/checks', { jwt })).text();
  assert.ok(page.indexOf('href="/style.css"') < page.indexOf('href="/checks/style.css"'));
});

test('a browser never keeps the public page for longer than a minute', async () => {
  const cached = { match: async () => new Response('page', { headers: { 'cache-control': 'public, max-age=14400' } }) };
  Object.assign(globalThis, { caches: { default: cached } });
  const response = await visit('/');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
  assert.match(response.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.equal(await response.text(), 'page');
});

/**
 * Makes the database give an error for the first `count` requests that match, and keeps what is in it.
 * `only` is compared with the SQL and the values after it.
 */
function failing(count = Infinity, only = /./) {
  const works = env.DB;
  interface Statement { fails(): boolean; real(): D1PreparedStatement }
  const error = () => new Error('D1_ERROR');
  const statement = (sql: string, values: unknown[] = []) => {
    const fails = () => only.test([sql, ...values].join(' ')) && count-- > 0;
    const real = () => works.prepare(sql).bind(...values);
    return {
      fails, real,
      bind: (...next: unknown[]) => statement(sql, next),
      run: async () => { if (fails()) throw error(); return real().run(); },
      all: async () => { if (fails()) throw error(); return real().all(); },
    };
  };
  env.DB = {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: Statement[]) => {
      if (statements.some((each) => each.fails())) throw error();
      return works.batch(statements.map((each) => each.real()));
    },
  } as unknown as D1Database;
}

/** The cache of one Cloudflare location, which forgets after the time in cache-control. Gives back `round` with its clock. */
function location() {
  const kept = new Map<string, { until: number; answer: Response }>();
  let minute = 0;
  Object.assign(globalThis, { caches: { default: {
    match: async ({ url }: Request) => {
      const found = kept.get(url);
      return found && minute < found.until ? found.answer.clone() : undefined;
    },
    put: async ({ url }: Request, answer: Response) => {
      const age = Number(/max-age=(\d+)/.exec(answer.headers.get('cache-control') ?? '')![1]);
      kept.set(url, { until: minute + age / 60, answer });
    },
  } } });
  return (next: number) => {
    minute = next;
    return round(next);
  };
}

const WRITES = /^(INSERT|UPDATE|DELETE)/;
const MARKING = /^UPDATE outages SET told_down/;
const about = (text: RegExp) => sent.filter((message) => text.test(message));

test('a database that is down raises an alarm once an hour, with what is down', async () => {
  services.push(shop);
  answers[shop.url] = () => new Response('', { status: 503 });
  failing();
  let until = 0;
  let minute = 10;
  Object.assign(globalThis, { caches: { default: {
    match: async () => (minute < until ? new Response() : undefined),
    put: async () => { until = minute + 60; },
  } } });
  for (; minute <= 70; minute += 2) await round(minute);
  assert.equal(sent.length, 2);
  assert.match(sent[0]!, /Database: not working\..*\nDown in this check: Shop\.\n/);
});

test('an outage while the database is down is told at once', async () => {
  services.push(shop);
  failing();
  const told = new Set<string>();
  Object.assign(globalThis, { caches: { default: {
    match: async ({ url }: Request) => (told.has(url) ? new Response() : undefined),
    put: async ({ url }: Request) => { told.add(url); },
  } } });
  await round(0);
  answers[shop.url] = () => new Response('', { status: 503 });
  await round(2);
  await round(4);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /Down in this check: Shop\./);
});

test('a database that can only be read raises the alarm too', async () => {
  failing(Infinity, /INSERT|UPDATE|DELETE/);
  await round(0);
  assert.match(sent[0]!, /Database: not working\..*\nNo outage found in this check\.\n/);
});

test('a database that can only be written raises the alarm too', async () => {
  failing(Infinity, /^SELECT/);
  await round(0);
  assert.match(sent[0]!, /Database: not working\./);
});

const lostWrites: Record<string, RegExp> = {
  'the free amounts': /^(INSERT|UPDATE).* usage\//s,
  MORE_SERVICES: /^(INSERT|UPDATE).* MORE_SERVICES/s,
};
for (const [what, only] of Object.entries(lostWrites)) {
  test(`the end of an outage is told when only the write about ${what} fails`, async () => {
    env.USAGE_TOKEN = 'token';
    services.push(shop);
    const at = location();
    answers[shop.url] = () => new Response('', { status: 503 });
    await at(0);
    assert.equal(sent.length, 1);
    answers[shop.url] = good(shop.word);
    failing(Infinity, only);
    await at(10);
    assert.equal(about(/Shop: back after 10 min\./).length, 1);
    assert.equal(about(/Database: not working\..*\nNo outage found in this check\./).length, 1);
    await at(20);
    assert.equal(sent.length, 3);
  });

  test(`an outage is told with its time and reason when only the write about ${what} fails`, async () => {
    env.USAGE_TOKEN = 'token';
    services.push(shop);
    const at = location();
    answers[shop.url] = () => new Response('', { status: 503 });
    failing(Infinity, only);
    await at(0);
    assert.equal(about(/Shop: down since 10 Jan.*Answered with error 503\./).length, 1);
    assert.equal(about(/Database: not working\..*\nDown in this check: Shop\./).length, 1);
    await at(10);
    assert.equal(sent.length, 2);
  });
}

test('news goes out about once an hour while the database can only be read, and not again after that', async () => {
  services.push(shop);
  const at = location();
  answers[shop.url] = () => new Response('', { status: 503 });
  phone = false;
  await at(0);
  const works = env.DB;
  failing(Infinity, WRITES);
  await at(2);
  phone = true;
  for (let minute = 4; minute < 24; minute += 2) await at(minute);
  assert.equal(about(/Shop: down since/).length, 1, 'ten rounds');
  for (let minute = 24; minute <= 64; minute += 2) await at(minute);
  assert.equal(about(/Shop: down since/).length, 2, 'an hour later');

  env.DB = works;
  sent = [];
  for (let minute = 66; minute <= 190; minute += 2) await at(minute);
  assert.deepEqual(sent, []);
  answers[shop.url] = good(shop.word);
  await at(192);
  await at(194);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Shop: back after 3 h 12 min\./);
});

test('news that can’t be marked as told goes out once, and the round goes on', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined);
  location();
  answers[website.url] = () => new Response('', { status: 503 });
  failing(Infinity, MARKING);
  for (let minute = 0; minute <= 10; minute += 2) await run(env, MONDAY + minute * 60, 0);
  assert.equal(about(/Website: down since/).length, 1);
  assert.equal(about(/^🟠 Since 11 Jan/).length, 1, 'the weekly summary');
  assert.equal(about(/Database/).length, 0);
  assert.equal(log.mock.callCount(), 6);
});

test('two outages of the same length are both told while nothing can be marked', async () => {
  services.push(shop);
  const at = location();
  const works = env.DB;
  failing(Infinity, MARKING);
  for (let minute = 0; minute <= 20; minute += 2) {
    answers[shop.url] = minute === 2 || minute === 12 ? () => new Response('', { status: 503 }) : good(shop.word);
    await at(minute);
  }
  assert.equal(about(/Shop: down since/).length, 2);
  assert.equal(about(/Shop: back after 2 min\./).length, 2);
  assert.equal(sent.length, 4);

  env.DB = works;
  for (let minute = 22; minute <= 90; minute += 2) await at(minute);
  assert.equal(sent.length, 4);
});

test('a new outage goes out without the one that is remembered', async () => {
  services.push(shop);
  const at = location();
  failing(Infinity, MARKING);
  answers[shop.url] = () => new Response('', { status: 503 });
  await at(0);
  answers[website.url] = () => new Response('', { status: 503 });
  await at(2);
  await at(4);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /^🔴 Website: down since/);
  assert.equal(sent[1]!.includes('Shop'), false);
});

test('many remembered outages don’t hold up a new one', async () => {
  const at = location();
  const works = env.DB;
  await env.DB.batch(Array.from({ length: 35 }, (_, index) =>
    env.DB.prepare("INSERT INTO outages (service, started, ended, reason) VALUES (?1, ?2, ?3, 'No answer')").bind(`old-${index}`, START - 9000 + index, START - 6000)));
  failing(Infinity, MARKING);
  await at(0);
  await at(2);
  assert.deepEqual(sent.map((text) => text.match(/back after/g)!.length), [30, 5]);
  answers[website.url] = () => new Response('', { status: 503 });
  await at(4);
  assert.equal(sent.length, 3);
  assert.match(sent[2]!, /^🔴 Website: down since/);

  env.DB = works;
  for (let minute = 6; minute <= 90; minute += 2) await at(minute);
  assert.equal(sent.length, 3);
});

test('what Telegram doesn’t accept is not remembered as told', async () => {
  const at = location();
  answers[website.url] = () => new Response('', { status: 503 });
  failing(Infinity, lostWrites.MORE_SERVICES);
  phone = false;
  await at(0);
  phone = true;
  await at(2);
  await at(4);
  assert.equal(about(/Website: down since/).length, 1);
});

for (const [what, only] of Object.entries({ 'nothing can be marked': MARKING, 'nothing can be written': WRITES })) {
  // The alarm goes out in minute 70, so in minute 130 its hour has just run out.
  for (const back of [80, 130]) {
    test(`free amounts that can be read again after ${back} minutes are told when ${what} at the alarm`, async () => {
      env.USAGE_TOKEN = 'token';
      const at = location();
      const works = env.DB;
      used = undefined;
      await at(0);
      failing(Infinity, only);
      for (let minute = 70; minute < back; minute += 10) await at(minute);
      assert.equal(about(/can’t be read for an hour now/).length, 1);
      env.DB = works;
      used = {};
      await at(back);
      assert.equal(about(/Free amounts at Cloudflare: can be read again\./).length, 1);
      const count = sent.length;
      for (let minute = back + 10; minute <= back + 150; minute += 10) await at(minute);
      assert.equal(sent.length, count);
    });
  }
}

test('a service whose own result can’t be written is in the message about the database', async () => {
  services.push(shop);
  const at = location();
  answers[shop.url] = () => new Response('', { status: 503 });
  failing(Infinity, /^INSERT OR REPLACE INTO services.* shop/s);
  await at(0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Database: not working\..*\nDown in this check: Shop\./);
});

test('the weekly summary waits for a round without a failed write', async () => {
  location();
  const works = env.DB;
  failing(Infinity, lostWrites.MORE_SERVICES);
  await run(env, MONDAY, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Database: not working\./);
  env.DB = works;
  await run(env, MONDAY + 120, 0);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /Since 11 Jan/);
});

test('one lost write to the database is not an alarm', async () => {
  failing(1);
  await round(0);
  assert.deepEqual(sent, []);
});

test('a lost write about the free amounts is tried again with the same reading', async () => {
  env.USAGE_TOKEN = 'token';
  used = { storage: 5.2e9 };
  const readings = countReadings();
  failing(1, lostWrites['the free amounts']);
  const { batch } = env.DB;
  let lost = 0;
  env.DB.batch = ((statements) => batch(statements).catch((error) => { lost++; throw error; })) as typeof batch;
  await round(0);
  assert.equal(lost, 1);
  assert.equal(readings.value, 1);
  // The alarm is told from what the database holds, so the second try wrote it down.
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^🟠 R2 storage: 52% of the free amount used/);
});

test('without the database a visitor reads that the status can’t be shown', async () => {
  failing();
  Object.assign(globalThis, { caches: { default: { match: async () => undefined } } });
  const response = await visit('/');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.match(await response.text(), /can’t be shown right now/);
});

const DOWN = () => new Response('', { status: 503 });
const work = (from: string, to: string) =>
  maintenance.push({ from: `2027-01-10T${from}Z`, to: `2027-01-10T${to}Z`, services: ['website'], text: 'Moving' });
const ENDED = '🔧 Website: planned maintenance since 10 Jan, 12:05 UTC. The outage before it lasted 5 min.';
const times = async () => (await read(env.DB, START)).outages.map(({ started, ended }) => [started, ended]).reverse();
const lines = () => sent.map((text) => text.split('\n')[0]);

test('planned maintenance ends an open outage at its start, with one message', async () => {
  work('12:05', '13:00');
  answers[website.url] = DOWN;
  await round(0);
  await round(6);
  await round(8);
  await round(58);
  assert.equal(sent.length, 2);
  assert.equal(lines()[1], ENDED);
  assert.deepEqual(await times(), [[START, START + 300]]);
  assert.match(page(await read(env.DB, START + 3500), START + 3500), /10 Jan, 12:00 UTC, for 5 min/);

  await round(60);
  assert.equal(sent.length, 3);
  assert.match(sent[2]!, /^🔴 Website: down since 10 Jan, 13:00 UTC\./);
  assert.deepEqual(await times(), [[START, START + 300], [START + 3600, null]]);
});

test('the weekly summary counts an outage only up to the planned maintenance', async () => {
  work('12:05', '13:00');
  answers[website.url] = DOWN;
  await round(0);
  await round(6);
  answers[website.url] = good(website.word);
  await run(env, MONDAY, 0);
  assert.match(sent.at(-1)!, /^Website: down once, 5 min in total\.$/m);
});

test('an outage whose start did not reach the phone gets only the line about the maintenance', async () => {
  work('12:05', '13:00');
  answers[website.url] = DOWN;
  phone = false;
  await round(0);
  phone = true;
  await round(6);
  await round(8);
  assert.deepEqual(lines(), [ENDED]);
});

test('planned maintenance that is over before the next check still ends the outage', async () => {
  work('12:05', '12:06');
  answers[website.url] = DOWN;
  await round(0);
  await round(8);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1]!.split('\n').slice(0, 2), [ENDED, '🔴 Website: down since 10 Jan, 12:08 UTC. Answered with error 503.']);
  assert.deepEqual(await times(), [[START, START + 300], [START + 480, null]]);
});

test('planned maintenance entered after its start does not end an outage before it began', async () => {
  answers[website.url] = DOWN;
  await round(10);
  work('12:05', '13:00');
  await round(12);
  assert.deepEqual(await times(), [[START + 600, START + 600]]);
  assert.match(sent[1]!, /^🔧 Website: planned maintenance since 10 Jan, 12:05 UTC\./);
});

test('one lost write at the start of planned maintenance is not an alarm', async () => {
  work('12:05', '13:00');
  answers[website.url] = DOWN;
  await round(0);
  failing(1, /^UPDATE outages SET ended/);
  await round(6);
  assert.deepEqual(lines().slice(1), [ENDED]);
});

for (const [when, back] of [['during', 20], ['after', 70]] as const) {
  test(`an outage ends at the start of the maintenance when the database can be written again ${when} it`, async () => {
    const at = location();
    work('12:05', '13:00');
    answers[website.url] = DOWN;
    await at(0);
    const works = env.DB;
    failing(Infinity, WRITES);
    await at(6);
    assert.equal(about(/Database: not working\./).length, 1);
    assert.equal(about(/🔧/).length, 0);
    env.DB = works;
    answers[website.url] = good(website.word);
    await at(back);
    assert.equal(about(/🔧 Website: .* lasted 5 min\./).length, 1);
    assert.equal(about(/back after/).length, 0);
    assert.deepEqual(await times(), [[START, START + 300]]);
  });
}

/** Runs a round at a time such as 2027-01-31T07:00Z. */
const roundAt = (time: string) => run(env, Date.parse(time) / 1000, 0);
const warnings = () => about(/⏳/).map((text) => text.split('\n')[0]);
const certificate = { what: 'Certificate of shop.example.com', on: '2027-01-31' };

test('a date warns once 14 days before and once 3 days before, from 07:00 UTC', async () => {
  expiries.push(certificate);
  await roundAt('2027-01-17T06:58Z');
  assert.deepEqual(warnings(), []);
  await roundAt('2027-01-17T07:00Z');
  await roundAt('2027-01-17T07:02Z');
  await roundAt('2027-01-28T06:58Z');
  assert.deepEqual(warnings(), ['⏳ Certificate of shop.example.com: runs out in 14 days, on 31 Jan 2027.']);
  assert.match(about(/⏳/)[0]!, /\nhttps:.*\/checks$/);
  for (const time of ['2027-01-28T07:00Z', '2027-01-30T07:00Z', '2027-01-31T07:00Z', '2027-02-01T07:00Z', '2027-06-01T07:00Z']) await roundAt(time);
  assert.deepEqual(warnings().slice(1), ['⏳ Certificate of shop.example.com: runs out in 3 days, on 31 Jan 2027.']);
});

for (const [when, time, words] of [
  ['the day before', '2027-01-30T12:00Z', 'runs out tomorrow, on 31 Jan 2027'],
  ['on the day itself', '2027-01-31T12:00Z', 'runs out today, on 31 Jan 2027'],
  ['after the end', '2027-02-02T12:00Z', 'ran out on 31 Jan 2027'],
] as const) {
  test(`a date that is first seen ${when} gets one warning`, async () => {
    expiries.push(certificate);
    await roundAt(time);
    await roundAt(time.replace('12:00', '12:02'));
    assert.deepEqual(warnings(), [`⏳ Certificate of shop.example.com: ${words}.`]);
  });
}

test('a warning that nobody accepted is sent again, also after the end', async () => {
  expiries.push(certificate);
  phone = false;
  await roundAt('2027-01-28T07:00Z');
  await roundAt('2027-02-01T07:00Z');
  assert.deepEqual(warnings(), []);
  phone = true;
  await roundAt('2027-02-01T07:02Z');
  await roundAt('2027-02-01T07:04Z');
  assert.deepEqual(warnings(), ['⏳ Certificate of shop.example.com: ran out on 31 Jan 2027.']);
});

test('a renewed date ends the warning without a message, and warns again in time', async () => {
  expiries.push(certificate);
  phone = false;
  await roundAt('2027-01-17T07:00Z');
  expiries[0] = { ...certificate, on: '2027-05-01' };
  phone = true;
  await roundAt('2027-01-18T12:00Z');
  await roundAt('2027-01-18T12:02Z');
  assert.deepEqual(warnings(), []);
  assert.equal((await read(env.DB, START)).outages.length, 0);
  await roundAt('2027-04-17T07:00Z');
  assert.deepEqual(warnings(), ['⏳ Certificate of shop.example.com: runs out in 14 days, on 1 May 2027.']);
  expiries.length = 0;
  await roundAt('2027-04-17T07:02Z');
  assert.equal((await read(env.DB, START)).outages.length, 0);
  assert.equal(sent.filter((text) => text.includes('🟢 Certificate')).length, 0);
});

test('the change to summer time moves no warning', async () => {
  // The clocks in Europe change on 28 March 2027, between the two warnings.
  expiries.push({ what: 'Domain', on: '2027-04-08' });
  await roundAt('2027-03-25T06:58Z');
  assert.deepEqual(warnings(), []);
  await roundAt('2027-03-25T07:00Z');
  assert.equal(warnings().length, 1);
  await roundAt('2027-04-05T06:58Z');
  assert.equal(warnings().length, 1);
  await roundAt('2027-04-05T07:00Z');
  assert.deepEqual(warnings(), [
    '⏳ Domain: runs out in 14 days, on 8 Apr 2027.',
    '⏳ Domain: runs out in 3 days, on 8 Apr 2027.',
  ]);
});

test('the dates stand on the page with all checks, and nowhere in public', async () => {
  const now = Math.floor(Date.now() / 1000);
  const inDays = (days: number) => new Date((now + days * 86400) * 1000).toISOString().slice(0, 10);
  expiries.push({ what: 'Domain <main>', on: inDays(200) }, { what: 'Deploy key', on: inDays(2) }, { what: 'Old key', on: inDays(-1) });
  await run(env, now, 0);
  const jwt = await token();
  const html = await (await visit('/checks', { jwt })).text();
  assert.match(html, /<h2>Running out<\/h2>.*Old key.*Ran out.*Deploy key.*2 days left.*Domain &#60;main&#62;.*200 days left/s);
  assert.match(html, /<h1>All systems operational<\/h1>/);
  assert.match(html, /Outages in the last 90 days<\/h2><p class="quiet">None\./);
  const data = await (await visit('/checks/results.json', { jwt })).json() as { outages: unknown[]; expiries: unknown[] };
  assert.deepEqual(data.outages, []);
  assert.deepEqual(data.expiries[0], { what: 'Old key', on: inDays(-1), daysLeft: -1 });
  for (const path of ['/', '/status.json', '/feed.xml']) {
    assert.doesNotMatch(await (await visit(path)).text(), /Deploy key|Old key|Domain &|expiry/, path);
  }
});

test('tab titles name the site, then give the heading after a colon', async () => {
  await round(0);
  const title = (html: string) => /<title>(.*?)<\/title>/.exec(html)![1];
  assert.equal(title(page(await read(env.DB, START), START)), `${name} status: All systems operational`);
  assert.equal(title(unavailable()), `${name} status: Status unavailable`);
  // The heading there depends on the time of the visit.
  assert.match(title(await (await visit('/checks', { jwt: await token() })).text())!, new RegExp(`^${name} checks: [^·]+$`));
});
