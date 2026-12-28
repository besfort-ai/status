import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { maintenance, services } from '../src/config.ts';
import { planned, run, type Env } from '../src/index.ts';
import { page } from '../src/page.ts';
import { read } from '../src/store.ts';
import { percent } from '../src/words.ts';
import { database } from './d1.ts';

const START = Date.parse('2027-01-10T12:00Z') / 1000;
const website = services[0]!;
const shop = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/', word: 'Basket' };

let env: Env;
let answers: Record<string, () => Response>;
let requests: string[];
let sent: string[];
let phone: boolean;

const good = (word = '') => () => new Response(`<p>${word}</p>`);
const round = (minutes: number) => run(env, START + minutes * 60, 0);

beforeEach(() => {
  env = { DB: database(), TELEGRAM_TOKEN: 'token', TELEGRAM_CHAT: '1' };
  services.splice(0, services.length, website);
  answers = { [website.url]: good(website.word), [shop.url]: good(shop.word) };
  requests = [];
  sent = [];
  phone = true;
  maintenance.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('https://api.telegram.org/')) {
      if (!phone) return new Response('', { status: 500 });
      sent.push(JSON.parse(String(init?.body)).text);
      return new Response('{}');
    }
    requests.push(url);
    return answers[url]!();
  }) as typeof fetch;
});

test('says nothing while everything works', async () => {
  await round(0);
  await round(2);
  assert.deepEqual(sent, []);
  const html = page(await read(env.DB, START + 150), START + 150);
  assert.match(html, /Everything works/);
  assert.match(html, /100%/);
});

test('one lost request is not an outage', async () => {
  let first = true;
  answers[website.url] = () => {
    if (!first) return good(website.word)();
    first = false;
    throw new TypeError('lost');
  };
  await round(0);
  assert.deepEqual(sent, []);
  assert.equal(requests.filter((url) => url === website.url).length, 2);
});

test('one message when it goes down, none while it stays down, one when it is back', async () => {
  answers[website.url] = () => new Response('', { status: 503 });
  await round(0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Website: down since 10 Jan.*Answered with error 503\./);
  await round(2);
  await round(4);
  assert.equal(sent.length, 1);
  assert.match(page(await read(env.DB, START + 250), START + 250), /Website is down/);

  answers[website.url] = good(website.word);
  await round(6);
  await round(8);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /Website: back after 6 min\./);
  const { outages } = await read(env.DB, START + 480);
  assert.equal(outages.length, 1);
  assert.equal(outages[0]!.ended, START + 360);
});

test('an answer without the word is down', async () => {
  answers[website.url] = good('something else');
  await round(0);
  assert.match(sent[0]!, /wrong content/);
});

test('several services go into one message', async () => {
  services.push(shop);
  for (const { url } of services) answers[url] = () => { throw new TypeError('gone'); };
  await round(0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.match(/: down since/g)!.length, services.length);
  assert.match(page(await read(env.DB, START), START), /Everything is down/);
});

test('an alarm that did not go out is sent with the next round', async () => {
  phone = false;
  answers[website.url] = () => new Response('', { status: 500 });
  await round(0);
  assert.deepEqual(sent, []);
  phone = true;
  await round(2);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /: down since/);
});

test('planned maintenance raises no alarm and does not count', async () => {
  maintenance.push({ from: '2027-01-10T11:00Z', to: '2027-01-10T13:00Z', services: ['website'], text: 'Moving <house>' });
  answers[website.url] = () => new Response('', { status: 500 });
  await round(0);
  assert.deepEqual(sent, []);
  const history = await read(env.DB, START);
  assert.equal(history.days.some(({ service }) => service === 'website'), false);
  const html = page(history, START);
  assert.match(html, /Planned maintenance/);
  assert.match(html, /Moving &#60;house&#62;/);
  assert.equal(planned('website', START + 3600), false);
});

test('old checks do not look current', async () => {
  await round(0);
  assert.match(page(await read(env.DB, START + 3600), START + 3600), /No current data/);
});

test('one service without data does not hide the others', async () => {
  await round(0);
  services.push(shop);
  assert.match(page(await read(env.DB, START), START), /No current data for one service/);
});

test('uptime is rounded down to two digits', () => {
  assert.equal(percent(57, 100), '57%');
  assert.equal(percent(99_999, 100_000), '99.99%');
});

test('uptime counts every period on its own', async () => {
  answers[website.url] = () => new Response('', { status: 500 });
  await run(env, START - 10 * 86400, 0);
  answers[website.url] = good(website.word);
  await round(0);
  const html = page(await read(env.DB, START), START);
  const [first] = html.split('</dl>');
  assert.match(first!, /7 days<\/dt><dd>100%/);
  assert.match(first!, /30 days<\/dt><dd>50%/);
  assert.match(first!, /90 days<\/dt><dd>50%/);
});

test('data older than 90 days is deleted', async () => {
  await run(env, START - 120 * 86400, 0);
  await run(env, Date.parse('2027-01-10T00:00Z') / 1000, 0);
  const { results } = await env.DB.prepare('SELECT DISTINCT day FROM days').all();
  assert.equal(results.length, 1);
});

test('a service in MORE_SERVICES raises an alarm and stays off the page', async () => {
  env.MORE_SERVICES = JSON.stringify([shop]);
  maintenance.push({ from: '2027-01-11T11:00Z', to: '2027-01-11T13:00Z', services: ['shop'], text: 'New shelves' });
  answers[shop.url] = () => new Response('', { status: 503 });
  await round(0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Shop: down since/);
  const html = page(await read(env.DB, START), START);
  assert.match(html, /Everything works/);
  assert.equal(/shop|shelves/i.test(html), false);
});

test('the website is still checked when MORE_SERVICES is broken', async () => {
  env.MORE_SERVICES = '[{';
  answers[website.url] = () => new Response('', { status: 503 });
  await round(0);
  assert.match(sent[0]!, /Website: down since/);
});

test('the page shows results only, no settings and no reasons', async () => {
  env.TELEGRAM_TOKEN = 'secret-token';
  answers[website.url] = () => new Response('internal details', { status: 500 });
  await round(0);
  const html = page(await read(env.DB, START), START);
  for (const hidden of ['secret-token', 'internal details', 'TELEGRAM', 'error 500']) {
    assert.equal(html.includes(hidden), false, hidden);
  }
});
