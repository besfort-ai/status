import { bodyOf, isTime, OLD, parse } from './numbers.ts';
import { QUIET, storedHeartbeat } from './ops.ts';
import { saveRow, sentRow, type Outage } from './store.ts';
import { time } from './words.ts';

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
  /** Since when the queue has had work that is ready, or has had none. */
  queueSince?: number;
}

const MAX_BYTES = 16 * 1024;
/** An agent is between two tasks for less than this, in seconds. */
const IDLE = 10 * 60;
/** Alarms about telemetry are kept beside the outages, under ids that start with this. */
const PREFIX = 'telemetry/';
const STALE = `${PREFIX}stale`;
const POOL = `${PREFIX}pool/all-idle`;
const QUEUE_MISSING = `${PREFIX}queue/missing`;
export const HEARTBEAT = `${PREFIX}heartbeat`;
export const CI = { minutes: `${PREFIX}ci/minutes`, runners: `${PREFIX}ci/runners`, failures: `${PREFIX}ci/failures` };
/** From these shares on, the used CI minutes and the failed jobs of the last 24 hours raise an alarm. */
export const MANY_MINUTES = 0.8;
export const MANY_FAILURES = 0.2;

export const isTelemetry = ({ service }: Outage) => service.startsWith(PREFIX);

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
  const { received, queueSince, ...sent } = row as Record<string, unknown>;
  if (!isTime(received) || !isSent(sent)) return undefined;
  return { received, ...(isTime(queueSince) && { queueSince }), ...sent as unknown as Sent };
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
 * The queue gets the time of the first push in a row that said that work is ready, or that none is.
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
  const { queue } = rest;
  const sameQueue = queue && before?.queue && queue.ready > 0 === before.queue.ready > 0;
  await saveRow(db, 'telemetry', JSON.stringify({
    received, ...rest,
    ...(queue && { queueSince: (sameQueue ? before.queueSince : undefined) ?? received }),
    agents: agents.map((agent) => (agent.state === 'idle' ? { ...agent, idleSince: agent.idleSince ?? since(agent) } : agent)),
  } satisfies Telemetry));
  return new Response(null, { status: 204 });
}

const words = (kind: string) => (kind === '7d' ? 'weekly' : kind);
/** The id of the alarm about a full window, missing window, or about an agent that is limited while no window is full. */
const quota = (agent: string, kind: Kind | 'limit' | 'missing') => `${PREFIX}quota/${agent}/${kind}`;

/**
 * Which of the open alarms are over, and which new ones are due with their text. What the telemetry
 * says nothing clear about stays as it is.
 */
export function changes({ received, queueSince, agents, health, queue, ci }: Telemetry, open: string[], now: number): { over: string[]; due: Record<string, string> } {
  const due: Record<string, string> = {};
  // Old telemetry says nothing about now.
  if (received < now - OLD) {
    if (!open.includes(STALE)) due[STALE] = `Telemetry: nothing received since ${time(received)}.`;
    return { over: [], due };
  }

  const lasting = new Set<string>();
  /** True or false starts or ends an alarm, and undefined leaves it as it is. */
  const set = (id: string, is: boolean | undefined, reason: () => string) => {
    if (is === false) return;
    if (open.includes(id)) lasting.add(id);
    else if (is) due[id] = reason();
  };
  /** Since when the agent is idle and the queue is as it is now. Before both were true, nothing was wrong. */
  const since = ({ idleSince = Infinity }: Agent) => Math.max(idleSince, queueSince ?? Infinity);
  const idle = (agent: Agent) => agent.state === 'idle' && since(agent) <= now - IDLE;

  for (const agent of agents) {
    const { id, state, windows } = agent;
    const limited = state === 'limited';
    const resets = (window: Window | undefined) => (window?.resets !== undefined && window.resets > now ? `, resets ${time(window.resets)}` : '');
    const full = windows.filter(({ used }) => used >= 1);
    for (const kind of ['5h', '7d'] as const) {
      const window = full.find((each) => each.kind === kind);
      // While the agent is limited and no window is full, the one that was full last can still be the cause.
      set(quota(id, kind), window ? true : limited && !full.length ? undefined : false,
        () => `Agent ${id}: ${words(kind)} usage at 100%${resets(window)}.`);
    }
    const explained = full.length > 0 || open.includes(quota(id, '5h')) || open.includes(quota(id, '7d'));
    const fullest = [...windows].sort((a, b) => b.used - a.used)[0];
    set(quota(id, 'limit'), !limited ? false : explained ? undefined : true, () => `Agent ${id}: limited${
      // Never 100%, as no window is full here.
      fullest ? `, ${words(fullest.kind)} window at ${Math.min(99, Math.round(fullest.used * 100))}%${resets(fullest)}` : ''}.`);

    const missing = (['5h', '7d'] as const).filter((kind) => !windows.some((each) => each.kind === kind));
    set(quota(id, 'missing'), state !== 'down' && missing.length > 0,
      () => `Agent ${id}: missing ${missing.map(words).join(' and ')} usage ${missing.length === 1 ? 'window' : 'windows'}.`);

    const waiting = state === 'busy' || queue?.ready === 0 ? false : queue && idle(agent) ? true : undefined;
    set(`${PREFIX}idle/${id}`, waiting, () => `Agent ${id}: idle for ${Math.floor((now - since(agent)) / 60)} min while work is ready (${queue!.ready}).`);
  }

  set(QUEUE_MISSING, !queue && agents.some(({ state }) => state !== 'down'), () => 'Telemetry: queue data is missing.');

  const stuck = !agents.length || agents.some(({ state }) => state === 'busy') || (queue && queue.ready > 0) ? false
    : queue && agents.every(idle) ? true : undefined;
  set(POOL, stuck, () => (queue!.blocked
    ? `All agents are idle and work is blocked: ${queue!.blocked} blocked, none ready.`
    : 'All agents are idle and the queue is empty.'));

  for (const { id, name, state, detail } of health) {
    set(`${PREFIX}health/${id}`, state === 'down', () => `${name} (${id}): down.${detail ? ` ${detail.replace(/\.$/, '')}.` : ''}`);
  }

  const minutes = ci?.minutesUsed !== undefined && ci.minutesLimit ? ci.minutesUsed / ci.minutesLimit : undefined;
  set(CI.minutes, minutes === undefined ? undefined : minutes >= MANY_MINUTES, () => `CI: ${Math.floor(minutes! * 100)}% of the minutes used.`);
  set(CI.runners, ci?.runnersOnline === undefined ? undefined : ci.runnersOnline === 0, () => 'CI: no self-hosted runner is online.');
  const failed = queue?.failureRate24h;
  set(CI.failures, failed === undefined ? undefined : failed >= MANY_FAILURES, () => `CI: ${Math.round(failed! * 100)}% of jobs failed in 24 h.`);

  // What is not in the list any more is over too.
  return { over: open.filter((id) => !lasting.has(id)), due };
}

/** What has to be written about the alarms, or undefined when nothing changes. */
export function alarmChanges(body: string | undefined, heartbeat: string | undefined, open: string[], now: number) {
  const telemetry = stored(body);
  const found = telemetry ? changes(telemetry, open.filter((id) => id !== HEARTBEAT), now) : { over: [] as string[], due: {} as Record<string, string> };
  // Without any heartbeat so far, nobody expects one.
  const last = storedHeartbeat(heartbeat);
  if (last !== undefined) {
    const gone = last <= now - QUIET;
    if (gone && !open.includes(HEARTBEAT)) found.due[HEARTBEAT] = `Relay heartbeat: nothing received since ${time(last)}.`;
    if (!gone && open.includes(HEARTBEAT)) found.over.push(HEARTBEAT);
  }
  return found.over.length || Object.keys(found.due).length ? found : undefined;
}

/** The line in the message to the phone. */
export function telemetryLine({ service, reason, ended }: Outage): string {
  if (ended === null) return `${/^telemetry\/(idle|pool)\//.test(service) ? '🟠' : '🔴'} ${reason}`;
  const [, type] = service.split('/');
  // An id can hold a slash, so it is everything between the type and, for a window, the last part.
  const rest = service.slice(`${PREFIX}${type}/`.length);
  if (type === 'quota') {
    const at = rest.lastIndexOf('/');
    const kind = rest.slice(at + 1);
    if (kind === 'missing') return `🟢 Agent ${rest.slice(0, at)}: usage windows arriving again.`;
    return `🟢 Agent ${rest.slice(0, at)}: ${kind === 'limit' ? 'no longer limited' : `${words(kind)} limit no longer reached`}.`;
  }
  if (type === 'idle') return `🟢 Agent ${rest}: no longer idle with work ready.`;
  if (type === 'pool') return '🟢 No longer all agents idle with nothing ready.';
  if (type === 'heartbeat') return '🟢 Relay heartbeat: arriving again.';
  if (type === 'ci') {
    return rest === 'minutes' ? `🟢 CI: used minutes are under ${MANY_MINUTES * 100}% again.`
      : rest === 'runners' ? '🟢 CI: a self-hosted runner is online again.'
      : `🟢 CI: the failure rate is back under ${MANY_FAILURES * 100}%.`;
  }
  if (type === 'queue') return '🟢 Telemetry: queue data arriving again.';
  if (type === 'health') return `🟢 Health check ${rest}: no longer down.`;
  return '🟢 Telemetry: arriving again.';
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
