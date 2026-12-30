// Answers a browser with the Worker and the files in public/, so nothing comes from the network.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright';
import { address } from '../src/config.ts';
import worker from '../src/index.ts';
import { env } from './states.ts';

export const PUBLIC = join(import.meta.dirname, '../public');
const TYPES: Record<string, string> = {
  css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', woff2: 'font/woff2',
};

/** Requests to other hosts are stopped. `token` is the sign-in for the pages behind it. */
export async function serve(context: BrowserContext, { db = env.DB, token = '' } = {}): Promise<void> {
  Object.assign(globalThis, { caches: { default: { match: async () => undefined, put: async () => undefined } } });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== address) return route.abort();
    const type = TYPES[url.pathname.split('.').pop()!];
    if (type && !url.pathname.startsWith('/checks/')) {
      const body = await readFile(join(PUBLIC, url.pathname)).catch(() => undefined);
      return route.fulfill(body ? { body, contentType: type } : { status: 404 });
    }
    const headers: Record<string, string> = url.pathname.startsWith('/checks') ? { 'cf-access-jwt-assertion': token } : {};
    const response = await worker.fetch!(new Request(url, { headers }) as never, { ...env, DB: db }, { waitUntil: () => undefined } as never);
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers as unknown as Headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
}
