import { address, type Service } from './config.ts';
import { expiryLine, isExpiry } from './expiry.ts';
import { plannedAt } from './planned.ts';
import type { Outage } from './store.ts';
import { isTelemetry, telemetryLine } from './telemetry.ts';
import { isUsage, usageLine } from './usage.ts';
import { duration, time } from './words.ts';

/** One line for each outage, used free amount, date that comes close or alarm about telemetry. */
export function message(outages: Outage[], services: Service[], now: number): string {
  const lines = outages.map((outage) => {
    if (isUsage(outage)) return usageLine(outage);
    if (isExpiry(outage)) return expiryLine(outage, now);
    if (isTelemetry(outage)) return telemetryLine(outage);
    const { service, started, ended, reason } = outage;
    const name = services.find(({ id }) => id === service)?.name ?? service;
    // No check runs in planned maintenance, so an end in that time comes from the maintenance.
    const work = ended === null ? undefined : plannedAt(service, ended);
    if (work) {
      return `🔧 ${name}: planned maintenance since ${time(Date.parse(work.from) / 1000)}. The outage before it lasted ${duration(ended! - started)}.`;
    }
    return ended === null
      ? `🔴 ${name}: down since ${time(started)}. ${reason}.`
      : `🟢 ${name}: back after ${duration(ended - started)}.`;
  });
  return [...new Set(lines), `${address}${outages.some((outage) => isUsage(outage) || isExpiry(outage) || isTelemetry(outage)) ? '/checks' : ''}`].join('\n');
}

/** The message for when the database fails. */
export const databaseDown = (down: string[], mutedDown: boolean) =>
  [
    '🔴 Database: not working. Messages about outages can be missing until it works again. This one repeats about every hour until then.',
    down.length ? `Down in this check: ${down.join(', ')}.` : `No outage found in this check${mutedDown ? ', apart from what is muted' : ''}.`,
    address,
  ].join('\n');
