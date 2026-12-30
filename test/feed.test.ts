import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { address, maintenance, name, notes, services, type Service } from '../src/config.ts';
import worker, { type Env } from '../src/index.ts';
import { escape } from '../src/layout.ts';
import { database } from './d1.ts';

const NOW = Date.parse('2027-01-10T12:00Z') / 1000;
const HOUR = 3600;
const DAY = 86400;
const shop: Service = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/' };
const blog: Service = { id: 'blog', name: 'Blog', url: 'https://blog.example.com/' };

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

const iso = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(0, 16)}Z`;
const add = (at: number, text: string, ids = ['shop']) => notes.push({ at: iso(at), services: ids, text });
const plan = (from: number, to: number, text: string, ids = ['shop']) => maintenance.push({ from: iso(from), to: iso(to), services: ids, text });
const outage = (service: string, started: number, ended: number | null = null) =>
  db.prepare('INSERT OR REPLACE INTO outages (service, started, ended, reason) VALUES (?1, ?2, ?3, ?4)')
    .bind(service, started, ended, 'Answered with error 500').run();

async function ask(path = '/feed.xml', method = 'GET', DB = db): Promise<Response> {
  kept.clear();
  return worker.fetch!(new Request(`${address}${path}`, { method }) as never, { DB } as Env, { waitUntil: () => undefined } as never);
}

/** Fails unless this is well-formed XML, as far as a feed needs: no declarations, comments or CDATA. */
function wellFormed(xml: string): void {
  assert.match(xml, /^<\?xml version="1\.0" encoding="utf-8"\?>\n/);
  assert.doesNotMatch(xml, /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u, 'a character that XML forbids');
  const text = /^(?:[^<&>]|&(?:amp|lt|gt|quot|apos|#\d+);)*$/;
  const open: string[] = [];
  let roots = 0;
  for (const part of xml.slice(xml.indexOf('\n') + 1).trim().split(/(<[^<>]*>)/)) {
    if (!part.startsWith('<')) {
      assert.match(part, text);
      assert.ok(open.length || !part.trim(), `text outside the root: ${part}`);
      continue;
    }
    const tag = /^<(\/?)([a-z]+)((?: [a-z:]+="[^"<]*")*)(\/?)>$/.exec(part);
    assert.ok(tag, `not a tag: ${part}`);
    const [, closing, name, attributes, empty] = tag;
    for (const [, value] of attributes!.matchAll(/="([^"]*)"/g)) assert.match(value!, text);
    if (closing) assert.equal(open.pop(), name);
    else {
      if (!open.length) roots++;
      if (!empty) open.push(name!);
    }
  }
  assert.deepEqual(open, []);
  assert.equal(roots, 1);
}

const one = (xml: string, name: string) => new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1];

async function feed() {
  const response = await ask();
  assert.equal(response.status, 200);
  const xml = await response.text();
  wellFormed(xml);
  const entries = xml.split('<entry>').slice(1).map((entry) => ({
    id: one(entry, 'id')!, title: one(entry, 'title')!, updated: one(entry, 'updated')!, content: one(entry, 'content')!,
  }));
  assert.equal(new Set(entries.map(({ id }) => id)).size, entries.length, 'each ID stands once');
  return { xml, updated: one(xml.split('<entry>')[0]!, 'updated')!, entries };
}

const at = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '');

test('without an outage it is a feed without entries, kept for a minute and without a cookie', async () => {
  const { xml, updated, entries } = await feed();
  assert.deepEqual(entries, []);
  assert.match(xml, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.ok(xml.includes(`<link rel="self" type="application/atom+xml" href="${address}/feed.xml"/>`), xml);
  assert.ok(one(xml, 'id') && one(xml, 'title') && one(xml, 'name'));
  assert.equal(updated, at(NOW - 12 * HOUR));

  const response = await ask();
  assert.equal(response.headers.get('content-type'), 'application/atom+xml; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal((await ask('/feed.xml', 'POST')).status, 405);
});

test('a kept feed is answered without the database, and its browser keeps it for a minute only', async () => {
  kept.set(`${address}/feed.xml`, new Response('kept', { headers: { 'cache-control': 'max-age=14400' } }));
  const response = await worker.fetch!(new Request(`${address}/feed.xml?again`) as never, {} as Env, {} as never);
  assert.equal(await response.text(), 'kept');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
});

test('the start and the end of an outage are one entry, which changes when it ends', async () => {
  await outage('shop', NOW - HOUR);
  const before = await feed();
  assert.equal(before.entries.length, 1);
  const [started] = before.entries;
  assert.equal(started!.title, 'Shop: outage');
  assert.equal(started!.content, 'Since 10 Jan, 11:00 UTC.');
  assert.equal(started!.updated, at(NOW - HOUR));
  assert.equal(before.updated, at(NOW - HOUR));

  await outage('shop', NOW - HOUR, NOW - 60);
  const { updated, entries: [ended, ...others] } = await feed();
  assert.deepEqual(others, []);
  assert.equal(ended!.id, started!.id);
  assert.equal(ended!.title, 'Shop: outage ended');
  assert.equal(ended!.content, '10 Jan, 11:00 UTC to 10 Jan, 11:59 UTC, for 59 min.');
  assert.equal(ended!.updated, at(NOW - 60));
  assert.equal(updated, at(NOW - 60));
});

test('an outage that ends where it began still changes', async () => {
  await outage('shop', NOW - HOUR, NOW - HOUR);
  assert.equal((await feed()).entries[0]!.updated, at(NOW - HOUR + 1));
});

test('outages of the last 90 days are in it, the newest change first, without the reason', async () => {
  const first = NOW - (NOW % DAY) - 89 * DAY;
  await outage('shop', first - HOUR, first);
  await outage('shop', first - 3 * HOUR, first - 1);
  await outage('blog', first - 2 * DAY);
  await outage('blog', NOW - HOUR, NOW - 60);
  const { xml, entries } = await feed();
  assert.deepEqual(entries.map(({ updated }) => updated), [at(NOW - 60), at(first), at(first - 2 * DAY)]);
  assert.doesNotMatch(xml, /error 500/);
});

test('a note of an outage is part of its entry, and changes it', async () => {
  await outage('shop', NOW - HOUR, NOW - 1800);
  const { entries: [before] } = await feed();
  add(NOW - 2400, 'We are on it.');
  add(NOW - 600, 'It was the server.');
  const { entries: [after, ...others] } = await feed();
  assert.deepEqual(others, []);
  assert.equal(after!.id, before!.id);
  assert.equal(after!.updated, at(NOW - 600));
  assert.match(after!.content, /for 30 min\.\n\n10 Jan, 11:50 UTC: It was the server\.\n\n10 Jan, 11:20 UTC: We are on it\.$/);
});

test('a note without an outage is an entry of its own, which stays when its text is corrected', async () => {
  add(NOW - 2 * DAY, 'The search is slwo.');
  add(NOW + 60, 'Not yet.');
  add(NOW - 100 * DAY, 'Too old.');
  const { entries: [first, ...others] } = await feed();
  assert.deepEqual(others, []);
  assert.equal(first!.title, 'Shop: notice');
  assert.equal(first!.content, '8 Jan, 12:00 UTC: The search is slwo.');
  assert.equal(first!.updated, at(NOW - 2 * DAY));

  notes[0]!.text = 'The search is slow.';
  add(NOW - 2 * DAY, 'So is the blog.', ['blog']);
  const { entries: [both, ...more] } = await feed();
  assert.deepEqual(more, []);
  assert.equal(both!.id, first!.id);
  assert.equal(both!.title, 'Shop, Blog: notice');
  assert.match(both!.content, /The search is slow\.\n\n.*So is the blog\./s);
});

test('a note of an outage that left the feed does not come back on its own', async () => {
  const first = NOW - (NOW % DAY) - 89 * DAY;
  await outage('shop', first - 2 * HOUR, first - HOUR);
  add(first + HOUR, 'About the old outage.');
  assert.deepEqual((await feed()).entries, []);
});

test('planned maintenance is in it until it ends', async () => {
  plan(NOW + DAY, NOW + DAY + HOUR, 'New server');
  plan(NOW - 2 * HOUR, NOW - HOUR, 'Done already');
  const { updated, entries: [planned, ...others] } = await feed();
  assert.deepEqual(others, []);
  assert.equal(planned!.title, 'Shop: planned maintenance');
  assert.equal(planned!.content, '11 Jan, 12:00 UTC to 11 Jan, 13:00 UTC: New server');
  assert.equal(planned!.updated, at(NOW + DAY));
  // The feed as a whole didn't change tomorrow.
  assert.equal(updated, at(NOW - 12 * HOUR));

  maintenance[0]!.to = iso(NOW + DAY + 2 * HOUR);
  assert.equal((await feed()).entries[0]!.id, planned!.id);
});

test('planned maintenance with the time it was entered is dated then, not in the future', async () => {
  plan(NOW + DAY, NOW + DAY + HOUR, 'New server');
  maintenance[0]!.at = iso(NOW - 600);
  const { updated, entries: [planned] } = await feed();
  assert.equal(planned!.updated, at(NOW - 600));
  assert.equal(updated, at(NOW - 600));

  maintenance[0]!.at = 'yesterday';
  assert.equal((await feed()).entries[0]!.updated, at(NOW + DAY));
});

test('a service that is not shown is not in it, also not by name', async () => {
  services.pop();
  await outage('blog', NOW - HOUR);
  add(NOW - 600, 'About the blog.', ['blog']);
  plan(NOW + HOUR, NOW + DAY, 'Blog work', ['blog']);
  assert.deepEqual((await feed()).entries, []);

  add(NOW - 300, 'About the shop.', ['blog', 'shop']);
  plan(NOW + 2 * HOUR, NOW + DAY, 'Shared work', ['blog', 'shop']);
  const { xml, entries } = await feed();
  assert.deepEqual(entries.map(({ title }) => title), ['Shop: planned maintenance', 'Shop: notice']);
  assert.doesNotMatch(xml, /Blog[:,<]|, Blog|blog\/|Blog work/);
});

test('special characters keep the XML valid', async () => {
  services.splice(0, services.length, { ...shop, id: 'a&<"b', name: 'Fish & <Chips> "now"' });
  await outage('a&<"b', NOW - HOUR);
  add(NOW - 600, 'x < y && ]]> \'ü 🔧\u0000\u000B\uD800\uFFFF.', ['a&<"b']);
  plan(NOW + HOUR, NOW + DAY, '</content><entry>', ['a&<"b']);
  const { entries } = await feed();
  assert.equal(entries.length, 2);
  assert.equal(entries[1]!.title, 'Fish &#38; &#60;Chips&#62; &#34;now&#34;: outage');
  assert.match(entries[1]!.content, /x &#60; y &#38;&#38; \]\]&#62; &#39;ü 🔧\.$/);
});

test('when the database can’t be read, the answer is an error and never an empty feed', async () => {
  const broken = { prepare: () => { throw new Error('D1 is down'); } } as unknown as D1Database;
  const logged = console.error;
  console.error = () => undefined;
  try {
    for (const method of ['GET', 'HEAD']) {
      const response = await ask('/feed.xml', method, broken);
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await response.text(), /<feed/);
      assert.equal(kept.size, 0);
    }
  } finally {
    console.error = logged;
  }
});

test('the public page names the feed in its head and links it once at the bottom', async () => {
  const html = await (await ask('/')).text();
  const head = html.split('</head>')[0]!;
  assert.ok(head.includes(`<link rel="alternate" type="application/atom+xml" title="${escape(name)} status" href="${address}/feed.xml">`), head);
  assert.match(html, /<footer><a href="\/feed\.xml">RSS \/ Atom<\/a>/);
  assert.equal(html.split('>RSS / Atom</a>').length, 2);
});
