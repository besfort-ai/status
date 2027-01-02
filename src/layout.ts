import { logo } from './logo.ts';
import { DAY, KEEP_DAYS, type Last, type Slot } from './store.ts';
import { themeScript, themeSwitch } from './theme.ts';
import { day, uptimePercent } from './words.ts';

/** Without a check for this long the pages say so instead of showing old news as current. */
export const STALE = 10 * 60;

export type State = 'up' | 'down' | 'work' | 'unknown';
export type Tone = 'good' | 'wait' | 'bad';

const LABELS: Record<State, string> = { work: 'Maintenance', unknown: 'No recent checks', up: 'Operational', down: 'Outage' };

export const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

export const sum = (slots: Slot[], key: 'checks' | 'good' | 'ms') => slots.reduce((total, slot) => total + slot[key], 0);

export const uptime = (slots: Slot[]) => uptimePercent(sum(slots, 'good'), sum(slots, 'checks'));

/** The days of the last `count` days, today included. */
export const recent = (days: Slot[], count: number, now: number) =>
  days.filter(({ at }) => at > now - (now % DAY) - count * DAY);

export const stateOf = (last: Last | undefined, now: number): State =>
  !last || last.checked < now - STALE ? 'unknown' : last.up ? 'up' : 'down';

export const pill = (state: State) => `<span class="state ${state}">${LABELS[state]}</span>`;

/**
 * The days that weren't perfect as a list that opens, because the titles of the bars show only with a mouse.
 * The days before the first one with data are not missing: the service wasn't checked yet.
 */
function badDays(days: { at: number; slot: Slot | undefined; text: string }[], now: number): string {
  const first = days.findIndex(({ slot }) => slot);
  // Just after midnight the first check of the day can still be on its way.
  const bad = (first < 0 ? [] : days.slice(first))
    .filter(({ at, slot }) => (slot ? slot.good < slot.checks : now >= at + STALE))
    .reverse();
  if (!bad.length) return '';
  const failed = bad.some(({ slot }) => slot);
  const missing = bad.some(({ slot }) => !slot);
  const title = !missing ? 'Days with failed checks' : failed ? 'Days with failed checks or without data' : 'Days without data';
  return `<details><summary>${title}</summary><ul role="list">${bad.map(({ text }) => `<li>${text}</li>`).join('')}</ul></details>`;
}

/** One bar for each of the last 90 days, which end of them is today, and the days that weren't perfect. */
export function bars(slots: Slot[], now: number): string {
  const today = now - (now % DAY);
  const days = Array.from({ length: KEEP_DAYS }, (_, index) => {
    const at = today - (KEEP_DAYS - 1 - index) * DAY;
    const slot = slots.find((candidate) => candidate.at === at);
    const text = slot ? `${day(at)}: ${uptimePercent(slot.good, slot.checks)}` : `${day(at)}: no data`;
    return { at, slot, text };
  });
  // Places and widths are shares of the whole, so the bars fill any width and the corners stay round.
  const percent = (units: number) => `${((units * 100) / (KEEP_DAYS * 5)).toFixed(3)}%`;
  const rects = days.map(({ slot, text }, index) => {
    const kind = !slot ? 'none' : slot.good === slot.checks ? 'good' : slot.good / slot.checks >= 0.99 ? 'some' : 'bad';
    return `<rect class="${kind}" x="${percent(index * 5)}" width="${percent(4)}" height="100%" rx="1.5"><title>${text}</title></rect>`;
  }).join('');
  return `<svg class="bars" role="img" aria-label="Uptime of the last 90 days: ${uptime(slots)}">${rects}</svg>
        <p class="ends"><span>90 days ago</span><span class="legend"><span class="swatch none" aria-hidden="true"></span>No data</span><span>Today</span></p>
        ${badDays(days, now)}`;
}

/** Everything around the content that both pages share. */
export function layout({ title, head, tone, heading, intro, note, main, footer, kind, style }: {
  title: string; head: string; tone: Tone; heading: string; intro: string; note?: string; main: string; footer: string;
  /** A class for the body, for a page with a layout of its own. */
  kind?: string;
  /** The address of a further style sheet for such a page. */
  style?: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="color-scheme" content="light dark">
  <script>${themeScript}</script>
${head}
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="preload" href="/fonts/inter-display-600.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/style.css">${style ? `\n  <link rel="stylesheet" href="${style}">` : ''}
</head>
<body${kind ? ` class="${kind}"` : ''}>
  <header class="intro ${tone}">
    <div class="brand">${logo}<span class="wordmark">Besfort Status</span></div>
    <h1>${heading}</h1>
    <p>${intro}</p>${note ? `\n    <p class="recovered">${note}</p>` : ''}
  </header>
  <main>
    ${main}
  </main>
  <footer>${footer}${themeSwitch}<p class="note">© ${new Date().getUTCFullYear()} Besfort · <a href="https://besfort.ai/terms">Terms</a> · All product names and trademarks belong to their owners. Besfort is independent and not affiliated with, endorsed by or sponsored by any company mentioned here.</p></footer>
</body>
</html>`;
}
