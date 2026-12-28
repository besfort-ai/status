import { address, description, links, maintenance, name, services } from './config.ts';
import { bars, escape, layout, pill, stateOf, uptime, type State, type Tone } from './layout.ts';
import { DAY, KEEP_DAYS, type History, type Outage, type Slot } from './store.ts';
import { day, duration, time } from './words.ts';

const span = (days: Slot[], now: number) =>
  days[0]!.at > now - (now % DAY) - (KEEP_DAYS - 1) * DAY ? `since ${day(days[0]!.at)}` : 'in the last 90 days';

function outageRow({ service, started, ended }: Outage): string {
  const found = services.find(({ id }) => id === service);
  if (!found) return '';
  const when = ended === null ? `since ${time(started)}` : `${time(started)}, for ${duration(ended - started)}`;
  return `<li><strong>${escape(found.name)}</strong> <span>${when}</span></li>`;
}

const footer = Object.entries(links).map(([text, url]) => `<a href="${escape(url)}">${escape(text)}</a>`).join('');

/** The page for when the results can't be read. */
export const unavailable = () => layout({
  title: `Status unavailable · ${escape(name)} status`,
  head: '  <meta name="robots" content="noindex">',
  tone: 'wait',
  heading: 'Status unavailable',
  intro: 'The status can’t be shown right now. Please try again in a few minutes.',
  main: '',
  footer,
});

export function page(history: History, now: number): string {
  const nameOf = (id: string) => services.find((service) => service.id === id)?.name;
  const current = maintenance.filter(({ to, services: ids }) => Date.parse(to) > now * 1000 && ids.some(nameOf));
  const working = (id: string) => current.some((item) => item.services.includes(id) && Date.parse(item.from) <= now * 1000);

  const rows = services.map((service) => {
    const last = history.services.find(({ id }) => id === service.id);
    const days = history.days.filter((slot) => slot.service === service.id);
    const state = working(service.id) ? 'work' : stateOf(last, now);
    return { name: service.name, state, html: `<li class="service">
        <div class="head"><h2>${escape(service.name)}</h2>${pill(state)}</div>
        ${bars(days, now)}
        ${days.length ? `<p class="facts">Uptime ${span(days, now)}: <strong>${uptime(days)}</strong></p>` : ''}
      </li>` };
  });

  const count = (state: State) => rows.filter((row) => row.state === state).length;
  const down = count('down');
  const unknown = count('unknown');
  const [tone, heading]: [Tone, string] =
    down ? ['bad', down === 1 ? `${escape(rows.find(({ state }) => state === 'down')!.name)} outage` : down === rows.length ? 'Major outage' : 'Partial outage']
    : unknown ? ['wait', unknown === rows.length ? 'No recent checks' : `No recent checks for ${unknown === 1 ? 'one service' : `${unknown} services`}`]
    : count('work') ? ['wait', 'Planned maintenance']
    : ['good', 'All systems operational'];
  const checked = Math.max(0, ...history.services.filter(({ id }) => nameOf(id)).map(({ checked }) => checked));

  const planned = current.length ? `<section><h2>Planned maintenance</h2><ul class="notes" role="list">${current.map(({ from, to, services: ids, text }) =>
    `<li><strong>${escape(ids.map(nameOf).filter(Boolean).join(', '))}</strong> <span>${time(Date.parse(from) / 1000)} to ${time(Date.parse(to) / 1000)}</span><p>${escape(text)}</p></li>`).join('')}</ul></section>` : '';
  const outages = history.outages.map(outageRow).join('');

  return layout({
    title: `${heading} · ${escape(name)} status`,
    head: `  <meta name="description" content="${escape(description)}">
  <link rel="canonical" href="${address}/">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${escape(name)}">
  <meta property="og:title" content="${escape(name)} status">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:url" content="${address}/">
  <meta property="og:image" content="${address}/preview-3.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escape(`${name} status: ${description}`)}">
  <meta name="twitter:card" content="summary_large_image">`,
    tone,
    heading,
    intro: checked ? `Last check: ${time(checked)}` : 'The first check has not run yet.',
    main: `${planned}
    <ul class="services" role="list">${rows.map(({ html }) => html).join('')}</ul>
    <section><h2>Outages in the last 90 days</h2>${outages ? `<ul class="notes" role="list">${outages}</ul>` : '<p class="quiet">None.</p>'}</section>`,
    footer,
  });
}
