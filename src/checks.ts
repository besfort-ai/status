import { name as owner, type Expiry, type Service } from './config.ts';
import { daysLeft, isExpiry } from './expiry.ts';
import { bars, escape, layout, pill, recent, STALE, stateOf, sum, uptime, type State, type Tone } from './layout.ts';
import { inPercent, OLD, type Item, type Numbers } from './numbers.ts';
import type { History, Kind, Message, Outage, Slot } from './store.ts';
import { isTelemetry } from './telemetry.ts';
import { amount, isUsage, percentUsed, share, type Usage } from './usage.ts';
import { waits, WAYS, waysOf, type Way } from './ways.ts';
import { clockIn, duration, fullDay, timeIn } from './words.ts';

const KINDS: Record<Kind, string> = { alarm: 'Alarm', week: 'Weekly summary', test: 'Test' };

/** This many messages are visible before "Show more". */
const SHOWN = 3;

const response = (slots: Slot[]) => {
  const good = sum(slots, 'good');
  return good ? `${Math.round(sum(slots, 'ms') / good)} ms` : '–';
};

/** The page behind the sign-in: every check with its technical details, and the messages that went out. */
export function checksPage({ history, messages, ways = waysOf({}), all, usage, numbers, expiries = [], services, shown, working, broken, now, zone, version, data }: {
  history: History;
  messages: Message[];
  /** The ways for messages that are set. Only Telegram when left out. */
  ways?: Way[];
  /** Show every message and not only the newest. */
  all: boolean;
  /** How much of the free amounts is used. Left out when nobody asked for it, empty when it can't be read. */
  usage?: { items: Usage[] | undefined } | undefined;
  /** The list you sent. Left out when there is none. */
  numbers?: Numbers | undefined;
  /** The dates you entered. */
  expiries?: Expiry[];
  services: Service[];
  /** Ids of the services on the public page. */
  shown: string[];
  /** Ids of the services in planned maintenance. */
  working: string[];
  /** The list in MORE_SERVICES can't be read. */
  broken: boolean;
  now: number;
  zone: string;
  /** The version of the Worker. */
  version: string;
  /** The results as data for your own script. The page loads that script only when this is given. */
  data?: object;
}): string {
  const time = timeIn(zone);
  const ago = (at: number) => `${duration(now - at)} ago`;

  const rows = services.map(({ id, name, url }) => {
    const last = history.services.find((candidate) => candidate.id === id);
    const mine = (slots: Slot[]) => slots.filter(({ service }) => service === id);
    const days = mine(history.days);
    const spans = [mine(history.hours), recent(days, 7, now), recent(days, 30, now), days];
    const state: State = working.includes(id) ? 'work' : stateOf(last, now);
    const cells = (value: (slots: Slot[]) => string) => spans.map((slots) => `<td>${value(slots)}</td>`).join('');
    const facts = !last ? 'Not checked yet'
      : `${last.up ? `Answered in ${last.ms} ms` : escape(last.reason)}, checked ${time(last.checked)}`;
    return { name, state, html: `<li class="service">
        <div class="head"><h2>${escape(name)}</h2>${pill(state)}</div>
        <p class="facts">${facts}</p>
        <p class="facts"><a href="${escape(url)}">${escape(url.replace(/^https:\/\/|\/$/g, ''))}</a> · ${shown.includes(id) ? 'On the public page' : 'Only on this page'}</p>
        ${bars(days, now)}
        <table>
          <tr><td></td><th scope="col">24 hours</th><th scope="col">7 days</th><th scope="col">30 days</th><th scope="col">90 days</th></tr>
          <tr><th scope="row">Uptime</th>${cells(uptime)}</tr>
          <tr><th scope="row">Response</th>${cells(response)}</tr>
        </table>
      </li>` };
  });

  const checked = Math.max(0, ...history.services.filter(({ id }) => services.some((service) => service.id === id)).map((last) => last.checked));
  const paused = rows.filter(({ state }) => state === 'work');
  const down = rows.filter(({ state }) => state === 'down');
  const unknown = rows.filter(({ state }) => state === 'unknown');
  const [tone, heading]: [Tone, string] =
    !checked ? ['wait', 'No check has run yet']
    : paused.length === rows.length ? ['wait', 'Planned maintenance']
    : checked < now - STALE ? ['bad', 'The checker has stopped']
    : down.length ? ['bad', down.length === 1 ? `${escape(down[0]!.name)} outage` : down.length === rows.length ? 'Major outage' : `Partial outage, ${down.length} of ${rows.length}`]
    : broken ? ['bad', 'Some checks can’t be read']
    : unknown.length ? ['wait', `No recent checks for ${unknown.length} of ${rows.length}`]
    : paused.length ? ['wait', `Planned maintenance for ${paused.length} of ${rows.length}`]
    : ['good', 'All systems operational'];

  const onlyTelegram = ways.every(({ id }) => id === 'telegram');
  const list = (names: string[]) => names.join(' and ');
  const outage = ({ service, started, ended, reason, told_down, told_up }: Outage) => {
    const name = services.find(({ id }) => id === service)?.name ?? service;
    const missing = ways.filter((way) => waits(told_down, way) || (ended !== null && waits(told_up, way))).map(({ name }) => name);
    const alarm = !told_down ? 'Alarm not accepted yet' : ended !== null && !told_up ? 'Alarm accepted, the all-clear not yet'
      : missing.length ? `Alarm accepted, but not yet by ${list(missing)}` : 'Alarm accepted';
    return `<li><strong>${escape(name)}</strong> <span>${time(started)}, ${ended === null ? `for ${duration(now - started)} now` : `for ${duration(ended - started)}`}</span><p>${escape(reason)}. ${alarm}.</p></li>`;
  };
  /** Says which way accepted a message. When there is only Telegram, its name isn't needed. */
  const labels = (state: number) => {
    const label = (good: boolean, by = '') => `<span class="state ${good ? 'up' : 'down'}">${good ? 'Accepted' : 'Not accepted'}${by}</span>`;
    if (!state || (onlyTelegram && state === 1)) return label(!!state);
    return WAYS.filter(({ accepted, missing }) => state & (accepted | missing)).map((way) => label(!!(state & way.accepted), ` by ${way.name}`)).join(' ');
  };
  const message = ({ sent, kind, text, accepted }: Message) =>
    `<li><strong>${KINDS[kind]}</strong> <span>${time(sent)}</span> ${labels(accepted)}<p>${escape(text)}</p></li>`;

  // Whether all are shown is part of the address, so it stays that way when the page loads again.
  const more = messages.length <= SHOWN ? ''
    : all ? '<a href="/checks#messages">Show less</a>' : '<a href="/checks?messages=all#messages">Show more</a>';

  const outages = history.outages.filter((item) => !isUsage(item) && !isExpiry(item) && !isTelemetry(item));
  const amounts = usage && `<section>
      <h2>Free amounts at Cloudflare</h2>
      ${!usage.items ? '<p class="quiet">Can’t be read right now. You get a message once this has lasted an hour.</p>' : `<p class="quiet">You get a message at 50% and at 80%.</p>
      <ul class="amounts" role="list">${usage.items.map((item) => `<li class="head"><span>${item.name}<br><strong>${amount(item)}</strong></span><span class="state ${share(item) >= 80 ? 'down' : share(item) >= 50 ? 'work' : 'up'}">${escape(percentUsed(item))}</span></li>`).join('')}</ul>`}
    </section>`;

  const date = ({ what, on }: Expiry) => {
    const left = daysLeft(on, now);
    const state = left <= 3 ? 'down' : left <= 14 ? 'work' : 'up';
    const words = left < 0 ? 'Ran out' : left === 0 ? 'Today' : left === 1 ? '1 day left' : `${left} days left`;
    return `<li class="head"><span><strong>${escape(what)}</strong><br>${fullDay(Date.parse(on) / 1000)}</span><span class="state ${state}">${words}</span></li>`;
  };
  // Days in this form sort like the text they are.
  const dates = expiries.length ? `<section>
      <h2>Running out</h2>
      <p class="quiet">You get a message 14 days and 3 days before. The days are the ones you entered.</p>
      <ul class="amounts" role="list">${[...expiries].sort((a, b) => a.on.localeCompare(b.on)).map(date).join('')}</ul>
    </section>` : '';

  const old = !!numbers && numbers.received < now - OLD;
  const number = (item: Item) => {
    const percent = inPercent(item);
    const [state, bar] = old ? ['unknown', 'grey'] : percent >= 80 ? ['down', 'bad'] : percent >= 50 ? ['work', 'some'] : ['up', 'good'];
    const resets = item.resets !== undefined && item.resets > now ? `<br>resets ${time(item.resets)}` : '';
    return `<li><div class="head"><span><strong>${escape(item.name)}</strong>${resets}</span><span class="state ${state}">${escape(percentUsed({ used: percent, free: 100 }))}</span></div>
        <svg class="meter" aria-hidden="true"><rect class="${bar}" width="${percent}%" height="100%"/></svg></li>`;
  };
  const yours = numbers?.items.length ? `<section>
      <h2>Your numbers</h2>
      ${old ? `<p class="quiet">Last update ${clockIn(zone, now)(numbers.received)}</p>` : ''}
      <ul class="amounts" role="list">${numbers.items.map(number).join('')}</ul>
    </section>` : '';

  return layout({
    title: `${owner} checks: ${heading}`,
    // public/checks.js keeps an open page up to date. Without scripts the page loads again every minute. That needs
    // the address without #messages, because with it a browser only scrolls there and loads nothing.
    head: `  <noscript><meta http-equiv="refresh" content="60; url=/checks${all ? '?messages=all' : ''}"></noscript>\n  <meta name="robots" content="noindex">
  <meta name="version" content="${escape(version)}">
  <script src="/checks.js" defer></script>${data ? `
  <script src="/checks/extra.js" defer blocking="render"></script>
  <script type="application/json" id="results">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>` : ''}`,
    tone,
    heading,
    intro: `${checked ? `Last check: ${time(checked)}, ${ago(checked)}` : 'The first check runs within a few minutes.'}<br>Page from <span class="from">${time(now)}</span>, ${escape(zone)} time`,
    main: `${broken ? '<section><h2>The list of further checks is not valid</h2><p class="quiet">MORE_SERVICES has to be a JSON list, and each entry needs its own <code>id</code>, a <code>name</code> and a <code>url</code>. Until then only the services on the public page are checked.</p></section>' : ''}
    <ul class="services" role="list">${rows.map(({ html }) => html).join('')}</ul>
    ${dates}
    <section class="messages" id="messages">
      <div class="head"><h2>${onlyTelegram ? 'Messages to your phone' : 'Messages'}</h2><form method="post" action="/checks/test"><button>Send a test</button></form></div>
      <p class="quiet">Accepted means that ${onlyTelegram ? 'Telegram took the message' : 'Telegram took the message, or that your webhook answered without an error'}. A summary comes every Monday. If none came, send a test.</p>
      <p id="test" role="status"></p>
      ${messages.length ? `<ul class="notes" role="list">${messages.slice(0, all ? undefined : SHOWN).map(message).join('')}</ul>` : ''}
      ${more}
    </section>
    ${amounts ?? ''}
    ${yours}
    <section><h2>Outages in the last 90 days</h2>${outages.length ? `<ul class="notes" role="list">${outages.map(outage).join('')}</ul>` : '<p class="quiet">None.</p>'}</section>`,
    footer: '<a href="/">Public page</a>',
  });
}
