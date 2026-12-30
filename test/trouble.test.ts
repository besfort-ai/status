// What the rounds and the pages do when the database is slow, full or away.
import assert from 'node:assert/strict';
import { before, beforeEach, test, type TestContext } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { address, expiries, maintenance, notes, services } from '../src/config.ts';
import worker, { run, type Env } from '../src/index.ts';
import { read } from '../src/store.ts';
import { database, troubled, type Trouble } from './d1.ts';

// A Sunday, so no weekly summary goes out.
const START = Date.parse('2027-01-10T12:00Z') / 1000;
const MONDAY = Date.parse('2027-01-11T07:00Z') / 1000;
const DAY = 86400;
const website = { id: 'website', name: 'Website', url: 'https://www.example.com/', word: 'Example' };
const shop = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' };

const WRITES = /^(INSERT|UPDATE|DELETE)/;

/** The database without trouble. */
let db: D1Database;
let env: Env;
let down: Set<string>;
let sent: string[];
let phone: boolean;
/** Bytes in R2, for the free amounts at Cloudflare. */
let stored: number;
/** Whether Cloudflare says how much of the free amounts is used. */
let readable: boolean;
let kept: Map<string, { until: number; answer: Response }>;
let clock: number;
let waiting: Promise<unknown>[];
let key: CryptoKey;
let certs: object;

before(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  certs = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
});

beforeEach((context) => {
  (context as TestContext).mock.method(console, 'error', () => undefined);
  services.splice(0, services.length, website, shop);
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  db = database();
  env = { DB: db, TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1', ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com' };
  down = new Set();
  sent = [];
  phone = true;
  stored = 0;
  readable = true;
  kept = new Map();
  clock = START;
  waiting = [];
  Object.assign(globalThis, { caches: { default: {
    match: async ({ url }: Request) => {
      const found = kept.get(url);
      return found && clock < found.until ? found.answer.clone() : undefined;
    },
    put: async ({ url }: Request, answer: Response) => {
      kept.set(url, { until: clock + Number(/max-age=(\d+)/.exec(answer.headers.get('cache-control')!)![1]), answer });
    },
  } } });
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith('https://api.telegram.org/')) {
      if (!phone) return new Response('', { status: 500 });
      sent.push(JSON.parse(String(init.body)).text);
      return new Response('{}');
    }
    if (url.startsWith('https://team.cloudflareaccess.com/')) return Response.json(certs);
    if (url === 'https://api.cloudflare.com/client/v4/graphql') {
      if (!readable) return new Response('', { status: 500 });
      return Response.json({ data: { viewer: { accounts: [{
        storage: [{ max: { payloadSize: stored, metadataSize: 0 } }],
        operations: [{ sum: { requests: 1 }, dimensions: { actionType: 'GetObject' } }],
        workers: [], database: [],
      }] } } });
    }
    const service = services.find((each) => each.url === url)!;
    return down.has(service.id) ? new Response('', { status: 503 }) : new Response(service.word);
  }) as typeof fetch;
});

/** From now on the requests with a statement that matches have this trouble, the first `count` of them. */
function trouble(what: Trouble, only = /./, count = Infinity) {
  const made = troubled(db, (statements) => (statements.some((text) => only.test(text)) && count-- > 0 ? what : undefined));
  env.DB = made.db;
  return made.requests;
}
const repaired = () => { env.DB = db; };

const at = (seconds: number) => {
  clock = seconds;
  return run(env, seconds, 0);
};
const round = (minutes: number) => at(START + minutes * 60);
const first = () => sent.map((text) => text.split('\n')[0]);
const about = (text: RegExp) => sent.filter((message) => text.test(message));

/** How often each service was checked, by the hours and by the days. */
async function counted() {
  const { hours, days } = await read(db, clock);
  const checks = (slots: typeof hours) => Object.fromEntries(slots.map(({ service, checks }) => [service, checks]));
  return [checks(hours), checks(days)];
}
const outages = async () => (await read(db, clock)).outages.map(({ service, started, ended }) =>
  [service, (started - START) / 60, ended === null ? null : (ended - START) / 60]);

/**
 * Lets the time run until this is done, and gives back how many seconds that took. Fails when it takes over 5 minutes.
 * The sign-in takes real time, so with `requests` the clock stands still until the first request to the database.
 */
async function seconds(t: TestContext, begin: () => Promise<unknown>, requests?: string[][]): Promise<number> {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let over = false;
  const done = begin().finally(() => { over = true; });
  done.catch(() => undefined);
  const settle = async () => { for (let turn = 0; turn < 20 && !over; turn++) await new Promise((resolve) => setImmediate(resolve)); };
  let passed = 0;
  while (requests && !requests.length && !over) await settle();
  for (await settle(); !over; passed++) {
    if (passed > 300) assert.fail('It takes over 5 minutes');
    t.mock.timers.tick(1000);
    await settle();
  }
  t.mock.timers.reset();
  await done;
  return passed;
}

async function ask(path: string, { jwt = '', ...init }: RequestInit & { jwt?: string } = {}): Promise<Response> {
  const headers = { 'cf-access-jwt-assertion': jwt, origin: address, accept: 'application/json' };
  return worker.fetch!(new Request(`${address}${path}`, { ...init, headers }) as never, env,
    { waitUntil: (promise: Promise<unknown>) => void waiting.push(promise) } as never);
}
const token = () => new SignJWT({ email: 'me@example.com' }).setProtectedHeader({ alg: 'RS256', kid: '1' })
  .setIssuer('https://team.cloudflareaccess.com').setAudience('checks').setIssuedAt().setExpirationTime('1h').sign(key);

/** Fails unless the answer says that it can't be shown, and nothing about how the services are. */
async function unavailable(response: Response, what: string): Promise<void> {
  const text = await response.text();
  assert.equal(response.status, 503, what);
  assert.equal(response.headers.get('cache-control'), 'no-store', what);
  assert.match(text, /Status unavailable/, what);
  assert.doesNotMatch(text, /operational|<feed|None\./i, what);
}

// The rounds.

test('a round makes one request for each service and three more', async () => {
  const requests = trouble('fails', /^nothing/);
  await round(0);
  assert.deepEqual(requests.map((statements) => statements.length).sort(), [1, 1, 2, 4, 4]);
});

test('a check that was written counts once, also when the answer of the database is lost', async () => {
  trouble('lost', /INTO services/, 2);
  await round(0);
  assert.deepEqual(await counted(), [{ website: 1, shop: 1 }, { website: 1, shop: 1 }]);
  assert.deepEqual(sent, []);
});

test('an outage whose answer is lost is one outage and one alarm', async () => {
  down.add('shop');
  trouble('lost', WRITES);
  await round(0);
  assert.deepEqual(await outages(), [['shop', 0, null]]);
  assert.deepEqual(await counted(), [{ website: 1, shop: 1 }, { website: 1, shop: 1 }]);
  assert.equal(about(/Shop: down since/).length, 1);
  repaired();
  await round(2);
  assert.equal(about(/Shop: down since/).length, 1);
});

test('a round that broke off halfway counts once when it runs again', async () => {
  down.add('shop');
  trouble('fails', /^INSERT .* shop/s);
  await round(0);
  assert.deepEqual(await counted(), [{ website: 1 }, { website: 1 }]);
  repaired();
  await round(0);
  await round(0);
  assert.deepEqual(await counted(), [{ website: 1, shop: 1 }, { website: 1, shop: 1 }]);
  assert.equal(about(/Shop: down since/).length, 1);
});

test('an outage in a round that is written late is told with its end', async () => {
  await round(2);
  down.add('shop');
  await round(0);
  assert.deepEqual(first(), ['🟢 Shop: back after 2 min.']);
  assert.deepEqual(await outages(), [['shop', 0, 2]]);
  const { services: last } = await read(db, clock);
  assert.deepEqual(last.map(({ up, checked }) => [up, checked]), [[1, START + 120], [1, START + 120]]);
  down.clear();
  await round(4);
  assert.equal(sent.length, 1);
});

test('a good check that is written late doesn’t end an outage', async () => {
  down.add('shop');
  await round(-4);
  await round(2);
  down.clear();
  await round(0);
  down.add('website');
  await round(4);
  down.clear();
  await round(3);
  assert.deepEqual((await outages()).sort(), [['shop', -4, 4], ['website', 4, null]]);
  assert.equal(about(/Shop: back after 8 min\./).length, 1);
  assert.equal(about(/Website: back/).length, 0);
});

test('a failed check that is written late is no second outage', async () => {
  down.add('shop');
  await round(-4);
  down.clear();
  await round(2);
  down.add('shop');
  await round(0);
  assert.deepEqual(await outages(), [['shop', -4, 2]]);
  assert.equal(sent.length, 2);
});

test('an outage that is over isn’t told as going on when its end can’t be written', async () => {
  phone = false;
  down.add('shop');
  await round(0);
  phone = true;
  down.clear();
  trouble('fails', WRITES);
  await round(2);
  assert.equal(about(/Shop/).length, 0);
  assert.equal(about(/Database: not working\..*\nNo outage found in this check\./).length, 1);
  repaired();
  await round(4);
  assert.equal(about(/Shop: down since/).length, 0);
  assert.equal(about(/Shop: back after 4 min\./).length, 1);
});

test('an outage before planned maintenance isn’t told as going on when its end can’t be written', async () => {
  phone = false;
  down.add('shop');
  await round(0);
  phone = true;
  maintenance.push({ from: '2027-01-10T12:01Z', to: '2027-01-10T13:00Z', services: ['shop'], text: 'Moving' });
  trouble('fails', WRITES);
  await round(2);
  assert.equal(about(/Shop/).length, 0);
  repaired();
  await round(4);
  assert.equal(about(/^🔧 Shop: planned maintenance/).length, 1);
});

const cleared: Record<string, [begin: () => void, end: () => void]> = {
  'a list of further checks that is right again': [() => { env.MORE_SERVICES = '[{'; }, () => { delete env.MORE_SERVICES; }],
  'a free amount that is back under 50%': [() => { env.USAGE_TOKEN = 'token'; stored = 5.2e9; }, () => { stored = 1e9; }],
  'a date that was renewed': [() => { expiries.push({ what: 'Certificate', on: '2027-01-12' }); }, () => { expiries[0]!.on = '2028-01-12'; }],
};
for (const [what, [begin, end]] of Object.entries(cleared)) {
  test(`${what} raises no alarm when that can’t be written`, async () => {
    phone = false;
    begin();
    await round(0);
    assert.equal((await outages()).length, 1);
    phone = true;
    trouble('fails', WRITES);
    await round(2);
    assert.equal(about(/MORE_SERVICES: down|R2 storage: 52%|Certificate: runs out/).length, 1, 'still wrong');
    kept.clear();
    sent = [];
    end();
    for (const minute of [10, 12, 14]) await round(minute);
    assert.deepEqual(first().map((line) => line!.split('.')[0]), ['🔴 Database: not working']);
    // From here on the database works. Free amounts are written only every 10 minutes, so their alarm is still open at first.
    repaired();
    for (const minute of [16, 18, 20, 22]) await round(minute);
    assert.equal(about(/🟠|⏳|MORE_SERVICES: down/).length, 0);
    assert.equal((await outages()).filter(([, , ended]) => ended === null).length, 0);
  });
}

for (const works of [false, true]) {
  test(`free amounts that can be read again after an hour raise no alarm when that can’t be written, ${works ? 'also when the database works again' : 'also in the rounds after'}`, async () => {
    env.USAGE_TOKEN = 'token';
    readable = false;
    await round(0);
    assert.deepEqual(await outages(), [['usage/unread', 0, null]]);
    readable = true;
    trouble('fails', WRITES);
    await round(60);
    if (works) repaired();
    for (const minute of [62, 64, 66, 68]) await round(minute);
    assert.deepEqual(first().map((line) => line!.split('.')[0]), ['🔴 Database: not working']);
    repaired();
    await round(70);
    assert.deepEqual(await outages(), [['usage/unread', 0, 70]]);
    assert.equal(about(/Free amounts/).length, 0);
  });
}

test('free amounts that still can’t be read are told in the next round when nobody accepted the alarm', async () => {
  env.USAGE_TOKEN = 'token';
  readable = false;
  await round(0);
  phone = false;
  await round(60);
  phone = true;
  await round(62);
  await round(64);
  assert.equal(about(/Free amounts at Cloudflare: can’t be read for an hour now/).length, 1);
  assert.equal(sent.length, 1);
});

test('an alarm about a free amount that nobody accepted waits while the amount can’t be read', async () => {
  env.USAGE_TOKEN = 'token';
  stored = 5.2e9;
  phone = false;
  await round(0);
  phone = true;
  readable = false;
  await round(2);
  await round(10);
  assert.deepEqual(sent, []);
  readable = true;
  await round(12);
  await round(14);
  assert.deepEqual(sent.map((text) => /^🟠 R2 storage: 52%/.test(text)), [true]);
});

test('a database that takes 10 seconds for each request changes no message and no number', async (t) => {
  down.add('shop');
  trouble(10_000);
  const took = await seconds(t, () => round(0));
  assert.ok(took < 120, `the round takes ${took} seconds, and the next one starts after 120`);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^🔴 Shop: down since/);
  assert.deepEqual(await counted(), [{ website: 1, shop: 1 }, { website: 1, shop: 1 }]);
  repaired();
  await round(2);
  assert.equal(sent.length, 1);
});

for (const [what, only] of Object.entries({ anything: /./, 'a write': WRITES, 'a read': /^SELECT/ })) {
  test(`a database that never answers ${what} raises the alarm about it, with what is down`, async (t) => {
    down.add('shop');
    trouble(Infinity, only);
    await seconds(t, () => round(0));
    assert.equal(about(/Database: not working\..*\nDown in this check: Shop\./).length, 1);
  });
}

test('news is told once when the database doesn’t answer while it is noted and marked', async (t) => {
  down.add('shop');
  trouble(Infinity, /INTO messages|SET told_down/);
  await seconds(t, () => round(0));
  await seconds(t, () => round(2));
  assert.deepEqual(sent.map((text) => /Shop: down since/.test(text)), [true]);
});

test('news that arrives only in part counts as a database that can’t be read', async () => {
  down.add('shop');
  trouble('cut', /^SELECT \* FROM outages/);
  await round(0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Database: not working\..*\nDown in this check: Shop\./);
  repaired();
  await round(2);
  assert.match(sent[1]!, /Shop: down since/);
});

test('a weekly summary that can’t be noted goes out once', async () => {
  trouble('fails', /INTO messages/);
  for (let minute = 0; minute <= 180; minute += 2) await at(MONDAY + minute * 60);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Since 11 Jan/);
  repaired();
  await at(MONDAY + 7 * DAY);
  assert.equal(sent.length, 2, 'the summary a week later');
});

test('a weekly summary that nobody accepted and that can’t be noted is sent again', async () => {
  trouble('fails', /INTO messages/);
  phone = false;
  await at(MONDAY);
  phone = true;
  await at(MONDAY + 120);
  await at(MONDAY + 240);
  assert.equal(sent.length, 1);
});

test('a weekly summary waits until the results can be read whole', async () => {
  trouble('cut', /FROM days/);
  await at(MONDAY).catch(() => undefined);
  assert.deepEqual(sent, []);
  repaired();
  await at(MONDAY + 120);
  assert.equal(about(/Since 11 Jan/).length, 1);
});

test('a full database still deletes what is old, so there is room again', async () => {
  const midnight = Date.parse('2027-01-10T00:00Z') / 1000;
  await at(midnight - 120 * DAY);
  trouble('fails', /^INSERT/);
  await at(midnight);
  const { results } = await db.prepare('SELECT * FROM days').all();
  assert.deepEqual(results, []);
  assert.equal(about(/Database: not working\./).length, 1);
});

test('cleaning up that fails changes no message', async () => {
  const midnight = Date.parse('2027-01-10T00:00Z') / 1000;
  trouble('fails', /^DELETE FROM hours/);
  await at(midnight);
  assert.deepEqual(sent, []);
  assert.deepEqual(await counted(), [{ website: 1, shop: 1 }, { website: 1, shop: 1 }]);
});

// The public addresses.

const PAGES = { '/': /<h1>All systems operational<\/h1>/, '/feed.xml': /<feed/, '/status.json': /"status":"operational"/ };
for (const [path, good] of Object.entries(PAGES)) {
  test(`${path} says that it can’t be shown when the database fails or answers only in part`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: START * 1000 });
    await round(0);
    for (const what of ['fails', 'lost', 'cut'] as const) {
      trouble(what);
      await unavailable(await ask(path), what);
      await Promise.all(waiting);
      assert.equal(kept.size, 0, what);
    }
    repaired();
    assert.match(await (await ask(path)).text(), good);
  });

  test(`${path} waits for a slow database, but not forever`, async (t) => {
    const now = t.mock.method(Date, 'now', () => START * 1000);
    await round(0);
    let response: Response;
    trouble(5000);
    assert.equal(await seconds(t, async () => { response = await ask(path); }), 5);
    assert.match(await response!.text(), good);

    kept.clear();
    trouble(Infinity);
    assert.equal(await seconds(t, async () => { response = await ask(path); }), 10);
    await unavailable(response!, 'no answer');
    now.mock.restore();
  });

  test(`${path} that comes too late for one visitor is there for the next one`, async (t) => {
    t.mock.method(Date, 'now', () => START * 1000);
    await round(0);
    const requests = trouble(15_000);
    let response: Response;
    await seconds(t, async () => {
      response = await ask(path);
      await Promise.all(waiting);
    });
    await unavailable(response!, 'too late');
    assert.match(await (await ask(path)).text(), good);
    assert.equal(requests.length, 1);
  });
}

test('the pages stop saying that all is well when the rounds can’t be written', async (t) => {
  await round(0);
  trouble('fails', WRITES);
  for (let minute = 2; minute <= 12; minute += 2) await round(minute);
  t.mock.timers.enable({ apis: ['Date'], now: clock * 1000 });
  const html = await (await ask('/')).text();
  assert.match(html, /<h1>No recent checks<\/h1>\s*<p>Last check: 10 Jan, 12:00 UTC<\/p>/);
  const data = await (await ask('/status.json')).json() as { status: string; lastCheck: string };
  assert.deepEqual([data.status, data.lastCheck], ['unknown', '2027-01-10T12:00:00Z']);
  assert.match(await (await ask('/checks', { jwt: await token() })).text(), /<h1>The checker has stopped<\/h1>/);
});

test('a service whose results alone can’t be written is named as unknown', async (t) => {
  await round(0);
  trouble('fails', /^INSERT .* shop/s);
  for (let minute = 2; minute <= 12; minute += 2) await round(minute);
  t.mock.timers.enable({ apis: ['Date'], now: clock * 1000 });
  assert.match(await (await ask('/')).text(), /<h1>No recent checks for one service<\/h1>/);
  assert.match(await (await ask('/checks', { jwt: await token() })).text(), /<h1>No recent checks for 1 of 2<\/h1>/);
});

// The addresses behind the sign-in.

for (const [what, only] of Object.entries({ results: /FROM services/, messages: /FROM messages/ })) {
  for (const path of ['/checks', '/checks/results.json']) {
    test(`${path} says that it can’t be shown without the ${what}`, async (t) => {
      const jwt = await token();
      for (const how of ['fails', 'lost', 'cut'] as const) {
        trouble(how, only);
        await unavailable(await ask(path, { jwt }), how);
      }
      const requests = trouble(Infinity, only);
      let response: Response;
      assert.equal(await seconds(t, async () => { response = await ask(path, { jwt }); }, requests), 10);
      await unavailable(response!, 'no answer');
    });
  }
}

test('the page with all checks is there without what you added to it', async (t) => {
  const jwt = await token();
  await at(Math.floor(Date.now() / 1000));
  for (const how of ['fails', 'cut', Infinity] as const) {
    const requests = trouble(how, /FROM extras/);
    let response: Response;
    await seconds(t, async () => { response = await ask('/checks', { jwt }); }, requests);
    assert.match(await response!.text(), /<h1>All systems operational<\/h1>/, String(how));
  }
});

test('your own script that can’t be read is an error and not an empty script', async (t) => {
  const jwt = await token();
  for (const how of ['fails', 'cut', Infinity] as const) {
    const requests = trouble(how, /FROM extras/);
    let response: Response;
    await seconds(t, async () => { response = await ask('/checks/extra.js', { jwt }); }, requests);
    assert.equal(response!.status, 503, String(how));
  }
});

test('the button says whether the test was accepted, also when it can’t be noted', async (t) => {
  const jwt = await token();
  for (const how of ['fails', 'lost', Infinity] as const) {
    const requests = trouble(how, /messages/);
    let response: Response;
    const took = await seconds(t, async () => { response = await ask('/checks/test', { jwt, method: 'POST' }); }, requests);
    // public/checks.js waits 15 seconds for the answer.
    assert.ok(took < 15, String(how));
    assert.deepEqual(await response!.json(), { accepted: true });
  }
  assert.equal(sent.length, 3);
});
