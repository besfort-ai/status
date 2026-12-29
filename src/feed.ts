import { address, name, type Maintenance, type Note } from './config.ts';
import { escape } from './layout.ts';
import { belongs, currentMaintenance, firstDay, namesOf, publicNotes, written } from './page.ts';
import { DAY, outagesSince, type Span } from './store.ts';
import { duration, time } from './words.ts';

interface Entry {
  /** Never changes, so a reader knows an entry it has seen. */
  id: string;
  title: string;
  /** In seconds. A reader shows an entry again when this changes. */
  updated: number;
  content: string;
}

/** A tag URI, which stays the same wherever the feed is read from. Its date is that of what it names. */
const tag = (at: number, what: string) => `tag:${new URL(address).hostname},${date(at).slice(0, 10)}:${what}`;

const date = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '');

/** XML forbids most control characters and halves of characters, also when they are written as numbers. */
const xml = (text: string) => escape(text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ''));

const line = (note: Note) => `${time(written(note))}: ${note.text}`;

function outageEntry({ service, started, ended }: Span, about: Note[]): Entry {
  return {
    id: tag(started, `outage/${encodeURIComponent(service)}/${started}`),
    title: `${namesOf([service])}: outage${ended === null ? '' : ' ended'}`,
    // Maintenance that was entered late ends an outage where it began, which is a change all the same.
    updated: Math.max(started, ended === null ? 0 : Math.max(ended, started + 1), ...about.map(written)),
    content: [
      ended === null ? `Since ${time(started)}.` : `${time(started)} to ${time(ended)}, for ${duration(ended - started)}.`,
      ...about.map(line),
    ].join('\n\n'),
  };
}

/** What starts at the same time is one entry, so its ID needs nothing that you may correct later. */
function together<T>(items: T[], start: (item: T) => number): [number, T[]][] {
  const groups = new Map<number, T[]>();
  for (const item of items) groups.set(start(item), [...(groups.get(start(item)) ?? []), item]);
  return [...groups];
}

const noteEntry = ([at, list]: [number, Note[]]): Entry => ({
  id: tag(at, `note/${at}`),
  title: `${namesOf(list.flatMap(({ services }) => services))}: notice`,
  updated: at,
  content: list.map(line).join('\n\n'),
});

const from = (item: Maintenance) => Date.parse(item.from) / 1000;

const maintenanceEntry = ([at, list]: [number, Maintenance[]]): Entry => ({
  id: tag(at, `maintenance/${at}`),
  title: `${namesOf(list.flatMap(({ services }) => services))}: planned maintenance`,
  // The time has to stay the same from one reading to the next. Without the time of entry that leaves the start.
  updated: Math.max(...list.map((item) => Date.parse(item.at ?? '') / 1000 || at)),
  content: list.map((item) => `${time(at)} to ${time(Date.parse(item.to) / 1000)}: ${item.text}`).join('\n\n'),
});

/** The outages, notes and planned maintenance of the public page as an Atom feed. */
export async function feed(db: D1Database, now: number): Promise<string> {
  // One day more than is shown: a note can be written up to a day after its outage, and must not stand alone then.
  const outages = (await outagesSince(db, firstDay(now) - DAY)).filter(({ service }) => namesOf([service]));
  const notes = publicNotes(now);
  const entries = [
    ...outages
      .filter(({ ended }) => ended === null || ended >= firstDay(now))
      .map((outage) => outageEntry(outage, notes.filter((note) => belongs(note, outage)))),
    ...together(notes.filter((note) => !outages.some((outage) => belongs(note, outage))), written).map(noteEntry),
    ...together(currentMaintenance(now), from).map(maintenanceEntry),
  ].sort((a, b) => b.updated - a.updated);
  // Maintenance to come can be dated in the future. The feed itself changed no later than now.
  const past = entries.map(({ updated }) => updated).filter((updated) => updated <= now);
  const updated = past.length ? Math.max(...past) : now - (now % DAY);

  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${xml(address)}/feed.xml</id>
  <title>${xml(name)} status</title>
  <updated>${date(updated)}</updated>
  <author><name>${xml(name)}</name></author>
  <link rel="self" type="application/atom+xml" href="${xml(address)}/feed.xml"/>
  <link rel="alternate" type="text/html" href="${xml(address)}/"/>
${entries.map((entry) => `  <entry>
    <id>${xml(entry.id)}</id>
    <title>${xml(entry.title)}</title>
    <updated>${date(entry.updated)}</updated>
    <link rel="alternate" type="text/html" href="${xml(address)}/"/>
    <content type="text">${xml(entry.content)}</content>
  </entry>
`).join('')}</feed>
`;
}
