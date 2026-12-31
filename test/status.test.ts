import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { address, maintenance, notes, services, type Service } from '../src/config.ts';
import worker, { type Env } from '../src/index.ts';
import { time } from '../src/words.ts';
import { database } from './d1.ts';

const NOW = Date.parse('2027-01-10T12:00Z') / 1000;
const HOUR = 3600;
const DAY = 86400;
const shop: Service = { id: 'shop', name: 'Shop & Co', url: 'https://shop.example.com/', word: 'Basket' };
const blog: Service = { id: 'blog', name: 'Blog', url: 'https://blog.example.com/' };
const hidden: Service = { id: 'vault', name: 'Vault', url: 'https://vault.example.com/' };

let db: D1Database;
let kept: Map<string, Response>;

beforeEach((context) => {
  services.splice(0, services.length, shop, blog);
  maintenance.length = 0;
  notes.length = 0;
  db = database();
  kept = new Map();
  Object.assign(globalThis, {
    caches: { default: {
      match: async (key: Request) => kept.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => void kept.set(key.url, response),
    } },
  });
  (context as import('node:test').TestContext).mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
});

const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '');
const seconds = (date: string) => Date.parse(date) / 1000;

function ask(path = '/status.json', method = 'GET', DB = db): Promise<Response> {
  const env = { DB, MORE_SERVICES: JSON.stringify([hidden]) } as Env;
  return worker.fetch!(new Request(`${address}${path}`, { method }) as never, env, { waitUntil: () => undefined } as never) as Promise<Response>;
}

/** One check of a service `ago` seconds before now, with `good` of `checks` good checks on that day. */
async function checked(id: string, { up = true as boolean, ago = 60, good = Number(up), checks = 1, day = NOW - (NOW % DAY) } = {}) {
  await db.batch([
    db.prepare('INSERT OR REPLACE INTO services (id, checked, up, reason, ms) VALUES (?1, ?2, ?3, ?4, 4321)')
      .bind(id, NOW - ago, up ? 1 : 0, up ? '' : 'Answered with error 599'),
    db.prepare('INSERT OR REPLACE INTO days (service, day, checks, good, ms) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, day, checks, good, good * 4321),
  ]);
}
const outage = (service: string, started: number, ended: number | null = null) =>
  db.prepare('INSERT INTO outages (service, started, ended, reason) VALUES (?1, ?2, ?3, ?4)')
    .bind(service, started, ended, 'Answered with error 599').run();

interface Status {
  version: number;
  status: string;
  headline: string;
  lastCheck: string | null;
  services: { id: string; name: string; status: string; uptime90Days: number | null; uptimeSince: string | null }[];
  outages: { service: string; started: string }[];
  maintenance: { services: string[]; from: string; to: string; text: string }[];
}

const LABELS: Record<string, string> = { operational: 'Operational', outage: 'Outage', maintenance: 'Maintenance', unknown: 'No recent checks' };
const unescape = (html: string) => html.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

/** Fails unless the data says what the page says. Returns the data. */
async function same(): Promise<Status> {
  kept.clear();
  const data = await (await ask()).json() as Status;
  const html = await (await ask('/')).text();
  assert.equal(data.headline, unescape(/<h1>(.*?)<\/h1>/.exec(html)![1]!));
  assert.equal(data.lastCheck ? `Last check: ${time(seconds(data.lastCheck))}` : 'The first check has not run yet.', /<\/h1>\s*<p>(.*?)<\/p>/.exec(html)![1]);
  const rows = [...html.matchAll(/<li class="service">(.*?)<\/li>\s*(?=<li class="service">|<\/ul>\s*<section>)/gs)].map(([, row]) => [
    unescape(/<h2>(.*?)<\/h2>/.exec(row!)![1]!),
    /<span class="state \w+">(.*?)<\/span>/.exec(row!)![1],
    /class="facts">.*<strong>(.*?)%<\/strong>/.exec(row!)?.[1] ?? null,
  ]);
  assert.deepEqual(data.services.map(({ name, status, uptime90Days }) => [name, LABELS[status], uptime90Days === null ? null : uptime90Days.toFixed(2)]), rows);
  const name = (id: string) => data.services.find((service) => service.id === id)!.name;
  const past = html.split('Outages in the last 90 days</h2>')[1]!;
  assert.deepEqual(
    data.outages.map(({ service, started }) => `${name(service)} since ${time(seconds(started))}`),
    [...past.matchAll(/<strong>(.*?)<\/strong> <span>(?:<span class="dur">)?(since .*?)(?:<\/span>)?<\/span>/g)].map(([, who, when]) => `${unescape(who!)} ${when}`),
  );
  const planned = /Planned maintenance<\/h2>(.*?)<\/section>/s.exec(html)?.[1] ?? '';
  assert.deepEqual(
    data.maintenance.map(({ services, from, to, text }) => [services.map(name).join(', '), `${time(seconds(from))} to ${time(seconds(to))}`, text]),
    [...planned.matchAll(/<strong>(.*?)<\/strong> <span>(.*?)<\/span><p>(.*?)<\/p>/g)].map(([, ...parts]) => parts.map(unescape)),
  );
  return data;
}

test('the data holds what the page says while all is operational', async () => {
  await checked('shop', { checks: 3, good: 2, day: NOW - (NOW % DAY) - 2 * DAY });
  await checked('blog', { ago: 30 });
  assert.deepEqual(await same(), {
    version: 1,
    status: 'operational',
    headline: 'All systems operational',
    lastCheck: iso(NOW - 30),
    services: [
      { id: 'shop', name: 'Shop & Co', status: 'operational', uptime90Days: 66.66, uptimeSince: '2027-01-08' },
      { id: 'blog', name: 'Blog', status: 'operational', uptime90Days: 100, uptimeSince: '2027-01-10' },
    ],
    outages: [],
    maintenance: [],
  });
});

test('outages that go on now are listed, and those that ended are not', async () => {
  await checked('shop', { up: false });
  await checked('blog');
  await outage('blog', NOW - 2 * DAY, NOW - DAY);
  await outage('shop', NOW - HOUR);
  const data = await same();
  assert.deepEqual([data.status, data.headline], ['outage', 'Shop & Co outage']);
  assert.deepEqual(data.outages, [{ service: 'shop', started: iso(NOW - HOUR) }]);

  await checked('blog', { up: false });
  await outage('blog', NOW - 60);
  assert.equal((await same()).headline, 'Major outage');
});

test('stopped checks are not operational', async () => {
  let data = await same();
  assert.deepEqual([data.status, data.headline, data.lastCheck], ['unknown', 'No recent checks', null]);
  assert.deepEqual(data.services.map(({ status, uptime90Days, uptimeSince }) => [status, uptime90Days, uptimeSince]), [['unknown', null, null], ['unknown', null, null]]);

  await checked('shop', { ago: HOUR });
  await checked('blog', { ago: HOUR });
  data = await same();
  assert.deepEqual([data.status, data.headline], ['unknown', 'No recent checks']);

  await checked('blog');
  data = await same();
  assert.deepEqual([data.status, data.headline], ['unknown', 'No recent checks for one service']);
});

test('planned maintenance, now and to come', async () => {
  await checked('shop', { ago: HOUR });
  await checked('blog');
  maintenance.push({ from: iso(NOW - HOUR).replace(':00Z', 'Z'), to: iso(NOW + HOUR).replace(':00Z', 'Z'), services: ['shop', 'vault'], text: 'New <server>' });
  maintenance.push({ from: '2027-02-01T10:00Z', to: '2027-02-01T11:00Z', services: ['blog'], text: 'Update' });
  maintenance.push({ from: '2027-02-02T10:00Z', to: '2027-02-02T11:00Z', services: ['vault'], text: 'Secret work' });
  const data = await same();
  assert.deepEqual([data.status, data.headline], ['maintenance', 'Planned maintenance']);
  assert.deepEqual(data.services.map(({ status }) => status), ['maintenance', 'operational']);
  assert.deepEqual(data.maintenance, [
    { services: ['shop'], from: iso(NOW - HOUR), to: iso(NOW + HOUR), text: 'New <server>' },
    { services: ['blog'], from: '2027-02-01T10:00:00Z', to: '2027-02-01T11:00:00Z', text: 'Update' },
  ]);
});

test('no response times, reasons, addresses or hidden services', async () => {
  await checked('shop', { up: false });
  await checked('blog');
  await checked('vault', { up: false, ago: 1 });
  await outage('shop', NOW - HOUR);
  await outage('vault', NOW - HOUR);
  const text = await (await ask()).text();
  assert.doesNotMatch(text, /4321|599|https|example\.com|vault|MORE_SERVICES/i);
  assert.equal((JSON.parse(text) as Status).lastCheck, iso(NOW - 60));
});

test('any website can read it, it is cached like the page and sets no cookie', async () => {
  await checked('shop');
  for (const method of ['GET', 'HEAD', 'GET']) {
    const response = await ask('/status.json', method);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
    assert.equal(response.headers.get('set-cookie'), null);
  }
  assert.deepEqual([...kept.keys()], [`${address}/status.json`]);
  const first = await (await ask()).text();
  await checked('shop', { up: false });
  assert.equal(await (await ask()).text(), first);

  const wrong = await ask('/status.json', 'POST');
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get('access-control-allow-origin'), '*');
  assert.equal((await ask('/')).headers.get('access-control-allow-origin'), null);
});

test('without the database it says that the status is unknown', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const away = { prepare: () => { throw new Error('gone'); }, batch: async () => { throw new Error('gone'); } } as unknown as D1Database;
  const response = await ask('/status.json', 'GET', away);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.deepEqual(await response.json(), { version: 1, status: 'unknown', headline: 'Status unavailable' });
  assert.equal(kept.size, 0);
});
