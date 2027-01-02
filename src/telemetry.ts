import { bodyOf, isTime, OLD, parse } from './numbers.ts';
import { saveRow, sentRow, type Outage } from './store.ts';

export type Kind = '5h' | '7d';
export interface Window { kind: Kind; used: number; resets?: number; pace?: number }
export interface Agent { id: string; state: 'busy' | 'idle' | 'down' | 'limited'; idleSince?: number; windows: Window[] }
export interface Health { id: string; group: 'infra' | 'pool' | 'sync' | 'runner'; name: string; state: 'ok' | 'warn' | 'down'; detail?: string; ageSec?: number }
export interface Queue { ready: number; inProgress: number; inReview: number; blocked: number; open: number; failureRate24h?: number }
export interface Ci { minutesUsed?: number; minutesLimit?: number; resetsAt?: number; runnersOnline?: number; runnersBusy?: number; queuedJobs?: number }
export interface Blocked { title: string; url: string; since?: number }
export interface Sent { agents: Agent[]; health: Health[]; queue?: Queue; ci?: Ci; blocked?: Blocked[] }
export interface Telemetry extends Sent {
  /** When it arrived, in seconds. */
  received: number;
}

const MAX_BYTES = 16 * 1024;
/** From this share of failed jobs in the last 24 hours on, the page says so. */
export const MANY_FAILURES = 0.2;

/** An alarm about telemetry that a database can still hold. It is never told and never listed. */
export const isTelemetry = ({ service }: Pick<Outage, 'service'>) => service.startsWith('telemetry/');

type Test = (value: unknown) => boolean;

/** An object with these fields and no others. Those in `optional` can be left out. */
const shape = (required: Record<string, Test>, optional: Record<string, Test> = {}): Test => (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const fields: Record<string, Test> = { ...required, ...optional };
  return Object.keys(required).every((field) => Object.hasOwn(value, field))
    && Object.entries(value).every(([field, entry]) => Object.hasOwn(fields, field) && fields[field]!(entry));
};
/** A list of at most `most` entries, each with its own `key`. */
const list = (most: number, key: string, entry: Test): Test => (value) =>
  Array.isArray(value) && value.length <= most && value.every(entry)
  && new Set(value.map((each: Record<string, unknown>) => each[key])).size === value.length;
/** Without line ends, control characters and halves of characters, and not only spaces. */
const text = (most: number): Test => {
  const pattern = new RegExp(`^[^\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}]{1,${most}}$`, 'u');
  return (value) => typeof value === 'string' && pattern.test(value) && value.trim() !== '';
};
const oneOf = (...values: string[]): Test => (value) => values.includes(value as string);
const number: Test = (value) => Number.isFinite(value);
const amount: Test = (value) => Number.isFinite(value) && Number(value) >= 0;
const share: Test = (value) => amount(value) && Number(value) <= 1;
const count: Test = (value) => Number.isSafeInteger(value) && Number(value) >= 0;
/** Only https, so a link on the page can't run a script. */
const link: Test = (value) => text(300)(value) && URL.parse(value as string)?.protocol === 'https:';

const isSent: Test = shape({
  agents: list(16, 'id', shape({
    id: text(40),
    state: oneOf('busy', 'idle', 'down', 'limited'),
    windows: list(2, 'kind', shape({ kind: oneOf('5h', '7d'), used: share }, { resets: isTime, pace: number })),
  }, { idleSince: isTime })),
  health: list(32, 'id', shape(
    { id: text(40), group: oneOf('infra', 'pool', 'sync', 'runner'), name: text(40), state: oneOf('ok', 'warn', 'down') },
    { detail: text(80), ageSec: amount },
  )),
}, {
  queue: shape({ ready: count, inProgress: count, inReview: count, blocked: count, open: count }, { failureRate24h: share }),
  ci: shape({}, { minutesUsed: amount, minutesLimit: amount, resetsAt: isTime, runnersOnline: count, runnersBusy: count, queuedJobs: count }),
  blocked: list(30, 'url', shape({ title: text(100), url: link }, { since: isTime })),
});

/** A stored row, or undefined when there is none or it is not valid. */
function stored(body: string | undefined): Telemetry | undefined {
  const row = parse(body ?? '');
  if (typeof row !== 'object' || row === null) return undefined;
  // A stored row can also have queueSince, which nothing reads.
  const { received, queueSince: _, ...sent } = row as Record<string, unknown>;
  if (!isTime(received) || !isSent(sent)) return undefined;
  return { received, ...sent as unknown as Sent };
}

/** The newest telemetry, or undefined when there is none. Fails when it can't be read. */
export async function readTelemetry(db: D1Database): Promise<Telemetry | undefined> {
  const body = await sentRow(db, 'telemetry');
  const telemetry = stored(body);
  if (body !== undefined && !telemetry) throw new Error('The stored telemetry is not valid');
  return telemetry;
}

/**
 * Stores what the request holds in place of what was there before. A payload with a mistake changes nothing.
 * An idle agent without `idleSince` gets the time of the first push in a row that said it is idle.
 */
export async function receiveTelemetry(request: Request, db: D1Database): Promise<Response> {
  const body = await bodyOf(request, MAX_BYTES);
  if (body === undefined) return new Response('The payload is longer than 16 KB.', { status: 400 });
  const sent = parse(body);
  if (!isSent(sent)) return new Response('This is not a valid telemetry payload, see docs/setup.md.', { status: 400 });
  const { agents, ...rest } = sent as Sent;
  const received = Math.floor(Date.now() / 1000);
  // A row that is not valid counts as none, so that this payload can replace it.
  const last = stored(await sentRow(db, 'telemetry'));
  const before = last && received - last.received <= OLD ? last : undefined;
  const since = (agent: Agent) => {
    const same = before?.agents.find(({ id, state }) => id === agent.id && state === 'idle');
    return same?.idleSince ?? received;
  };
  await saveRow(db, 'telemetry', JSON.stringify({
    received, ...rest,
    agents: agents.map((agent) => (agent.state === 'idle' ? { ...agent, idleSince: agent.idleSince ?? since(agent) } : agent)),
  } satisfies Telemetry));
  return new Response(null, { status: 204 });
}

const iso = (seconds: number | undefined) => (seconds === undefined ? undefined : new Date(seconds * 1000).toISOString());

/** The telemetry as data for another program, with times in UTC. */
export const telemetryData = ({ received, agents, health, queue, ci, blocked }: Telemetry, now: number) => ({
  received: iso(received),
  stale: received < now - OLD,
  agents: agents.map(({ idleSince, windows, ...agent }) => ({
    ...agent, idleSince: iso(idleSince), windows: windows.map(({ resets, ...window }) => ({ ...window, resets: iso(resets) })),
  })),
  health,
  queue: queue ?? null,
  ci: ci ? { ...ci, resetsAt: iso(ci.resetsAt) } : null,
  blocked: blocked?.map(({ since, ...item }) => ({ ...item, since: iso(since) })) ?? null,
});
