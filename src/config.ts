export interface Service {
  /** Short id without spaces. Changing it starts a new history. */
  id: string;
  /** Name on the page and in the alarm. */
  name: string;
  /** Address to check. It has to start with https://. */
  url: string;
  /** Text that has to be in the answer. An answer without it counts as down. */
  word?: string;
}

export interface Maintenance {
  /** Start and end in UTC, exactly in the form 2027-01-31T20:00Z. Maintenance of one service can't overlap. */
  from: string;
  to: string;
  /** Ids of the services it touches. They have to be in the list below, not only in MORE_SERVICES. */
  services: string[];
  /** What the work is, with at most 500 characters. */
  text: string;
  /** When you enter it, in the same form. It dates the entry in the feed, which otherwise has the start. */
  at?: string;
}

export interface Note {
  /** When you write it, in UTC, such as 2027-01-31T20:15Z. */
  at: string;
  /** Ids of the services it is about. */
  services: string[];
  /** Plain text with at most 500 characters. */
  text: string;
}

export interface Expiry {
  /** What runs out, such as "Certificate of shop.example.com". */
  what: string;
  /** The day it stops working, exactly in the form 2027-01-31. */
  on: string;
}

export const name = 'Besfort';
export const address = 'https://status.besfort.ai';
/** For search engines and shared links. */
export const description = 'Live status of Besfort, and past outages.';
/** At the bottom of the public page. */
export const links = {
  'besfort.ai': 'https://besfort.ai', Privacy: 'https://besfort.ai/privacy',
  Security: 'https://besfort.ai/security', GitHub: 'https://github.com/besfort-ai',
};

/** The services on the page. Others can be checked without being shown, see docs/setup.md. */
export const services: Service[] = [
  { id: 'website', name: 'Website', url: 'https://besfort.ai/', word: 'Besfort' },
  { id: 'check', name: 'Config check', url: 'https://check.besfort.ai/', word: 'Besfort' },
  { id: 'tokenmeter', name: 'TokenMeter', url: 'https://tokenmeter.besfort.ai/', word: 'TokenMeter' },
];

/**
 * Planned work. The services aren't checked in this time, so nothing counts and no alarm goes out.
 * An outage that is still open ends when the work starts.
 */
export const maintenance: Maintenance[] = [];

/**
 * What you tell visitors in your own words, the newest first. A note stands below the outage of its service,
 * or at the top of the page for 24 hours when there is none. It never changes the headline.
 */
export const notes: Note[] = [];

/**
 * Certificates, domains, keys and other things that stop working on a known day. You get a message 14 days and
 * 3 days before. The day is what you enter here: nothing checks it against the certificate or the domain.
 */
export const expiries: Expiry[] = [
  { what: 'GitHub token A', on: '2027-03-30' },
  { what: 'GitHub token B', on: '2027-03-30' },
];
