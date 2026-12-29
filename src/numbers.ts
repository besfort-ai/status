export interface NumbersEnv {
  /** The key for sending numbers of your own to /numbers. Without it that address doesn't exist. */
  NUMBERS_KEY?: string;
}

export interface Item {
  name: string;
  /** From 0 to 1. */
  used: number;
  /** When it starts at 0 again, in seconds since 1970. */
  resets?: number;
}

export interface Numbers {
  /** When the list arrived here, in seconds. */
  received: number;
  items: Item[];
}

/** After this long without a new list the page says how old the numbers are. */
export const OLD = 30 * 60;

const MOST_BYTES = 8192;
const MOST_ITEMS = 20;
const MOST_LETTERS = 40;
/** The last moment a date in JavaScript can hold. */
const LAST = 8.64e12;

const isTime = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= LAST;
const isName = (value: unknown): value is string =>
  typeof value === 'string' && [...value].length <= MOST_LETTERS && /\S/.test(value) && !/[\p{Cc}\u2028\u2029]/u.test(value);

/** Whether the request has the right key. The comparison takes the same time for each key. */
export async function hasKey(request: Request, { NUMBERS_KEY }: NumbersEnv): Promise<boolean> {
  const sent = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!NUMBERS_KEY || !sent) return false;
  const hash = (text: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const [right, given] = await Promise.all([hash(NUMBERS_KEY), hash(sent)]);
  return crypto.subtle.timingSafeEqual(right, given);
}

/** What is wrong with the list, as a sentence for the sender, or undefined when it is right. */
function mistake(list: unknown): string | undefined {
  if (!Array.isArray(list) || list.length > MOST_ITEMS) return `The body has to be a list with at most ${MOST_ITEMS} entries.`;
  for (const entry of list as unknown[]) {
    if (typeof entry !== 'object' || !entry || Array.isArray(entry)) return 'Each entry has to be an object with name and used.';
    const { name, used, resets, ...others } = entry as Record<string, unknown>;
    if (Object.keys(others).length) return 'An entry can only have the fields name, used and resets.';
    if (!isName(name)) return `Each name has to be text of 1 to ${MOST_LETTERS} letters in one line.`;
    if (typeof used !== 'number' || !(used >= 0 && used <= 1)) return 'Each used has to be a number from 0 to 1.';
    if ('resets' in entry && !isTime(resets)) return 'Each resets has to be a whole number of seconds since 1970.';
  }
  if (new Set((list as Item[]).map(({ name }) => name)).size < list.length) return 'Each name can be in the list only once.';
  return undefined;
}

/** The list in the body, or a sentence that says why it is refused. Reading stops as soon as it is too long. */
export async function receive(request: Request): Promise<Item[] | string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  for await (const chunk of request.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > MOST_BYTES) return 'The body can’t be longer than 8 KB.';
    try {
      text += decoder.decode(chunk, { stream: true });
    } catch {
      return 'The body has to be UTF-8 text.';
    }
  }
  let list: unknown;
  try {
    list = JSON.parse(text + decoder.decode());
  } catch {
    // The error quotes the body, so it isn't written down.
    return 'The body is not valid JSON.';
  }
  return mistake(list) ?? (list as Item[]);
}

/** The numbers in a row of the database. One that can't be read counts like none. */
export function parse(body: string | undefined): Numbers | undefined {
  if (!body) return undefined;
  try {
    const { received, items } = JSON.parse(body) as Numbers;
    return isTime(received) && !mistake(items) ? { received, items } : undefined;
  } catch {
    return undefined;
  }
}

/** Whole percent, rounded down. used * 100 alone can end just below the right number: 0.29 gives 28.999999999999996. */
export function percentOf({ used }: Item): number {
  const near = Math.round(used * 100);
  return near / 100 > used ? near - 1 : near;
}
