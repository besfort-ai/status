import type { Result } from './check.ts';

export const HOUR = 3600;
export const DAY = 86400;
export const KEEP_DAYS = 90;

export interface Outage {
  service: string;
  started: number;
  ended: number | null;
  reason: string;
  told_down: number;
  told_up: number;
}

export interface Slot {
  service: string;
  /** Start of the hour or day, in seconds. */
  at: number;
  checks: number;
  good: number;
}

export interface History {
  services: { id: string; checked: number; up: number }[];
  hours: Slot[];
  days: Slot[];
  outages: Outage[];
}

const slot = (table: 'hours' | 'days', column: 'hour' | 'day') =>
  `INSERT INTO ${table} (service, ${column}, checks, good) VALUES (?1, ?2, 1, ?3)
   ON CONFLICT DO UPDATE SET checks = checks + 1, good = good + excluded.good`;

/** Writes one check. A service that is down gets one open outage, which ends with the next good check. */
export async function save(db: D1Database, id: string, result: Result, now: number): Promise<void> {
  const up = result.up ? 1 : 0;
  await db.batch([
    db.prepare('INSERT INTO services (id, checked, up) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET checked = excluded.checked, up = excluded.up')
      .bind(id, now, up),
    db.prepare(slot('hours', 'hour')).bind(id, now - (now % HOUR), up),
    db.prepare(slot('days', 'day')).bind(id, now - (now % DAY), up),
    result.up
      ? db.prepare('UPDATE outages SET ended = ?2 WHERE service = ?1 AND ended IS NULL').bind(id, now)
      : db.prepare(`INSERT INTO outages (service, started, reason) SELECT ?1, ?2, ?3
          WHERE NOT EXISTS (SELECT 1 FROM outages WHERE service = ?1 AND ended IS NULL)`).bind(id, now, result.reason),
  ]);
}

/** Outages whose start or end nobody has been told about. */
export async function untold(db: D1Database): Promise<Outage[]> {
  const { results } = await db
    .prepare('SELECT * FROM outages WHERE told_down = 0 OR (ended IS NOT NULL AND told_up = 0) ORDER BY started')
    .all<Outage>();
  return results;
}

export async function markTold(db: D1Database, outages: Outage[]): Promise<void> {
  if (!outages.length) return;
  await db.batch(outages.map((outage) =>
    db.prepare('UPDATE outages SET told_down = 1, told_up = ?3 WHERE service = ?1 AND started = ?2')
      .bind(outage.service, outage.started, outage.ended === null ? 0 : 1)));
}

export async function cleanUp(db: D1Database, now: number): Promise<void> {
  const oldest = now - (now % DAY) - KEEP_DAYS * DAY;
  await db.batch([
    db.prepare('DELETE FROM hours WHERE hour < ?').bind(now - 2 * DAY),
    db.prepare('DELETE FROM days WHERE day < ?').bind(oldest),
    db.prepare('DELETE FROM outages WHERE ended < ?').bind(oldest),
  ]);
}

export async function read(db: D1Database, now: number): Promise<History> {
  const firstDay = now - (now % DAY) - (KEEP_DAYS - 1) * DAY;
  const [services, hours, days, outages] = await db.batch([
    db.prepare('SELECT * FROM services'),
    db.prepare('SELECT service, hour AS at, checks, good FROM hours WHERE hour > ? ORDER BY hour').bind(now - DAY),
    db.prepare('SELECT service, day AS at, checks, good FROM days WHERE day >= ? ORDER BY day').bind(firstDay),
    db.prepare('SELECT * FROM outages WHERE ended IS NULL OR ended >= ? ORDER BY started DESC').bind(firstDay),
  ]);
  return {
    services: services!.results as History['services'],
    hours: hours!.results as Slot[],
    days: days!.results as Slot[],
    outages: outages!.results as Outage[],
  };
}
