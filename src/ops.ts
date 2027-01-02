// The Relay heartbeat, and which alarms are snoozed or muted.
import { isTime, parse } from './numbers.ts';
import { HOUR, saveRow, sentRow, type Outage } from './store.ts';

/** Without a heartbeat for this long, in seconds, the Relay counts as gone. */
export const QUIET = 10 * 60;

/** When the last heartbeat arrived, or undefined when the row is none. */
export function storedHeartbeat(body: string | undefined): number | undefined {
  const row = parse(body ?? '') as { received?: unknown } | null | undefined;
  return isTime(row?.received) ? row.received : undefined;
}

export const readHeartbeat = async (db: D1Database) => storedHeartbeat(await sentRow(db, 'heartbeat'));

export async function receiveHeartbeat(db: D1Database): Promise<Response> {
  await saveRow(db, 'heartbeat', JSON.stringify({ received: Math.floor(Date.now() / 1000) }));
  return new Response(null, { status: 204 });
}

/** For each snoozed or muted alarm the time until which it is, or 0 until somebody unmutes it. */
export type Mutes = Record<string, number>;

const LENGTHS: Record<string, number> = { '1h': HOUR, '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, mute: 0 };
const MOST = 100;

/** Stands in told_down and told_up for news that is never told because its alarm was muted. No way has this bit. */
export const MUTED = 16;

export const isMuted = (mutes: Mutes, id: string, now: number) =>
  Object.hasOwn(mutes, id) && (mutes[id] === 0 || mutes[id]! > now);

export function storedMutes(body: string | undefined): Mutes {
  const row = parse(body ?? '');
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return {};
  return Object.fromEntries(Object.entries(row).filter((entry): entry is [string, number] => isTime(entry[1])));
}

export const readMutes = async (db: D1Database) => storedMutes(await sentRow(db, 'mutes'));

/** Snoozes, mutes or unmutes one alarm. False when the request makes no sense, and then nothing changes. */
export async function setMute(db: D1Database, id: unknown, action: unknown, now: number): Promise<boolean> {
  if (typeof id !== 'string' || !/^[^\p{Cc}\p{Cs}]{1,200}$/u.test(id) || typeof action !== 'string') return false;
  if (action !== 'unmute' && !Object.hasOwn(LENGTHS, action)) return false;
  const mutes = await readMutes(db);
  const kept = Object.entries(mutes).filter(([other]) => other !== id && isMuted(mutes, other, now));
  if (action !== 'unmute') {
    if (kept.length >= MOST) return false;
    kept.push([id, LENGTHS[action] ? now + LENGTHS[action] : 0]);
  }
  await saveRow(db, 'mutes', JSON.stringify(Object.fromEntries(kept)));
  return true;
}

/** News about muted alarms that is over, marked so that it is never told. What goes on waits for the mute to end. */
export const silenced = (news: Outage[]): Outage[] => news.filter(({ ended }) => ended !== null)
  // Bit 1 and 2 say who accepted the start, and stay.
  .map((outage) => ({ ...outage, told_down: (outage.told_down & 3) || MUTED, told_up: MUTED }));
