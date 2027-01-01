import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { before, beforeEach, test, type TestContext } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { expiries, maintenance, notes, services } from '../src/config.ts';
import worker, { run, type Env } from '../src/index.ts';
import { database, troubled } from './d1.ts';

// Cloudflare has this, Node does not.
Object.assign(crypto.subtle, { timingSafeEqual });

// A Sunday, so no weekly summary goes out.
const START = Date.parse('2027-01-10T12:00Z') / 1000;
const KEY = 'a-long-random-key';
const website = { id: 'website', name: 'Website', url: 'https://www.example.com/', word: 'Example' };

let env: Env;
let sent: string[];
let accepts: boolean;
/** Whether the service answers as it should. */
let works: boolean;
let key: CryptoKey;
let certs: object;

before(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  certs = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: '1', alg: 'RS256' }] };
});

beforeEach((t) => {
  (t as TestContext).mock.timers.enable({ apis: ['Date'], now: START * 1000 });
  env = {
    DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1', NUMBERS_KEY: KEY,
    ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com',
  };
  services.splice(0, services.length, website);
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  sent = [];
  accepts = true;
  works = true;
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } });
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith('https://api.telegram.org/')) {
      const { text } = JSON.parse(String(init.body)) as { text: string };
      // Telegram refuses a longer message as a whole.
      if (text.length > 4096) return new Response('{}', { status: 400 });
      if (accepts) sent.push(text);
      return new Response('{}', { status: accepts ? 200 : 500 });
    }
    if (url.startsWith('https://team.cloudflareaccess.com/')) return Response.json(certs);
    return works ? new Response(website.word) : new Response('', { status: 503 });
  }) as typeof fetch;
});

const request = (path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(`https://status.example.com${path}`, init) as Parameters<typeof worker.fetch>[0], env,
    { waitUntil: () => undefined } as unknown as ExecutionContext) as Promise<Response>;

const post = (body: BodyInit, headers: Record<string, string> = { authorization: `Bearer ${KEY}` }, method = 'POST') =>
  request('/telemetry', { method, headers, ...(method === 'POST' && { body, duplex: 'half' }) } as RequestInit);

/** Minutes after the start that the clock is at. */
let clock = 0;
beforeEach(() => { clock = 0; });
const tick = (t: TestContext, minute: number) => {
  t.mock.timers.tick((minute - clock) * 60_000);
  clock = minute;
};

type Data = Record<string, unknown>;
const data = (agents: Data[] = [], rest: Data = {}) => ({ agents, health: [], ...rest });
const queue = (ready: number, blocked = 0) => ({ ready, inProgress: 0, inReview: 0, blocked, open: ready + blocked });
const bothWindows = (used5h = 0.1, used7d = 0.2) => [{ kind: '5h', used: used5h }, { kind: '7d', used: used7d }];
const agent = (state: string, rest: Data = {}) => ({ id: 'agent-a', state, windows: [], ...rest });
const window5h = (used: number, rest: Data = {}) => ({ kind: '5h', used, ...rest });

async function send(t: TestContext, minute: number, body: unknown) {
  tick(t, minute);
  const response = await post(JSON.stringify(body));
  assert.equal(response.status, 204, await response.text());
}
/** A round at that minute. Gives back the lines it told, without the address. */
async function round(t: TestContext, minute: number): Promise<string[]> {
  tick(t, minute);
  const before = sent.length;
  await run(env, START + minute * 60, 0);
  return sent.slice(before).flatMap((text) => text.split('\n').slice(0, -1));
}
const push = async (t: TestContext, minute: number, body: unknown) => {
  await send(t, minute, body);
  return round(t, minute);
};

async function signedIn(path: string) {
  const jwt = await new SignJWT({ email: 'me@example.com' }).setProtectedHeader({ alg: 'RS256', kid: '1' })
    .setIssuer('https://team.cloudflareaccess.com').setAudience('checks').setIssuedAt().setExpirationTime('10h').sign(key);
  return request(path, { headers: { 'cf-access-jwt-assertion': jwt } });
}
const shown = async () => (await (await signedIn('/checks/results.json')).json() as { telemetry: any }).telemetry;

test('telemetry without the right key looks like an unknown address', async () => {
  const body = JSON.stringify(data());
  const wrong: Record<string, string>[] = [{}, { authorization: 'Bearer another-key' }, { authorization: KEY }];
  for (const headers of wrong) {
    const response = await post(body, headers);
    assert.deepEqual([response.status, await response.text()], [404, 'Not found']);
  }
  assert.equal((await post('', undefined, 'GET')).status, 404);
  delete env.NUMBERS_KEY;
  assert.equal((await post(body)).status, 404);
  assert.equal(await shown(), null);
});

test('telemetry is stored and shown behind the sign-in, and nowhere in public', async (t) => {
  const full = {
    agents: [{ id: 'agent-a', state: 'busy', windows: [{ kind: '5h', used: 0.5, resets: START + 3600, pace: 1.2 }, { kind: '7d', used: 0 }] },
      { id: 'agent-b', state: 'idle', idleSince: START - 60, windows: [] }],
    health: [{ id: 'db', group: 'infra', name: 'Database', state: 'warn', detail: 'Slow', ageSec: 12 }],
    queue: { ready: 1, inProgress: 2, inReview: 3, blocked: 4, open: 10, failureRate24h: 0.1 },
    ci: { minutesUsed: 10.5, minutesLimit: 2000, resetsAt: START + 86400, runnersOnline: 2, runnersBusy: 1, queuedJobs: 0 },
  };
  await send(t, 0, full);
  const telemetry = await shown();
  assert.equal(telemetry.received, '2027-01-10T12:00:00.000Z');
  assert.equal(telemetry.stale, false);
  assert.equal(telemetry.agents[0].windows[0].resets, '2027-01-10T13:00:00.000Z');
  assert.equal(telemetry.agents[1].idleSince, '2027-01-10T11:59:00.000Z');
  assert.deepEqual(telemetry.health, full.health);
  assert.deepEqual(telemetry.queue, full.queue);
  assert.equal(telemetry.ci.resetsAt, '2027-01-11T12:00:00.000Z');

  await env.DB.prepare("INSERT INTO extras (name, body) VALUES ('checks', 'alert(1)')").all();
  const html = await (await signedIn('/checks')).text();
  const embedded = JSON.parse(/<script type="application\/json" id="results">(.*?)<\/script>/.exec(html)![1]!);
  assert.deepEqual(embedded.telemetry, telemetry);
  for (const path of ['/', '/status.json', '/feed.xml']) {
    assert.equal((await (await request(path)).text()).includes('agent-a'), false, path);
  }

  tick(t, 30);
  assert.equal((await shown()).stale, false);
  tick(t, 31);
  assert.equal((await shown()).stale, true);
});

test('a payload with a mistake is refused, and what was stored stays', async (t) => {
  await send(t, 0, data([agent('busy')]));
  const before = await shown();
  const one = (rest: Data) => data([agent('idle', rest)]);
  const health = (rest: Data) => data([], { health: [{ id: 'db', group: 'infra', name: 'Database', state: 'ok', ...rest }] });
  const bad: Record<string, unknown> = {
    'no object': [], 'null': null, 'no agents': { health: [] }, 'no health': { agents: [] }, 'an unknown field': { ...data(), extra: 1 },
    '17 agents': data(Array.from({ length: 17 }, (_, index) => agent('busy', { id: `a${index}` }))),
    'an agent twice': data([agent('busy'), agent('idle')]),
    'an unknown agent field': one({ host: 'x' }), 'an empty id': one({ id: '' }), 'a long id': one({ id: 'a'.repeat(41) }),
    'a control character': one({ id: 'a\u0007' }), 'a line end': one({ id: 'a\nb' }),
    'an unknown state': agentsOf('sleeping'), 'no windows': data([{ id: 'a', state: 'idle' }]),
    'milliseconds': one({ idleSince: START * 1000 }), 'half a second': one({ idleSince: 1.5 }), 'a time as text': one({ idleSince: '1' }),
    'another kind': one({ windows: [{ kind: '1h', used: 0 }] }), 'a kind twice': one({ windows: [window5h(0), window5h(1)] }),
    'used above 1': one({ windows: [window5h(1.1)] }), 'used below 0': one({ windows: [window5h(-0.1)] }),
    'resets in milliseconds': one({ windows: [window5h(0, { resets: START * 1000 })] }),
    'pace as text': one({ windows: [window5h(0, { pace: 'fast' })] }),
    '33 health items': data([], { health: Array.from({ length: 33 }, (_, index) => ({ id: `h${index}`, group: 'infra', name: 'x', state: 'ok' })) }),
    'another group': health({ group: 'other' }), 'a long name': health({ name: 'a'.repeat(41) }), 'an empty detail': health({ detail: '' }),
    'a long detail': health({ detail: 'a'.repeat(81) }), 'a control character in detail': health({ detail: 'a\u0000' }),
    'another health state': health({ state: 'bad' }), 'an age as text': health({ ageSec: '1' }),
    'a queue without blocked': data([], { queue: { ready: 0, inProgress: 0, inReview: 0, open: 0 } }),
    'a negative count': data([], { queue: queue(-1) }), 'half a count': data([], { queue: queue(0.5) }),
    'a failure rate above 1': data([], { queue: { ...queue(0), failureRate24h: 2 } }),
    'an unknown ci field': data([], { ci: { cost: 1 } }), 'a reset in milliseconds': data([], { ci: { resetsAt: START * 1000 } }),
    'half a runner': data([], { ci: { runnersOnline: 0.5 } }), 'queue as null': data([], { queue: null }),
  };
  for (const [what, body] of Object.entries(bad)) assert.equal((await post(JSON.stringify(body))).status, 400, what);
  const long = JSON.stringify(data()) + ' '.repeat(16 * 1024);
  assert.equal((await post(long, { authorization: `Bearer ${KEY}`, 'content-length': '40' })).status, 400, 'more than 16 KB');
  assert.equal((await post('{')).status, 400, 'no JSON');
  assert.deepEqual(await shown(), before);
  assert.equal((await post(JSON.stringify(data()) + ' '.repeat(9000))).status, 204, 'more than 8 KB is fine');
});

test('a stored row that is not valid is replaced by the next payload', async (t) => {
  for (const body of ['{', JSON.stringify({ received: START, agents: [{ id: 'agent-a', state: 'sleeping', windows: [] }], health: [] })]) {
    await env.DB.prepare("INSERT OR REPLACE INTO extras (name, body) VALUES ('telemetry', ?)").bind(body).all();
    assert.equal(await shown(), null);
    await send(t, 0, data([agent('idle')], { queue: queue(1) }));
    const telemetry = await shown();
    assert.deepEqual([telemetry.agents[0].state, telemetry.agents[0].idleSince, telemetry.queue.ready], ['idle', '2027-01-10T12:00:00.000Z', 1]);
  }
});

test('a payload is not stored when the row before it can’t be read from the database', async (t) => {
  await send(t, 0, data([agent('idle')]));
  const before = await shown();
  const { DB } = env;
  env.DB = troubled(DB, ([text]) => (text!.startsWith('SELECT body FROM extras') ? 'fails' : undefined)).db;
  assert.equal((await post(JSON.stringify(data([agent('busy')])))).status, 503);
  env.DB = DB;
  assert.deepEqual(await shown(), before);
});

function agentsOf(state: string) {
  return data([agent(state)]);
}

for (const [kind, other, words] of [['5h', '7d', '5h'], ['7d', '5h', 'weekly']] as const) {
  test(`one alarm when the ${words} window is full, and one line when it is not any more`, async (t) => {
    const at = (used: number) => data([agent('busy', { windows: [{ kind, used, resets: START + 7200 }, { kind: other, used: 0.1 }] })], { queue: queue(1) });
    assert.deepEqual(await push(t, 0, at(0.99)), []);
    assert.deepEqual(await push(t, 2, at(1)), [`🔴 Agent agent-a: ${words} usage at 100%, resets 10 Jan, 14:00 UTC.`]);
    assert.match(sent.at(-1)!, /\/checks$/);
    assert.deepEqual(await push(t, 4, at(1)), []);
    assert.deepEqual(await push(t, 6, at(0.2)), [`🟢 Agent agent-a: ${words} limit no longer reached.`]);
    assert.deepEqual(await push(t, 8, at(0.2)), []);
    assert.equal((await push(t, 10, at(1))).length, 1, 'and again');
    const html = await (await signedIn('/checks')).text();
    assert.match(html.split('id="messages"')[1]!, /usage at 100%/);
    assert.match(html, /Outages in the last 90 days<\/h2><p class="quiet">None/);
  });
}

test('a limited agent without a full window raises one alarm, with what its fullest window really says', async (t) => {
  const windows = [window5h(0.97), { kind: '7d', used: 0.4 }];
  assert.deepEqual(await push(t, 0, data([agent('limited', { windows })], { queue: queue(1) })), ['🔴 Agent agent-a: limited, 5h window at 97%.']);
  assert.deepEqual(await push(t, 2, data([agent('limited', { windows })], { queue: queue(1) })), []);
  assert.deepEqual(await push(t, 4, data([agent('busy', { windows })], { queue: queue(1) })), ['🟢 Agent agent-a: no longer limited.']);
  assert.deepEqual((await push(t, 6, data([agent('limited')], { queue: queue(1) }))).sort(), [
    '🔴 Agent agent-a: limited.',
    '🔴 Agent agent-a: missing 5h and weekly usage windows.',
  ]);
  assert.deepEqual((await push(t, 8, data([agent('busy')], { queue: queue(1) }))).sort(), ['🟢 Agent agent-a: no longer limited.']);
  const almost = [window5h(0.4), { kind: '7d', used: 0.999, resets: START + 7200 }];
  assert.deepEqual((await push(t, 10, data([agent('limited', { windows: almost })], { queue: queue(1) }))).sort(), [
    '🔴 Agent agent-a: limited, weekly window at 99%, resets 10 Jan, 14:00 UTC.',
    '🟢 Agent agent-a: usage windows arriving again.',
  ]);
});

test('each of two full windows has its own end, also while the other one keeps the agent limited', async (t) => {
  const at = (state: string, used5h: number, used7d: number) => data([agent(state, { windows: [window5h(used5h), { kind: '7d', used: used7d }] })], { queue: queue(1) });
  assert.deepEqual((await push(t, 0, at('limited', 1, 1))).sort(), ['🔴 Agent agent-a: 5h usage at 100%.', '🔴 Agent agent-a: weekly usage at 100%.']);
  assert.deepEqual(await push(t, 2, at('limited', 0, 1)), ['🟢 Agent agent-a: 5h limit no longer reached.']);
  assert.deepEqual(await push(t, 4, at('limited', 0, 1)), []);
  assert.deepEqual(await push(t, 6, at('limited', 0, 0.99)), [], 'still limited, and no other window says why');
  assert.deepEqual(await push(t, 8, at('busy', 0, 0.99)), ['🟢 Agent agent-a: weekly limit no longer reached.']);
});

test('missing usage windows raise one alarm per non-down agent and auto-resolve when back or down', async (t) => {
  const only5h = data([agent('busy', { windows: [window5h(0.2)] })], { queue: queue(1) });
  assert.deepEqual(await push(t, 0, only5h), ['🔴 Agent agent-a: missing weekly usage window.']);
  assert.deepEqual(await push(t, 2, only5h), []);
  assert.deepEqual(await push(t, 4, data([agent('busy', { windows: bothWindows() })], { queue: queue(1) })),
    ['🟢 Agent agent-a: usage windows arriving again.']);
  assert.deepEqual(await push(t, 6, data([agent('busy', { windows: [{ kind: '7d', used: 0.2 }] })], { queue: queue(1) })),
    ['🔴 Agent agent-a: missing 5h usage window.']);
  assert.deepEqual(await push(t, 8, data([agent('down', { windows: [] })], { queue: queue(1) })),
    ['🟢 Agent agent-a: usage windows arriving again.']);
  assert.deepEqual(await push(t, 10, data([agent('down', { windows: [] })], { queue: queue(1) })), []);
});

test('missing queue raises one alarm while any agent is not down and auto-resolves when back or all down', async (t) => {
  assert.deepEqual(await push(t, 0, data([agent('busy', { windows: bothWindows() })])), ['🔴 Telemetry: queue data is missing.']);
  assert.deepEqual(await push(t, 2, data([agent('busy', { windows: bothWindows() })])), []);
  assert.deepEqual(await push(t, 4, data([agent('busy', { windows: bothWindows() })], { queue: queue(0) })),
    ['🟢 Telemetry: queue data arriving again.']);
  assert.deepEqual(await push(t, 6, data([agent('down', { windows: [] })])), [], 'all agents down without queue stays clean');
  assert.deepEqual(await push(t, 8, data([])), [], 'no agents without queue stays clean');
  assert.deepEqual(await push(t, 10, data([agent('idle', { windows: bothWindows() })])), ['🔴 Telemetry: queue data is missing.']);
  assert.deepEqual(await push(t, 12, data([agent('down', { windows: [] })])), ['🟢 Telemetry: queue data arriving again.']);
});

test('an agent that is idle for 10 minutes while work is ready raises one alarm', async (t) => {
  const idle = data([agent('idle', { windows: bothWindows() }), agent('busy', { id: 'agent-b', windows: bothWindows() })], { queue: queue(2) });
  // Without idleSince the time counts from the first push that said idle.
  assert.deepEqual(await push(t, 0, idle), []);
  assert.deepEqual(await push(t, 8, idle), []);
  assert.deepEqual(await push(t, 10, idle), ['🟠 Agent agent-a: idle for 10 min while work is ready (2).']);
  assert.deepEqual(await push(t, 12, idle), []);
  assert.deepEqual(await push(t, 14, data([agent('down', { windows: bothWindows() })], { queue: queue(2) })), [], 'down is not the end');
  assert.deepEqual(await push(t, 16, data([agent('busy', { windows: bothWindows() })], { queue: queue(2) })), ['🟢 Agent agent-a: no longer idle with work ready.']);
  assert.deepEqual(await push(t, 18, idle), [], 'the time starts again');
  assert.deepEqual(await push(t, 28, idle), ['🟠 Agent agent-a: idle for 10 min while work is ready (2).']);
  assert.deepEqual(await push(t, 30, data([agent('idle', { windows: bothWindows() }), agent('busy', { id: 'agent-b', windows: bothWindows() })], { queue: queue(0) })),
    ['🟢 Agent agent-a: no longer idle with work ready.']);
});

test('idleSince from the sender counts', async (t) => {
  const at = (state: string, rest: Data = {}) => data([agent(state, { windows: bothWindows(), ...rest }), agent('busy', { id: 'agent-b', windows: bothWindows() })], { queue: queue(1) });
  assert.deepEqual(await push(t, 0, at('busy')), []);
  assert.deepEqual(await push(t, 10, at('idle', { idleSince: START + 1 })), []);
  assert.deepEqual(await push(t, 12, at('idle', { idleSince: START + 120 })), ['🟠 Agent agent-a: idle for 10 min while work is ready (1).']);
});

test('the 10 minutes of an idle agent start when work is ready', async (t) => {
  const at = (ready: number) => data([agent('idle', { idleSince: START - 3 * 3600, windows: bothWindows() }), agent('busy', { id: 'agent-b', windows: bothWindows() })], { queue: queue(ready) });
  assert.deepEqual(await push(t, 0, at(0)), []);
  assert.deepEqual(await push(t, 20, at(1)), []);
  assert.deepEqual(await push(t, 28, at(2)), []);
  assert.deepEqual(await push(t, 30, at(3)), ['🟠 Agent agent-a: idle for 10 min while work is ready (3).']);
  assert.deepEqual(await push(t, 32, at(0)), ['🟢 Agent agent-a: no longer idle with work ready.']);
  assert.deepEqual(await push(t, 34, at(1)), [], 'the time starts again');
  assert.deepEqual(await push(t, 44, at(1)), ['🟠 Agent agent-a: idle for 10 min while work is ready (1).']);
});

test('the 10 minutes of all agents start when nothing is ready any more', async (t) => {
  const at = (ready: number) => data([agent('idle', { idleSince: START - 3600, windows: bothWindows() })], { queue: queue(ready) });
  assert.deepEqual(await push(t, 0, at(1)), []);
  assert.deepEqual(await push(t, 2, at(0)), []);
  assert.deepEqual(await push(t, 10, at(0)), []);
  assert.deepEqual(await push(t, 12, at(0)), ['🟠 All agents are idle and the queue is empty.']);
});

for (const [what, blocked, words] of [
  ['work is blocked', 3, '🟠 All agents are idle and work is blocked: 3 blocked, none ready.'],
  ['the queue is empty', 0, '🟠 All agents are idle and the queue is empty.'],
] as const) {
  test(`one alarm when all agents are idle and ${what}`, async (t) => {
    const all = data([agent('idle', { windows: bothWindows() }), agent('idle', { id: 'agent-b', windows: bothWindows() })], { queue: queue(0, blocked) });
    assert.deepEqual(await push(t, 0, all), []);
    assert.deepEqual(await push(t, 10, all), [words]);
    assert.deepEqual(await push(t, 12, all), []);
    assert.deepEqual(await push(t, 14, data([agent('busy', { windows: bothWindows() }), agent('idle', { id: 'agent-b', windows: bothWindows() })], { queue: queue(0, blocked) })),
      ['🟢 No longer all agents idle with nothing ready.']);
    assert.deepEqual(await push(t, 16, all), []);
  });
}

test('a health item that is down raises one alarm until it is back', async (t) => {
  const at = (state: string) => data([], { health: [{ id: 'db', group: 'infra', name: 'Database', state, detail: 'No answer' }] });
  assert.deepEqual(await push(t, 0, at('warn')), []);
  assert.deepEqual(await push(t, 2, at('down')), ['🔴 Database (db): down. No answer.']);
  assert.deepEqual(await push(t, 4, at('down')), []);
  assert.deepEqual(await push(t, 6, at('ok')), ['🟢 Health check db: no longer down.']);
});

test('telemetry that stops raises one alarm, and holds the other alarms until it arrives again', async (t) => {
  const full = data([agent('busy', { windows: bothWindows(1, 0.2) })], { queue: queue(1) });
  assert.deepEqual(await round(t, 0), [], 'nothing was ever sent');
  assert.equal((await push(t, 2, full)).length, 1);
  assert.deepEqual(await round(t, 32), []);
  assert.deepEqual(await round(t, 34), ['🔴 Telemetry: nothing received since 10 Jan, 12:02 UTC.']);
  assert.deepEqual(await round(t, 36), []);
  assert.deepEqual(await push(t, 38, full), ['🟢 Telemetry: arriving again.']);
});

test('stale telemetry raises no new alarm about agents', async (t) => {
  await send(t, 0, data([agent('idle')], { queue: queue(1) }));
  assert.deepEqual(await round(t, 40), ['🔴 Telemetry: nothing received since 10 Jan, 12:00 UTC.']);
});

test('an alarm that was not accepted is sent again', async (t) => {
  accepts = false;
  assert.deepEqual(await push(t, 0, data([agent('limited', { windows: bothWindows() })], { queue: queue(1) })), []);
  accepts = true;
  assert.deepEqual(await round(t, 2), ['🔴 Agent agent-a: limited, weekly window at 20%.']);
});

test('a database without the table for telemetry still gets its news out', async (t) => {
  await env.DB.prepare('DROP TABLE extras').run();
  await env.DB.prepare("INSERT INTO outages (service, started, reason) VALUES ('website', ?, 'No answer')").bind(START - 60).all();
  assert.deepEqual(await round(t, 0), ['🟢 Website: back after 1 min.']);
});

test('the page with all checks tells telemetry and numbers that can’t be read from none', async (t) => {
  const unread = async () => {
    const response = await signedIn('/checks');
    assert.equal(response.status, 200);
    return [...(await response.text()).matchAll(/<a href="#tab-quotas">([^<]* can’t be read)<\/a>/g)].map(([, text]) => text);
  };
  const both = ['The telemetry can’t be read', 'Your numbers can’t be read'];
  assert.deepEqual(await unread(), [], 'nothing was ever sent');
  await send(t, 0, data());
  assert.deepEqual(await unread(), [], 'it can be read');

  const working = env.DB;
  env.DB = troubled(working, ([text]) => (/FROM extras.*(telemetry|numbers)/s.test(text!) ? 'fails' : undefined)).db;
  assert.deepEqual(await unread(), both, 'the database fails');
  env.DB = working;
  for (const name of ['telemetry', 'numbers']) await env.DB.prepare('INSERT OR REPLACE INTO extras VALUES (?, ?)').bind(name, '[').all();
  assert.deepEqual(await unread(), both, 'the rows hold something else');
  await env.DB.prepare('DROP TABLE extras').run();
  assert.deepEqual(await unread(), [], 'a database from before the table has neither');
});

test('a round needs one request for telemetry while nothing changes', async (t) => {
  await push(t, 0, data([agent('limited')]));
  const { db, requests } = troubled(env.DB);
  env.DB = db;
  await round(t, 2);
  assert.equal(requests.filter((texts) => texts.some((text) => /telemetry/.test(text))).length, 1);
});

const health = (count: number, state = 'down') => data([], { health: Array.from({ length: count }, (_, index) => ({
  id: `${index}`.padStart(40, 'i'), group: 'infra', name: 'n'.repeat(40), state, detail: 'd'.repeat(80),
})) });

test('many long alarms at once fit into messages Telegram takes, and an outage of a service comes first', async (t) => {
  works = false;
  const told = await push(t, 0, health(32));
  assert.equal(sent.length, 1);
  assert.match(told[0]!, /^🔴 Website: down since/);
  for (let minute = 2; minute <= 6; minute += 2) told.push(...await round(t, minute));
  assert.equal(told.length, 33);
  assert.equal(new Set(told).size, 33, 'each once');
});

test('many alarms need as many statements as one', async (t) => {
  const { db, requests } = troubled(env.DB);
  env.DB = db;
  const statements = async (minute: number, count: number) => {
    await send(t, minute, health(count));
    const before = requests.length;
    assert.equal((await round(t, minute)).length, 20 - 19 * Number(count === 1));
    return requests.slice(before).flat().length;
  };
  const one = await statements(0, 1);
  assert.equal(await statements(2, 21), one);
});
