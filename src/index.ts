import { signedIn, type AccessEnv } from './access.ts';
import { databaseDown, message } from './alarm.ts';
import { check } from './check.ts';
import { checksStyle } from './checks-style.ts';
import { checksPage } from './checks.ts';
import { address, expiries, maintenance, services, type Service } from './config.ts';
import { dueExpiries, expiryWarnings, isGone, mergeExpiries, readExpiries, receiveExpiries, storedExpiries } from './expiry.ts';
import { feed } from './feed.ts';
import { maySend, readNumbers, receive, type NumbersEnv } from './numbers.ts';
import { page, unavailable } from './page.ts';
import { isMuted, readHeartbeat, readMutes, receiveHeartbeat, setMute, silenced, storedMutes, type Mutes } from './ops.ts';
import { plannedAt } from './planned.ts';
import { results } from './results.ts';
import { status, unknownStatus } from './status.ts';
import { alarmChanges, isTelemetry, readTelemetry, receiveTelemetry } from './telemetry.ts';
import { cleanUp, DAY, endAtMaintenance, extra, hasExtra, HOUR, inTime, mark, markTold, messages, note, read, save, statesSince, untold, writeAlerts, type Outage, type Source } from './store.ts';
import { themeHash } from './theme.ts';
import { alarms, isUsage, UNREAD, usage, type UsageEnv } from './usage.ts';
import { outcome, told, waits, waysOf, type Note, type Way, type WaysEnv } from './ways.ts';
import { monday, summary } from './week.ts';

export interface Env extends WaysEnv, AccessEnv, UsageEnv, NumbersEnv {
  DB: D1Database;
  /** Services that are checked but not on the public page, as a JSON list in the form of src/config.ts. */
  MORE_SERVICES?: string;
  /** An address of the Cloud that is checked like a service, but never shown on the public page. */
  CLOUD_HEALTH_URL?: string;
  VERSION?: WorkerVersionMetadata;
}

/** The id under which the Cloud is checked. */
const CLOUD = 'cloud';

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
};
const policy = (forms: string) =>
  `default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action ${forms}; frame-ancestors 'none'`;
const PUBLIC = { ...HEADERS, 'cache-control': 'public, max-age=60', 'content-security-policy': `${policy("'none'")}; script-src '${themeHash}'` };
const PRIVATE = {
  ...HEADERS, 'cache-control': 'private, no-store',
  'content-security-policy': `${policy("'self'")}; script-src 'self' '${themeHash}'; connect-src 'self'`,
};

const FAILED = { ...PUBLIC, 'cache-control': 'no-store', 'retry-after': '120' };
/** Other websites may read the data. */
const DATA = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' };

const seconds = () => Math.floor(Date.now() / 1000);

/** How long somebody who looks at a page waits for the database, in milliseconds. */
const VISIT = 10_000;
/** How long a round waits for it. D1 itself gives up a query after 30 seconds. */
const PATIENCE = 30_000;

export const planned = (id: string, now: number) => !!plannedAt(id, now);

/**
 * Ends what was still open when a maintenance started. It is tried for a day after the maintenance too,
 * in case the database could not be written during it.
 */
const endings = (db: D1Database, id: string, now: number) =>
  maintenance
    .filter(({ services }) => services.includes(id))
    .map(({ from, to }) => ({ from: Math.floor(Date.parse(from) / 1000), to: Math.floor(Date.parse(to) / 1000) }))
    .filter(({ from, to }) => from <= now && now < to + DAY)
    .sort((a, b) => a.from - b.from)
    .map(({ from, to }) => endAtMaintenance(db, id, from, to));

const isService = (entry: Partial<Service> | null): entry is Service =>
  [entry?.id, entry?.name, entry?.url, entry?.word ?? 'none'].every((value) => typeof value === 'string' && value);

/** The Cloud is checked like the services, once its address is set. When a service already has its id, /checks says so. */
function withCloud(all: Service[], { CLOUD_HEALTH_URL: url }: Env): Service[] {
  if (!url?.startsWith('https://') || all.some(({ id }) => id === CLOUD)) return all;
  return [...all, { id: CLOUD, name: 'Cloud health', url }];
}

/** All services. A mistake in MORE_SERVICES must not stop the others, so then its list is left out as a whole. */
function listed({ MORE_SERVICES }: Env): { all: Service[]; broken: boolean } {
  if (!MORE_SERVICES) return { all: services, broken: false };
  try {
    const more: unknown = JSON.parse(MORE_SERVICES);
    if (Array.isArray(more) && more.every(isService)) {
      const all = [...services, ...more];
      if (new Set(all.map(({ id }) => id)).size === all.length) return { all, broken: false };
    }
  } catch {
    // Not JSON: broken, like a list with a mistake in it.
  }
  console.error('MORE_SERVICES is not a valid list');
  return { all: services, broken: true };
}

function watched(env: Env): { all: Service[]; broken: boolean } {
  const { all, broken } = listed(env);
  return { all: withCloud(all, env), broken };
}

/** Sends a message on these ways at the same time and writes down which of them accepted it. `noted` says whether that worked. */
async function tell(env: Env, kind: Note['kind'], text: string, now: number, ways = waysOf(env)): Promise<{ by: Way[]; noted: boolean }> {
  const answers = await Promise.all(ways.map((way) => way.send(env, { kind, text, time: now })));
  const by = ways.filter((_, index) => answers[index]);
  const set = waysOf(env);
  try {
    await inTime(note(env.DB, { sent: now, kind: kind === 'back' ? 'alarm' : kind, text, accepted: outcome(set, ways, by) }, ways.length < set.length), VISIT);
    return { by, noted: true };
  } catch (error) {
    console.error('Message not written down', error);
    return { by, noted: false };
  }
}

/** Warns before a free amount at Cloudflare is used up. Without USAGE_TOKEN nothing is read. */
async function watchUsage(env: Env, now: number, reading: () => ReturnType<typeof usage>): Promise<void> {
  if (!env.USAGE_TOKEN) return;
  await env.DB.batch(alarms(await reading()).map(([id, text]) => mark(env.DB, id, text, now)));
}

/**
 * D1 tries only reads again by itself. The first try can have worked although its answer was lost,
 * so what is written here has to be the same after the second one.
 */
async function twice<T>(write: () => Promise<T>, pause = 10_000): Promise<T> {
  try {
    return await inTime(write(), PATIENCE);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, pause));
    return inTime(write(), PATIENCE);
  }
}

/** Whether the cache of this Cloudflare location remembers it. */
const remembered = (what: string) => caches.default.match(new Request(what)).then((found) => !!found, () => false);
const remember = (what: string, age: number) =>
  caches.default.put(new Request(what), new Response('told', { headers: { 'cache-control': `max-age=${age}` } })).catch(() => undefined);

/**
 * Tells at once when something else goes down, and otherwise once an hour from each Cloudflare location.
 * The database can't remember what was told, so the cache of the location does, for each way by itself.
 * Muted services are not named, as long as the database could say which ones are.
 */
async function tellWithoutDatabase(env: Env, failed: Service[], mutes: Mutes, now: number): Promise<void> {
  const loud = failed.filter(({ id }) => !isMuted(mutes, id, now));
  const down = loud.map(({ name }) => name).sort();
  const text = databaseDown(down, loud.length < failed.length);
  await Promise.all(waysOf(env).map(async (way) => {
    const told = `${address}/database-down/${way.id}?${encodeURIComponent(down.join())}`;
    if (await remembered(told)) return;
    if (await way.send(env, { kind: 'alarm', text, time: now })) await remember(told, HOUR);
  }));
}

/** What was told while the database could not keep it, in the cache of the Cloudflare location. */
const TOLD = `${address}/told`;
/** At most this many outages go into one message. */
const LINES = 30;
/** And at most this many characters, as Telegram refuses a message with more than 4096. */
const LENGTH = 4000;

/** An outage, and whether its start or its end is the news, for one way. */
const newsKey = ({ id }: Way, { service, started, ended }: Outage) => `${id}/${service}/${started}/${ended === null ? 'start' : 'end'}`;

/**
 * The news told from this location, with the time of each. It isn't told again for an hour, and is kept for two:
 * the end of an alarm can come just when that hour has run out.
 */
async function toldHere(now: number): Promise<Map<string, number>> {
  try {
    const kept = await caches.default.match(new Request(TOLD));
    const entries = kept ? await kept.json<[string, number][]>() : [];
    return new Map(entries.filter(([, at]) => now - at < 2 * HOUR));
  } catch {
    return new Map();
  }
}

/**
 * Tells the news and marks it as told. What a way doesn't accept stays open for it and goes out there with the next round.
 * When the database can't be written, the cache remembers for an hour what was told, so it isn't told every round.
 */
async function tellNews(env: Env, found: Outage[], all: Service[], now: number, writeFailed: boolean): Promise<void> {
  if (!found.length) return;
  const here = await toldHere(now);
  const ways = waysOf(env);
  const toldLately = (way: Way, outage: Outage) => now - (here.get(newsKey(way, outage)) ?? -Infinity) < HOUR;
  const isNews = (way: Way, outage: Outage) => {
    if (outage.ended === null) return waits(outage.told_down, way);
    // Free amounts that can be read again are news only when it was told that they can't.
    return (waits(outage.told_down, way) || waits(outage.told_up, way)) && (outage.service !== UNREAD || !waits(outage.told_down, way)
      || here.has(newsKey(way, { ...outage, ended: null })) || here.has(newsKey(way, outage)));
  };

  // Each way has its own list, so one that accepts nothing doesn't hold up another. Mostly the lists are the same,
  // and then it is one message. What doesn't fit into it goes out with the next round. Alarms about telemetry can be
  // many at once, so what else there is comes before them.
  const sorted = [...found].sort((a, b) => Number(isTelemetry(a)) - Number(isTelemetry(b)));
  const known: [Way, Outage][] = [];
  const lists = new Map<string, { fresh: Outage[]; ways: Way[] }>();
  for (const way of ways) {
    const news = sorted.filter((outage) => isNews(way, outage));
    known.push(...news.filter((outage) => toldLately(way, outage)).map((outage): [Way, Outage] => [way, outage]));
    const fresh = news.filter((outage) => !toldLately(way, outage)).slice(0, LINES);
    if (!fresh.length) continue;
    let text = message(fresh, all, now);
    while (text.length > LENGTH && fresh.length > 1) {
      fresh.pop();
      text = message(fresh, all, now);
    }
    lists.set(text, { fresh, ways: [...lists.get(text)?.ways ?? [], way] });
  }
  const accepted = (await Promise.all([...lists].map(async ([text, { fresh, ways }]) => {
    const { by } = await tell(env, fresh.some(({ ended }) => ended === null) ? 'alarm' : 'back', text, now, ways);
    return by.flatMap((way) => fresh.map((outage): [Way, Outage] => [way, outage]));
  }))).flat();

  const by = new Map<Outage, Way[]>();
  for (const [way, outage] of [...accepted, ...known]) by.set(outage, [...by.get(outage) ?? [], way]);
  // What only a way that is no longer set had to accept is closed too, after the news.
  for (const outage of found) {
    const closed = told(outage.told_down, ways, []) !== outage.told_down || told(outage.told_up, ways, []) !== outage.told_up;
    if (closed && !by.has(outage)) by.set(outage, []);
  }
  let keep = writeFailed;
  try {
    await inTime(markTold(env.DB, [...by].map(([outage, by]) => ({
      ...outage,
      told_down: told(outage.told_down, ways, by),
      told_up: outage.ended === null ? 0 : told(outage.told_up, ways, by),
    }))), PATIENCE);
  } catch (error) {
    console.error('Not marked as told', error);
    keep = true;
  }
  if (!keep || !accepted.length) return;
  for (const [way, outage] of accepted) here.set(newsKey(way, outage), now);
  await caches.default.put(new Request(TOLD), Response.json([...here], { headers: { 'cache-control': `max-age=${2 * HOUR}` } })).catch(() => undefined);
}

/** One round: check everything, write it down, then tell about what changed. */
export async function run(env: Env, now: number, pause?: number): Promise<void> {
  const { all, broken } = watched(env);
  const due = all.filter(({ id }) => !planned(id, now));
  const paused = all.filter(({ id }) => planned(id, now));
  const down: Service[] = [];
  /** What is not wrong in this round, or in planned maintenance. When that can't be written, its outage still looks open. */
  const over = new Set(paused.map(({ id }) => id));
  if (!broken) over.add('MORE_SERVICES');
  // Read at most once a round, and only when something needs it.
  let asked: ReturnType<typeof usage> | undefined;
  const reading = () => (asked ??= usage(env, now));
  const saved = await Promise.allSettled([
    ...due.map(async (service) => {
      const result = await check(service, pause);
      if (result.up) over.add(service.id);
      else down.push(service);
      await twice(() => save(env.DB, service.id, result, now, endings(env.DB, service.id, now)), pause);
    }),
    ...paused.map(({ id }) => twice(() => env.DB.batch(endings(env.DB, id, now)), pause)),
    // A list that can't be read is reported like an outage, with one message now and one when it is right again.
    twice(() => mark(env.DB, 'MORE_SERVICES', broken ? 'The list is not valid, so its services are not checked' : '', now).run(), pause),
    ...(now % 600 < 120 ? [twice(() => watchUsage(env, now, reading), pause)] : []),
  ]);
  for (const result of saved) if (result.status === 'rejected') console.error('Not written down', result.reason);

  let writeFailed = saved.some(({ status }) => status === 'rejected');
  const find = () => inTime(untold(env.DB, now), PATIENCE).catch(() => undefined);
  let found = await find();
  const mutes = storedMutes(found?.mutes);
  const known = mergeExpiries(expiries, storedExpiries(found?.expiries)?.items);
  let refresh = false;
  if (found) {
    const newExpiry = Object.keys(dueExpiries(known, now)).some((id) => !found!.openExpiries.includes(id));
    try {
      await twice(() => env.DB.batch(expiryWarnings(env.DB, known, now)), pause);
      if (newExpiry) refresh = true;
    } catch (error) {
      console.error('Not written down', error);
      writeFailed = true;
    }
  }
  const changed = found && alarmChanges(found.telemetry, found.heartbeat, found.open, now);
  if (changed) {
    try {
      await twice(() => writeAlerts(env.DB, changed.over, changed.due, now), pause);
      refresh = true;
    } catch (error) {
      console.error('Not written down', error);
      writeFailed = true;
    }
  }
  // Once more, so what has just changed is told in this round.
  if (refresh) found = await find();
  // Muted alarms are held back. Those that are over by now are never told.
  const quiet = found?.news.filter(({ service }) => isMuted(mutes, service, now)) ?? [];
  if (quiet.some(({ ended }) => ended !== null)) {
    await inTime(markTold(env.DB, silenced(quiet)), PATIENCE).catch((error: unknown) => console.error('Not marked as muted', error));
  }
  const news = found?.news.filter((outage) => !quiet.includes(outage));
  const goesOn = (outage: Outage) => outage.ended === null && isUsage(outage);
  // Most rounds don't read the free amounts. One with such an alarm to tell does, because it can be over without its end
  // being written. While they can't be read, only that is told, and an alarm about an amount waits.
  const raised = new Map(env.USAGE_TOKEN && news?.some(goesOn) ? alarms(await reading()) : []);
  // What is over waits until its end is written, and is told with it then.
  const isTrue = (outage: Outage) => outage.ended !== null
    || (goesOn(outage) ? !!raised.get(outage.service) : !(over.has(outage.service) || isGone(outage, known)));
  if (news) await tellNews(env, news.filter(isTrue), all, now, writeFailed);
  if (!news || writeFailed) await tellWithoutDatabase(env, down, mutes, now);
  // The weekly summary needs a database that can be read and written.
  else await tellWeek(env, now, async () => summary(await read(env.DB, now), all, broken, now, mutes, env.USAGE_TOKEN ? { items: await reading() } : undefined));

  // Also when a write failed: a full database gets room again only this way.
  if (now % DAY < 120) await cleanUp(env.DB, now).catch((error) => console.error('Old results not deleted', error));
}

/** Sends the weekly summary on each way that didn't accept it yet. When that can't be noted, the cache remembers it. */
async function tellWeek(env: Env, now: number, text: () => Promise<string>): Promise<void> {
  const start = monday(now);
  if (start === undefined) return;
  const states = await statesSince(env.DB, 'week', start);
  const waiting = waysOf(env).filter((way) => states.every((state) => waits(state, way)));
  const key = ({ id }: Way) => `${address}/week/${start}/${id}`;
  const told = await Promise.all(waiting.map((way) => remembered(key(way))));
  const missed = waiting.filter((_, index) => !told[index]);
  if (!missed.length) return;
  const { by, noted } = await tell(env, 'week', await text(), now, missed);
  if (!noted) await Promise.all(by.map((way) => remember(key(way), DAY)));
}

/** The pages behind the sign-in. Without a valid one the answer is "Not found". */
async function checks(request: Request, env: Env, url: URL): Promise<Response> {
  if (!(await signedIn(request, env))) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const now = seconds();

  if (url.pathname === '/checks/test') {
    // Only the button on our own page counts, not a form on another website.
    if (request.method !== 'POST' || request.headers.get('origin') !== url.origin) return new Response(null, { status: 403 });
    const ways = waysOf(env);
    const { by } = await tell(env, 'test', `🔔 Test. Alarms ${env.WEBHOOK_URL ? 'arrive here' : 'reach this phone'}.`, now);
    const answer = {
      accepted: by.length === ways.length,
      ...(env.WEBHOOK_URL && { ways: ways.map((way) => ({ name: way.name, accepted: by.includes(way) })) }),
    };
    if (request.headers.get('accept') === 'application/json') return Response.json(answer, { headers: { 'cache-control': 'no-store' } });
    return new Response(null, { status: 303, headers: { location: '/checks', 'cache-control': 'no-store' } });
  }

  if (url.pathname === '/checks/style.css') {
    return new Response(checksStyle, { headers: { ...PRIVATE, 'content-type': 'text/css; charset=utf-8' } });
  }

  if (url.pathname === '/checks/extra.js') {
    const body = await inTime(extra(env.DB), VISIT);
    return body === undefined
      ? new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
      : new Response(body, { headers: { ...PRIVATE, 'content-type': 'text/javascript; charset=utf-8' } });
  }

  if (url.pathname === '/checks/mute') {
    if (request.method !== 'POST' || request.headers.get('origin') !== url.origin) return new Response(null, { status: 403 });
    const form = await request.formData().catch(() => new FormData());
    const done = await inTime(setMute(env.DB, form.get('id'), form.get('action'), now), VISIT);
    if (!done) return new Response('Nothing was changed.', { status: 400, headers: { 'cache-control': 'no-store' } });
    return new Response(null, { status: 303, headers: { location: '/checks#tab-alerts', 'cache-control': 'no-store' } });
  }

  const { all, broken } = watched(env);
  // The page is there without what you sent, and says so.
  const unread: Source[] = [];
  const optional = <T>(what: Source, reading: Promise<T>) => inTime(reading, VISIT).catch(() => {
    unread.push(what);
    return undefined;
  });
  const [history, sent, items, script, numbers, telemetry, pushedExpiries, heartbeat, mutes] = await Promise.all([
    inTime(read(env.DB, now), VISIT), inTime(messages(env.DB, 10), VISIT), env.USAGE_TOKEN ? usage(env, now) : undefined,
    inTime(hasExtra(env.DB), VISIT).catch(() => false), optional('numbers', readNumbers(env.DB)),
    optional('telemetry', readTelemetry(env.DB)), optional('expiries', readExpiries(env.DB)),
    optional('heartbeat', readHeartbeat(env.DB)), optional('mutes', readMutes(env.DB)),
  ]);
  const found = {
    history, messages: sent, ways: waysOf(env), usage: env.USAGE_TOKEN ? { items } : undefined, numbers, telemetry, services: all, broken, now,
    expiries: mergeExpiries(expiries, pushedExpiries?.items),
    shown: services.map(({ id }) => id),
    working: all.map(({ id }) => id).filter((id) => planned(id, now)),
    heartbeat, mutes: mutes ?? {},
    cloud: { id: CLOUD, set: !!env.CLOUD_HEALTH_URL, taken: listed(env).all.some(({ id }) => id === CLOUD) },
  };
  if (url.pathname === '/checks/results.json') {
    return Response.json(results(found), { headers: { ...PRIVATE, 'content-type': 'application/json' } });
  }
  const zone = (request.cf?.timezone as string | undefined) ?? 'UTC';
  return new Response(checksPage({
    ...found, unread, all: url.searchParams.get('messages') === 'all', zone, version: env.VERSION?.id ?? '', ...(script && { data: results(found) }),
  }), { headers: PRIVATE });
}

/** The addresses behind the sign-in. */
const CHECKS = ['/checks', '/checks/test', '/checks/mute', '/checks/results.json', '/checks/extra.js', '/checks/style.css'];

/** The public addresses that are made from the database. */
const PAGES: Record<string, { headers: Record<string, string>; body: (db: D1Database, now: number) => Promise<string> }> = {
  '/': { headers: {}, body: async (db, now) => page(await read(db, now), now) },
  '/feed.xml': { headers: { 'content-type': 'application/atom+xml; charset=utf-8' }, body: feed },
  '/status.json': { headers: DATA, body: async (db, now) => status(await read(db, now), now) },
};

async function answer(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (CHECKS.includes(url.pathname)) return checks(request, env, url);
  // Without the right key the answer is the one of an unknown address, so nobody can tell whether this is in use.
  if (url.pathname === '/numbers' && await maySend(request, env)) return receive(request, env.DB);
  if (url.pathname === '/telemetry' && await maySend(request, env)) return receiveTelemetry(request, env.DB);
  if (url.pathname === '/expiries' && await maySend(request, env)) return receiveExpiries(request, env.DB);
  if (url.pathname === '/heartbeat' && await maySend(request, env)) return receiveHeartbeat(env.DB);
  const kind = PAGES[url.pathname];
  if (!kind) return new Response('Not found', { status: 404 });
  const headers = { ...PUBLIC, ...kind.headers };
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: url.pathname === '/status.json' ? DATA : {} });

  // Each Cloudflare location keeps each of them for a minute, so many visitors need few reads from the database.
  const key = new Request(url.pathname === '/' ? address : `${address}${url.pathname}`);
  let response = await caches.default.match(key);
  if (!response) {
    const body = kind.body(env.DB, seconds());
    // One that comes too late for this visitor is kept as well, so with a slow database the next one gets it.
    ctx.waitUntil(body.then((text) => caches.default.put(key, new Response(text, { headers }))).catch(() => undefined));
    response = new Response(await inTime(body, VISIT), { headers });
  }
  // The cache can hand back a longer cache-control, and then a browser would keep the page for hours.
  // Only the check after a deploy hears which version answers: it sends the whole id, which nobody else knows.
  // That is the Worker that answers, not the one that made a page kept in the cache.
  const id = env.VERSION?.id;
  const version: Record<string, string> = id && request.headers.get('x-version') === id ? { 'x-version': id.slice(0, 8) } : {};
  return new Response(response.body, { headers: { ...headers, ...version } });
}

export default {
  async scheduled(event, env) {
    await run(env, Math.floor(event.scheduledTime / 1000));
  },

  async fetch(request, env, ctx) {
    try {
      return await answer(request, env, ctx);
    } catch (error) {
      console.error('Page not shown', error);
      if (new URL(request.url).pathname === '/status.json') return new Response(unknownStatus(), { status: 503, headers: { ...FAILED, ...DATA } });
      return new Response(unavailable(), { status: 503, headers: FAILED });
    }
  },
} satisfies ExportedHandler<Env>;
