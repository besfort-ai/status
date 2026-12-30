import type { Expiry } from './config.ts';
import { DAY, HOUR, type Outage } from './store.ts';
import { fullDay } from './words.ts';

/** Warnings about a day that comes close are kept beside the outages, under ids that start with this. */
const PREFIX = 'expiry/';
/** How many days before the end a warning goes out, the closest first. */
const STEPS = [3, 14];
/** A warning goes out from 07:00 UTC, like the weekly summary, and not in the night. */
const FROM = 7 * HOUR;

/** Whole days from today to that day, counted in UTC. Below 0 when it has passed. */
export const daysLeft = (on: string, now: number) => (Date.parse(on) / 1000 - (now - (now % DAY))) / DAY;

/**
 * Writes down which warnings are due. Only the closest one of a date counts, so a date that is entered late gets
 * one message. A warning that is no longer due, for example because the date was renewed, is deleted and not ended,
 * so no message says that it is over. It takes two statements for any number of dates, as D1 limits them in a round.
 */
export function expiryWarnings(db: D1Database, list: Expiry[], now: number): D1PreparedStatement[] {
  const due = JSON.stringify(Object.fromEntries(list.flatMap(({ what, on }) => {
    const end = Date.parse(on) / 1000;
    const step = STEPS.find((days) => now >= end - days * DAY + FROM);
    return step ? [[`${PREFIX}${step}/${on}/${what}`, what]] : [];
  })));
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
