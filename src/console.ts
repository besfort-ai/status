// The parts of the page with all checks that sum up: the numbers at the top, what needs a look, and what was
// sent about agents, their health, the queue and CI.
import type { Expiry } from './config.ts';
import { daysLeft } from './expiry.ts';
import { escape, type State } from './layout.ts';
import { inPercent, OLD, type Numbers } from './numbers.ts';
import type { Message, Source } from './store.ts';
import { MANY_FAILURES, type Agent, type Health, type Kind, type Telemetry, type Window } from './telemetry.ts';
import { percentUsed, share, type Usage } from './usage.ts';
import { clockIn, duration } from './words.ts';

const LENGTH: Record<Kind, number> = { '5h': 5 * 3600, '7d': 7 * 86400 };
const WINDOW: Record<Kind, string> = { '5h': '5h', '7d': 'Weekly' };
const STATES: Record<Agent['state'], string> = { busy: 'Busy', idle: 'Idle', limited: 'Limited', down: 'Down' };
const HEALTH: Record<Health['state'], string> = { ok: 'OK', warn: 'Warning', down: 'Down' };
const GROUPS: Record<Health['group'], string> = { infra: 'Infrastructure', pool: 'Worker pool', sync: 'Sync', runner: 'Runners' };

const percent = (used: number) => inPercent({ name: '', used });
const shown = (value: number) => escape(percentUsed({ used: value, free: 100 }));
/** The colour of a meter, by how full it is. */
const level = (value: number) => (value >= 80 ? 'high' : value >= 50 ? 'mid' : 'low');

/** A bar for a share in percent, maybe with a mark where even use would be by now. */
export function meter(value: number, stale = false, mark?: number): string {
  const fill = stale ? 'stale' : level(value);
  return `<svg class="meter" aria-hidden="true"><rect class="${fill}" width="${Math.min(100, value)}%" height="100%"/>${
    mark === undefined ? '' : `<rect class="mark" x="${mark}%" width="2" height="100%"/>`}</svg>`;
}

/** The time until something, in two units. */
function countdown(seconds: number): string {
  const minutes = Math.max(1, Math.floor(seconds / 60));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

const ahead = (window: Window | undefined, now: number) => (window?.resets !== undefined && window.resets > now ? window.resets : undefined);

/** The fullest window of one kind among the agents that are not down. */
function tightest(agents: Agent[], kind: Kind) {
  return agents.filter(({ state }) => state !== 'down')
    .flatMap((agent) => agent.windows.filter((window) => window.kind === kind).map((window) => ({ agent, window })))
    .sort((a, b) => b.window.used - a.window.used)[0];
}

export interface Row { name: string; state: State; ms: number | undefined; why: string }

export function consoleParts({ telemetry, unread, services, expiries, usage, numbers, relay, alert, now, zone }: {
  telemetry: Telemetry | undefined;
  /** What can't be read, so that nobody knows whether something was sent. */
  unread: Source[];
  services: Row[];
  expiries: Expiry[];
  /** The free amounts. Left out when nobody asked for them, without items when they can't be read. */
  usage: { items: Usage[] | undefined } | undefined;
  /** The list you sent. */
  numbers: Numbers | undefined;
  /** Whether the Relay heartbeat still arrives. Left out before the first one. */
  relay?: 'ok' | 'down' | undefined;
  /** The newest alarm message. */
  alert: Message | undefined;
  now: number;
  zone: string;
}) {
  const clock = clockIn(zone, now);
  const stale = !!telemetry && telemetry.received < now - OLD;
  const agents = telemetry?.agents ?? [];
  const queue = telemetry?.queue;
  const ci = telemetry?.ci;
  const idle = agents.length > 0 && agents.every(({ state }) => state === 'idle');
  const stuck = !stale && idle && queue && !queue.ready ? (queue.blocked ? 'bad' : 'warn') : undefined;
  const minutes = ci?.minutesUsed !== undefined && ci.minutesLimit ? (ci.minutesUsed * 100) / ci.minutesLimit : undefined;
  const old = stale ? `<p class="sub">Old, from ${clock(telemetry.received)}</p>` : '';

  // The numbers at the top.
  const tile = (label: string, body: string, tone = '') => `<li class="kpi${tone && ` ${tone}`}"><h2>${label}</h2>${body}</li>`;
  /** A tile without a value. `why` is for telemetry that did arrive, but says nothing about this. */
  const none = (label: string, why: string) => tile(label,
    `<p class="value">–</p><p class="sub">${telemetry ? why : unread.includes('telemetry') ? 'Can’t be read' : 'No telemetry'}</p>${old}`, stale ? 'stale' : '');
  const noWindow = !agents.length ? 'No agents' : agents.every(({ state }) => state === 'down') ? 'All agents are down' : 'No window';
  const up = services.filter(({ state }) => state === 'up').length;
  const times = services.flatMap(({ ms }) => (ms === undefined ? [] : [ms])).sort((a, b) => a - b);
  const median = times.length ? Math.round((times[Math.floor((times.length - 1) / 2)]! + times[Math.floor(times.length / 2)]!) / 2) : undefined;
  const windowTile = (kind: Kind, label: string) => {
    const found = tightest(agents, kind);
    if (!found) return none(label, noWindow);
    const value = percent(found.window.used);
    const resets = ahead(found.window, now);
    return tile(label, `<p class="value">${shown(value)}</p>${meter(value, stale)}<p class="sub">${resets ? `<span class="nowrap">↻ ${countdown(resets - now)}</span> · ` : ''}${escape(found.agent.id)}</p>${old}`,
      stale ? 'stale' : value >= 80 ? 'bad' : '');
  };
  const counts = (Object.keys(STATES) as Agent['state'][])
    .map((state) => [state, agents.filter((agent) => agent.state === state).length] as const).filter(([, count]) => count);
  const pool = !agents.length ? none('Worker pool', 'No agents')
    : tile('Worker pool', `<p class="value">${agents.filter(({ state }) => state === 'busy').length}<small> of ${agents.length} active</small></p>
      <p class="dots" aria-hidden="true">${agents.map(({ state }) => `<span class="dot ${state}"></span>`).join('')}</p>
      <p class="sub">${counts.map(([state, count]) => `<span class="nowrap"><span class="dot ${state}" aria-hidden="true"></span> ${count} ${state}</span>`).join(' ')}</p>${old}`, stale ? 'stale' : '');
  const queued = !queue ? none('Queue', 'Not sent')
    : tile('Queue', `<dl class="counts">${([['Ready', queue.ready], ['In progress', queue.inProgress], ['Review', queue.inReview], ['Blocked', queue.blocked]] as const)
      .map(([name, count]) => `<div><dt>${name}</dt><dd>${count}</dd></div>`).join('')}</dl>${old}`, stale ? 'stale' : stuck ?? '');
  const runners = ci?.runnersOnline === undefined ? ''
    : ci.runnersBusy === undefined ? `${ci.runnersOnline} runners online` : `${ci.runnersBusy} of ${ci.runnersOnline} runners busy`;
  const build = !ci ? '' : tile('CI / Actions', `<p class="value">${minutes === undefined ? '–' : shown(minutes)}<small> of minutes</small></p>${
    minutes === undefined ? '' : meter(minutes, stale)}<p class="sub">${runners}</p>${old}`, stale ? 'stale' : (minutes ?? 0) >= 80 ? 'bad' : '');
  const strip = `<ul class="kpis" role="list">${[
    tile('Services', `<p class="value">${up}/${services.length} up</p><p class="sub">${median === undefined ? 'No response times' : `Median ${median} ms`}</p>`,
      services.some(({ state }) => state === 'down') ? 'bad' : up < services.length ? 'warn' : ''),
    windowTile('5h', '5h window'), windowTile('7d', 'Weekly window'), pool, queued, build,
  ].join('')}</ul>`;

  // What needs a look, the worst first. Each line leads to its view.
  const notes: { tone: 'bad' | 'warn'; tab: string; text: string }[] = [];
  const need = (tone: 'bad' | 'warn', tab: string, text: string) => notes.push({ tone, tab, text });
  for (const { name, state, why } of services) {
    if (state === 'down') need('bad', 'health', `${escape(name)} is down${why && `: ${escape(why)}`}`);
    else if (state !== 'up') need('warn', 'health', `${escape(name)}: ${state === 'work' ? 'planned maintenance' : 'no recent check'}`);
  }
  if (relay === 'down') need('bad', 'health', 'Relay heartbeat has stopped');
  if (unread.includes('telemetry')) need('warn', 'quotas', 'The telemetry can’t be read');
  if (unread.includes('numbers')) need('warn', 'quotas', 'Your numbers can’t be read');
  if (stale) need('warn', 'quotas', `No telemetry since ${clock(telemetry.received)}`);
  else {
    for (const { id, name, state, detail } of telemetry?.health ?? []) {
      if (state !== 'ok') need(state === 'down' ? 'bad' : 'warn', 'health', `${escape(name)} (${escape(id)}): ${HEALTH[state].toLowerCase()}${detail ? `, ${escape(detail)}` : ''}`);
    }
    for (const { id, state, windows } of agents) {
      if (state === 'limited' || state === 'down') need('bad', 'quotas', `${escape(id)} is ${state}`);
      for (const { kind, used } of windows) {
        if (used >= 0.8) need('bad', 'quotas', `${escape(id)}: ${WINDOW[kind].toLowerCase()} window at ${shown(percent(used))}`);
      }
      if (state !== 'down') {
        const missing = (['5h', '7d'] as const).filter((kind) => !windows.some((each) => each.kind === kind));
        if (missing.length) need('warn', 'quotas', `${escape(id)}: missing ${missing.map((kind) => WINDOW[kind].toLowerCase()).join(' and ')} usage ${missing.length === 1 ? 'window' : 'windows'}`);
      }
    }
    if (!queue && agents.some(({ state }) => state !== 'down')) need('warn', 'queue', 'Queue telemetry is missing');
    if (stuck) need(stuck, 'queue', queue!.blocked ? `All agents are idle and work is blocked: ${queue!.blocked} blocked, none ready` : 'All agents are idle and the queue is empty');
    else if (queue?.ready && agents.some(({ state }) => state === 'idle')) need('warn', 'queue', `An agent is idle while ${queue.ready} ${queue.ready === 1 ? 'is' : 'are'} ready`);
    if ((minutes ?? 0) >= 80) need('bad', 'queue', `CI minutes at ${shown(minutes!)}`);
    if (ci?.runnersOnline === 0) need('bad', 'queue', 'No self-hosted runner is online');
    const failed = queue?.failureRate24h;
    if (failed !== undefined && failed >= MANY_FAILURES) need('bad', 'queue', `${shown(percent(failed))} of jobs failed in 24 h`);
  }
  if (usage && !usage.items) need('warn', 'health', 'The free amounts at Cloudflare can’t be read');
  for (const item of usage?.items ?? []) {
    if (share(item) >= 50) need(share(item) >= 80 ? 'bad' : 'warn', 'health', `${item.name} at ${escape(percentUsed(item))} of the free amount`);
  }
  const silent = !!numbers?.items.length && numbers.received < now - OLD;
  if (silent) need('warn', 'quotas', `No update of your numbers since ${clock(numbers.received)}`);
  else for (const item of numbers?.items ?? []) {
    if (item.used >= 0.8) need('bad', 'quotas', `${escape(item.name)} at ${shown(inPercent(item))}`);
  }
  for (const { what, on } of expiries) {
    const left = daysLeft(on, now);
    if (left <= 14) need(left <= 3 ? 'bad' : 'warn', 'health', `${escape(what)}: ${left < 0 ? 'ran out' : left === 0 ? 'runs out today' : `${left} ${left === 1 ? 'day' : 'days'} left`}`);
  }
  notes.sort((a, b) => Number(a.tone === 'warn') - Number(b.tone === 'warn'));
  const fullest = (['5h', '7d'] as const).flatMap((kind) => {
    const found = tightest(agents, kind);
    return found ? [`${WINDOW[kind]} ${shown(percent(found.window.used))} (${escape(found.agent.id)})`] : [];
  });
  const overview = `<section><h2>Needs a look</h2>${notes.length
    ? `<ul class="attention" role="list">${notes.map(({ tone, tab, text }) => `<li class="${tone}"><a href="#tab-${tab}">${text}</a></li>`).join('')}</ul>`
    : '<p class="quiet">Nothing needs a look.</p>'}
      ${fullest.length && !stale ? `<p class="quiet">Tightest windows: ${fullest.join(', ')}</p>` : ''}</section>${
    alert ? `<section><h2>Latest alert</h2><p class="quiet latest">${clock(alert.sent)} · ${escape(alert.text)}</p></section>` : ''}`;

  // Health of what was sent, one card for each entry.
  const health = (Object.keys(GROUPS) as Health['group'][]).map((group) => {
    const items = telemetry?.health.filter((item) => item.group === group) ?? [];
    return items.length ? `<section><h2>${GROUPS[group]}</h2>${old}<ul class="cards" role="list">${items.map(({ name, state, detail, ageSec }) =>
      `<li class="card${stale ? ' stale' : ''}"><div class="head"><h3>${escape(name)}</h3><span class="badge ${state}">${HEALTH[state]}</span></div>${
        detail ? `<p class="sub">${escape(detail)}</p>` : ''}${ageSec === undefined ? '' : `<p class="sub">Seen ${countdown(ageSec)} before the report</p>`}</li>`).join('')}</ul></section>` : '';
  }).join('');

  // One card for each agent, with both windows.
  const window = (kind: Kind, found: Window | undefined) => {
    if (!found) return `<div class="window"><p class="head"><span>${WINDOW[kind]}</span><strong>–</strong></p></div>`;
    const value = percent(found.used);
    const resets = ahead(found, now);
    // Old telemetry would be compared with the even use of now, which says nothing.
    const even = !stale && resets && resets - now <= LENGTH[kind] ? Math.round(100 - ((resets - now) * 100) / LENGTH[kind]) : undefined;
    return `<div class="window"><p class="head"><span>${WINDOW[kind]}</span><strong>${shown(value)}</strong></p>${meter(value, stale, even)}
      <p class="sub">${resets ? `<span class="nowrap">↻ ${countdown(resets - now)} · ${clock(resets)}</span><br>` : ''}${shown(Math.max(0, 100 - value))} left${
      even === undefined ? '' : `, ${value > even ? 'ahead of' : 'within'} an even pace`}${found.pace === undefined ? '' : `, pace ${Number(found.pace.toFixed(2))}`}</p></div>`;
  };
  const quotas = agents.length ? `<section><h2>AI quotas</h2>${stale ? '' : '<p class="quiet">The mark on a bar is where even use would be by now.</p>'}<ul class="cards" role="list">${agents.map(({ id, state, windows }) =>
    `<li class="card agent${stale ? ' stale' : ''}"><div class="head"><h3><span class="dot ${state}" aria-hidden="true"></span> ${escape(id)}</h3><span class="badge ${state}">${STATES[state]}</span></div>${
      stale ? `<p class="sub">Old, from ${clock(telemetry!.received)}</p>` : ''}${(['5h', '7d'] as const).map((kind) => window(kind, windows.find((each) => each.kind === kind))).join('')}</li>`).join('')}</ul></section>` : '';

  const pills = queue ? `<section><h2>Queue</h2>${old}<dl class="counts pills${stale ? ' stale' : ''}">${([
    ['Ready', queue.ready], ['In progress', queue.inProgress], ['In review', queue.inReview], ['Blocked', queue.blocked],
    ['Failed in 24 h', queue.failureRate24h === undefined ? '–' : shown(percent(queue.failureRate24h))],
  ] as const).map(([name, count]) => `<div><dt>${name}</dt><dd>${count}</dd></div>`).join('')}</dl></section>` : '';
  const facts = ci ? [
    ci.minutesUsed === undefined ? '' : `${Math.round(ci.minutesUsed)}${ci.minutesLimit === undefined ? '' : ` of ${Math.round(ci.minutesLimit)}`} minutes used`,
    ci.resetsAt !== undefined && ci.resetsAt > now ? `<span class="nowrap">↻ ${countdown(ci.resetsAt - now)} · ${clock(ci.resetsAt)}</span>` : '',
    runners, ci.queuedJobs === undefined ? '' : `${ci.queuedJobs} jobs waiting`,
  ].filter(Boolean) : [];
  const actions = ci ? `<section><h2>CI and runners</h2>${old}<div class="card${stale ? ' stale' : ''}">${minutes === undefined ? '' : `<p class="value">${shown(minutes)}</p>${meter(minutes, stale)}`}
    <ul class="facts" role="list">${facts.map((fact) => `<li>${fact}</li>`).join('')}</ul></div></section>` : '';

  const blocked = telemetry?.blocked;
  const digest = blocked ? `<section><h2>Blocked work</h2>${old}${blocked.length
    ? `<ul class="notes" role="list">${blocked.map(({ title, url, since }) =>
      `<li><a href="${escape(url)}" rel="noreferrer">${escape(title)}</a>${since === undefined || since > now ? '' : ` <span>for ${duration(now - since)}</span>`}</li>`).join('')}</ul>`
    : '<p class="quiet">Nothing is blocked.</p>'}</section>` : '';

  return { strip, overview, health, quotas, queue: pills + digest + actions };
}
