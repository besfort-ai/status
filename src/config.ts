export interface Service {
  /** Short id without spaces. Changing it starts a new history. */
  id: string;
  /** Name on the page and in the alarm. */
  name: string;
  /** Address to check. */
  url: string;
  /** Text that has to be in the answer. An answer without it counts as down. */
  word?: string;
}

export interface Maintenance {
  /** Start and end, such as 2027-01-31T20:00Z. */
  from: string;
  to: string;
  /** Ids of the services it touches. */
  services: string[];
  text: string;
}

export const name = 'Besfort';
export const address = 'https://status.besfort.ai';
/** For search engines and shared links. */
export const description = 'Live status of Besfort, and past outages.';
/** At the bottom of the public page. */
export const links = { 'besfort.ai': 'https://besfort.ai', Privacy: 'https://besfort.ai/privacy' };

/** The services on the page. Others can be checked without being shown, see docs/setup.md. */
export const services: Service[] = [
  { id: 'website', name: 'Website', url: 'https://besfort.ai/', word: 'Besfort' },
];

/**
 * Planned work. The services aren't checked in this time, so nothing counts and no alarm goes out.
 * An outage that is still open ends when the work starts.
 */
export const maintenance: Maintenance[] = [];
