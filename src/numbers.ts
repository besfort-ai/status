import { sentRow, saveRow } from './store.ts';

export interface NumbersEnv {
  /** The key a program of yours needs to send numbers or telemetry. Without it nobody can send any. */
  NUMBERS_KEY?: string;
}

export interface Item {
  name: string;
  /** The used share, from 0 to 1. */
  used: number;
  /** When it starts again from nothing, in seconds. */
  resets?: number;
}

export interface Numbers {
  /** When the list arrived, in seconds. */
  received: number;
  items: Item[];
}

/** Without a new list for this long the page says how old the numbers are. */
export const OLD = 30 * 60;

const MOST = 20;
const MAX_BYTES = 8192;
/** 1 to 40 characters without line ends, control characters and halves of characters. */
const NAME = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,40}$/u;
const FIELDS = ['name', 'used', 'resets'];

/** Up to the year 9999. A time in milliseconds is beyond that, so this mistake is noticed. */
export const isTime = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0 && Number(value) < 253_402_300_800;

function isItem(entry: unknown): entry is Item {
  if (typeof entry !== 'object' || entry === null) return false;
  const { name, used, resets } = entry as Record<string, unknown>;
  return Object.keys(entry).every((field) => FIELDS.includes(field))
    && typeof name === 'string' && NAME.test(name) && name.trim() !== ''
    && typeof used === 'number' && used >= 0 && used <= 1
    && (resets === undefined || isTime(resets));
}

const isList = (list: unknown): list is Item[] =>
  Array.isArray(list) && list.length <= MOST && list.every(isItem) && new Set(list.map(({ name }) => name)).size === list.length;

export function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const hash = (text: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

/** Whether this request may send numbers or telemetry. Hashes have the same length, so comparing them takes the same time for each key. */
export async function maySend(request: Request, { NUMBERS_KEY: key }: NumbersEnv): Promise<boolean> {
  if (!key || request.method !== 'POST') return false;
  const [given, right] = await Promise.all([hash(request.headers.get('authorization') ?? ''), hash(`Bearer ${key}`)]);
  return crypto.subtle.timingSafeEqual(given, right);
}

/** The body as text, or undefined when it is too long. Counts what arrives, because content-length can be wrong. */
export async function bodyOf(request: Request, most = MAX_BYTES): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > most) return undefined;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

/** Stores the list in the request in place of the one before. A list with a mistake changes nothing. */
export async function receive(request: Request, db: D1Database): Promise<Response> {
  const body = await bodyOf(request);
  if (body === undefined) return new Response('The list is longer than 8 KB.', { status: 400 });
  const items = parse(body);
  if (!isList(items)) {
    return new Response(`This is not a JSON list of up to ${MOST} entries, each with its own name, used from 0 to 1 and maybe resets in seconds.`, { status: 400 });
  }
  await saveRow(db, 'numbers', JSON.stringify({ received: Math.floor(Date.now() / 1000), items } satisfies Numbers));
  return new Response(null, { status: 204 });
}

/** The newest list, or undefined when there is none. Fails when it can't be read. */
export async function readNumbers(db: D1Database): Promise<Numbers | undefined> {
  const body = await sentRow(db, 'numbers');
  if (body === undefined) return undefined;
  const row = parse(body) as Partial<Numbers> | null | undefined;
  if (!isTime(row?.received) || !isList(row.items)) throw new Error('The stored numbers are not valid');
  return { received: row.received, items: row.items };
}

/** The share in percent, without the tiny error that makes 0.29 * 100 a little less than 29. */
export const inPercent = ({ used }: Item) => Number((used * 100).toPrecision(12));
