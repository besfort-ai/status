const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const format = (timeZone: string) => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone,
});
const utc = format('UTC');

export const time = (seconds: number) => `${utc.format(seconds * 1000)} UTC`;
/** The time in one time zone, without its name. */
export function timeIn(timeZone: string): (seconds: number) => string {
  const local = format(timeZone);
  return (seconds) => local.format(seconds * 1000);
}
/** The time of day in one time zone, with the date when it isn't the same day as `now`. */
export function clockIn(timeZone: string, now: number): (seconds: number) => string {
  const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeZone });
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone });
  return (seconds) => (date.format(seconds * 1000) === date.format(now * 1000) ? clock.format(seconds * 1000) : timeIn(timeZone)(seconds));
}
export const day = (seconds: number) => dayFormat.format(seconds * 1000);

const fullDayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** With the year, for a day that can be far away. */
export const fullDay = (seconds: number) => fullDayFormat.format(seconds * 1000);

export function duration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** A time as data for another program, in UTC. */
export const date = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000', '');

/** The percent of good checks, with two digits. Rounds down, so 100 only stands where no check failed. */
export const rounded = (good: number, checks: number) => Math.floor((good * 10_000) / checks) / 100;

export function percent(good: number, checks: number): string {
  if (!checks) return '–';
  return `${rounded(good, checks)}%`;
}

export function uptimePercent(good: number, checks: number): string {
  if (!checks) return '–';
  return `${rounded(good, checks).toFixed(2)}%`;
}
