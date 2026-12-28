import { DAY, KEEP_DAYS, type Last, type Slot } from './store.ts';
import { day, percent } from './words.ts';

const LOGO = '<svg class="logo" viewBox="10.25 14.25 43.5 35.5" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18H40V33"/><path d="M50 46H24V31"/></svg>';
/** Without a check for this long the pages say so instead of showing old news as current. */
export const STALE = 10 * 60;

export type State = 'up' | 'down' | 'work' | 'unknown';
export type Tone = 'good' | 'wait' | 'bad';

const LABELS: Record<State, string> = { work: 'Planned maintenance', unknown: 'No current data', up: 'Works', down: 'Down' };

export const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

export const sum = (slots: Slot[], key: 'checks' | 'good' | 'ms') => slots.reduce((total, slot) => total + slot[key], 0);

export const uptime = (slots: Slot[]) => percent(sum(slots, 'good'), sum(slots, 'checks'));

/** The days of the last `count` days, today included. */
export const recent = (days: Slot[], count: number, now: number) =>
  days.filter(({ at }) => at > now - (now % DAY) - count * DAY);

export const stateOf = (last: Last | undefined, now: number): State =>
  !last || last.checked < now - STALE ? 'unknown' : last.up ? 'up' : 'down';

export const pill = (state: State) => `<span class="state ${state}">${LABELS[state]}</span>`;

/** One bar for each of the last 90 days. */
export function bars(slots: Slot[], now: number): string {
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

/** Everything around the content that both pages share. */
export function layout({ title, head, tone, heading, intro, main, footer }: {
  title: string; head: string; tone: Tone; heading: string; intro: string; main: string; footer: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="color-scheme" content="light">
${head}
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="preload" href="/fonts/inter-display-600.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="intro ${tone}">
    ${LOGO}
    <h1>${heading}</h1>
    <p>${intro}</p>
  </header>
  <main>
    ${main}
  </main>
  <footer>${footer}</footer>
</body>
</html>`;
}
