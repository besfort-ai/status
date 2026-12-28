import { address, maintenance, type Service } from './config.ts';
import { DAY, type History } from './store.ts';
import { amount, percentUsed, share, type Usage } from './usage.ts';
import { day, duration } from './words.ts';

/** One round every two minutes, as in wrangler.jsonc. */
const ROUND = 120;
/** Up to this many missing rounds a day are normal, for example while a new version starts. */
const SPARE = 15;

/** Start of today when it is Monday after 07:00 UTC, the time for the weekly message. */
export function monday(now: number): number | undefined {
  const date = new Date(now * 1000);
  return date.getUTCDay() === 1 && date.getUTCHours() >= 7 ? now - (now % DAY) : undefined;
}

/** Seconds of planned maintenance for a service between two times. */
const paused = (id: string, from: number, to: number) =>
  maintenance.filter(({ services }) => services.includes(id)).reduce((total, item) =>
    total + Math.max(0, Math.min(to, Date.parse(item.to) / 1000) - Math.max(from, Date.parse(item.from) / 1000)), 0);

/** What the checks saw in the last seven days, or since the first check when that is less. */
export function summary({ days, outages }: History, services: Service[], broken: boolean, now: number, usage?: { items: Usage[] | undefined }): string {
  const today = now - (now % DAY);
  const from = now - 7 * DAY;
  const lines = broken ? ['MORE_SERVICES is not a valid list, so its services are not checked.'] : [];
  let start = today;

  for (const { id, name } of services) {
    const mine = outages.filter(({ service, ended }) => service === id && (ended ?? now) > from);
    if (mine.length) {
      const seconds = mine.reduce((total, { started, ended }) => total + (ended ?? now) - Math.max(started, from), 0);
      const still = mine.some(({ ended }) => ended === null) ? ', still down' : '';
      lines.push(`${name}: down ${mine.length === 1 ? 'once' : `${mine.length} times`}, ${duration(seconds)} in total${still}.`);
    }

    const work = paused(id, from, now);
    if (work) lines.push(`${name}: planned maintenance of ${duration(work)}, not checked.`);

    const slots = days.filter(({ service }) => service === id);
    const first = slots[0]?.at;
    if (first === undefined) {
      lines.push(`${name}: not checked yet.`);
      continue;
    }
    start = Math.min(start, first);
    // The first day began somewhere in the middle, so only the days after it can miss rounds.
    for (let at = Math.max(first + DAY, today - 7 * DAY); at <= today; at += DAY) {
      const end = Math.min(at + DAY, now);
      const missing = (end - at - paused(id, at, end)) / ROUND - (slots.find((slot) => slot.at === at)?.checks ?? 0);
      if (missing > SPARE) lines.push(`${name}: no checks for ${duration(missing * ROUND)} on ${day(at)}.`);
    }
  }

  const most = usage?.items?.reduce((a, b) => (share(b) > share(a) ? b : a));
  if (usage && !most) lines.push('The free amounts at Cloudflare can’t be read.');

  const span = start > from - DAY ? `Since ${day(start)}` : 'Last 7 days';
  const all = services.length === 1 ? 'the check' : `all ${services.length} checks`;
  return [
    ...(lines.length ? [`🟠 ${span}:`, ...lines] : [`🟢 ${span}: ${all} ran, nothing was down.`]),
    ...(most ? [`Free amounts at Cloudflare: ${most.name} is highest, ${percentUsed(most)} (${amount(most)}).`] : []),
    `${address}/checks`,
  ].join('\n');
}
