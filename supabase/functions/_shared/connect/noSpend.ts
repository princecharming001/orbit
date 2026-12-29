/**
 * The connector (apps/mcp) never spends Orbit's money: the student's own assistant does the thinking. Three guards,
 * each enough by itself:
 *   1. noSpendEnv: the services are built without the key of any provider that charges by the call;
 *   2. noSpendFetch: a request to one of those providers is refused, whatever built it, and reported;
 *   3. noSpendQueue: only jobs that cost nothing are queued. A paid one (research, looking up an address) is left out,
 *      since the worker that would run it has every key.
 */
import type { Queue } from '../queue.ts';
import type { AgentEnv } from '../services.ts';

const PAID_KEYS = [
  'anthropicKey',
  'exaKey',
  'apolloKey',
  'hunterKey',
  'enrowKey',
  'icypeasKey',
  'reoonKey',
  'serperKey',
  'parallelKey',
  'villageKey',
  'villageBase',
  // nothing is mailed from here either
  'resendKey',
  'resendFrom',
  'resendReplyTo',
  'pictureStore',
] as const satisfies readonly (keyof AgentEnv)[];

/** The services' environment without any key that costs money per call. */
export function noSpendEnv(env: AgentEnv): AgentEnv {
  const out: AgentEnv = { ...env, claudeBatch: 'off' };
  for (const k of PAID_KEYS) delete out[k];
  return out;
}

const PAID_HOSTS = [
  'anthropic.com',
  'exa.ai',
  'apollo.io',
  'hunter.io',
  'enrow.io',
  'icypeas.com',
  'reoon.com',
  'serper.dev',
  'parallel.ai',
  'village.do',
  'openai.com',
];

export function isPaidHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return PAID_HOSTS.some((p) => h === p || h.endsWith(`.${p}`));
}

export class SpendRefused extends Error {
  constructor(readonly host: string) {
    super(`the connector does not call ${host}`);
    this.name = 'SpendRefused';
  }
}

/** `fetch` that refuses a paid provider; `onRefused` hears about it, since one getting this far is a bug. */
export function noSpendFetch(doFetch: typeof fetch, onRefused?: (host: string) => void): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (isPaidHost(url.hostname)) {
      onRefused?.(url.hostname);
      throw new SpendRefused(url.hostname);
    }
    return doFetch(input, init);
  };
}

/** Jobs that never call a paid provider. */
const FREE_JOBS: ReadonlySet<string> = new Set([
  'send.draft',
  'action.run',
  'score.user',
  'score.page',
  'score.ties',
  'score.person',
  'connectors.build',
  'orgs.settle',
  'friend_shares_refresh',
  'people.photo',
  'noop',
]);

export function noSpendQueue(queue: Queue): Queue {
  return {
    ...queue,
    enqueue: async (msg, opts) => (FREE_JOBS.has(msg.kind) ? queue.enqueue(msg, opts) : null),
  };
}
