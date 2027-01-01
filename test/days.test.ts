import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { services } from '../src/config.ts';
import { checksPage } from '../src/checks.ts';
import { page } from '../src/page.ts';
import { DAY, type History, type Slot } from '../src/store.ts';

const NOW = Date.parse('2027-01-10T12:00Z') / 1000;
const TODAY = NOW - (NOW % DAY);
const website = { id: 'website', name: 'Website', url: 'https://www.example.com/' };

beforeEach(() => {
  services.splice(0, services.length, website);
});

/** One day of the website, so many days before today. */
const slot = (ago: number, good = 720, checks = 720): Slot => ({ service: 'website', at: TODAY - ago * DAY, checks, good, ms: good * 100 });
const history = (days: Slot[]): History => ({ services: [{ id: 'website', checked: NOW, up: 1, reason: '', ms: 100 }], hours: [], days, outages: [] });

const publicPage = (days: Slot[], now = NOW) => page(history(days), now);
const allChecks = (days: Slot[], now = NOW) => checksPage({
  history: history(days), messages: [], all: false, services, shown: ['website'], working: [], broken: false, now, zone: 'UTC', version: '',
});
const both = [['the public page', publicPage], ['the page with all checks', allChecks]] as const;

/** The title of the list and its lines, or undefined without a list. */
function list(html: string) {
  const found = html.match(/<\/svg>\s*<p class="ends">.*?<\/p>\s*<details><summary>(.*?)<\/summary><ul role="list">(.*?)<\/ul><\/details>/s);
  return found && { title: found[1], lines: [...found[2]!.matchAll(/<li>(.*?)<\/li>/g)].map((line) => line[1]) };
}

for (const [where, render] of both) {
  // The page with all checks also has a list that opens for the numbers of each service.
  const anyList = where === 'the public page' ? /<details/ : /<summary>Days /;

  test(`${where}: no list without a bad day`, () => {
    assert.doesNotMatch(render([slot(2), slot(1), slot(0)]), anyList);
  });

  test(`${where}: one bad day with its date and uptime`, () => {
    assert.deepEqual(list(render([slot(2), slot(1, 360), slot(0)])), { title: 'Days with failed checks', lines: ['9 Jan: 50.00%'] });
  });

  test(`${where}: many bad days, the newest first`, () => {
    const days = Array.from({ length: 90 }, (_, index) => slot(89 - index, 719));
    const { lines } = list(render(days))!;
    assert.equal(lines.length, 90);
    assert.equal(lines[0], '10 Jan: 99.86%');
    assert.equal(lines[89], '13 Oct: 99.86%');
  });

  test(`${where}: a day without data is named as such`, () => {
    assert.deepEqual(list(render([slot(3), slot(1), slot(0)])), { title: 'Days without data', lines: ['8 Jan: no data'] });
    assert.deepEqual(list(render([slot(3, 0), slot(1), slot(0)])),
      { title: 'Days with failed checks or without data', lines: ['8 Jan: no data', '7 Jan: 0.00%'] });
  });

  test(`${where}: the days before the start are not listed`, () => {
    assert.doesNotMatch(render([slot(1), slot(0)]), anyList);
    assert.deepEqual(list(render([slot(1, 360), slot(0)]))!.lines, ['9 Jan: 50.00%']);
    assert.doesNotMatch(render([]), anyList);
  });

  test(`${where}: today is not missing before its first check is due`, () => {
    assert.doesNotMatch(render([slot(1)], TODAY + 60), anyList);
    assert.deepEqual(list(render([slot(1)]))!.lines, ['10 Jan: no data']);
  });

  test(`${where}: says which end of the bars is today, and keeps the titles`, () => {
    const html = render([slot(0, 360)]);
    assert.match(html, /<\/svg>\s*<p class="ends"><span>90 days ago<\/span><span class="legend">.*?No data<\/span><span>Today<\/span><\/p>/);
    assert.match(html, /<title>10 Jan: 50\.00%<\/title>/);
  });

  test(`${where}: a service name with special characters`, () => {
    services[0] = { ...website, name: `Tom's <"Shop"> & $& more` };
    const html = render([slot(0, 360)]);
    assert.match(html, /<h2>Tom&#39;s &#60;&#34;Shop&#34;&#62; &#38; \$&#38; more<\/h2>/);
    assert.doesNotMatch(html, /<"Shop">/);
    assert.deepEqual(list(html)!.lines, ['10 Jan: 50.00%']);
  });
}

test('the public page gives no response times and no reasons with the days', () => {
  const data = history([slot(0, 360)]);
  data.services[0] = { id: 'website', checked: NOW, up: 0, reason: 'Answered with error 503', ms: 4321 };
  assert.doesNotMatch(page(data, NOW), /503|4321|\d ms\b/);
});
