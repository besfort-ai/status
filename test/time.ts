/** Whether this is a time such as 2027-01-31T20:15Z, on a day that exists. */
export function isTime(text: string): boolean {
  const date = new Date(text);
  return /^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(text) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text.slice(0, -1));
}
