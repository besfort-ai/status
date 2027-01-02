// Made-up results, one set for each state of the pages.
import type { Agent, Sent } from '../src/telemetry.ts';
import { expiries, maintenance, notes, services, type Service } from '../src/config.ts';
import type { Env } from '../src/index.ts';
import { database } from '../test/d1.ts';

const HOUR = 3600;
const DAY = 86400;

export const env = {
  ACCESS_TEAM: 'team', ACCESS_AUD: 'checks', ACCESS_EMAIL: 'me@example.com',
  TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1', USAGE_TOKEN: 'token', USAGE_ACCOUNT: 'account',
} as Env;

const service = (id: string, name: string): Service => ({ id, name, url: `https://${id}.example.com/` });
const two = [service('website', 'Website'), service('shop', 'Shop')];
const six = [
  service('accounts', 'Customer accounts and subscription billing'),
  service('notifications', 'Benachrichtigungseinstellungsverwaltung'),
  service('documents', 'Document storage and sharing for larger teams'),
  service('api', 'Programming interface (version 2, Europe and North America)'),
  service('search-and-recommendations-for-the-shop', 'Search and recommendations'),
  service('website', 'Website'),
];

/** An outage in words that are long enough to wrap, and one without any space. */
const REASON = 'Answered with error 503';
const LONG = 'The provider of our database has a fault. Details: https://status.example.com/incidents/0123456789abcdef0123456789abcdef';

const now = () => Math.floor(Date.now() / 1000);
const stamp = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(0, 16)}Z`;

/** Starts again with these services, all checked a minute ago and with 90 days of history. */
async function start(list: Service[], { ago = 60, down = [] as string[] } = {}) {
  services.splice(0, services.length, ...list);
  maintenance.length = 0;
  notes.length = 0;
  expiries.length = 0;
  const db = env.DB = database();
  const today = now() - (now() % DAY);
  const add = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(...values);
  await db.batch(list.flatMap(({ id }) => {
    const up = down.includes(id) ? 0 : 1;
    return [
      add('INSERT INTO services VALUES (?1, ?2, ?3, ?4, 184)', id, now() - ago, up, up ? '' : REASON),
      add('INSERT INTO hours VALUES (?1, ?2, 30, 30, 5400)', id, now() - (now() % HOUR)),
      // One day without data, one with a few failed checks and one with many.
      ...Array.from({ length: 90 }, (_, days) => days).filter((days) => days !== 40).map((days) =>
        add('INSERT INTO days VALUES (?1, ?2, 720, ?3, 129600)', id, today - days * DAY, days === 12 ? 719 : days === 25 ? 600 : 720)),
      ...(up ? [] : [add('INSERT INTO outages VALUES (?1, ?2, NULL, ?3, 1, 0)', id, now() - HOUR, REASON)]),
    ];
  }));
  const first = list[0]!.id;
  await db.batch([
    add('INSERT INTO outages VALUES (?1, ?2, ?3, ?4, 1, 1)', first, now() - 12 * DAY, now() - 12 * DAY + 240, REASON),
    ...['alarm', 'week', 'test', 'alarm'].map((kind, index) => add('INSERT INTO messages VALUES (?1, ?2, ?3, ?4)',
      now() - index * DAY, kind, index ? `🟢 Last 7 days: all checks ran, nothing was down.\n${LONG}` : `🔴 ${list[0]!.name}: ${REASON}`, index === 2 ? 0 : 1)),
    add('INSERT INTO extras VALUES (?1, ?2)', 'numbers', JSON.stringify({ received: now(), items: [
      { name: 'Messages sent this month', used: 0.29 },
      { name: 'Abcdefghijklmnopqrstuvwxyz_0123456789_ab', used: 0.93, resets: now() + DAY },
    ] })),
  ]);
}

/** Stores what a program would have sent about its agents, `ago` seconds ago. */
async function telemetry(sent: Sent, ago = 60) {
  await env.DB.prepare('INSERT INTO extras VALUES (?1, ?2)').bind('telemetry', JSON.stringify({ received: now() - ago, ...sent })).run();
}

const windows = (short: number, week: number): Agent['windows'] => [
  { kind: '5h', used: short, resets: now() + 6150 }, { kind: '7d', used: week, resets: now() + 3 * DAY + 4000 },
];
const healthy: Sent['health'] = [
  { id: 'db', group: 'infra', name: 'Database', state: 'ok', ageSec: 40 },
  { id: 'pool', group: 'pool', name: 'Worker pool', state: 'ok' },
  { id: 'mirror', group: 'sync', name: 'Mirror sync', state: 'ok' },
  { id: 'runner-a', group: 'runner', name: 'Runner A', state: 'ok' },
];
const green = (): Sent => ({
  agents: [{ id: 'agent-a', state: 'busy', windows: windows(0.34, 0.41) }, { id: 'agent-b', state: 'idle', windows: windows(0.1, 0.62) }],
  health: healthy,
  queue: { ready: 2, inProgress: 1, inReview: 1, blocked: 0, open: 4, failureRate24h: 0.04 },
  ci: { minutesUsed: 420, minutesLimit: 2000, resetsAt: now() + 9 * DAY, runnersOnline: 2, runnersBusy: 1, queuedJobs: 0 },
});

/** Each state with the heading of the public page and of the page with all checks. */
export const states: { name: string; public: string; checks: string; path?: string; set(): Promise<void> }[] = [
  { name: 'all fine', public: 'All systems operational', checks: 'All systems operational', set: () => start(two) },
  {
    name: 'one outage with notes', public: 'Shop outage', checks: 'Shop outage', path: '/checks?messages=all',
    async set() {
      await start(two, { down: ['shop'] });
      notes.push({ at: stamp(now() - 600), services: ['shop'], text: LONG }, { at: stamp(now() - 1800), services: ['shop'], text: 'We are looking into it.' });
    },
  },
  {
    name: 'planned maintenance', public: 'Planned maintenance', checks: 'Planned maintenance for 1 of 2',
    async set() {
      await start(two);
      maintenance.push(
        { from: stamp(now() - HOUR), to: stamp(now() + HOUR), services: ['shop'], text: LONG },
        { from: stamp(now() + DAY), to: stamp(now() + DAY + HOUR), services: ['website', 'shop'], text: 'A new version.' },
      );
    },
  },
  { name: 'checks stopped', public: 'No recent checks', checks: 'The checker has stopped', set: () => start(two, { ago: HOUR }) },
  {
    name: 'six services with long names', public: 'Partial outage', checks: 'Partial outage, 2 of 6',
    async set() {
      await start(six, { down: ['notifications', 'api'] });
      // Far away, close, today and past, with a name that has no space.
      expiries.push(...[200, 10, 0, -1].map((days) => ({
        what: days ? 'Certificate of search-and-recommendations.example.com' : 'Zertifikatsverlängerungsbenachrichtigungsschlüssel',
        on: stamp(now() + days * DAY).slice(0, 10),
      })));
      notes.push({ at: stamp(now() - 600), services: ['notifications', 'api', 'documents'], text: 'We are looking into it.' });
      maintenance.push({ from: stamp(now() + DAY), to: stamp(now() + DAY + HOUR), services: six.map(({ id }) => id), text: 'A new version.' });
      // Names as long as they can be, without a space.
      const long = 'abcdefghijklmnopqrstuvwxyz_0123456789_ab';
      await telemetry({
        agents: [{ id: long, state: 'down', windows: windows(1, 0.8) }],
        health: [{ id: long, group: 'infra', name: long, state: 'down', detail: long + long }],
        queue: { ready: 12345, inProgress: 12345, inReview: 12345, blocked: 12345, open: 12345 },
        ci: { minutesUsed: 123456, minutesLimit: 123456, runnersOnline: 100, runnersBusy: 100, queuedJobs: 100 },
      });
    },
  },
  {
    name: 'one outage of a service with a long one-word name',
    public: 'Benachrichtigungseinstellungsverwaltung outage', checks: 'Benachrichtigungseinstellungsverwaltung outage',
    async set() {
      await start(six, { down: ['notifications'] });
      notes.push({ at: stamp(now() - 600), services: ['notifications'], text: 'We are looking into it.' });
    },
  },
  {
    name: 'all green', public: 'All systems operational', checks: 'All systems operational',
    async set() {
      await start(two);
      await env.DB.prepare('DELETE FROM extras').run();
      await telemetry(green());
    },
  },
  {
    name: 'degraded pool and hot quota', public: 'All systems operational', checks: 'All systems operational',
    async set() {
      await start(two);
      await telemetry({
        ...green(),
        agents: [{ id: 'agent-a', state: 'limited', windows: windows(1, 0.83) }, { id: 'agent-b', state: 'busy', windows: windows(0.55, 0.3) }],
        health: [{ id: 'pool', group: 'pool', name: 'Worker pool', state: 'warn', detail: 'One worker is slow to answer' }, { id: 'db', group: 'infra', name: 'Database', state: 'down' }],
      });
    },
  },
  {
    name: 'all blocked and idle', public: 'All systems operational', checks: 'All systems operational',
    async set() {
      await start(two);
      await telemetry({
        ...green(),
        agents: ['agent-a', 'agent-b', 'agent-c'].map((id) => ({ id, state: 'idle', windows: windows(0.2, 0.5) })),
        queue: { ready: 0, inProgress: 0, inReview: 0, blocked: 4, open: 4 },
      });
    },
  },
  {
    name: 'all agents down', public: 'All systems operational', checks: 'All systems operational',
    async set() {
      await start(two);
      await telemetry({ agents: ['agent-a', 'agent-b'].map((id) => ({ id, state: 'down', windows: windows(0.9, 0.5) })), health: healthy });
    },
  },
  {
    name: 'Cloud, Relay, CI alarms, blocked work and mutes', public: 'All systems operational', checks: 'All systems operational',
    async set() {
      await start(two);
      await telemetry({
        ...green(),
        queue: { ...green().queue!, blocked: 2, failureRate24h: 0.4 },
        ci: { minutesUsed: 1900, minutesLimit: 2000, runnersOnline: 0 },
        blocked: [
          { title: 'Waits for a key', url: 'https://tracker.example.com/items/a', since: now() - DAY },
          { title: 'Abcdefghijklmnopqrstuvwxyz_0123456789_abcdefghijklmnopqrstuvwxyz_0123456789_abcdefghijklmnopqrstu', url: 'https://tracker.example.com/items/b' },
        ],
      });
      await env.DB.prepare('INSERT INTO extras VALUES (?1, ?2)').bind('heartbeat', JSON.stringify({ received: now() - HOUR })).run();
      await env.DB.prepare('INSERT INTO extras VALUES (?1, ?2)').bind('mutes', JSON.stringify({ website: 0, 'telemetry/ci/runners': now() + DAY })).run();
    },
  },
  {
    name: 'stale telemetry', public: 'All systems operational', checks: 'All systems operational',
    async set() {
      await start(two);
      await telemetry(green(), 2 * HOUR);
    },
  },
];
