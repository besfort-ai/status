import { signedIn, type AccessEnv } from './access.ts';
import { databaseDown, message, send, type AlarmEnv } from './alarm.ts';
import { check } from './check.ts';
import { checksPage } from './checks.ts';
import { address, maintenance, services, type Service } from './config.ts';
import { feed } from './feed.ts';
import { maySend, readNumbers, receive, type NumbersEnv } from './numbers.ts';
import { page, unavailable } from './page.ts';
import { plannedAt } from './planned.ts';
import { results } from './results.ts';
import { status, unknownStatus } from './status.ts';
import { acceptedSince, cleanUp, DAY, endAtMaintenance, extra, hasExtra, HOUR, mark, markTold, messages, note, read, save, untold, type Kind, type Outage } from './store.ts';
import { alarms, UNREAD, usage, type UsageEnv } from './usage.ts';
import { monday, summary } from './week.ts';

export interface Env extends AlarmEnv, AccessEnv, UsageEnv, NumbersEnv {
  DB: D1Database;
  /** Services that are checked but not on the public page, as a JSON list in the form of src/config.ts. */
  MORE_SERVICES?: string;
  VERSION?: WorkerVersionMetadata;
}

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};
const policy = (forms: string) =>
  `default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action ${forms}; frame-ancestors 'none'`;
const PUBLIC = { ...HEADERS, 'cache-control': 'public, max-age=60', 'content-security-policy': policy("'none'") };
const PRIVATE = {
  ...HEADERS, 'cache-control': 'private, no-store',
  'content-security-policy': `${policy("'self'")}; script-src 'self'; connect-src 'self'`,
};

const FAILED = { ...PUBLIC, 'cache-control': 'no-store', 'retry-after': '120' };
/** Other websites may read the data. */
const DATA = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' };

const seconds = () => Math.floor(Date.now() / 1000);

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

/** All services. A mistake in MORE_SERVICES must not stop the others, so then its list is left out as a whole. */
function watched({ MORE_SERVICES }: Env): { all: Service[]; broken: boolean } {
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

/** Sends a message to the phone and writes down whether Telegram accepted it. */
async function tell(env: Env, kind: Kind, text: string, now: number): Promise<boolean> {
  const accepted = await send(env, text);
  try {
    await note(env.DB, { sent: now, kind, text, accepted: accepted ? 1 : 0 });
  } catch (error) {
    console.error('Message not written down', error);
  }
  return accepted;
}

/** Warns before a free amount at Cloudflare is used up. Without USAGE_TOKEN nothing is read. */
async function watchUsage(env: Env, now: number, reading: () => ReturnType<typeof usage>): Promise<void> {
  if (!env.USAGE_TOKEN) return;
  const items = await reading();
  await env.DB.batch(alarms(items).map(([id, text]) => mark(env.DB, id, text, now)));
}

/** D1 tries only reads again by itself. */
async function twice<T>(write: () => Promise<T>, pause = 10_000): Promise<T> {
  try {
    return await write();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, pause));
    return write();
  }
}

/**
 * Tells at once when something else goes down, and otherwise once an hour from each Cloudflare location.
 * The database can't remember what was told, so the cache of the location does.
 */
async function tellWithoutDatabase(env: Env, down: string[]): Promise<void> {
  const told = new Request(`${address}/database-down?${encodeURIComponent(down.sort().join())}`);
  if (await caches.default.match(told).catch(() => undefined)) return;
  if (await send(env, databaseDown(down))) {
    await caches.default.put(told, new Response('told', { headers: { 'cache-control': 'max-age=3600' } })).catch(() => undefined);
  }
}

/** What was told while the database could not keep it, in the cache of the Cloudflare location. */
const TOLD = `${address}/told`;
/** As many outages as fit into one message. */
const LINES = 30;

/** An outage, and whether its start or its end is the news. */
const newsKey = ({ service, started, ended }: Outage) => `${service}/${started}/${ended === null ? 'start' : 'end'}`;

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
 * Tells the news and marks it as told. What Telegram doesn't accept stays open and goes out with the next round.
 * When the database can't be written, the cache remembers for an hour what was told, so it isn't told every round.
 */
async function tellNews(env: Env, found: Outage[], all: Service[], now: number, writeFailed: boolean): Promise<void> {
  if (!found.length) return;
  const here = await toldHere(now);
  // Free amounts that can be read again are news only when it was told that they can't.
  const news = found.filter((outage) => outage.service !== UNREAD || outage.ended === null || outage.told_down
    || here.has(newsKey({ ...outage, ended: null })) || here.has(newsKey(outage)));
  const toldLately = (outage: Outage) => now - (here.get(newsKey(outage)) ?? -Infinity) < HOUR;
  const known = news.filter(toldLately);
  const fresh = news.filter((outage) => !toldLately(outage)).slice(0, LINES);
  const accepted = fresh.length && (await tell(env, 'alarm', message(fresh, all), now)) ? fresh : [];

  let remember = writeFailed;
  try {
    // D1 allows a limited number of statements in a round. The rest is marked with the next one.
    await markTold(env.DB, [...accepted, ...known].slice(0, LINES));
  } catch (error) {
    console.error('Not marked as told', error);
    remember = true;
  }
  if (!remember || !accepted.length) return;
  for (const outage of accepted) here.set(newsKey(outage), now);
  await caches.default.put(new Request(TOLD), Response.json([...here], { headers: { 'cache-control': `max-age=${2 * HOUR}` } })).catch(() => undefined);
}

/** One round: check everything, write it down, then tell about what changed. */
export async function run(env: Env, now: number, pause?: number): Promise<void> {
  const { all, broken } = watched(env);
  const due = all.filter(({ id }) => !planned(id, now));
  const paused = all.filter(({ id }) => planned(id, now));
  const down: string[] = [];
  // Read at most once a round, and only when something needs it.
  let asked: ReturnType<typeof usage> | undefined;
  const reading = () => (asked ??= usage(env, now));
  const saved = await Promise.allSettled([
    ...due.map(async (service) => {
      const result = await check(service, pause);
      if (!result.up) down.push(service.name);
      await twice(() => save(env.DB, service.id, result, now, endings(env.DB, service.id, now)), pause);
    }),
    ...paused.map(({ id }) => twice(() => env.DB.batch(endings(env.DB, id, now)), pause)),
    // A list that can't be read is reported like an outage, with one message now and one when it is right again.
    twice(() => mark(env.DB, 'MORE_SERVICES', broken ? 'The list is not valid, so its services are not checked' : '', now).run(), pause),
    ...(now % 600 < 120 ? [twice(() => watchUsage(env, now, reading), pause)] : []),
  ]);
  for (const result of saved) if (result.status === 'rejected') console.error('Not written down', result.reason);

  const writeFailed = saved.some(({ status }) => status === 'rejected');
  const news = await untold(env.DB, now).catch(() => undefined);
  if (news) await tellNews(env, news, all, now, writeFailed);
  // The weekly summary and the cleaning up need a database that can be read and written.
  if (!news || writeFailed) return tellWithoutDatabase(env, down);

  const start = monday(now);
  if (start !== undefined && !(await acceptedSince(env.DB, 'week', start))) {
    await tell(env, 'week', summary(await read(env.DB, now), all, broken, now, env.USAGE_TOKEN ? { items: await reading() } : undefined), now);
  }

  if (now % 86400 < 120) await cleanUp(env.DB, now);
}

/** The pages behind the sign-in. Without a valid one the answer is "Not found". */
async function checks(request: Request, env: Env, url: URL): Promise<Response> {
  if (!(await signedIn(request, env))) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const now = seconds();

  if (url.pathname === '/checks/test') {
    // Only the button on our own page counts, not a form on another website.
    if (request.method !== 'POST' || request.headers.get('origin') !== url.origin) return new Response(null, { status: 403 });
    const accepted = await tell(env, 'test', '🔔 Test. Alarms reach this phone.', now);
    if (request.headers.get('accept') === 'application/json') return Response.json({ accepted }, { headers: { 'cache-control': 'no-store' } });
    return new Response(null, { status: 303, headers: { location: '/checks', 'cache-control': 'no-store' } });
  }

  if (url.pathname === '/checks/extra.js') {
    const body = await extra(env.DB);
    return body === undefined
      ? new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
      : new Response(body, { headers: { ...PRIVATE, 'content-type': 'text/javascript; charset=utf-8' } });
  }

  const { all, broken } = watched(env);
  const [history, sent, items, script, numbers] = await Promise.all([
    read(env.DB, now), messages(env.DB, 10), env.USAGE_TOKEN ? usage(env, now) : undefined, hasExtra(env.DB).catch(() => false),
    readNumbers(env.DB),
  ]);
  const found = {
    history, messages: sent, usage: env.USAGE_TOKEN ? { items } : undefined, numbers, services: all, broken, now,
    shown: services.map(({ id }) => id),
    working: all.map(({ id }) => id).filter((id) => planned(id, now)),
  };
  if (url.pathname === '/checks/results.json') {
    return Response.json(results(found), { headers: { ...PRIVATE, 'content-type': 'application/json' } });
  }
  const zone = (request.cf?.timezone as string | undefined) ?? 'UTC';
  return new Response(checksPage({
    ...found, all: url.searchParams.get('messages') === 'all', zone, version: env.VERSION?.id ?? '', ...(script && { data: results(found) }),
  }), { headers: PRIVATE });
}

/** The addresses behind the sign-in. */
const CHECKS = ['/checks', '/checks/test', '/checks/results.json', '/checks/extra.js'];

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
  const kind = PAGES[url.pathname];
  if (!kind) return new Response('Not found', { status: 404 });
  const headers = { ...PUBLIC, ...kind.headers };
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: url.pathname === '/status.json' ? DATA : {} });

  // Each Cloudflare location keeps each of them for a minute, so many visitors need few reads from the database.
  const key = new Request(url.pathname === '/' ? address : `${address}${url.pathname}`);
  let response = await caches.default.match(key);
  if (!response) {
    response = new Response(await kind.body(env.DB, seconds()), { headers });
    ctx.waitUntil(caches.default.put(key, response.clone()));
  }
  // The cache can hand back a longer cache-control, and then a browser would keep the page for hours.
  // The version is that of the Worker that answers, not of the one that made a page kept in the cache.
  const version = env.VERSION && { 'x-version': env.VERSION.id.slice(0, 8) };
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
