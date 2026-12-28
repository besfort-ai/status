import { alarm, type AlarmEnv } from './alarm.ts';
import { check } from './check.ts';
import { address, maintenance, services, type Service } from './config.ts';
import { page } from './page.ts';
import { cleanUp, markTold, read, save, untold } from './store.ts';

export interface Env extends AlarmEnv {
  DB: D1Database;
  /** Services that are checked but not on the page, as a JSON list in the form of src/config.ts. */
  MORE_SERVICES?: string;
}

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'public, max-age=60',
  'content-security-policy':
    "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

export const planned = (id: string, now: number) =>
  maintenance.some(({ from, to, services }) =>
    services.includes(id) && Date.parse(from) <= now * 1000 && now * 1000 < Date.parse(to));

function watched({ MORE_SERVICES }: Env): Service[] {
  if (!MORE_SERVICES) return services;
  try {
    return [...services, ...(JSON.parse(MORE_SERVICES) as Service[])];
  } catch {
    console.error('MORE_SERVICES is not a JSON list');
    return services;
  }
}

/** One round: check everything, write it down, then tell about what changed. */
export async function run(env: Env, now: number, pause?: number): Promise<void> {
  const all = watched(env);
  const due = all.filter(({ id }) => !planned(id, now));
  await Promise.all(due.map(async (service) => save(env.DB, service.id, await check(service, pause), now)));

  const news = await untold(env.DB);
  if (news.length && (await alarm(env, news, all))) await markTold(env.DB, news);

  if (now % 86400 < 120) await cleanUp(env.DB, now);
}

export default {
  async scheduled(event, env) {
    await run(env, Math.floor(event.scheduledTime / 1000));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== '/') return new Response('Not found', { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });

    // Each Cloudflare location keeps the page for a minute, so many visitors need few reads from the database.
    const key = new Request(address);
    let response = await caches.default.match(key);
    if (!response) {
      const now = Math.floor(Date.now() / 1000);
      response = new Response(page(await read(env.DB, now), now), { headers: HEADERS });
      ctx.waitUntil(caches.default.put(key, response.clone()));
    }
    return response;
  },
} satisfies ExportedHandler<Env>;
