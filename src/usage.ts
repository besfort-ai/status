import type { Outage } from './store.ts';

export interface UsageEnv {
  /** Cloudflare API token that can only read the account's statistics. */
  USAGE_TOKEN?: string;
  USAGE_ACCOUNT?: string;
  /** Added to the message at 80% of an amount that costs money above it, for example what pauses now. */
  USAGE_NOTE?: string;
}

export interface Usage {
  id: string;
  name: string;
  used: number;
  free: number;
  bytes?: boolean;
  /** What happens above the free amount. */
  above: string;
}

/** An alarm goes out when this many percent of a free amount are used. */
const STEPS = [50, 80];
/** Alarms about free amounts are kept beside the outages, under ids that start with this. */
const PREFIX = 'usage/';
const UNREAD = `${PREFIX}unread`;

const MONTH = 31 * 86400;
const COSTS = 'More than that costs money';
const STOPS = 'On the free plan it then stops until midnight UTC, at no cost';

// https://developers.cloudflare.com/r2/pricing/. Any other operation counts as a write, the dearer kind.
const FREE = ['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload'];
const READS = [
  'HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'ReportUsageSummary', 'GetBucketEncryption',
  'GetBucketLocation', 'GetBucketCors', 'GetBucketLifecycleConfiguration',
];

const QUERY = `query ($account: string!, $month: Time!, $recent: Time!, $midnight: Time!, $today: Date!, $now: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    storage: r2StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $recent, datetime_leq: $now }) { max { payloadSize metadataSize } dimensions { bucketName } }
    operations: r2OperationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $month, datetime_leq: $now }) { sum { requests } dimensions { actionType } }
    workers: workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: $midnight, datetime_leq: $now }) { sum { requests } }
    database: d1AnalyticsAdaptiveGroups(limit: 1, filter: { date_geq: $today }) { sum { rowsRead rowsWritten } }
  } }
}`;

interface Answer {
  data?: { viewer: { accounts: {
    storage: { max: { payloadSize: number; metadataSize: number } }[];
    operations: { sum: { requests: number }; dimensions: { actionType: string } }[];
    workers: { sum: { requests: number } }[];
    database: { sum: { rowsRead: number; rowsWritten: number } }[];
  }[] } } | null;
}

/** How much of Cloudflare's free amounts is used, or undefined when that can't be read. */
export async function usage({ USAGE_TOKEN, USAGE_ACCOUNT }: UsageEnv, now: number): Promise<Usage[] | undefined> {
  const iso = (at: number) => new Date(at * 1000).toISOString();
  const midnight = now - (now % 86400);
  try {
    const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { authorization: `Bearer ${USAGE_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: {
        account: USAGE_ACCOUNT, month: iso(now - MONTH), recent: iso(now - 86400), midnight: iso(midnight), today: iso(midnight).slice(0, 10), now: iso(now),
      } }),
      signal: AbortSignal.timeout(10_000),
    });
    const account = ((await response.json()) as Answer).data?.viewer.accounts[0];
    if (!account) throw new Error(`Error ${response.status}`);
    // Whoever uses R2 has both. One without the other is a gap in the statistics, not a zero.
    if (!account.storage.length !== !account.operations.length) throw new Error('R2 numbers are incomplete');

    const add = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0);
    const operations = (wanted: (type: string) => boolean) =>
      add(account.operations.filter(({ dimensions }) => wanted(dimensions.actionType)).map(({ sum }) => sum.requests));
    return [
      { id: 'r2-storage', name: 'R2 storage', used: add(account.storage.map(({ max }) => max.payloadSize + max.metadataSize)), free: 10e9, bytes: true, above: COSTS },
      { id: 'r2-writes', name: 'R2 writes in 31 days', used: operations((type) => !FREE.includes(type) && !READS.includes(type)), free: 1e6, above: COSTS },
      { id: 'r2-reads', name: 'R2 reads in 31 days', used: operations((type) => READS.includes(type)), free: 10e6, above: COSTS },
      { id: 'workers', name: 'Workers requests today', used: account.workers[0]?.sum.requests ?? 0, free: 100e3, above: STOPS },
      { id: 'd1-reads', name: 'D1 rows read today', used: account.database[0]?.sum.rowsRead ?? 0, free: 5e6, above: STOPS },
      { id: 'd1-writes', name: 'D1 rows written today', used: account.database[0]?.sum.rowsWritten ?? 0, free: 100e3, above: STOPS },
    ];
  } catch (error) {
    console.error('Free amounts not read', error);
    return undefined;
  }
}

const number = new Intl.NumberFormat('en-US');
const show = (value: number, bytes?: boolean) =>
  bytes ? `${number.format(Math.round(value / 1e7) / 100)} GB` : number.format(value);

export const share = ({ used, free }: Usage) => (used * 100) / free;
export const percentUsed = (item: Usage) => (share(item) > 0 && share(item) < 1 ? '<1%' : `${Math.floor(share(item))}%`);
export const amount = ({ used, free, bytes }: Usage) => `${show(used, bytes)} of ${show(free, bytes)}`;

/** The id of each possible alarm, with its text when it is due and '' when it is not. */
export function alarms(items: Usage[] | undefined, note = ''): [id: string, text: string][] {
  if (!items) return [[UNREAD, 'Free amounts at Cloudflare: can’t be read, so nothing warns you before they are used up. Look at USAGE_TOKEN.']];
  return [
    [UNREAD, ''],
    ...items.flatMap((item) => STEPS.map((step): [string, string] => [
      `${PREFIX}${item.id}/${step}`,
      share(item) >= step ? `${item.name}: ${percentUsed(item)} of the free amount used, ${amount(item)}. ${item.above}.${note && step === 80 && item.above === COSTS ? ` ${note}` : ''}` : '',
    ])),
  ];
}

export const isUsage = ({ service }: Outage) => service.startsWith(PREFIX);

/** The line in the message to the phone. */
export function usageLine({ service, reason, ended }: Outage): string {
  if (ended === null) return `🟠 ${reason}`;
  const name = reason.slice(0, reason.indexOf(':'));
  return `🟢 ${name}: ${service === UNREAD ? 'can be read again' : `back under ${service.split('/')[2]}% of the free amount`}.`;
}
