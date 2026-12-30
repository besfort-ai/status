import type { Kind } from './store.ts';
import { date } from './words.ts';

export interface WaysEnv {
  TELEGRAM_TOKEN?: string;
  TELEGRAM_CHAT?: string;
  /** An https address of your own that gets each message as JSON. */
  WEBHOOK_URL?: string;
  /** With this key each request to WEBHOOK_URL is signed. */
  WEBHOOK_KEY?: string;
}

export interface Note {
  /** `back` is an alarm that only says that something is over. */
  kind: Kind | 'back';
  text: string;
  /** Time of the round or of the test, in seconds. */
  time: number;
}

/**
 * A way for messages to leave. The database keeps for each message and each piece of news one number, with
 * a bit for each way that accepted it and one for each way that still has to. 0 means that none accepted it.
 */
export interface Way {
  id: string;
  /** Its name inside a sentence. */
  name: string;
  accepted: number;
  missing: number;
  isSet(env: WaysEnv): boolean;
  /** Says whether the message was accepted. It never throws. */
  send(env: WaysEnv, note: Note): Promise<boolean>;
}

/** The bits of all ways that accepted something. */
export const ACCEPTED = 3;
/** How far the bit for "still has to" is from the one for "accepted". */
const SHIFT = 2;
/** The bits of all ways that still have to accept something. */
export const MISSING = ACCEPTED << SHIFT;

const TIME_LIMIT = 10_000;

/** `to` is for the log. The address and the headers can hold secrets, and so can an error, so they stay out of it. */
async function post(to: string, url: string, body: string, headers: Record<string, string> = {}): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
      // Following would bring the message to an address nobody has set, maybe without https.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIME_LIMIT),
    });
    await response.body?.cancel();
    if (!response.ok) console.error(`Message not sent${to}: error ${response.status}`);
    return response.ok;
  } catch {
    console.error(`Message not sent${to}: no answer`);
    return false;
  }
}

const telegram: Way = {
  id: 'telegram', name: 'Telegram', accepted: 1, missing: 1 << SHIFT,
  // One of the two alone is a mistake. It counts as set, so the page shows that nothing is accepted.
  isSet: (env) => !!(env.TELEGRAM_TOKEN || env.TELEGRAM_CHAT),
  async send(env, { text }) {
    if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT) {
      console.error('No alarm set up: TELEGRAM_TOKEN or TELEGRAM_CHAT is missing');
      return false;
    }
    return post('', `https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`,
      JSON.stringify({ chat_id: env.TELEGRAM_CHAT, text, link_preview_options: { is_disabled: true } }));
  },
};

/** HMAC-SHA-256 over the time and the body, so an old request can't be sent again with a new time. */
async function signature(key: string, time: number, body: string): Promise<string> {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const secret = await crypto.subtle.importKey('raw', bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(await crypto.subtle.sign('HMAC', secret, bytes(`${time}.${body}`)));
  return `t=${time},v1=${Array.from(signed, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

const webhook: Way = {
  id: 'webhook', name: 'the webhook', accepted: 2, missing: 2 << SHIFT,
  isSet: (env) => !!env.WEBHOOK_URL,
  async send({ WEBHOOK_URL = '', WEBHOOK_KEY }, { kind, text, time }) {
    const url = URL.parse(WEBHOOK_URL);
    if (url?.protocol !== 'https:') {
      console.error('Message not sent to the webhook: WEBHOOK_URL is not an https address');
      return false;
    }
    const body = JSON.stringify({ kind, text, time: date(time) });
    return post(' to the webhook', url.href, body,
      WEBHOOK_KEY ? { 'x-status-signature': await signature(WEBHOOK_KEY, Math.floor(Date.now() / 1000), body) } : {});
  },
};

export const WAYS = [telegram, webhook];

/** The ways that are set. Without any it is Telegram, which then says in the log what is missing. */
export function waysOf(env: WaysEnv): Way[] {
  const set = WAYS.filter((way) => way.isSet(env));
  return set.length ? set : [telegram];
}

/** Whether a way still has to accept it. What was told before a way was set is not news for it. */
export const waits = (state: number, { missing }: Way) => state === 0 || (state & missing) > 0;

/**
 * The state of a piece of news after some of the ways that are set accepted it. A way that is no longer set
 * doesn't have to accept it any more, so it isn't sent there when the way is set again later.
 */
export function told(state: number, set: Way[], by: Way[]): number {
  const accepted = by.reduce((bits, way) => bits | way.accepted, state & ACCEPTED);
  const open = set.filter((way) => waits(state, way) && !by.includes(way));
  return accepted && open.reduce((bits, way) => bits | way.missing, accepted);
}

/** The state of a message that went out on some of the ways that are set. */
export const outcome = (set: Way[], tried: Way[], by: Way[]) =>
  tried.length === set.length ? told(0, set, by) : tried.reduce((bits, way) => bits | (by.includes(way) ? way.accepted : way.missing), 0);

/** The state of a message after a further try, which says something only about the ways it was sent on. */
export function merged(before: number, after: number): number {
  const tried = (after | after >> SHIFT) & ACCEPTED;
  return (before & ~(tried | tried << SHIFT)) | after;
}
