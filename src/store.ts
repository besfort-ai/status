import type { Result } from './check.ts';
import { UNREAD } from './usage.ts';
import { ACCEPTED, merged, MISSING } from './ways.ts';

export const HOUR = 3600;
export const DAY = 86400;
export const KEEP_DAYS = 90;

export interface Outage {
  service: string;
  started: number;
  ended: number | null;
  reason: string;
  /** Which ways accepted the news about the start and the end, as described in src/ways.ts. */
  told_down: number;
  told_up: number;
}

export interface Slot {
  service: string;
  /** Start of the hour or day, in seconds. */
  at: number;
  checks: number;
  good: number;
  /** Response times of the good checks added up, in milliseconds. */
  ms: number;
}

export interface Last {
  id: string;
  checked: number;
  up: number;
  reason: string;
  ms: number;
}

export interface History {
  services: Last[];
  hours: Slot[];
  days: Slot[];
  outages: Outage[];
}

export type Kind = 'alarm' | 'week' | 'test';

export interface Message {
  sent: number;
  kind: Kind;
  text: string;
  /** Which ways accepted it, as described in src/ways.ts. */
  accepted: number;
}

/** Waits this many milliseconds for the database. No answer until then counts as an error, also when one still comes. */
export async function inTime<T>(answer: Promise<T>, limit: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The database gave no answer in ${limit / 1000} seconds`)), limit);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A check counts once: not again when it is there already, and not when a newer one is. */
const slot = (table: 'hours' | 'days', column: 'hour' | 'day') =>
  `INSERT INTO ${table} (service, ${column}, checks, good, ms) SELECT ?1, ?2, 1, ?3, ?4
   WHERE NOT EXISTS (SELECT 1 FROM services WHERE id = ?1 AND checked >= ?5)
   ON CONFLICT DO UPDATE SET checks = checks + 1, good = good + excluded.good, ms = ms + excluded.ms`;

/**
 * A service with a reason gets one open outage. Without a reason the open one ends.
 * A slow database can write a round after the next one. Then an outage that the newer check didn't find any more
 * ends there, and a good check ends nothing.
 */
export const mark = (db: D1Database, id: string, reason: string, now: number) =>
  reason
    ? db.prepare(`INSERT INTO outages (service, started, ended, reason)
        SELECT ?1, ?2, (SELECT checked FROM services WHERE id = ?1 AND checked > ?2 AND up = 1), ?3
        WHERE NOT EXISTS (SELECT 1 FROM outages WHERE service = ?1 AND (ended IS NULL OR ended > ?2 OR started = ?2))`).bind(id, now, reason)
    : db.prepare(`UPDATE outages SET ended = ?2 WHERE service = ?1 AND ended IS NULL AND started < ?2
        AND NOT EXISTS (SELECT 1 FROM services WHERE id = ?1 AND checked > ?2)`).bind(id, now);

/**
 * An outage that is open when planned maintenance starts ends there, so the maintenance doesn't count.
 * One that began later, because the maintenance was entered late, ends where it began.
 */
export const endAtMaintenance = (db: D1Database, id: string, from: number, to: number) =>
  db.prepare('UPDATE outages SET ended = MAX(started, ?2) WHERE service = ?1 AND ended IS NULL AND started < ?3').bind(id, from, to);

/** Writes one check. What is in `first` is written before it, all or nothing. Writing it again changes nothing. */
export async function save(db: D1Database, id: string, result: Result, now: number, first: D1PreparedStatement[] = []): Promise<void> {
  const up = result.up ? 1 : 0;
  const ms = result.up ? result.ms : 0;
  await db.batch([
    ...first,
    // These two look at the last check, so they come before it is replaced.
    db.prepare(slot('hours', 'hour')).bind(id, now - (now % HOUR), up, ms, now),
    db.prepare(slot('days', 'day')).bind(id, now - (now % DAY), up, ms, now),
    db.prepare(`INSERT OR REPLACE INTO services (id, checked, up, reason, ms) SELECT ?1, ?2, ?3, ?4, ?5
      WHERE NOT EXISTS (SELECT 1 FROM services WHERE id = ?1 AND checked > ?2)`).bind(id, now, up, result.reason, result.ms),
    mark(db, id, result.reason, now),
  ]);
}

export interface Untold {
  /** Outages whose start or end is not marked as told, the oldest first. */
  news: Outage[];
  /** The stored telemetry, if any, and the ids of its open alarms. */
  telemetry: string | undefined;
  open: string[];
  /** The stored expiry dates, if any, and the ids of its open warnings. */
  expiries: string | undefined;
  openExpiries: string[];
  /** The stored Relay heartbeat and list of muted alarms, if any. */
  heartbeat: string | undefined;
  mutes: string | undefined;
}

const isBeforeExtras = (error: unknown) => String(error).includes('no such table: extras');

/** Stand in told_down for rows that only say which telemetry or expiry alarms are open. No real state is below 0. */
const OPEN = -1;
const OPEN_EXPIRY = -2;

/**
 * A way that still has to accept one of the news may no longer be set.
 * Free amounts that can't be read are told only after an hour, because that often ends by itself.
 * When that lasted an hour but isn't marked, the end is given too: the start can have been told and not marked.
 * The telemetry, pushed expiries and their open alarms come with the same statement, as D1 limits the statements in a round.
 */
export async function untold(db: D1Database, now: number): Promise<Untold> {
  const news = `SELECT * FROM outages WHERE (told_down = 0 OR (told_down & ?4) > 0 OR (ended IS NOT NULL AND (told_up = 0 OR (told_up & ?4) > 0)))
    AND NOT (service = ?1 AND told_down = 0 AND COALESCE(ended - started < ?3, started > ?2))`;
  // Rows without a service hold extras in place of the reason: started = 0 for telemetry, 1 for expiries,
  // 2 for the heartbeat and 3 for muted alarms. They share one SELECT, as D1 refuses more than five joined by UNION ALL.
  const extras = `UNION ALL SELECT '', CASE name WHEN 'telemetry' THEN 0 WHEN 'expiries' THEN 1 WHEN 'heartbeat' THEN 2 ELSE 3 END, NULL, body, 0, 0
      FROM extras WHERE name IN ('telemetry', 'expiries', 'heartbeat', 'mutes')
    UNION ALL SELECT service, started, ended, reason, ${OPEN}, 0 FROM outages WHERE service LIKE 'telemetry/%' AND ended IS NULL
    UNION ALL SELECT service, started, ended, reason, ${OPEN_EXPIRY}, 0 FROM outages WHERE service LIKE 'expiry/%'`;
  const ask = async (sql: string) =>
    db.prepare(`${sql} ORDER BY started`).bind(UNREAD, now - HOUR, HOUR, MISSING).all<Outage>();
  const { results } = await ask(`${news} ${extras}`).catch((error: unknown) => {
    // A database from before the table extras has no telemetry or pushed expiries, and its news must still go out.
    if (!isBeforeExtras(error)) throw error;
    return ask(news);
  });
  return {
    news: results.filter(({ service, told_down }) => service && told_down >= 0),
    telemetry: results.find(({ service, started }) => !service && started === 0)?.reason,
    open: results.filter(({ told_down }) => told_down === OPEN).map(({ service }) => service),
    expiries: results.find(({ service, started }) => !service && started === 1)?.reason,
    openExpiries: results.filter(({ told_down }) => told_down === OPEN_EXPIRY).map(({ service }) => service),
    heartbeat: results.find(({ service, started }) => !service && started === 2)?.reason,
    mutes: results.find(({ service, started }) => !service && started === 3)?.reason,
  };
}

/** Writes down told_down and told_up as they are in these outages, with one statement for any number of them. */
export async function markTold(db: D1Database, outages: Outage[]): Promise<void> {
  if (!outages.length) return;
  await db.prepare(`UPDATE outages SET told_down = value ->> 'told_down', told_up = value ->> 'told_up' FROM json_each(?)
    WHERE service = value ->> 'service' AND started = value ->> 'started'`)
    .bind(JSON.stringify(outages.map(({ service, started, told_down, told_up }) => ({ service, started, told_down, told_up })))).run();
}

/**
 * Notes a message. The same one, or the same weekly summary, tried again replaces the failed try before it.
 * `again` means that only some of the ways had to get it, because another one accepted it before. Then the
 * message that is already there gets the new state, and keeps the time it first went out.
 */
export async function note(db: D1Database, { sent, kind, text, accepted }: Message, again = false): Promise<void> {
  if (again) {
    const { results } = await db.prepare(`SELECT * FROM messages WHERE kind = ?1 AND (text = ?2 OR (kind = 'week' AND sent > ?3))
      AND (accepted & ?4) > 0 AND accepted > ?4 ORDER BY sent DESC LIMIT 1`).bind(kind, text, sent - DAY, ACCEPTED).all<Message>();
    const before = results[0];
    if (before) {
      await db.prepare('UPDATE messages SET accepted = ?4 WHERE kind = ?1 AND text = ?2 AND sent = ?3')
        .bind(kind, before.text, before.sent, merged(before.accepted, accepted)).run();
      return;
    }
  }
  await db.batch([
    db.prepare("DELETE FROM messages WHERE kind = ?1 AND (text = ?2 OR kind = 'week') AND (accepted & ?3) = 0").bind(kind, text, ACCEPTED),
    db.prepare('INSERT OR REPLACE INTO messages (sent, kind, text, accepted) VALUES (?1, ?2, ?3, ?4)').bind(sent, kind, text, accepted),
  ]);
}

/** The newest messages, the last one first. */
export async function messages(db: D1Database, count: number): Promise<Message[]> {
  const { results } = await db.prepare('SELECT * FROM messages ORDER BY sent DESC LIMIT ?').bind(count).all<Message>();
  return results;
}

/** Which ways accepted each message of a kind since then. */
export async function statesSince(db: D1Database, kind: Kind, since: number): Promise<number[]> {
  const { results } = await db
    .prepare('SELECT accepted FROM messages WHERE kind = ?1 AND sent >= ?2').bind(kind, since).all<Pick<Message, 'accepted'>>();
  return results.map(({ accepted }) => accepted);
}

/** Your own script for the page with all checks, or undefined without one. */
export async function extra(db: D1Database): Promise<string | undefined> {
  const { results } = await db.prepare("SELECT body FROM extras WHERE name = 'checks'").all<{ body: string }>();
  return results[0]?.body;
}

export async function hasExtra(db: D1Database): Promise<boolean> {
  const { results } = await db.prepare("SELECT 1 FROM extras WHERE name = 'checks'").all();
  return results.length > 0;
}

/** What a program of yours can send. */
export type Source = 'numbers' | 'telemetry' | 'expiries' | 'heartbeat' | 'mutes';

/** The numbers, telemetry, expiry dates or heartbeat you sent, or the muted alarms, as they were stored, or undefined when nothing was. */
export async function sentRow(db: D1Database, name: Source): Promise<string | undefined> {
  try {
    const { results } = await db.prepare('SELECT body FROM extras WHERE name = ?').bind(name).all<{ body: string }>();
    return results[0]?.body;
  } catch (error) {
    if (!isBeforeExtras(error)) throw error;
    return undefined;
  }
}

export async function saveRow(db: D1Database, name: Source, body: string): Promise<void> {
  await db.prepare('INSERT INTO extras (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body').bind(name, body).run();
}

/** Ends the alarms in `over` and starts those in `due`, with two statements for any number of them. */
export async function writeAlerts(db: D1Database, over: string[], due: Record<string, string>, now: number): Promise<void> {
  await db.batch([
    db.prepare('UPDATE outages SET ended = ?2 WHERE service IN (SELECT value FROM json_each(?1)) AND ended IS NULL AND started < ?2')
      .bind(JSON.stringify(over), now),
    db.prepare(`INSERT INTO outages (service, started, reason) SELECT key, ?2, value FROM json_each(?1)
      WHERE NOT EXISTS (SELECT 1 FROM outages WHERE service = key AND (ended IS NULL OR ended > ?2 OR started = ?2))`)
      .bind(JSON.stringify(due), now),
  ]);
}

export async function cleanUp(db: D1Database, now: number): Promise<void> {
  const oldest = now - (now % DAY) - KEEP_DAYS * DAY;
  await db.batch([
    db.prepare('DELETE FROM hours WHERE hour < ?').bind(now - 2 * DAY),
    db.prepare('DELETE FROM days WHERE day < ?').bind(oldest),
    db.prepare('DELETE FROM outages WHERE ended < ?').bind(oldest),
    db.prepare('DELETE FROM messages WHERE sent < ?').bind(oldest),
  ]);
}

/** When a service was down. Without the reason, which only the page behind the sign-in says. */
export type Span = Pick<Outage, 'service' | 'started' | 'ended'>;

/** The outages that go on or ended since then. */
export async function outagesSince(db: D1Database, since: number): Promise<Span[]> {
  const { results } = await db
    .prepare('SELECT service, started, ended FROM outages WHERE ended IS NULL OR ended >= ?').bind(since).all<Span>();
  return results;
}

export async function read(db: D1Database, now: number): Promise<History> {
  const firstDay = now - (now % DAY) - (KEEP_DAYS - 1) * DAY;
  const [services, hours, days, outages] = await db.batch([
    db.prepare('SELECT * FROM services'),
    db.prepare('SELECT service, hour AS at, checks, good, ms FROM hours WHERE hour > ? ORDER BY hour').bind(now - DAY),
    db.prepare('SELECT service, day AS at, checks, good, ms FROM days WHERE day >= ? ORDER BY day').bind(firstDay),
    db.prepare('SELECT * FROM outages WHERE ended IS NULL OR ended >= ? ORDER BY started DESC').bind(firstDay),
  ]);
  return {
    services: services!.results as History['services'],
    hours: hours!.results as Slot[],
    days: days!.results as Slot[],
    outages: outages!.results as Outage[],
  };
}
