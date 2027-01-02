import type { Expiry } from './config.ts';
import { bodyOf, isTime, parse } from './numbers.ts';
import { DAY, HOUR, saveRow, sentRow, type Outage } from './store.ts';
import { fullDay } from './words.ts';

export interface Expiries {
  /** When the list arrived, in seconds. */
  received: number;
  items: Expiry[];
}

/** Warnings about a day that comes close are kept beside the outages, under ids that start with this. */
const PREFIX = 'expiry/';
/** How many days before the end a warning goes out, the closest first. */
const STEPS = [3, 14];
/** A warning goes out from 07:00 UTC, like the weekly summary, and not in the night. */
const FROM = 7 * HOUR;

const MOST = 100;
const MAX_BYTES = 16 * 1024;
/** 1 to 100 characters without line ends, control characters and halves of characters. */
const WHAT = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,100}$/u;
const FIELDS = ['what', 'on'];

/** Whether this is a day such as 2027-01-31 that exists. */
function isDay(text: string): boolean {
  const date = new Date(text);
  return /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

function isExpiryEntry(entry: unknown): entry is Expiry {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
  const { what, on } = entry as Record<string, unknown>;
  return Object.keys(entry).every((field) => FIELDS.includes(field))
    && typeof what === 'string' && WHAT.test(what) && what.trim() !== ''
    && typeof on === 'string' && isDay(on);
}

const isExpiryList = (list: unknown): list is Expiry[] =>
  Array.isArray(list) && list.length <= MOST && list.every(isExpiryEntry)
  && new Set(list.map(({ what, on }) => `${on}\0${what}`)).size === list.length;

/** Stores the list of expiry dates in the request in place of the one before. A list with a mistake changes nothing. */
export async function receiveExpiries(request: Request, db: D1Database): Promise<Response> {
  const body = await bodyOf(request, MAX_BYTES);
  if (body === undefined) return new Response('The list is longer than 16 KB.', { status: 400 });
  const items = parse(body);
  if (!isExpiryList(items)) {
    return new Response(`This is not a JSON list of up to ${MOST} entries, each with what (1 to 100 characters) and on (YYYY-MM-DD).`, { status: 400 });
  }
  await saveRow(db, 'expiries', JSON.stringify({ received: Math.floor(Date.now() / 1000), items } satisfies Expiries));
  return new Response(null, { status: 204 });
}

/** A stored row, or undefined when there is none or it is not valid. */
export function storedExpiries(body: string | undefined): Expiries | undefined {
  const row = parse(body ?? '') as Partial<Expiries> | null | undefined;
  if (!isTime(row?.received) || !isExpiryList(row.items)) return undefined;
  return { received: row.received, items: row.items };
}

/** The newest pushed list of expiry dates, or undefined when there is none. Fails when it can't be read. */
export async function readExpiries(db: D1Database): Promise<Expiries | undefined> {
  const body = await sentRow(db, 'expiries');
  const found = storedExpiries(body);
  if (body !== undefined && !found) throw new Error('The stored expiries are not valid');
  return found;
}

/** Combines the static list with pushed entries, keeping each (what, on) pair once. */
export function mergeExpiries(configured: Expiry[], pushed: Expiry[] = []): Expiry[] {
  if (!pushed.length) return configured;
  const seen = new Set(configured.map(({ what, on }) => `${on}\0${what}`));
  return [...configured, ...pushed.filter(({ what, on }) => !seen.has(`${on}\0${what}`))];
}

/** Whole days from today to that day, counted in UTC. Below 0 when it has passed. */
export const daysLeft = (on: string, now: number) => (Date.parse(on) / 1000 - (now - (now % DAY))) / DAY;

/** The expiry warnings due at `now`, keyed by their outage service id. */
export function dueExpiries(list: Expiry[], now: number): Record<string, string> {
  return Object.fromEntries(list.flatMap(({ what, on }) => {
    const end = Date.parse(on) / 1000;
    const step = STEPS.find((days) => now >= end - days * DAY + FROM);
    return step ? [[`${PREFIX}${step}/${on}/${what}`, what]] : [];
  }));
}

/**
 * Writes down which warnings are due. Only the closest one of a date counts, so a date that is entered late gets
 * one message. A warning that is no longer due, for example because the date was renewed, is deleted and not ended,
 * so no message says that it is over. It takes two statements for any number of dates, as D1 limits them in a round.
 */
export function expiryWarnings(db: D1Database, list: Expiry[], now: number): D1PreparedStatement[] {
  const due = JSON.stringify(dueExpiries(list, now));
  return [
    db.prepare(`DELETE FROM outages WHERE service LIKE '${PREFIX}%' AND service NOT IN (SELECT key FROM json_each(?))`).bind(due),
    db.prepare(`INSERT INTO outages (service, started, reason) SELECT key, ?2, value FROM json_each(?1)
      WHERE NOT EXISTS (SELECT 1 FROM outages WHERE service = key)`).bind(due, now),
  ];
}

export const isExpiry = ({ service }: Outage) => service.startsWith(PREFIX);

/** Whether this is a warning about a date that is no longer in the list, because deleting it failed. */
export const isGone = (outage: Outage, list: Expiry[]) =>
  isExpiry(outage) && !list.some(({ what, on }) => outage.service.endsWith(`/${on}/${what}`));

/** The line in the message. It counts the days when it is sent, which can be later than the day it was due. */
export function expiryLine({ service, reason }: Outage, now: number): string {
  const on = service.split('/')[2]!;
  const left = daysLeft(on, now);
  const date = fullDay(Date.parse(on) / 1000);
  const when = left < 0 ? `ran out on ${date}`
    : `runs out ${left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`}, on ${date}`;
  return `⏳ ${reason}: ${when}.`;
}
