import type { Expiry, Service } from './config.ts';
import { daysLeft, isExpiry } from './expiry.ts';
import { recent, STALE, stateOf, sum, type State } from './layout.ts';
import type { Numbers } from './numbers.ts';
import type { History, Message, Slot } from './store.ts';
import { isTelemetry, telemetryData, type Telemetry } from './telemetry.ts';
import { isUsage, type Usage } from './usage.ts';
import { ACCEPTED, WAYS } from './ways.ts';
import { rounded } from './words.ts';

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const day = (seconds: number) => iso(seconds).slice(0, 10);

/** Rounded down like on the pages, so 100 only stands where no check failed. Null without a check. */
const uptime = (good: number, checks: number) => (checks ? rounded(good, checks) : null);
const average = (ms: number, good: number) => (good ? Math.round(ms / good) : null);
const span = (slots: Slot[]) => ({
  checks: sum(slots, 'checks'),
  uptime: uptime(sum(slots, 'good'), sum(slots, 'checks')),
  responseMs: average(sum(slots, 'ms'), sum(slots, 'good')),
});

/** What the page with all checks shows, as data for another program. Times are UTC. */
export function results({ history, messages, usage, numbers, telemetry, expiries = [], services, shown, working, broken, now }: {
  history: History;
  messages: Message[];
  usage?: { items: Usage[] | undefined } | undefined;
  numbers?: Numbers | undefined;
  telemetry?: Telemetry | undefined;
  expiries?: Expiry[];
  services: Service[];
  shown: string[];
  working: string[];
  broken: boolean;
  now: number;
}) {
  const checked = Math.max(0, ...history.services.filter(({ id }) => services.some((service) => service.id === id)).map((last) => last.checked));
  return {
    version: 1,
    now: iso(now),
    checker: {
      state: !checked ? 'new' : checked < now - STALE ? 'stopped' : 'running',
      lastCheck: checked ? iso(checked) : null,
      /** False when the list in MORE_SERVICES has a mistake, so its services are missing here. */
      listValid: !broken,
    },
    services: services.map(({ id, name, url }) => {
      const last = history.services.find((candidate) => candidate.id === id);
      const mine = (slots: Slot[]) => slots.filter(({ service }) => service === id);
      const days = mine(history.days);
      const state: State = working.includes(id) ? 'work' : stateOf(last, now);
      return {
        id, name, url, public: shown.includes(id), state,
        checked: last ? iso(last.checked) : null,
        responseMs: last?.up ? last.ms : null,
        reason: last && !last.up ? last.reason : null,
        spans: { hours24: span(mine(history.hours)), days7: span(recent(days, 7, now)), days30: span(recent(days, 30, now)), days90: span(days) },
        days: days.map((slot) => ({ day: day(slot.at), ...span([slot]) })),
      };
    }),
    outages: history.outages.filter((item) => !isUsage(item) && !isExpiry(item) && !isTelemetry(item)).map(({ service, started, ended, reason, told_down, told_up }) => ({
      service,
      name: services.find(({ id }) => id === service)?.name ?? service,
      started: iso(started),
      ended: ended === null ? null : iso(ended),
      reason,
      alarmAccepted: !!(told_down & ACCEPTED),
      allClearAccepted: !!(told_up & ACCEPTED),
    })),
    /** The dates you entered, the closest first. `daysLeft` is below 0 when the day has passed. */
    expiries: [...expiries].sort((a, b) => a.on.localeCompare(b.on)).map(({ what, on }) => ({ what, on, daysLeft: daysLeft(on, now) })),
    messages: messages.map(({ sent, kind, text, accepted }) => {
      const acceptedBy = WAYS.filter((way) => accepted & way.accepted).map(({ id }) => id);
      return { sent: iso(sent), kind, text, accepted: acceptedBy.length > 0, acceptedBy };
    }),
    /** Null when the free amounts aren't watched, `items` null when they can't be read. */
    usage: usage ? {
      items: usage.items?.map(({ id, name, used, free, bytes }) => ({ id, name, used, free, unit: bytes ? 'bytes' : 'count' })) ?? null,
    } : null,
    /** The list you sent. Null without one or when it can't be read. */
    numbers: numbers ? {
      received: iso(numbers.received),
      items: numbers.items.map(({ name, used, resets }) => ({ name, used, resets: resets === undefined ? null : iso(resets) })),
    } : null,
    /** What was last sent about agents, their health, the queue and CI. Null without it or when it can't be read. */
    telemetry: telemetry ? telemetryData(telemetry, now) : null,
  };
}
