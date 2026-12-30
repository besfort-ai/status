/**
 * The days that come rarely: the end of February, the turn of the year and the days when clocks change.
 * The expected times are written out here and not made with the code that is tested.
 */
import assert from 'node:assert/strict';
import { beforeEach, test, type TestContext } from 'node:test';
import { checksPage } from '../src/checks.ts';
import { address, expiries, maintenance, notes, services } from '../src/config.ts';
import worker, { run, type Env } from '../src/index.ts';
import { read } from '../src/store.ts';
import { database } from './d1.ts';

const website = { id: 'website', name: 'Website', url: 'https://www.example.com/' };

let env: Env;
let sent: string[];
let up: boolean;
let kept: Map<string, Response>;
let clock: TestContext['mock']['timers'];

beforeEach((context) => {
  services.splice(0, services.length, website);
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  env = { DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1' } as Env;
  sent = [];
  up = true;
  kept = new Map();
  clock = (context as TestContext).mock.timers;
  clock.enable({ apis: ['Date'], now: 0 });
  Object.assign(globalThis, { caches: { default: {
    match: async (key: Request) => kept.get(key.url)?.clone(),
    put: async (key: Request, response: Response) => void kept.set(key.url, response),
  } } });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!url.startsWith('https://api.telegram.org/')) return new Response('', { status: up ? 200 : 503 });
    sent.push(JSON.parse(String(init?.body)).text);
    return new Response('{}');
  }) as typeof fetch;
});

/** The seconds of a time such as 2027-01-31T20:00Z. A date alone is its midnight in UTC. */
const at = (time: string) => Date.parse(time) / 1000;

async function round(time: string, good = up): Promise<void> {
  up = good;
  clock.setTime(at(time) * 1000);
  await run(env, at(time), 0);
}

/** The alarms and all-clears, without the weekly summaries and the address. */
const alarms = () => sent.filter((text) => /^(🔴|🟢 Website|🔧)/u.test(text)).map((text) => text.split('\n')[0]);

/** The three public addresses a minute after a time, as a visitor in one time zone gets them. */
async function visit(time: string, timezone = 'UTC') {
  clock.setTime((at(time) + 60) * 1000);
  kept.clear();
  const get = async (path: string) => {
    const request = Object.assign(new Request(`${address}${path}`), { cf: { timezone } });
    return (await worker.fetch!(request as never, env, { waitUntil: () => undefined } as never)).text();
  };
  const [html, feed, data] = [await get('/'), await get('/feed.xml'), await get('/status.json')];
  return { html, feed, data: JSON.parse(data) as { outages: { started: string }[]; maintenance: { from: string; to: string }[] } };
}

/** The list of outages on the public page. */
const past = (html: string) => html.split('Outages in the last 90 days</h2>')[1]!;
const rows = (html: string) => [...past(html).matchAll(/<strong>Website<\/strong> <span>(.*?)<\/span>/g)].map((row) => row[1]);
/** What the entries of the feed say, without the notes. */
const entries = (feed: string) => [...feed.matchAll(/<content type="text">(.*?)<\/content>/gs)].map((entry) => entry[1]);
/** The times of the outages on the page with all checks, for a visitor in one time zone. */
async function signedInRows(time: string, zone: string) {
  const now = at(time) + 60;
  const html = checksPage({
    history: await read(env.DB, now), messages: [], all: false, services, shown: ['website'], working: [], broken: false, now, zone, version: '',
  });
  return rows(html);
}

interface Case {
  name: string;
  from: string;
  to: string;
  start: string;
  end: string;
  length: string;
}

const outages: Case[] = [
  { name: 'over midnight', from: '2027-01-09T23:50Z', to: '2027-01-10T00:10Z', start: '9 Jan, 23:50', end: '10 Jan, 00:10', length: '20 min' },
  { name: 'from midnight to midnight', from: '2027-01-10T00:00Z', to: '2027-01-11T00:00Z', start: '10 Jan, 00:00', end: '11 Jan, 00:00', length: '24 h' },
  { name: 'over the turn of the year', from: '2026-12-31T23:50Z', to: '2027-01-01T00:10Z', start: '31 Dec, 23:50', end: '1 Jan, 00:10', length: '20 min' },
  { name: 'over the end of February', from: '2027-02-28T23:00Z', to: '2027-03-01T01:00Z', start: '28 Feb, 23:00', end: '1 Mar, 01:00', length: '2 h' },
  { name: 'into 29 February', from: '2028-02-28T23:00Z', to: '2028-02-29T01:00Z', start: '28 Feb, 23:00', end: '29 Feb, 01:00', length: '2 h' },
  { name: 'out of 29 February', from: '2028-02-29T23:00Z', to: '2028-03-01T01:00Z', start: '29 Feb, 23:00', end: '1 Mar, 01:00', length: '2 h' },
  { name: 'longer than a day', from: '2027-01-09T12:00Z', to: '2027-01-10T14:06Z', start: '9 Jan, 12:00', end: '10 Jan, 14:06', length: '26 h 6 min' },
  { name: 'longer than 90 days', from: '2026-12-01T12:00Z', to: '2027-03-11T12:00Z', start: '1 Dec, 12:00', end: '11 Mar, 12:00', length: '100 days' },
];

for (const { name, from, to, start, end, length } of outages) {
  test(`an outage ${name} has the same start, end and length everywhere`, async () => {
    await round(from, false);
    assert.deepEqual(alarms(), [`🔴 Website: down since ${start} UTC. Answered with error 503.`]);
    let now = await visit(from);
    assert.deepEqual(rows(now.html), [`since ${start} UTC`]);
    assert.deepEqual(entries(now.feed), [`Since ${start} UTC.`]);
    assert.deepEqual(now.data.outages.map(({ started }) => at(started)), [at(from)]);

    // The first round of each day in between also deletes what is old.
    for (let day = at(from) - (at(from) % 86400) + 86400; day < at(to); day += 86400) await round(new Date(day * 1000).toISOString());
    // Still the same start just before the end, however long ago that was.
    now = await visit(new Date((at(to) - 120) * 1000).toISOString());
    assert.deepEqual(rows(now.html), [`since ${start} UTC`]);
    assert.deepEqual(entries(now.feed), [`Since ${start} UTC.`]);
    assert.deepEqual(now.data.outages.map(({ started }) => at(started)), [at(from)]);

    await round(to, true);
    assert.equal(alarms().length, 2);
    assert.equal(alarms()[1], `🟢 Website: back after ${length}.`);
    now = await visit(to);
    assert.deepEqual(rows(now.html), [`${start} UTC, for ${length}`]);
    assert.deepEqual(entries(now.feed), [`${start} UTC to ${end} UTC, for ${length}.`]);
    assert.deepEqual(now.data.outages, []);
    assert.deepEqual((await read(env.DB, at(to))).outages.map(({ started, ended }) => [started, ended]), [[at(from), at(to)]]);
  });
}

/** Each runs from one local midnight to the next, so it is as long as that day. */
const clockChanges = [
  { zone: 'America/New_York', from: '2027-03-14T05:00Z', to: '2027-03-15T04:00Z', utc: '14 Mar, 05:00', local: '14 Mar, 00:00', length: '23 h' },
  { zone: 'America/New_York', from: '2027-11-07T04:00Z', to: '2027-11-08T05:00Z', utc: '7 Nov, 04:00', local: '7 Nov, 00:00', length: '25 h' },
  { zone: 'Europe/Zurich', from: '2027-03-27T23:00Z', to: '2027-03-28T22:00Z', utc: '27 Mar, 23:00', local: '28 Mar, 00:00', length: '23 h' },
  { zone: 'Europe/Zurich', from: '2027-10-30T22:00Z', to: '2027-10-31T23:00Z', utc: '30 Oct, 22:00', local: '31 Oct, 00:00', length: '25 h' },
  // The hour that the clocks skip, and the one that they show twice.
  { zone: 'America/New_York', from: '2027-03-14T06:30Z', to: '2027-03-14T07:30Z', utc: '14 Mar, 06:30', local: '14 Mar, 01:30', length: '1 h' },
  { zone: 'America/New_York', from: '2027-11-07T05:30Z', to: '2027-11-07T06:30Z', utc: '7 Nov, 05:30', local: '7 Nov, 01:30', length: '1 h' },
  { zone: 'Europe/Zurich', from: '2027-03-28T00:30Z', to: '2027-03-28T01:30Z', utc: '28 Mar, 00:30', local: '28 Mar, 01:30', length: '1 h' },
  { zone: 'Europe/Zurich', from: '2027-10-31T00:30Z', to: '2027-10-31T01:30Z', utc: '31 Oct, 00:30', local: '31 Oct, 02:30', length: '1 h' },
];

for (const { zone, from, to, utc, local, length } of clockChanges) {
  test(`a visitor in ${zone} sees an outage of ${length} from ${utc} UTC with its real length`, async () => {
    await round(from, false);
    await round(to, true);
    assert.deepEqual(alarms(), [`🔴 Website: down since ${utc} UTC. Answered with error 503.`, `🟢 Website: back after ${length}.`]);
    // The public addresses are the same for every visitor.
    const { html, feed, data } = await visit(to, zone);
    assert.deepEqual(rows(html), [`${utc} UTC, for ${length}`]);
    assert.ok(entries(feed)[0]!.startsWith(`${utc} UTC to `));
    assert.ok(entries(feed)[0]!.endsWith(` UTC, for ${length}.`));
    assert.deepEqual(data.outages, []);
    // The page with all checks has the visitor's own time.
    assert.deepEqual(await signedInRows(to, zone), [`${local}, for ${length}`]);
  });
}

const work = [
  { name: 'over midnight', before: '2027-01-09T22:50Z', from: '2027-01-09T23:00Z', during: '2027-01-10T00:30Z', to: '2027-01-10T01:00Z', first: '9 Jan', last: '10 Jan' },
  { name: 'over the turn of the year', before: '2026-12-31T22:50Z', from: '2026-12-31T23:00Z', during: '2027-01-01T00:30Z', to: '2027-01-01T01:00Z', first: '31 Dec', last: '1 Jan' },
  { name: 'over 29 February', before: '2028-02-28T22:50Z', from: '2028-02-28T23:00Z', during: '2028-02-29T00:30Z', to: '2028-02-29T01:00Z', first: '28 Feb', last: '29 Feb' },
];

for (const { name, before, from, during, to, first, last } of work) {
  test(`planned work ${name} has the same start and end everywhere`, async () => {
    maintenance.push({ from, to, services: ['website'], text: 'New server' });
    const span = `${first}, 23:00 UTC to ${last}, 01:00 UTC`;
    await round(before, false);

    for (const time of [before, during]) {
      if (time === during) await round(during);
      const { html, feed, data } = await visit(time);
      assert.match(html, new RegExp(`<span>${span}</span><p>New server</p>`));
      assert.ok(entries(feed).includes(`${span}: New server`));
      assert.deepEqual(data.maintenance.map((item) => [at(item.from), at(item.to)]), [[at(from), at(to)]]);
    }

    // The outage from before ends where the work starts, on the day before.
    assert.equal(alarms()[1], `🔧 Website: planned maintenance since ${first}, 23:00 UTC. The outage before it lasted 10 min.`);
    await round(to, true);
    assert.equal(alarms().length, 2);
    const { html, feed, data } = await visit(to);
    assert.deepEqual(rows(html), [`${first}, 22:50 UTC, for 10 min`]);
    assert.deepEqual(entries(feed), [`${first}, 22:50 UTC to ${first}, 23:00 UTC, for 10 min.`]);
    assert.doesNotMatch(html, /Planned maintenance/);
    assert.deepEqual(data.maintenance, []);
  });
}

/** The days of the bars, the oldest first. */
const bars = (html: string) => [...html.matchAll(/<rect [^>]*><title>(.*?): .*?<\/title>/g)].map((bar) => bar[1]);

for (const [year, time, days] of [
  ['a normal year', '2027-03-01T12:00Z', ['27 Feb', '28 Feb', '1 Mar']],
  ['a leap year', '2028-03-01T12:00Z', ['28 Feb', '29 Feb', '1 Mar']],
  ['a new year', '2027-01-01T12:00Z', ['30 Dec', '31 Dec', '1 Jan']],
] as const) {
  test(`the bars have each day of ${year} once`, async () => {
    await round(time);
    const shown = bars((await visit(time)).html);
    assert.equal(shown.length, 90);
    assert.equal(new Set(shown).size, 90);
    assert.deepEqual(shown.slice(-3), days);
  });
}

/** One round a day, so the bars and the summary have these days, each complete. */
async function days(first: string, count: number, without: string[] = []) {
  for (let index = 0; index < count; index++) {
    const day = at(first) + index * 86400;
    if (without.includes(new Date(day * 1000).toISOString().slice(0, 10))) continue;
    await env.DB.prepare("INSERT INTO days (service, day, checks, good, ms) VALUES ('website', ?1, 720, 720, 0)").bind(day).run();
  }
}

const summaries = () => sent.filter((text) => text.endsWith('/checks'));

test('the summary of a week with a new year in it counts both years', async () => {
  await days('2026-12-21T00:00Z', 14, ['2026-12-31']);
  // 690 checks are a whole day less its one hour of maintenance, and 210 are the seven hours of this Monday.
  for (const [day, checks] of [['2027-01-01', 690], ['2027-01-02', 690], ['2027-01-04', 210]] as const) {
    await env.DB.prepare("INSERT OR REPLACE INTO days (service, day, checks, good, ms) VALUES ('website', ?1, ?2, ?2, 0)")
      .bind(at(day), checks).run();
  }
  await env.DB.prepare("INSERT INTO outages (service, started, ended, reason, told_down, told_up) VALUES ('website', ?1, ?2, 'No answer', 1, 1)")
    .bind(at('2026-12-31T23:00Z'), at('2027-01-01T01:00Z')).run();
  maintenance.push({ from: '2027-01-01T23:00Z', to: '2027-01-02T01:00Z', services: ['website'], text: 'New server' });
  await round('2027-01-04T07:00Z');
  await round('2027-01-04T07:02Z');
  assert.deepEqual(summaries(), [[
    '🟠 Last 7 days:',
    'Website: down once, 2 h in total.',
    'Website: planned maintenance of 2 h, not checked.',
    'Website: no checks for 24 h on 31 Dec.',
    `${address}/checks`,
  ].join('\n')]);
});

/** Rows right at the limits and just past them. */
async function old(hour: number, day: number) {
  const add = (sql: string, ...values: number[]) => env.DB.prepare(sql).bind(...values).run();
  for (const time of [hour - 3600, hour]) await add("INSERT INTO hours (service, hour, checks, good, ms) VALUES ('old', ?, 1, 1, 0)", time);
  for (const time of [day - 86400, day]) await add("INSERT INTO days (service, day, checks, good, ms) VALUES ('old', ?, 1, 1, 0)", time);
  for (const time of [day - 1, day]) {
    await add("INSERT INTO outages (service, started, ended, reason, told_down, told_up) VALUES ('old', ?1 - 60, ?1, 'x', 1, 1)", time);
    await add("INSERT INTO messages (sent, kind, text, accepted) VALUES (?, 'test', 'x', 1)", time);
  }
  // Still going on, so it stays however long ago it started.
  await add("INSERT INTO outages (service, started, reason, told_down) VALUES ('open', ?, 'x', 1)", day - 200 * 86400);
}

/** The times of what was added by `old` and is still there. */
async function left() {
  const times = async (sql: string) => (await env.DB.prepare(sql).all<{ time: number | null }>()).results.map(({ time }) => time);
  return {
    hours: await times("SELECT hour AS time FROM hours WHERE service = 'old' ORDER BY hour"),
    days: await times("SELECT day AS time FROM days WHERE service = 'old' ORDER BY day"),
    outages: await times("SELECT ended AS time FROM outages WHERE service IN ('old', 'open') ORDER BY ended"),
    messages: await times("SELECT sent AS time FROM messages WHERE text = 'x' ORDER BY sent"),
  };
}

// The midnight at which it is deleted, then the oldest hour and the oldest day that stay.
for (const [midnight, hour, day] of [
  ['2027-01-01', '2026-12-30', '2026-10-03'],
  ['2027-03-01', '2027-02-27', '2026-12-01'],
  ['2028-02-29', '2028-02-27', '2027-12-01'],
  ['2028-03-01', '2028-02-28', '2027-12-02'],
  ['2027-03-14', '2027-03-12', '2026-12-14'],
  ['2027-03-28', '2027-03-26', '2026-12-28'],
  ['2027-10-31', '2027-10-29', '2027-08-02'],
  ['2027-11-07', '2027-11-05', '2027-08-09'],
] as const) {
  test(`on ${midnight} exactly what is older than 2 days or 90 days is deleted`, async () => {
    const [hourKept, dayKept] = [at(hour), at(day)];
    await old(hourKept, dayKept);
    await round(midnight);
    assert.deepEqual(await left(), {
      hours: [hourKept],
      days: [dayKept],
      outages: [null, dayKept],
      messages: [dayKept],
    });
  });
}
