import { address, type Service } from './config.ts';
import { plannedAt } from './planned.ts';
import type { Outage } from './store.ts';
import { isUsage, usageLine } from './usage.ts';
import { duration, time } from './words.ts';

export interface AlarmEnv {
  TELEGRAM_TOKEN?: string;
  TELEGRAM_CHAT?: string;
}

/** One line for each outage or used free amount. */
export function message(outages: Outage[], services: Service[]): string {
  const lines = outages.map((outage) => {
    if (isUsage(outage)) return usageLine(outage);
    const { service, started, ended, reason } = outage;
    const name = services.find(({ id }) => id === service)?.name ?? service;
    // No check runs in planned maintenance, so an end in that time comes from the maintenance.
    const work = ended === null ? undefined : plannedAt(service, ended);
    if (work) {
      return `🔧 ${name}: planned maintenance since ${time(Date.parse(work.from) / 1000)}. The outage before it lasted ${duration(ended! - started)}.`;
    }
    return ended === null
      ? `🔴 ${name}: down since ${time(started)}. ${reason}.`
      : `🟢 ${name}: back after ${duration(ended - started)}.`;
  });
  return [...new Set(lines), `${address}${outages.some(isUsage) ? '/checks' : ''}`].join('\n');
}

/** The message for when the database fails. */
export const databaseDown = (down: string[]) =>
  [
    '🔴 Database: not working. Messages about outages can be missing until it works again. This one repeats about every hour until then.',
    down.length ? `Down in this check: ${down.join(', ')}.` : 'No outage found in this check.',
    address,
  ].join('\n');

/** Says whether Telegram accepted the message. */
export async function send(env: AlarmEnv, text: string): Promise<boolean> {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT) {
    console.error('No alarm set up: TELEGRAM_TOKEN or TELEGRAM_CHAT is missing');
    return false;
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) console.error(`Message not sent: error ${response.status}`);
    return response.ok;
  } catch {
    // The error could hold the address with the token in it, so it stays out of the log.
    console.error('Message not sent: no answer');
    return false;
  }
}
