import { address, type Service } from './config.ts';
import type { Outage } from './store.ts';
import { duration, time } from './words.ts';

export interface AlarmEnv {
  TELEGRAM_TOKEN?: string;
  TELEGRAM_CHAT?: string;
}

/** One line for each outage: down, back, or both when it was over before the message went out. */
export function message(outages: Outage[], services: Service[]): string {
  const lines = outages.map(({ service, started, ended, reason }) => {
    const name = services.find(({ id }) => id === service)?.name ?? service;
    return ended === null
      ? `🔴 ${name}: down since ${time(started)}. ${reason}.`
      : `🟢 ${name}: back after ${duration(ended - started)}.`;
  });
  return [...lines, address].join('\n');
}

/** Says whether the message went out. If not, the next run sends it again. */
export async function alarm(env: AlarmEnv, outages: Outage[], services: Service[]): Promise<boolean> {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT) {
    console.error('No alarm set up: TELEGRAM_TOKEN or TELEGRAM_CHAT is missing');
    return false;
  }
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT,
        text: message(outages, services),
        link_preview_options: { is_disabled: true },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) console.error(`Alarm not sent: error ${response.status}`);
    return response.ok;
  } catch {
    // The error could hold the address with the token in it, so it stays out of the log.
    console.error('Alarm not sent: no answer');
    return false;
  }
}
