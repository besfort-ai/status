// Made-up results, one set for each state of the pages.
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
];
