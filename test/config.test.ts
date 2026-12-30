import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expiries, maintenance, services, type Expiry, type Maintenance, type Service } from '../src/config.ts';
import { isDay, isTime } from './time.ts';

/** As many as the page can check. */
const MOST = 6;
const LONGEST = 500;
const LONGEST_WHAT = 100;

/** What is wrong with the services, one line for each mistake. */
function serviceMistakes(list: Service[]): string[] {
  return list.flatMap(({ id, name, url, word }, index) => {
    const first = list.findIndex((service) => service.id === id);
    const address = URL.canParse(url) ? new URL(url) : undefined;
    return [
      ...(id ? [] : ['the id is empty. It needs a short one without spaces']),
      ...(/\s/.test(id) ? [`the id "${id}" has spaces. It has to be without them`] : []),
      ...(id && first < index ? [`the id "${id}" is already used by service ${first + 1}. Each service needs its own`] : []),
      ...(name.trim() ? [] : ['the name is empty. It needs the name to show']),
      ...(address ? [] : [`the address "${url}" can’t be read. It has to be like https://shop.example.com/`]),
      ...(address && address.protocol !== 'https:' ? [`the address "${url}" has to start with https://`] : []),
      ...(word !== undefined && !word.trim() ? ['the word is empty. Put in text that the answer has, or leave the word out'] : []),
      ...(index < MOST ? [] : [`there can be at most ${MOST} services, together with those in MORE_SERVICES`]),
    ].map((mistake) => `Service ${index + 1}: ${mistake}.`);
  });
}

/** What is wrong with the planned maintenance, one line for each mistake. */
function maintenanceMistakes(list: Maintenance[], known: Service[]): string[] {
  return list.flatMap((item, index) => {
    const { from, to, at, services: ids, text } = item;
    const length = [...text].length;
    const wrong = Object.entries({ from, to, ...(at === undefined ? {} : { at }) }).filter(([, value]) => !isTime(value));
    // Times in this form sort like the text they are.
    const overlaps = list.slice(0, index).flatMap((other, before) => {
      const both = [...new Set(ids)].filter((id) => other.services.includes(id));
      const meet = [from, to, other.from, other.to].every(isTime) && from < other.to && other.from < to;
      return meet && both.length
        ? [`it overlaps maintenance ${before + 1} for "${both.join('", "')}". Make one entry of them or change the times`] : [];
    });
    return [
      ...wrong.map(([key, value]) => `"${key}" is "${value}". It has to be a time in UTC like 2027-01-31T20:00Z`),
      ...(isTime(from) && isTime(to) && from >= to ? [`the start ${from} has to be before the end ${to}`] : []),
      ...(ids.length ? [] : ['it names no service. It needs the id of one or more']),
      ...[...new Set(ids)].flatMap((id) => [
        ...(known.some((service) => service.id === id) ? [] : [`"${id}" is not the id of a service in src/config.ts. A service that is only in MORE_SERVICES can’t be named here`]),
        ...(ids.indexOf(id) === ids.lastIndexOf(id) ? [] : [`it names "${id}" twice. Once is enough`]),
      ]),
      ...overlaps,
      ...(text.trim() ? [] : ['the text is empty. Say what the work is']),
      ...(length > LONGEST ? [`the text has ${length} characters. It can have at most ${LONGEST}`] : []),
    ].map((mistake) => `Maintenance ${index + 1}: ${mistake}.`);
  });
}

/** What is wrong with the dates that run out, one line for each mistake. A day in the past is not one. */
function expiryMistakes(list: Expiry[]): string[] {
  return list.flatMap(({ what, on }, index) => {
    const length = [...what].length;
    const first = list.findIndex((other) => other.what === what && other.on === on);
    return [
      ...(what.trim() ? [] : ['"what" is empty. Say what runs out']),
      ...(what.includes('\n') ? ['"what" has to be one line'] : []),
      ...(length > LONGEST_WHAT ? [`"what" has ${length} characters. It can have at most ${LONGEST_WHAT}`] : []),
      ...(isDay(on) ? [] : [`"on" is "${on}". It has to be a day like 2027-01-31`]),
      ...(first < index ? [`it is the same as date ${first + 1}. Once is enough`] : []),
    ].map((mistake) => `Date ${index + 1}: ${mistake}.`);
  });
}

test('the dates that run out in src/config.ts have no mistake', () => {
  assert.deepEqual(expiryMistakes(expiries), []);
});

test('the services in src/config.ts have no mistake', () => {
  assert.deepEqual(serviceMistakes(services), []);
});

test('the maintenance in src/config.ts has no mistake', () => {
  assert.deepEqual(maintenanceMistakes(maintenance, services), []);
});

const shop: Service = { id: 'shop', name: 'Shop', url: 'https://shop.example.com/' };
const blog: Service = { id: 'blog', name: 'Blog', url: 'https://blog.example.com/', word: 'Posts' };
const work: Maintenance = { from: '2027-01-31T20:00Z', to: '2027-01-31T22:00Z', services: ['shop'], text: 'New server' };

const ofService = (change: Partial<Service>) => serviceMistakes([blog, { ...shop, ...change }]);
const ofWork = (change: Partial<Maintenance>) => maintenanceMistakes([{ ...work, ...change }], [shop, blog]);
const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...shop, id: `shop-${index}` }));

test('correct services and maintenance have no mistake', () => {
  assert.deepEqual(serviceMistakes([shop, blog]), []);
  assert.deepEqual(ofWork({ services: ['shop', 'blog'], at: '2027-01-28T09:00Z', text: '🔧'.repeat(500) }), []);
});

test('an id used twice', () => {
  assert.deepEqual(ofService({ id: 'blog' }), ['Service 2: the id "blog" is already used by service 1. Each service needs its own.']);
});

test('an id with spaces', () => {
  assert.deepEqual(ofService({ id: 'web shop' }), ['Service 2: the id "web shop" has spaces. It has to be without them.']);
});

test('an empty id', () => {
  assert.deepEqual(ofService({ id: '' }), ['Service 2: the id is empty. It needs a short one without spaces.']);
});

test('a service without a name', () => {
  assert.deepEqual(ofService({ name: ' ' }), ['Service 2: the name is empty. It needs the name to show.']);
});

test('an address that is not https', () => {
  assert.deepEqual(ofService({ url: 'http://shop.example.com/' }),
    ['Service 2: the address "http://shop.example.com/" has to start with https://.']);
});

test('an address that cannot be read', () => {
  assert.deepEqual(ofService({ url: 'shop.example.com' }),
    ['Service 2: the address "shop.example.com" can’t be read. It has to be like https://shop.example.com/.']);
});

test('an empty word', () => {
  assert.deepEqual(ofService({ word: '' }), ['Service 2: the word is empty. Put in text that the answer has, or leave the word out.']);
});

test('more than six services', () => {
  assert.deepEqual(serviceMistakes(many(6)), []);
  assert.deepEqual(serviceMistakes(many(7)),
    ['Service 7: there can be at most 6 services, together with those in MORE_SERVICES.']);
});

test('a start after the end, or at the same time', () => {
  for (const to of ['2027-01-31T19:00Z', work.from]) {
    assert.deepEqual(ofWork({ to }), [`Maintenance 1: the start ${work.from} has to be before the end ${to}.`]);
  }
});

test('a start, end or time of entry that is not valid', () => {
  for (const key of ['from', 'to', 'at'] as const) {
    for (const value of ['', '2027-02-30T20:00Z', '2027-01-31T24:00Z', '2027-01-31T20:00', '2027-01-31T20:00+01:00']) {
      assert.deepEqual(ofWork({ [key]: value }),
        [`Maintenance 1: "${key}" is "${value}". It has to be a time in UTC like 2027-01-31T20:00Z.`]);
    }
  }
});

test('maintenance that names no service', () => {
  assert.deepEqual(ofWork({ services: [] }), ['Maintenance 1: it names no service. It needs the id of one or more.']);
});

test('maintenance with an id that no service has', () => {
  assert.deepEqual(ofWork({ services: ['shop', 'mail'] }),
    ['Maintenance 1: "mail" is not the id of a service in src/config.ts. A service that is only in MORE_SERVICES can’t be named here.']);
});

test('maintenance with an id used twice', () => {
  assert.deepEqual(ofWork({ services: ['shop', 'shop'] }), ['Maintenance 1: it names "shop" twice. Once is enough.']);
});

test('maintenance of one service that overlaps', () => {
  const later = { ...work, from: '2027-01-31T21:00Z', to: '2027-01-31T23:00Z' };
  const overlap = ['Maintenance 2: it overlaps maintenance 1 for "shop". Make one entry of them or change the times.'];
  assert.deepEqual(maintenanceMistakes([work, later], [shop, blog]), overlap);
  assert.deepEqual(maintenanceMistakes([later, work], [shop, blog]), overlap);
  assert.deepEqual(maintenanceMistakes([work, { ...later, services: ['blog'] }], [shop, blog]), []);
  assert.deepEqual(maintenanceMistakes([work, { ...later, from: work.to }], [shop, blog]), []);
});

test('maintenance without text', () => {
  assert.deepEqual(ofWork({ text: ' ' }), ['Maintenance 1: the text is empty. Say what the work is.']);
});

test('maintenance with a text over 500 characters', () => {
  assert.deepEqual(ofWork({ text: 'a'.repeat(501) }), ['Maintenance 1: the text has 501 characters. It can have at most 500.']);
});

const domain: Expiry = { what: 'Domain', on: '2027-01-31' };
const ofExpiry = (change: Partial<Expiry>) => expiryMistakes([{ ...domain, ...change }]);

test('a date that has passed is not a mistake', () => {
  assert.deepEqual(ofExpiry({ on: '2020-02-29' }), []);
});

test('a date that is not a day', () => {
  for (const on of ['', '2027-02-30', '31.01.2027', '2027-1-31', '2027-01-31T00:00Z']) {
    assert.deepEqual(ofExpiry({ on }), [`Date 1: "on" is "${on}". It has to be a day like 2027-01-31.`]);
  }
});

test('a date without a fitting name, and one entered twice', () => {
  assert.deepEqual(ofExpiry({ what: ' ' }), ['Date 1: "what" is empty. Say what runs out.']);
  assert.deepEqual(ofExpiry({ what: 'a\nb' }), ['Date 1: "what" has to be one line.']);
  assert.deepEqual(ofExpiry({ what: 'a'.repeat(101) }), ['Date 1: "what" has 101 characters. It can have at most 100.']);
  assert.deepEqual(expiryMistakes([domain, domain]), ['Date 2: it is the same as date 1. Once is enough.']);
});
