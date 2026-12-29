import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { maintenance, notes, services, type Note, type Service } from '../src/config.ts';
import { page } from '../src/page.ts';
import type { Outage } from '../src/store.ts';

/** What src/config.ts really holds. The hook below empties the lists before every test, also before the first one. */
const configured = structuredClone({ notes, services });

const LONGEST = 500;

/** What is wrong with the notes, one line for each mistake. */
function mistakes(list: Note[], known: Service[], now: number): string[] {
  return list.flatMap(({ at, services: ids, text }, index) => {
    const date = new Date(at);
    const real = /^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(at) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(at.slice(0, -1));
    const unknown = ids.filter((id) => !known.some((service) => service.id === id));
    return [
      ...(real ? [] : [`the time "${at}" is not like 2027-01-31T20:15Z`]),
      ...(real && date.getTime() > now ? [`the time ${at} is in the future. It has to be in UTC`] : []),
      ...(ids.length ? [] : ['it names no service']),
      ...unknown.map((id) => `"${id}" is not the id of a service on the public page`),
      ...(text.trim() ? [] : ['the text is empty']),
      ...([...text].length > LONGEST ? [`the text has more than ${LONGEST} characters`] : []),
    ].map((mistake) => `Note ${index + 1}: ${mistake}.`);
  });
}

test('the notes in src/config.ts have no mistake', () => {
  assert.deepEqual(mistakes(configured.notes, configured.services, Date.now()), []);
});

const NOW = Date.parse('2027-01-10T12:00Z') / 1000;
const HOUR = 3600;
const DAY = 86400;
const shop: Service = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/' };
const blog: Service = { id: 'blog', name: 'Blog', url: 'https://blog.example.com/' };

const iso = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(0, 16)}Z`;
const add = (at: number, text: string, ids = ['shop']) => notes.push({ at: iso(at), services: ids, text });
const outage = (service: string, started: number, ended: number | null = null): Outage =>
  ({ service, started, ended, reason: 'No answer', told_down: 1, told_up: 0 });

/** The page with these outages. A service with an open one is down. */
const show = (outages: Outage[], now = NOW) => page({
  services: services.map(({ id }) => {
    const up = outages.some(({ service, ended }) => service === id && ended === null) ? 0 : 1;
    return { id, checked: now, up, reason: up ? '' : 'No answer', ms: 100 };
  }),
  hours: [], days: [], outages,
}, now);

/** Without your own name, description and links from src/config.ts, which may hold any word. */
const main = (html: string) => html.split('<main>')[1]!.split('</main>')[0]!;
const count = (html: string, text: string) => html.split(text).length - 1;
/** The part of the page with this heading, or nothing. */
const part = (html: string, heading: string) =>
  html.split('<section>').find((section) => section.startsWith(`<h2>${heading}</h2>`))?.split('</section>')[0] ?? '';
const PAST = 'Outages in the last 90 days';

beforeEach(() => {
  services.splice(0, services.length, shop, blog);
  maintenance.length = 0;
  notes.length = 0;
});

test('an outage of now with notes stands right below the headline, the newest note first', () => {
  add(NOW - 600, 'Second note.');
  add(NOW - 1800, 'First note.');
  const html = show([outage('shop', NOW - HOUR)]);
  assert.match(html, /<h1>Shop outage<\/h1>/);
  assert.match(html, /<main>\s*<section><h2>Current outage<\/h2>/);
  const top = part(html, 'Current outage');
  assert.match(top, /Shop<\/strong> <span>since 10 Jan, 11:00 UTC.*11:50 UTC<\/time> Second note\..*11:30 UTC<\/time> First note\./s);
  for (const text of ['First note.', 'Second note.']) assert.equal(count(html, text), 1);
  assert.match(part(html, PAST), /Shop<\/strong> <span>since 10 Jan, 11:00 UTC/);
  assert.equal(html.includes('<h2>Notice</h2>'), false);

  notes.reverse();
  assert.equal(show([outage('shop', NOW - HOUR)]), html);
});

test('an outage of now without a note stands only in the list of outages', () => {
  const html = show([outage('shop', NOW - HOUR)]);
  assert.equal(main(html).includes('Current outage'), false);
  assert.match(part(html, PAST), /Shop<\/strong> <span>since/);
});

test('a note from the start of an outage until 24 hours after its end stands below it', () => {
  const started = NOW - 10 * DAY;
  const ended = started + HOUR;
  add(ended + DAY + 60, 'Too late.');
  add(ended + DAY, 'Last minute.');
  add(started, 'First minute.');
  add(started - 60, 'Too early.');
  const html = show([outage('shop', NOW - 5 * DAY, NOW - 5 * DAY + 60), outage('shop', started, ended)]);
  assert.match(part(html, PAST), /for 1 min<\/span><\/li><li><strong>Shop<\/strong> <span>[^<]*for 1 h<\/span>.*Last minute\..*First minute\./s);
  assert.match(html, /<h1>All systems operational<\/h1>/);
  for (const other of ['Too late.', 'Too early.', 'Current outage', 'Notice']) assert.equal(main(html).includes(other), false, other);
});

test('a note without an outage is a notice for 24 hours and leaves the headline alone', () => {
  add(NOW, 'The search is slow.');
  const html = show([outage('blog', NOW - HOUR, NOW - 60)]);
  assert.match(html, /<h1>All systems operational<\/h1>/);
  assert.match(html, /<main>\s*<section><h2>Notice<\/h2>/);
  assert.match(part(html, 'Notice'), /Shop<\/strong>.*12:00 UTC<\/time> The search is slow\./s);
  assert.equal(count(html, 'The search is slow.'), 1);
  assert.ok(show([], NOW + DAY - 1).includes('The search is slow.'));
  assert.equal(show([], NOW + DAY).includes('The search is slow.'), false);
  assert.equal(show([], NOW - 60).includes('The search is slow.'), false);
});

test('a note never turns a red page green', () => {
  add(NOW - 60, 'All is well again.', ['shop', 'blog']);
  const html = show([outage('shop', NOW - HOUR)]);
  assert.match(html, /<header class="intro bad">/);
  assert.match(html, /<h1>Shop outage<\/h1>/);
});

test('a note about two services stands below the outage of each', () => {
  add(NOW - 600, 'Both are affected.', ['shop', 'blog']);
  const both = part(show([outage('shop', NOW - HOUR), outage('blog', NOW - HOUR)]), 'Current outages');
  assert.match(both, /Shop<\/strong>.*Both are affected\..*Blog<\/strong>.*Both are affected\./s);

  const html = show([outage('blog', NOW - HOUR)]);
  assert.equal(count(html, 'Both are affected.'), 1);
  assert.match(part(html, 'Current outage'), /Blog<\/strong>.*Both are affected\./s);

  assert.match(part(show([]), 'Notice'), /<strong>Shop, Blog<\/strong>.*Both are affected\./s);
});

test('a note older than the days of the outages is gone, also below an outage that goes on', () => {
  const first = NOW - (NOW % DAY) - 89 * DAY;
  add(first, 'Still shown.');
  add(first - 60, 'Too old.');
  const html = show([outage('shop', first - DAY)]);
  assert.ok(html.includes('Still shown.'));
  assert.equal(html.includes('Too old.'), false);
});

test('a service that is not public stays off the page, with its notes', () => {
  services.pop();
  add(NOW - 600, 'About the blog.', ['blog']);
  const html = show([outage('blog', NOW - HOUR)]);
  assert.match(html, /<h1>All systems operational<\/h1>/);
  assert.equal(/blog|Notice|Current outage/i.test(main(html)), false);

  // Its outage doesn't hide what is said about a public service either.
  notes[0]!.services = ['blog', 'shop'];
  notes[0]!.text = 'About the shop.';
  assert.match(part(show([outage('blog', NOW - HOUR)]), 'Notice'), /<strong>Shop<\/strong>.*About the shop\./s);
});

test('the text of a note is escaped, and its time and text are in one paragraph', () => {
  add(NOW - 600, 'We are <b>on it</b> & "close".');
  for (const html of [show([outage('shop', NOW - HOUR)]), show([outage('shop', NOW - HOUR, NOW - 60)]), show([])]) {
    assert.ok(html.includes('<p><time datetime="2027-01-10T11:50Z">10 Jan, 11:50 UTC</time> We are &#60;b&#62;on it&#60;/b&#62; &#38; &#34;close&#34;.</p>'));
  }
});

test('each mistake in a note is found before it is live', () => {
  const right: Note = { at: '2027-01-10T11:50Z', services: ['shop'], text: 'x'.repeat(LONGEST) };
  const found = (change: Partial<Note>) => mistakes([right, { ...right, ...change }], services, NOW * 1000);
  assert.deepEqual(found({}), []);
  assert.deepEqual(found({ text: '🔧'.repeat(LONGEST) }), []);
  for (const at of ['', 'yesterday', '2027-01-10', '2027-01-10T11:50', '2027-01-10T25:00Z', '2026-02-30T11:50Z']) {
    assert.deepEqual(found({ at }), [`Note 2: the time "${at}" is not like 2027-01-31T20:15Z.`]);
  }
  assert.match(found({ at: '2027-01-10T12:01Z' }).join(), /^Note 2: the time 2027-01-10T12:01Z is in the future/);
  assert.deepEqual(found({ services: ['shop', 'shpo'] }), ['Note 2: "shpo" is not the id of a service on the public page.']);
  assert.deepEqual(found({ services: [] }), ['Note 2: it names no service.']);
  for (const text of ['', ' \n']) assert.deepEqual(found({ text }), ['Note 2: the text is empty.']);
  assert.deepEqual(found({ text: 'x'.repeat(LONGEST + 1) }), ['Note 2: the text has more than 500 characters.']);
});
