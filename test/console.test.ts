// The page with all checks as a console: the numbers at the top, the views, and what needs a look.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checksPage } from '../src/checks.ts';
import type { Telemetry } from '../src/telemetry.ts';

const NOW = Date.parse('2027-01-10T12:00:00Z') / 1000;
const services = [{ id: 'website', name: 'Website', url: 'https://example.com/' }];

const page = (telemetry?: Telemetry, up = 1, more: Partial<Parameters<typeof checksPage>[0]> = {}) => checksPage({
  history: { services: [{ id: 'website', checked: NOW - 60, up, ms: 120, reason: up ? '' : 'Error 503' }], hours: [], days: [], outages: [] },
  messages: [], all: false, services, shown: ['website'], working: [], broken: false, now: NOW, zone: 'UTC', version: '', telemetry, ...more,
});

const sent = (changed: Partial<Telemetry> = {}): Telemetry => ({
  received: NOW - 60,
  agents: [
    { id: 'agent-a', state: 'busy', windows: [{ kind: '5h', used: 0.42, resets: NOW + 6120 }, { kind: '7d', used: 0.55, resets: NOW + 3 * 86400 + 3600 }] },
    { id: 'agent-b', state: 'down', windows: [{ kind: '5h', used: 0.99 }] },
  ],
  health: [{ id: 'db', group: 'infra', name: 'Database', state: 'ok' }],
  queue: { ready: 2, inProgress: 1, inReview: 0, blocked: 0, open: 3 },
  ...changed,
});

const calm = (): Telemetry => sent({ agents: [sent().agents[0]!] });
/** The lines about what needs a look, as [tone, view, text]. */
const notes = (html: string) => [...view(html, 'overview').matchAll(/<li class="(bad|warn)"><a href="#tab-(\w+)">(.*?)<\/a>/g)].map(([, ...parts]) => parts);

/** What stands in one view, up to the next one. */
const view = (html: string, name: string) => html.split(`id="tab-${name}"`)[1]!.split('class="panel"')[0]!;
const tile = (html: string, label: string) => html.split(`<h2>${label}</h2>`)[1]!.split('</li>')[0]!;

test('there are five views, each with a link to it, and all of them are readable without scripts', () => {
  const html = page();
  for (const name of ['overview', 'health', 'quotas', 'queue', 'alerts']) {
    assert.ok(html.includes(`href="#tab-${name}"`), name);
    assert.ok(html.includes(`<div class="panel" id="tab-${name}">`), name);
  }
  assert.equal(/ hidden[ >=]/.test(html.split('<main>')[1]!.split('</main>')[0]!), false);
  assert.equal(html.includes('style='), false);
  assert.match(html, /<body class="checks">/);
});

test('the numbers at the top show the fullest window of the agents that are not down', () => {
  const html = page(sent());
  assert.match(tile(html, 'Services'), /1\/1 up.*120 ms/s);
  assert.match(tile(html, '5h window'), /42%.*↻ 1h 42m.*agent-a/s);
  assert.match(tile(html, 'Weekly window'), /55%.*↻ 3d 1h/s);
  assert.match(tile(html, 'Worker pool'), /1 busy.*1 down/s);
  assert.equal(html.includes('<h2>CI / Actions</h2>'), false);
  assert.match(tile(page(sent({ ci: { minutesUsed: 500, minutesLimit: 2000, runnersOnline: 2, runnersBusy: 1 } })), 'CI / Actions'), /25%.*1 of 2 runners busy/s);
});

test('the overview says only what needs a look', () => {
  assert.match(view(page(calm()), 'overview'), /Nothing needs a look/);
  const hot = view(page(sent({
    agents: [{ id: 'agent-a', state: 'limited', windows: [{ kind: '5h', used: 1, resets: NOW + 600 }] }],
    health: [{ id: 'db', group: 'infra', name: 'Database', state: 'warn', detail: 'Slow' }],
  }), 0), 'overview');
  for (const what of [/Website/, /Error 503/, /agent-a.*5h window at 100%/s, /agent-a is limited/, /Database.*Slow/s]) assert.match(hot, what);
  const blocked = view(page(sent({ agents: [{ id: 'agent-a', state: 'idle', windows: [] }], queue: { ready: 0, inProgress: 0, inReview: 0, blocked: 3, open: 3 } })), 'overview');
  assert.match(blocked, /All agents are idle and work is blocked: 3 blocked, none ready/);
});

test('old telemetry is marked and grey, and is not told as news of now', () => {
  const html = page(sent({ received: NOW - 31 * 60, agents: [{ id: 'agent-a', state: 'limited', windows: [{ kind: '5h', used: 1 }] }] }));
  assert.match(view(html, 'overview'), /No telemetry since/);
  assert.equal(view(html, 'overview').includes('is limited'), false);
  assert.match(view(html, 'quotas'), /class="card agent stale".*Old.*class="stale"/s);
});

test('each tile that holds old telemetry is grey and says from when it is', () => {
  const ci = { minutesUsed: 1900, minutesLimit: 2000 };
  const stale = (html: string) => [...html.matchAll(/<li class="kpi([^"]*)"><h2>([^<]*)<\/h2>(.*?)<\/li>/gs)]
    .filter(([, tone, , body]) => tone === ' stale' && body!.includes('Old, from 11:29')).map(([, , label]) => label);
  assert.deepEqual(stale(page(sent({ received: NOW - 31 * 60, ci }))), ['5h window', 'Weekly window', 'Worker pool', 'Queue', 'CI / Actions']);
  assert.deepEqual(stale(page(sent({ ci }))), []);
  // The values and counts in a tile have no colour of their own, so they take this one.
  const style = readFileSync(`${import.meta.dirname}/../public/style.css`, 'utf8');
  assert.match(style, /\.kpi\.stale[^{}]*\{[^}]*color: var\(--mute\)/);
  assert.equal(/\.(value|counts dd) \{[^}]*[ ;]color:/.test(style), false);
});

test('the banner says the day too, as the page can stay open for longer than one', () => {
  assert.match(page(), /Page from <span class="from">10 Jan, 12:00<\/span>, UTC time/);
});

test('the mark on a bar is where even use would be by now', () => {
  const window = (kind: '5h' | '7d', used: number, resets?: number, pace?: number) => view(page(sent({
    agents: [{ id: 'agent-a', state: 'busy', windows: [{ kind, used, ...(resets && { resets }), ...(pace !== undefined && { pace }) }] }],
  })), 'quotas');
  // One of 5 hours is left, and later 126 of 168.
  const late = window('5h', 0.9, NOW + 3600);
  assert.match(late, /class="high" width="90%".*class="mark" x="80%".*10% left, ahead of an even pace<\/p>/s);
  assert.match(window('5h', 0.8, NOW + 3600), /x="80%".*20% left, within an even pace<\/p>/s);
  assert.match(window('7d', 0.3, NOW + 126 * 3600), /x="25%".*70% left, ahead of an even pace<\/p>/s);
  assert.match(window('7d', 0.2, NOW + 126 * 3600, 0.123), /within an even pace, pace 0\.12<\/p>/);
  // Without a reset in the window, nobody knows where even use would be.
  for (const resets of [undefined, NOW - 60, NOW + 6 * 3600]) {
    const html = window('5h', 0.9, resets);
    assert.equal(html.includes('class="mark"') || html.includes('even pace'), false, String(resets));
  }
});

test('old telemetry is not compared with where even use would be now', () => {
  const html = view(page(sent({ received: NOW - 31 * 60 })), 'quotas');
  assert.match(html, /42%.*↻ 1h 42m/s);
  for (const word of ['class="mark"', 'even pace', 'The mark on a bar']) assert.equal(html.includes(word), false, word);
});

test('the overview warns about free amounts, own numbers, dates and CI minutes from their limits on', () => {
  const amount = (name: string, used: number) => ({ id: name, name, used, free: 100 });
  const html = page({ ...calm(), ci: { minutesUsed: 1600, minutesLimit: 2000 } }, 1, {
    usage: { items: [amount('Reads', 49), amount('Writes', 50), amount('Storage', 80)] },
    numbers: { received: NOW - 60, items: [{ name: 'Below', used: 0.79 }, { name: 'Above', used: 0.8 }] },
    expiries: [['Far', '2027-01-25'], ['Close', '2027-01-24'], ['Soon', '2027-01-13'], ['Next', '2027-01-11'], ['Today', '2027-01-10'], ['Past', '2027-01-09']]
      .map(([what, on]) => ({ what: what!, on: on! })),
  });
  assert.deepEqual(notes(html), [
    ['bad', 'queue', 'CI minutes at 80%'],
    ['bad', 'health', 'Storage at 80% of the free amount'],
    ['bad', 'quotas', 'Above at 80%'],
    ['bad', 'health', 'Soon: 3 days left'],
    ['bad', 'health', 'Next: 1 day left'],
    ['bad', 'health', 'Today: runs out today'],
    ['bad', 'health', 'Past: ran out'],
    ['warn', 'health', 'Writes at 50% of the free amount'],
    ['warn', 'health', 'Close: 14 days left'],
  ]);
  assert.deepEqual(notes(page({ ...calm(), ci: { minutesUsed: 1599, minutesLimit: 2000 } })), []);
});

test('the overview says when the free amounts can’t be read or your numbers are old', () => {
  const items = [{ name: 'Above', used: 0.9 }];
  const html = page(calm(), 1, { usage: { items: undefined }, numbers: { received: NOW - 31 * 60, items } });
  assert.deepEqual(notes(html), [
    ['warn', 'health', 'The free amounts at Cloudflare can’t be read'],
    ['warn', 'quotas', 'No update of your numbers since 11:29'],
  ]);
  assert.equal(view(html, 'overview').includes('Nothing needs a look'), false);
  // Nobody asked for the free amounts, and there are no numbers that could be old.
  assert.deepEqual(notes(page(calm(), 1, { numbers: { received: NOW - 31 * 60, items: [] } })), []);
});

test('what can’t be read is not told as if nothing was sent', () => {
  const html = page(undefined, 1, { unread: ['telemetry', 'numbers'] });
  assert.deepEqual(notes(html), [
    ['warn', 'quotas', 'The telemetry can’t be read'],
    ['warn', 'quotas', 'Your numbers can’t be read'],
  ]);
  assert.equal(view(html, 'overview').includes('Nothing needs a look'), false);
  for (const label of ['5h window', 'Weekly window', 'Worker pool', 'Queue']) assert.match(tile(html, label), /–.*Can’t be read/s, label);
  for (const name of ['quotas', 'queue']) assert.match(view(html, name), /The telemetry can’t be read right now\./, name);
  assert.equal(/No telemetry|Nothing was sent/.test(html), false);

  const never = page();
  assert.deepEqual(notes(never), []);
  assert.match(tile(never, 'Queue'), /No telemetry/);
  assert.match(view(never, 'quotas'), /Nothing was sent about agents yet/);
  assert.equal(never.includes('can’t be read'), false);
});

test('the tiles say what is missing in telemetry that did arrive', () => {
  const missing = (html: string, text: string) => ['5h window', 'Weekly window', 'Worker pool', 'Queue'].filter((label) => tile(html, label).includes(`<p class="value">–</p><p class="sub">${text}</p>`));
  const down = ['agent-a', 'agent-b'].map((id) => ({ id, state: 'down' as const, windows: [{ kind: '5h' as const, used: 0.99 }] }));
  const allDown = page(sent({ agents: down }));
  assert.deepEqual(missing(allDown, 'All agents are down'), ['5h window', 'Weekly window']);
  assert.match(tile(allDown, 'Worker pool'), /0<small> of 2 active.*2 down/s);
  assert.deepEqual(notes(allDown).filter(([, , text]) => text!.endsWith('is down')).length, 2);

  const little: Telemetry = { received: NOW - 60, agents: [], health: [] };
  assert.deepEqual(missing(page(little), 'No agents'), ['5h window', 'Weekly window', 'Worker pool']);
  assert.deepEqual(missing(page(little), 'Not sent'), ['Queue']);
  assert.deepEqual(missing(page({ ...little, agents: [{ id: 'agent-a', state: 'busy', windows: [] }] }), 'No window'), ['5h window', 'Weekly window']);
  for (const html of [allDown, page(little)]) assert.equal(html.includes('No telemetry'), false);

  // Old telemetry without them is as old as the rest.
  const old = page({ ...little, received: NOW - 31 * 60 });
  assert.equal([...old.matchAll(/<li class="kpi stale">.*?Old, from 11:29/gs)].length, 4);
});

test('work that is ready counts before work that is blocked', () => {
  const full = [{ kind: '5h' as const, used: 0.1 }, { kind: '7d' as const, used: 0.2 }];
  const at = (ready: number, blocked: number) => page(sent({
    agents: [{ id: 'agent-a', state: 'idle', windows: full }], queue: { ready, inProgress: 0, inReview: 0, blocked, open: ready + blocked },
  }));
  assert.deepEqual(notes(at(2, 1)), [['warn', 'queue', 'An agent is idle while 2 are ready']]);
  assert.match(at(2, 1), /<li class="kpi"><h2>Queue<\/h2>/);
  assert.deepEqual(notes(at(0, 1)), [['bad', 'queue', 'All agents are idle and work is blocked: 1 blocked, none ready']]);
  assert.match(at(0, 1), /<li class="kpi bad"><h2>Queue<\/h2>/);
});

test('the overview tells an idle agent with work ready from an empty queue', () => {
  const full = [{ kind: '5h' as const, used: 0.1 }, { kind: '7d' as const, used: 0.2 }];
  const agent = (id: string, state: 'busy' | 'idle') => ({ id, state, windows: full });
  const queue = (ready: number) => ({ ready, inProgress: 0, inReview: 0, blocked: 0, open: ready });
  const both = [agent('agent-a', 'busy'), agent('agent-b', 'idle')];
  const idle = [agent('agent-a', 'idle'), agent('agent-b', 'idle')];
  assert.deepEqual(notes(page(sent({ agents: both, queue: queue(1) }))), [['warn', 'queue', 'An agent is idle while 1 is ready']]);
  assert.deepEqual(notes(page(sent({ agents: idle, queue: queue(2) }))), [['warn', 'queue', 'An agent is idle while 2 are ready']]);
  assert.deepEqual(notes(page(sent({ agents: both, queue: queue(0) }))), []);
  const empty = page(sent({ agents: idle, queue: queue(0) }));
  assert.deepEqual(notes(empty), [['warn', 'queue', 'All agents are idle and the queue is empty']]);
  assert.match(empty, /<li class="kpi warn"><h2>Queue<\/h2>/);
});

test('the overview warns when a non-down agent is missing a usage window or queue telemetry is missing', () => {
  const both = [{ kind: '5h' as const, used: 0.1 }, { kind: '7d' as const, used: 0.2 }];
  const missing5h = page(sent({ agents: [{ id: 'agent-a', state: 'busy', windows: [{ kind: '7d', used: 0.2 }] }] }));
  assert.deepEqual(notes(missing5h), [['warn', 'quotas', 'agent-a: missing 5h usage window']]);
  const missing7d = page(sent({ agents: [{ id: 'agent-a', state: 'busy', windows: [{ kind: '5h', used: 0.1 }] }] }));
  assert.deepEqual(notes(missing7d), [['warn', 'quotas', 'agent-a: missing weekly usage window']]);
  const missingBoth = page(sent({ agents: [{ id: 'agent-a', state: 'busy', windows: [] }] }));
  assert.deepEqual(notes(missingBoth), [['warn', 'quotas', 'agent-a: missing 5h and weekly usage windows']]);

  const noQueue = page(sent({ agents: [{ id: 'agent-a', state: 'busy', windows: both }], queue: undefined }));
  assert.deepEqual(notes(noQueue), [['warn', 'queue', 'Queue telemetry is missing']]);
  const allDownNoQueue = page(sent({ agents: [{ id: 'agent-a', state: 'down', windows: [] }], queue: undefined }));
  assert.deepEqual(notes(allDownNoQueue), [['bad', 'quotas', 'agent-a is down']]);
  const noAgentsNoQueue = page({ received: NOW - 60, agents: [], health: [] });
  assert.deepEqual(notes(noAgentsNoQueue), []);
  const staleNoQueue = page({ received: NOW - 31 * 60, agents: [{ id: 'agent-a', state: 'busy', windows: [] }], health: [] });
  assert.deepEqual(notes(staleNoQueue), [['warn', 'quotas', 'No telemetry since 11:29']]);
});

test('the overview puts the worst first and ends with the latest alarm', () => {
  const html = page(sent({
    agents: [{ id: 'agent-a', state: 'limited', windows: [{ kind: '5h', used: 0.1 }, { kind: '7d', used: 0.2 }] }],
    health: [
      { id: 'sync', group: 'sync', name: 'Mirror', state: 'warn' },
      { id: 'db', group: 'infra', name: 'Database', state: 'down' },
    ],
  }), 0, { messages: [
    { sent: NOW - 60, kind: 'test', text: 'Only a test', accepted: 1 },
    { sent: NOW - 86400, kind: 'alarm', text: 'Website: <down>', accepted: 1 },
    { sent: NOW - 2 * 86400, kind: 'alarm', text: 'An older one', accepted: 1 },
  ] });
  assert.deepEqual(notes(html).map(([tone, , text]) => [tone, text]), [
    ['bad', 'Website is down: Error 503'], ['bad', 'Database (db): down'], ['bad', 'agent-a is limited'], ['warn', 'Mirror (sync): warning'],
  ]);
  assert.match(view(html, 'overview'), /<h2>Latest alert<\/h2><p class="quiet latest">9 Jan, 12:00 · Website: &#60;down&#62;<\/p>/);
  for (const other of ['Only a test', 'An older one']) assert.equal(view(html, 'overview').includes(other), false, other);
  assert.equal(page().includes('Latest alert'), false);
});

test('the health that was sent stands in one list for each group', () => {
  const html = view(page(sent({ health: [
    { id: 'runner-a', group: 'runner', name: 'Runner A', state: 'down' },
    { id: 'db', group: 'infra', name: 'Database', state: 'ok', ageSec: 120 },
    { id: 'runner-b', group: 'runner', name: 'Runner B', state: 'warn', detail: 'Slow <disk>' },
  ] })), 'health');
  const groups = html.split('<section>').slice(1).map((section) => [
    /<h2>(.*?)<\/h2>/.exec(section)![1], [...section.matchAll(/<h3>(.*?)<\/h3><span class="badge (\w+)">(.*?)</g)].map(([, ...parts]) => parts),
  ]);
  assert.deepEqual(groups.slice(1), [
    ['Infrastructure', [['Database', 'ok', 'OK']]],
    ['Runners', [['Runner A', 'down', 'Down'], ['Runner B', 'warn', 'Warning']]],
  ]);
  assert.match(html, /Database.*Seen 2m before the report.*Runner B.*Slow &#60;disk&#62;/s);
});

test('the view of the queue and CI has the minutes, the reset, the runners and the waiting jobs', () => {
  const ci = (sentCi: Telemetry['ci']) => view(page(sent({ ci: sentCi! })), 'queue').split('<h2>CI and runners</h2>')[1]!;
  const facts = (html: string) => [...html.split('class="facts"')[1]!.matchAll(/<li>(.*?)<\/li>/g)].map(([, text]) => text!);
  const full = ci({ minutesUsed: 1200, minutesLimit: 2000, resetsAt: NOW + 2 * 86400 + 3600, runnersOnline: 3, runnersBusy: 1, queuedJobs: 4 });
  assert.match(full, /<p class="value">60%<\/p><svg[^>]*><rect class="mid" width="60%"/);
  assert.deepEqual(facts(full), ['1200 of 2000 minutes used', '<span class="nowrap">↻ 2d 1h · 12 Jan, 13:00</span>', '1 of 3 runners busy', '4 jobs waiting']);
  const little = ci({ minutesUsed: 30, resetsAt: NOW - 60, runnersOnline: 2 });
  assert.equal(little.includes('class="meter"'), false);
  assert.deepEqual(facts(little), ['30 minutes used', '2 runners online']);
});

test('each agent has both windows with its reset, and CI and the queue have their view', () => {
  const html = page(sent({ queue: { ready: 2, inProgress: 1, inReview: 0, blocked: 0, open: 3, failureRate24h: 0.125 } }));
  assert.match(view(html, 'quotas'), /agent-a.*Busy.*5h.*42%.*↻ 1h 42m · 13:42.*Weekly.*55%/s);
  assert.match(view(html, 'queue'), /Ready.*In progress.*In review.*Blocked.*Failed in 24 h.*12%/s);
});
