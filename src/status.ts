import { sum, type State } from './layout.ts';
import { namesOf, overview } from './page.ts';
import type { History } from './store.ts';
import { date, rounded } from './words.ts';

/** The words for a state. Other programs rely on them, and docs/setup.md lists them. */
const WORDS: Record<State, string> = { up: 'operational', down: 'outage', work: 'maintenance', unknown: 'unknown' };

/**
 * What the public page says, as data for another program. It is public, so it must not hold anything the page
 * doesn't show: every field is picked by name.
 */
export function status(history: History, now: number): string {
  const { state, heading, checked, services, maintenance, outages } = overview(history, now);
  return JSON.stringify({
    version: 1,
    status: WORDS[state],
    headline: heading,
    lastCheck: checked ? date(checked) : null,
    services: services.map(({ id, name, state, days }) => {
      const checks = sum(days, 'checks');
      return {
        id,
        name,
        status: WORDS[state],
        uptime90Days: checks ? rounded(sum(days, 'good'), checks) : null,
        uptimeSince: days.length ? date(days[0]!.at).slice(0, 10) : null,
      };
    }),
    outages: outages.filter(({ ended }) => ended === null).map(({ service, started }) => ({ service, started: date(started) })),
    maintenance: maintenance.map(({ from, to, services: ids, text }) => ({
      services: ids.filter((id) => namesOf([id])),
      from: date(Date.parse(from) / 1000),
      to: date(Date.parse(to) / 1000),
      text,
    })),
  });
}

/** The answer when the results can't be read. It says nothing about services or outages. */
export const unknownStatus = () => JSON.stringify({ version: 1, status: 'unknown', headline: 'Status unavailable' });
