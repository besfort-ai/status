import { address, type Service } from './config.ts';

export interface Result {
  up: boolean;
  /** What was wrong, in words for the alarm. Empty when the service is up. */
  reason: string;
  /** Time until the whole answer was there, in milliseconds. */
  ms: number;
}

const LONGEST_WAIT = 10_000;
const PAUSES = 2;

/** Visits a service once and says what is wrong with it, or nothing. */
async function visit({ url, word = '' }: Service): Promise<string> {
  const signal = AbortSignal.timeout(LONGEST_WAIT);
  let answer: Response;
  let content: string;
  try {
    answer = await fetch(url, { signal, cache: 'no-store', headers: { 'user-agent': `BesfortStatus (${address})` } });
    content = await answer.text();
  } catch {
    return signal.aborted ? 'Too slow to answer' : 'No answer';
  }
  if (!answer.ok) return `Answered with error ${answer.status}`;
  return content.includes(word) ? '' : 'Answered with the wrong content';
}

/** Visits again after a pause when something is wrong, so one lost request raises no alarm. */
export async function check(service: Service, pause = 10_000): Promise<Result> {
  for (let left = PAUSES; ; left--) {
    const start = Date.now();
    const reason = await visit(service);
    if (!reason || !left) return { up: !reason, reason, ms: Date.now() - start };
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}
