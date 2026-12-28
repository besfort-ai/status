import { address, maintenance, services } from './config.ts';
import { DAY, KEEP_DAYS, type History, type Outage, type Slot } from './store.ts';
import { day, duration, percent, time } from './words.ts';

const LOGO = '<svg class="logo" viewBox="10.25 14.25 43.5 35.5" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18H40V33"/><path d="M50 46H24V31"/></svg>';
/** Without a check for this long the page says so instead of showing old news as current. */
const STALE = 10 * 60;

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const sum = (slots: Slot[], key: 'checks' | 'good') => slots.reduce((total, slot) => total + slot[key], 0);

const uptime = (slots: Slot[]) => percent(sum(slots, 'good'), sum(slots, 'checks'));

/** One bar for each of the last 90 days. */
function bars(slots: Slot[], now: number): string {
  const today = now - (now % DAY);
  const rects = Array.from({ length: KEEP_DAYS }, (_, index) => {
    const at = today - (KEEP_DAYS - 1 - index) * DAY;
    const slot = slots.find((candidate) => candidate.at === at);
    const kind = !slot ? 'none' : slot.good === slot.checks ? 'good' : slot.good / slot.checks >= 0.99 ? 'some' : 'bad';
    const text = slot ? `${day(at)}: ${percent(slot.good, slot.checks)}` : `${day(at)}: no data`;
    return `<rect class="${kind}" x="${index * 5}" width="4" height="30" rx="1.5"><title>${text}</title></rect>`;
  }).join('');
  return `<svg class="bars" viewBox="0 0 449 30" preserveAspectRatio="none" role="img" aria-label="Uptime of the last 90 days: ${uptime(slots)}">${rects}</svg>`;
}

function outageRow({ service, started, ended }: Outage): string {
  const name = services.find(({ id }) => id === service)?.name;
  if (!name) return '';
  const when = ended === null ? `since ${time(started)}` : `${time(started)}, for ${duration(ended - started)}`;
  return `<li><strong>${escape(name)}</strong> <span>${when}</span></li>`;
}

export function page(history: History, now: number): string {
  const nameOf = (id: string) => services.find((service) => service.id === id)?.name;
  const current = maintenance.filter(({ to, services: ids }) => Date.parse(to) > now * 1000 && ids.some(nameOf));
  const working = (id: string) => current.some((item) => item.services.includes(id) && Date.parse(item.from) <= now * 1000);

  const rows = services.map((service) => {
    const last = history.services.find(({ id }) => id === service.id);
    const mine = (slots: Slot[]) => slots.filter((slot) => slot.service === service.id);
    const days = mine(history.days);
    const hours = mine(history.hours);
    const since = (count: number) => days.filter(({ at }) => at > now - (now % DAY) - count * DAY);
    const state = working(service.id) ? 'work' : !last || last.checked < now - STALE ? 'unknown' : last.up ? 'up' : 'down';
    const label = { work: 'Planned maintenance', unknown: 'No current data', up: 'Works', down: 'Down' }[state];
    return { name: service.name, state, html: `<li class="service">
        <div class="head"><h2>${escape(service.name)}</h2><span class="state ${state}">${label}</span></div>
        ${bars(days, now)}
        <dl>
          <div><dt>24 hours</dt><dd>${uptime(hours)}</dd></div>
          <div><dt>7 days</dt><dd>${uptime(since(7))}</dd></div>
          <div><dt>30 days</dt><dd>${uptime(since(30))}</dd></div>
          <div><dt>90 days</dt><dd>${uptime(days)}</dd></div>
        </dl>
      </li>` };
  });

  const count = (state: string) => rows.filter((row) => row.state === state).length;
  const down = count('down');
  const unknown = count('unknown');
  const [tone, heading] =
    down ? ['bad', down === 1 ? `${rows.find(({ state }) => state === 'down')!.name} is down` : down === rows.length ? 'Everything is down' : `${down} services are down`]
    : unknown ? ['wait', unknown === rows.length ? 'No current data' : `No current data for ${unknown === 1 ? 'one service' : `${unknown} services`}`]
    : count('work') ? ['wait', 'Planned maintenance']
    : ['good', 'Everything works'];
  const checked = Math.max(0, ...history.services.filter(({ id }) => nameOf(id)).map(({ checked }) => checked));

  const planned = current.length ? `<section><h2>Planned maintenance</h2><ul class="notes">${current.map(({ from, to, services: ids, text }) =>
    `<li><strong>${escape(ids.map(nameOf).filter(Boolean).join(', '))}</strong> <span>${time(Date.parse(from) / 1000)} to ${time(Date.parse(to) / 1000)}</span><p>${escape(text)}</p></li>`).join('')}</ul></section>` : '';
  const outages = history.outages.map(outageRow).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${heading} · Besfort status</title>
  <meta name="description" content="Shows whether Besfort works, and past outages.">
  <link rel="canonical" href="${address}/">
  <meta name="color-scheme" content="light">
  <meta property="og:title" content="Besfort status">
  <meta property="og:image" content="${address}/og-image.png">
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="intro ${tone}">
    ${LOGO}
    <h1>${heading}</h1>
    <p>${checked ? `Last check: ${time(checked)}` : 'The first check has not run yet.'}</p>
  </header>
  <main>
    ${planned}
    <ul class="services">${rows.map(({ html }) => html).join('')}</ul>
    <section><h2>Outages in the last 90 days</h2>${outages ? `<ul class="notes">${outages}</ul>` : '<p class="quiet">None.</p>'}</section>
  </main>
  <footer><a href="https://besfort.ai">besfort.ai</a><a href="https://besfort.ai/privacy">Privacy</a></footer>
</body>
</html>`;
}
