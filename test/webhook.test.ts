import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { expiries, maintenance, notes, services } from '../src/config.ts';
import worker, { run, type Env } from '../src/index.ts';
import { read } from '../src/store.ts';
import { database } from './d1.ts';

// A Sunday, so no weekly summary goes out.
const START = Date.parse('2027-01-10T12:00Z') / 1000;
const MONDAY = Date.parse('2027-01-11T07:00Z') / 1000;
const website = { id: 'website', name: 'Website', url: 'https://www.example.com/', word: 'Example' };
const shop = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' };
const HOOK = 'https://hook.example.net/in/secret-path?token=secret-query';
const KEY = 'secret-signing-key';

interface Post { url: string; body: string; headers: Headers; init: RequestInit }

let env: Env;
let down: Set<string>;
/** The texts that Telegram accepted, and all requests to the webhook. */
let telegram: string[];
let posts: Post[];
let phone: () => Response | Promise<Response>;
let hook: () => Response | Promise<Response>;
let key: CryptoKey;
let certs: object;
/** The minute the cache of the Cloudflare location counts with. */
let minute: number;

before(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  certs = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
});

const OK = () => new Response('{}');
const FAILS = () => new Response('', { status: 500 });

beforeEach(() => {
  env = {
    DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1', WEBHOOK_URL: HOOK,
    ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com',
  };
  services.splice(0, services.length, website, shop);
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  down = new Set();
  telegram = [];
  posts = [];
  phone = OK;
  hook = OK;
  minute = 0;
  const kept = new Map<string, { until: number; answer: Response }>();
  Object.assign(globalThis, { caches: { default: {
    match: async ({ url }: Request) => {
      const found = kept.get(url);
      return found && minute < found.until ? found.answer.clone() : undefined;
    },
    put: async ({ url }: Request, answer: Response) => {
      kept.set(url, { until: minute + Number(/max-age=(\d+)/.exec(answer.headers.get('cache-control')!)![1]) / 60, answer });
    },
  } } });
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith('https://api.telegram.org/')) {
      const response = await phone();
      if (response.ok) telegram.push(JSON.parse(String(init.body)).text);
      return response;
    }
    if (url.startsWith('https://team.cloudflareaccess.com/')) return Response.json(certs);
    const service = services.find((each) => each.url === url);
    if (service) return down.has(service.id) ? new Response('', { status: 503 }) : new Response(service.word);
    posts.push({ url, body: String(init.body), headers: new Headers(init.headers), init });
    return hook();
  }) as typeof fetch;
});

const at = (next: number) => {
  minute = next;
  return run(env, START + next * 60, 0);
};
const data = () => posts.map(({ body }) => JSON.parse(body) as { kind: string; text: string; time: string });
const first = (texts: string[]) => texts.map((text) => text.split('\n')[0]!.replace(/ (since|after).*/, ''));
const hooked = () => first(data().map(({ text }) => text));
const onlyWebhook = () => { delete env.TELEGRAM_TOKEN; delete env.TELEGRAM_CHAT; };

/** The page behind the sign-in, or the answer to its button. */
async function checks(path = '/checks', headers?: Record<string, string>) {
  const jwt = await new SignJWT({ email: 'me@example.com' }).setProtectedHeader({ alg: 'RS256', kid: '1' })
    .setIssuer('https://team.cloudflareaccess.com').setAudience('checks').setIssuedAt().setExpirationTime('1h').sign(key);
  return await worker.fetch(new Request(`https://status.example.com${path}`, {
    method: headers ? 'POST' : 'GET', headers: { 'cf-access-jwt-assertion': jwt, ...headers },
  }) as Parameters<typeof worker.fetch>[0], env, {} as ExecutionContext) as Response;
}
const html = async () => (await checks()).text();
const press = async () => (await checks('/checks/test', { origin: 'https://status.example.com', accept: 'application/json' })).json();
/** The labels of the messages on the page, the newest message first. */
const labels = async () => [...(await html()).split('id="messages"')[1]!.split('</section>')[0]!.matchAll(/<li>(.*?)<\/li>/gs)]
  .map(([, item]) => [...item!.matchAll(/class="state (?:up|down)">([^<]*)</g)].map(([, label]) => label));

/** Makes every write to the database that matches fail, until the function it gives back is called. */
function broken(only: RegExp) {
  const works = env.DB;
  const texts = new WeakMap<object, string>();
  const wrap = (sql: string, real: D1PreparedStatement): D1PreparedStatement => {
    const statement = {
      real,
      bind: (...values: unknown[]) => wrap(sql, real.bind(...values)),
      run: () => (only.test(sql) ? Promise.reject(new Error('D1_ERROR')) : real.run()),
      all: () => (only.test(sql) ? Promise.reject(new Error('D1_ERROR')) : real.all()),
    } as unknown as D1PreparedStatement;
    texts.set(statement, sql);
    return statement;
  };
  env.DB = {
    prepare: (sql: string) => wrap(sql, works.prepare(sql)),
    batch: async (statements: { real: D1PreparedStatement }[]) => {
      if (statements.some((each) => only.test(texts.get(each)!))) throw new Error('D1_ERROR');
      return works.batch(statements.map(({ real }) => real));
    },
  } as unknown as D1Database;
  return () => { env.DB = works; };
}

test('the webhook gets each message as JSON, beside Telegram', async () => {
  down.add('website');
  await at(0);
  down.clear();
  await at(6);
  assert.deepEqual(data().map(({ kind, time }) => [kind, time]), [['alarm', '2027-01-10T12:00:00Z'], ['back', '2027-01-10T12:06:00Z']]);
  assert.match(data()[0]!.text, /^🔴 Website: down since 10 Jan, 12:00 UTC\. Answered with error 503\.\nhttps:/);
  assert.deepEqual(data().map(({ text }) => text), telegram);
  const [{ url, headers, init }] = posts as [Post];
  assert.equal(url, HOOK);
  assert.deepEqual([init.method, headers.get('content-type')], ['POST', 'application/json']);
  assert.equal(headers.get('x-status-signature'), null, 'no key, no signature');
  assert.deepEqual(Object.keys(data()[0]!), ['kind', 'text', 'time']);
});

test('without Telegram the webhook gets everything, also the weekly summary', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined);
  onlyWebhook();
  down.add('website');
  await run(env, MONDAY, 0);
  await run(env, MONDAY + 120, 0);
  assert.deepEqual(data().map(({ kind }) => kind), ['alarm', 'week']);
  assert.deepEqual(telegram, []);
  assert.equal(log.mock.callCount(), 0);
});

test('a message with a start and an end is an alarm', async () => {
  down.add('website');
  await at(0);
  down = new Set(['shop']);
  await at(2);
  assert.equal(data()[1]!.kind, 'alarm');
  assert.match(data()[1]!.text, /Website: back after 2 min\.\n🔴 Shop: down since/);
});

test('the signature covers the time and the body, and the example in the setup guide checks it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START * 1000 + 45_000 });
  env.WEBHOOK_KEY = KEY;
  await press();
  const { body, headers } = posts[0]!;
  const header = headers.get('x-status-signature')!;
  const signed = createHmac('sha256', KEY).update(`${START + 45}.${body}`).digest('hex');
  assert.equal(header, `t=${START + 45},v1=${signed}`);

  const guide = readFileSync(join(import.meta.dirname, '../docs/setup.md'), 'utf8');
  const example = /```js\n(import \{ createHmac.*?)```/s.exec(guide)![1]!;
  const { isGenuine } = await import(`data:text/javascript,${encodeURIComponent(example)}`) as { isGenuine(header: string | undefined, body: string, key: string): boolean };
  assert.equal(isGenuine(header, body, KEY), true);
  assert.equal(isGenuine(header, `${body} `, KEY), false, 'another body');
  assert.equal(isGenuine(header, body, 'another key'), false, 'another key');
  assert.equal(isGenuine(header.replace(`${START + 45}`, `${START + 46}`), body, KEY), false, 'another time');
  for (const wrong of [undefined, '', 't=1', `v1=${signed}`]) assert.equal(isGenuine(wrong, body, KEY), false, String(wrong));
  t.mock.timers.tick(6 * 60_000);
  assert.equal(isGenuine(header, body, KEY), false, 'too old');
});

test('what the webhook doesn’t accept is sent again only there, two minutes later', async () => {
  down.add('website');
  hook = FAILS;
  await at(0);
  await at(2);
  hook = OK;
  await at(4);
  await at(6);
  assert.deepEqual(first(telegram), ['🔴 Website: down']);
  assert.deepEqual(hooked(), Array(3).fill('🔴 Website: down'));
  assert.deepEqual(await labels(), [['Accepted by Telegram', 'Accepted by the webhook']], 'one message, however often it was tried');
});

test('what Telegram doesn’t accept is sent again only there', async () => {
  down.add('website');
  phone = FAILS;
  await at(0);
  assert.deepEqual(await labels(), [['Not accepted by Telegram', 'Accepted by the webhook']]);
  phone = OK;
  await at(2);
  await at(4);
  assert.deepEqual([first(telegram), hooked()], [['🔴 Website: down'], ['🔴 Website: down']]);
});

test('a message nobody accepted goes to both again', async () => {
  down.add('website');
  phone = hook = FAILS;
  await at(0);
  assert.deepEqual(await labels(), [['Not accepted']]);
  phone = hook = OK;
  await at(2);
  await at(4);
  assert.deepEqual([first(telegram), hooked()], [['🔴 Website: down'], Array(2).fill('🔴 Website: down')]);
  assert.deepEqual(await labels(), [['Accepted by Telegram', 'Accepted by the webhook']]);
});

test('a webhook that is down for long doesn’t hold up Telegram, and gets what it missed', async () => {
  await env.DB.batch(Array.from({ length: 40 }, (_, index) =>
    env.DB.prepare("INSERT INTO outages (service, started, ended, reason, told_down, told_up) VALUES (?1, ?2, ?3, 'No answer', 9, 9)").bind(`old-${index}`, START - 9000 + index, START - 6000)));
  hook = FAILS;
  down.add('website');
  await at(0);
  assert.deepEqual(first(telegram), ['🔴 Website: down']);
  down = new Set(['shop']);
  await at(2);
  await at(4);
  assert.equal(telegram.length, 2);
  hook = OK;
  posts = [];
  for (let next = 6; next <= 20; next += 2) await at(next);
  assert.equal(telegram.length, 2);
  const lines = data().flatMap(({ text }) => text.split('\n').filter((line) => /down since|back after/.test(line)));
  assert.equal(lines.filter((line) => line.includes('old-')).length, 40);
  assert.deepEqual(lines.filter((line) => !line.includes('old-')).map((line) => line.split(':')[0]), ['🟢 Website', '🔴 Shop']);
});

test('many outages at once reach both ways once', async () => {
  await env.DB.batch(Array.from({ length: 70 }, (_, index) =>
    env.DB.prepare("INSERT INTO outages (service, started, ended, reason) VALUES (?1, ?2, ?3, 'No answer')").bind(`old-${index}`, START - 9000 + index, START - 6000)));
  // One failed try, so the two ways are at different places in the list.
  hook = () => (posts.length === 1 ? FAILS() : OK());
  for (let next = 0; next <= 20; next += 2) await at(next);
  const count = (texts: string[]) => texts.flatMap((text) => text.match(/old-\d+/g) ?? []);
  assert.equal(count(telegram).length, 70);
  assert.equal(new Set(count(telegram)).size, 70);
  assert.equal(count(data().slice(1).map(({ text }) => text)).length, 70);
});

test('a slow webhook has a time limit and doesn’t hold up Telegram', async (t) => {
  const limits: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (after: number) => {
    limits.push(after);
    return new AbortController().signal;
  });
  let release = () => undefined as void;
  hook = () => new Promise((_, reject) => { release = () => reject(new DOMException('slow', 'TimeoutError')); });
  down.add('website');
  const running = at(0);
  while (!telegram.length || !posts.length) await new Promise((resolve) => setTimeout(resolve, 1));
  release();
  await running;
  assert.ok(posts[0]!.init.signal);
  assert.ok(limits.every((limit) => limit === 10_000));
  assert.deepEqual(await labels(), [['Accepted by Telegram', 'Not accepted by the webhook']]);
});

test('a webhook that is new gets no old news', async () => {
  delete env.WEBHOOK_URL;
  down.add('website');
  await at(0);
  down.clear();
  await at(2);
  down.add('shop');
  await at(4);
  env.WEBHOOK_URL = HOOK;
  await at(6);
  assert.deepEqual(posts, []);
  down.clear();
  await at(8);
  assert.deepEqual(hooked(), ['🟢 Shop: back']);
  assert.equal(telegram.length, 4);
});

test('a webhook that is set again gets nothing that was missed before', async () => {
  // More than are marked in one round.
  await env.DB.batch(Array.from({ length: 40 }, (_, index) =>
    env.DB.prepare("INSERT INTO outages (service, started, ended, reason, told_down, told_up) VALUES (?1, ?2, ?3, 'No answer', 9, 9)").bind(`old-${index}`, START - 9000 + index, START - 6000)));
  hook = FAILS;
  down.add('website');
  await at(0);
  down.clear();
  await at(2);
  down.add('shop');
  await at(4);
  delete env.WEBHOOK_URL;
  posts = [];
  await at(6);
  await at(8);
  assert.deepEqual((await read(env.DB, START + 480)).outages.filter(({ told_down, told_up }) => (told_down | told_up) > 1), []);
  assert.deepEqual(first(telegram), ['🔴 Website: down', '🟢 Website: back', '🔴 Shop: down'], 'Telegram gets nothing again');

  env.WEBHOOK_URL = 'https://other.example.net/';
  hook = OK;
  await at(10);
  assert.deepEqual(posts, []);
  down.clear();
  await at(12);
  assert.deepEqual(hooked(), ['🟢 Shop: back']);
});

test('Telegram that is set again gets nothing that was missed before', async () => {
  phone = FAILS;
  down.add('website');
  await at(0);
  const { TELEGRAM_TOKEN, TELEGRAM_CHAT } = env;
  onlyWebhook();
  await at(2);
  Object.assign(env, { TELEGRAM_TOKEN, TELEGRAM_CHAT });
  phone = OK;
  await at(4);
  assert.deepEqual(telegram, []);
  assert.equal(posts.length, 1);
});

test('changing from one way to the other sends nothing twice', async () => {
  const both = { ...env };
  onlyWebhook();
  down.add('website');
  await at(0);
  Object.assign(env, { TELEGRAM_TOKEN: both.TELEGRAM_TOKEN, TELEGRAM_CHAT: both.TELEGRAM_CHAT });
  delete env.WEBHOOK_URL;
  await at(2);
  assert.deepEqual(telegram, []);
  assert.equal(posts.length, 1);
});

test('the weekly summary is sent again only to the way that missed it', async () => {
  hook = FAILS;
  await run(env, MONDAY, 0);
  await run(env, MONDAY + 120, 0);
  assert.deepEqual(await labels(), [['Accepted by Telegram', 'Not accepted by the webhook']]);
  hook = OK;
  await run(env, MONDAY + 240, 0);
  await run(env, MONDAY + 360, 0);
  assert.equal(telegram.length, 1);
  assert.deepEqual(data().map(({ kind }) => kind), Array(3).fill('week'));
  assert.deepEqual(await labels(), [['Accepted by Telegram', 'Accepted by the webhook']]);

  hook = FAILS;
  await run(env, MONDAY + 7 * 86400, 0);
  assert.deepEqual(await labels(), [['Accepted by Telegram', 'Not accepted by the webhook'], ['Accepted by Telegram', 'Accepted by the webhook']]);
});

test('without the database each way gets the alarm about it once an hour', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  broken(/./);
  hook = FAILS;
  await at(0);
  hook = OK;
  for (let next = 2; next <= 58; next += 2) await at(next);
  assert.equal(telegram.length, 1);
  assert.equal(posts.length, 2, 'one failed try and one that was accepted');
  assert.equal(data()[1]!.kind, 'alarm');
  assert.match(data()[1]!.text, /^🔴 Database: not working\./);
});

test('while nothing can be marked as told, each way gets the news once', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const repair = broken(/^UPDATE outages SET told_down/);
  down.add('website');
  hook = FAILS;
  await at(0);
  hook = OK;
  for (let next = 2; next <= 20; next += 2) await at(next);
  repair();
  for (let next = 22; next <= 90; next += 2) await at(next);
  assert.equal(telegram.length, 1);
  assert.equal(posts.length, 2);
});

test('free amounts that can be read again are told only to the way that heard they can’t', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  await env.DB.batch([env.DB.prepare("INSERT INTO outages (service, started, ended, reason, told_down, told_up) VALUES ('usage/unread', ?1, ?2, 'Free amounts at Cloudflare: can’t be read', 9, 0)")
    .bind(START - 7200, START - 60)]);
  await at(0);
  await at(2);
  assert.equal(telegram.length, 1);
  assert.match(telegram[0]!, /can be read again/);
  assert.deepEqual(posts, []);
});

test('the test button tests every way that is set', async () => {
  assert.deepEqual(await press(), { accepted: true, ways: [{ name: 'Telegram', accepted: true }, { name: 'the webhook', accepted: true }] });
  assert.equal(telegram.length, 1);
  assert.deepEqual([data()[0]!.kind, data()[0]!.text], ['test', telegram[0]]);

  hook = FAILS;
  assert.deepEqual(await press(), { accepted: false, ways: [{ name: 'Telegram', accepted: true }, { name: 'the webhook', accepted: false }] });
  assert.deepEqual((await labels())[0], ['Accepted by Telegram', 'Not accepted by the webhook']);

  onlyWebhook();
  hook = OK;
  assert.deepEqual(await press(), { accepted: true, ways: [{ name: 'the webhook', accepted: true }] });
  assert.equal(telegram.length, 2);
});

test('without a webhook the page and the button are as before', async () => {
  delete env.WEBHOOK_URL;
  assert.deepEqual(await press(), { accepted: true });
  assert.equal(telegram[0], '🔔 Test. Alarms reach this phone.');
  phone = FAILS;
  down.add('website');
  await at(0);
  const text = await html();
  for (const shown of ['Messages to your phone', 'Accepted means that Telegram took the message.', '>Accepted<', '>Not accepted<']) assert.ok(text.includes(shown), shown);
  assert.equal(/webhook/i.test(text), false);
  const { results } = await env.DB.prepare('SELECT accepted FROM messages ORDER BY accepted').all();
  assert.deepEqual(results.map(({ accepted }) => accepted), [0, 1]);
  phone = OK;
  await at(2);
  assert.deepEqual((await read(env.DB, START + 120)).outages.map(({ told_down, told_up }) => [told_down, told_up]), [[1, 0]]);
});

test('the page and the results say which way accepted an alarm', async () => {
  down.add('website');
  hook = FAILS;
  const now = Math.floor(Date.now() / 1000);
  await run(env, now, 0);
  assert.match(await html(), /Alarm accepted, but not yet by the webhook\./);
  const results = async () => (await (await checks('/checks/results.json')).json()) as { messages: { accepted: boolean; acceptedBy: string[] }[] };
  assert.deepEqual([(await results()).messages[0]!.accepted, (await results()).messages[0]!.acceptedBy], [true, ['telegram']]);
  hook = OK;
  await run(env, now + 120, 0);
  assert.match(await html(), /Alarm accepted\./);
  assert.deepEqual((await results()).messages[0]!.acceptedBy, ['telegram', 'webhook']);
});

test('an address that isn’t https gets nothing, and that shows', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  down.add('website');
  for (const wrong of ['http://hook.example.net/', 'hook.example.net', 'ftp://hook.example.net/']) {
    env.DB = database();
    env.WEBHOOK_URL = wrong;
    await at(0);
    assert.deepEqual(posts, [], wrong);
    assert.deepEqual(await labels(), [['Accepted by Telegram', 'Not accepted by the webhook']], wrong);
  }
});

test('Telegram with only one of its two secrets shows as not accepted', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  delete env.TELEGRAM_CHAT;
  await press();
  assert.deepEqual(await labels(), [['Not accepted by Telegram', 'Accepted by the webhook']]);
});

test('an answer that leads to another address isn’t followed and doesn’t count', async () => {
  hook = () => new Response(null, { status: 307, headers: { location: 'http://other.example.net/' } });
  assert.equal((await press() as { accepted: boolean }).accepted, false);
  assert.equal(posts[0]!.init.redirect, 'manual');
});

test('the address and the key are on no page, in no log and in no error', async (t) => {
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => t.mock.method(console, name, () => undefined));
  env.WEBHOOK_KEY = KEY;
  const seen: string[] = [];
  down.add('website');
  const answers = [OK, FAILS, () => { throw new TypeError(`Failed to fetch ${HOOK} with ${KEY}`); }, () => Promise.reject(new Error(HOOK))];
  for (const [index, answer] of answers.entries()) {
    hook = answer;
    await at(index * 2);
    down = new Set(down.size ? [] : ['website']);
    seen.push(JSON.stringify(await press()));
  }
  env.WEBHOOK_URL = 'http://hook.example.net/in/secret-path?token=secret-query';
  seen.push(JSON.stringify(await press()));
  env.WEBHOOK_URL = 'secret-path';
  seen.push(JSON.stringify(await press()));
  for (const path of ['/checks?messages=all', '/checks/results.json']) seen.push(await (await checks(path)).text());
  seen.push(JSON.stringify((await env.DB.prepare('SELECT * FROM messages').all()).results));
  const logged = logs.flatMap((log) => log.mock.calls.flatMap(({ arguments: parts }) => parts.map((part) => `${part instanceof Error ? part.stack : part}`)));
  assert.ok(logged.length > 0);
  for (const secret of ['secret-path', 'secret-query', 'hook.example.net', KEY]) {
    for (const text of [...seen, ...logged]) assert.equal(text.includes(secret), false, `${secret} in ${text.slice(0, 200)}`);
  }
});
