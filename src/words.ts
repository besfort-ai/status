const format = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
});
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export const time = (seconds: number) => `${format.format(seconds * 1000)} UTC`;
export const day = (seconds: number) => dayFormat.format(seconds * 1000);

export function duration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** Rounds down, so 100% only stands where no check failed. */
export function percent(good: number, checks: number): string {
  if (!checks) return '–';
  return `${Math.floor((good * 10_000) / checks) / 100}%`;
}
