import { address, description, links, maintenance, name, notes, services, type Note } from './config.ts';
import { bars, escape, layout, pill, stateOf, uptime, type State, type Tone } from './layout.ts';
import { DAY, KEEP_DAYS, type History, type Outage, type Slot, type Span } from './store.ts';
import { day, duration, time } from './words.ts';

/** Start of the first of the 90 days. */
export const firstDay = (now: number) => now - (now % DAY) - (KEEP_DAYS - 1) * DAY;

const span = (days: Slot[], now: number) =>
  days[0]!.at > firstDay(now) ? `since ${day(days[0]!.at)}` : 'in the last 90 days';

/** The names of the public services among these ids, not yet escaped. */
export const namesOf = (ids: string[]) => services.filter(({ id }) => ids.includes(id)).map((service) => service.name).join(', ');

export const written = ({ at }: Note) => Date.parse(at) / 1000;

/** Time and text are one paragraph, so a screen reader reads them together. */
const noteText = (note: Note) =>
  `<p><time datetime="${escape(note.at)}">${time(written(note))}</time> ${escape(note.text)}</p>`;

/** A note belongs to an outage of its service from the start until 24 hours after the end. */
export const belongs = (note: Note, { service, started, ended }: Span) =>
  note.services.includes(service) && written(note) >= started && (ended === null || written(note) <= ended + DAY);

function outageRow({ service, started, ended }: Outage, about: Note[]): string {
  const when = ended === null ? `<span class="dur">since ${time(started)}</span>` : `${time(started)}, <span class="dur">for ${duration(ended - started)}</span>`;
  return `<li><strong>${escape(namesOf([service]))}</strong> <span>${when}</span>${about.map(noteText).join('')}</li>`;
}

const section = (title: string, rows: string[]) =>
  `<section><h2>${title}</h2>${rows.length ? `<ul class="notes" role="list">${rows.join('')}</ul>` : '<p class="quiet">None.</p>'}</section>`;

const footer = Object.entries(links).map(([text, url]) => `<a href="${escape(url)}">${escape(text)}</a>`).join('');

/** The page for when the results can't be read. */
export const unavailable = () => layout({
  title: `${escape(name)} status: Status unavailable`,
  head: '  <meta name="robots" content="noindex">',
  tone: 'wait',
  heading: 'Status unavailable',
  intro: 'The status can’t be shown right now. Please try again in a few minutes.',
  main: '',
  footer,
});

/** Maintenance of public services that is planned or going on. */
export const currentMaintenance = (now: number) =>
  maintenance.filter(({ to, services: ids }) => Date.parse(to) > now * 1000 && namesOf(ids));

/** The notes about public services of the last 90 days, the newest first. */
export const publicNotes = (now: number) => notes
  .filter((note) => written(note) >= firstDay(now) && written(note) <= now && namesOf(note.services))
  .sort((a, b) => written(b) - written(a));

/** What the public page says about now. The page and \`/status.json\` are both made from this. The texts are not yet escaped. */
export function overview(history: History, now: number) {
  const current = currentMaintenance(now);
  const working = (id: string) => current.some((item) => item.services.includes(id) && Date.parse(item.from) <= now * 1000);

  const rows = services.map(({ id, name }) => {
    const last = history.services.find((candidate) => candidate.id === id);
    const days = history.days.filter((slot) => slot.service === id);
    const state: State = working(id) ? 'work' : stateOf(last, now);
    return { id, name, state, days };
  });

  const count = (state: State) => rows.filter((row) => row.state === state).length;
  const down = count('down');
  const unknown = count('unknown');
  const [state, tone, heading]: [State, Tone, string] =
    down ? ['down', 'bad', down === 1 ? `${rows.find((row) => row.state === 'down')!.name} outage` : down === rows.length ? 'Major outage' : 'Partial outage']
    : unknown ? ['unknown', 'wait', unknown === rows.length ? 'No recent checks' : `No recent checks for ${unknown === 1 ? 'one service' : `${unknown} services`}`]
    : count('work') ? ['work', 'wait', 'Planned maintenance']
    : ['up', 'good', 'All systems operational'];

  return {
    state,
    tone,
    heading,
    /** Time of the last check of a public service, or 0 before the first one. */
    checked: Math.max(0, ...history.services.filter(({ id }) => namesOf([id])).map(({ checked }) => checked)),
    services: rows,
    maintenance: current,
    outages: history.outages.filter(({ service }) => namesOf([service])),
  };
}

export function page(history: History, now: number): string {
  const { tone, heading: title, checked, services: rows, maintenance: current, outages } = overview(history, now);
  const heading = escape(title);
  const nameOf = (id: string) => services.find((service) => service.id === id)?.name;

  const items = rows.map(({ name, state, days }) => `<li class="service">
        <div class="head"><h2>${escape(name)}</h2>${pill(state)}</div>
        ${bars(days, now)}
        ${days.length ? `<p class="facts">Uptime ${span(days, now)}: <strong>${uptime(days)}</strong></p>` : ''}
      </li>`);

  const planned = current.length ? `<section><h2>Planned maintenance</h2><ul class="notes" role="list">${current.map(({ from, to, services: ids, text }) =>
    `<li><strong>${escape(ids.map(nameOf).filter(Boolean).join(', '))}</strong> <span>${time(Date.parse(from) / 1000)} to ${time(Date.parse(to) / 1000)}</span><p>${escape(text)}</p></li>`).join('')}</ul></section>` : '';

  const known = publicNotes(now);
  const about = (outage: Outage) => known.filter((note) => belongs(note, outage));
  // An outage of now has its notes at the top. In the list of all outages it stands without them.
  const ongoing = outages.filter((outage) => outage.ended === null && about(outage).length);
  const notices = known.filter((note) => written(note) > now - DAY && !outages.some((outage) => belongs(note, outage)));
  const top = [
    ongoing.length ? section(ongoing.length === 1 ? 'Current outage' : 'Current outages', ongoing.map((outage) => outageRow(outage, about(outage)))) : '',
    notices.length ? section('Notice', notices.map((note) => `<li><strong>${escape(namesOf(note.services))}</strong>${noteText(note)}</li>`)) : '',
  ].join('');

  const todayStart = now - (now % DAY);
  const recoveredToday = title === 'All systems operational'
    ? outages.find((o) => o.ended !== null && o.ended >= todayStart)
    : undefined;
  const introText = checked ? `Last check: ${time(checked)}` : 'The first check has not run yet.';
  const recoveredNote = recoveredToday ? `Recovered · ${duration(recoveredToday.ended! - recoveredToday.started)} outage earlier today` : '';

  return layout({
    title: `${escape(name)} status: ${heading}`,
    head: `  <meta name="description" content="${escape(description)}">
  <link rel="canonical" href="${address}/">
  <link rel="alternate" type="application/atom+xml" title="${escape(name)} status" href="${address}/feed.xml">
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
    intro: introText,
    note: recoveredNote,
    main: `${top}${planned}
    <ul class="services" role="list">${items.join('')}</ul>
    ${section('Outages in the last 90 days', outages.map((outage) => outageRow(outage, outage.ended === null ? [] : about(outage))))}`,
    footer: `<a href="/feed.xml">RSS / Atom</a><a href="/status.json">JSON</a>${footer}`,
  });
}
