/**
 * Runs a list of asks over one network through the real `search_network` tool, the way the chat does, and says for
 * each how many people the student ends up with. Counts and the search's own words only: no name is kept.
 *
 * Every ask starts from the same place: the sets, the turn's searches, the documents and the reader's answers of the
 * ask before are gone, and each ask is its own conversation. Company facts are put in the browser's cache before the
 * first ask, so nothing is fetched and both an account and a local copy read the same ones.
 */
import type { FriendShare, User } from '@orbit/core';
import type { CompanyFact } from '@orbit/core/search';
import { db, wipeDatabase } from '../../../../db/schema';
import { createLocalUser } from '../../../../engine/account';
import { getSet } from '../../../../engine/networkSearch';
import { resetSearchDataForTests } from '../../../../engine/networkSearch/data';
import { resetDocsForTests } from '../../../../engine/networkSearch/docs';
import { resetServerSyncForTests } from '../../../../engine/serverSync';
import { claudeReachable } from '../../../../integrations/anthropic';
import {
  clearSession,
  completeSignIn,
  resetSessionForTests,
  setOrbitApiBaseForTests,
  setOrbitApiFetchForTests,
} from '../../../../integrations/orbitApi';
import {
  createFakeOrbitApi,
  type FakeOrbitApi,
  fakeAccountUser,
  fakeFriend,
} from '../../../../test/fakeOrbitApi';
import { execute, modelResult, registry } from '../../../registry';
import { resetTurnSearchesForTests } from '../../../tools/search';
import { makeCtx } from '../../helpers';
import type { Ask } from './asks';
import { type JudgeMode, judgeReads, setJudge } from './judge';
import { HOME_SCHOOL, type Network, slugOf } from './synthetic';

/** One ask, measured. Every field is a count, a flag or a word of Orbit's own, never a person's. */
export interface AskRecord {
  id: string;
  about: Ask['about'];
  plan: boolean;
  /** the card: people_table, text (one person in a sentence), clarify, error */
  kind: string;
  /** why there was no answer, when the tool refused (Orbit's words) */
  error?: string;
  /** the search's own counts over the student's people; absent when no search ran */
  counts?: {
    strong: number;
    likely: number;
    uncheckedListed: number;
    uncheckedSilent: number;
    no: number;
    total: number;
  };
  /** people of the student's own who fit: strong and likely, without the unread ones */
  found: number;
  /** people the search counts as likely only because nobody has read them against a must-have criterion yet */
  unread: number;
  /** rows of the student's own people on the card, when it is not the ladder */
  listed: number;
  /** people named in a sentence instead of a card */
  named: number;
  /** the ladder, when nobody fits: how many people each tier shows */
  fallback: { shown: boolean; rows: number; tiers: Record<string, number> };
  nextStep: boolean;
  /** the tools nextStep names, in order */
  nextTools: string[];
  relaxed?: string;
  /** people beyond the student's own (friends, groups, outside), by the field that carries them */
  beyond: Record<string, number>;
  /** fields this harness does not know, described by their shape */
  extra: { model?: unknown; ui?: unknown; set?: unknown };
  /** what the reader did */
  reads: { people: number; calls: number; passes: number };
  ms: number;
}

const MODEL_KEYS = new Set(
  'setId counts replyStyle notes relaxed unsupported notOnFile nextStep thenSuggest nextTier stillToCheck judgeFailed profilesReadNow noAiCheck notCheckedForWho rows shownToStudent'.split(
    ' ',
  ),
);
const UI_KEYS = new Set(
  'setId ask askHash counts notes relaxed unknownBy remaining judgeFailed judgeUnavailable profilesRead unsupported skipped rows topic nearFit fallback missed applied nameRead table onlyOne'.split(
    ' ',
  ),
);
const SET_KEYS = new Set(
  'id userId ask askHash spec notes say skipped noJudge relaxed result judged judgedIds judgeFailed judgeUnavailable screened screenFailed profilesRead at'.split(
    ' ',
  ),
);
/** A field that carries people who are not the student's own. */
const BEYOND = /friend|through|group|classmate|outside|beyond|others/i;

/** A value without what it says: numbers and flags as they are, text by its length, lists by their size. */
function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return `text(${v.length})`;
  if (Array.isArray(v)) {
    const first = v[0];
    return {
      n: v.length,
      ...(first && typeof first === 'object' && depth < 3 ? { first: shapeOf(first, depth + 1) } : {}),
    };
  }
  if (v instanceof Map || v instanceof Set) return { n: v.size };
  if (v && typeof v === 'object') {
    // a key that is not a plain field name could be a person or a label: counted, not written
    const all = Object.entries(v).filter(([, x]) => x !== undefined);
    const plain = all.filter(([k]) => /^[a-z][A-Za-z0-9]{0,30}$/.test(k));
    if (depth >= 3 || plain.length < all.length) return { keys: all.length };
    return Object.fromEntries(plain.map(([k, x]) => [k, shapeOf(x, depth + 1)]));
  }
  return typeof v;
}

function unknownFields(v: unknown, known: ReadonlySet<string>): Record<string, unknown> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const rest = Object.entries(v).filter(([k, x]) => !known.has(k) && x !== undefined);
  return rest.length ? Object.fromEntries(rest.map(([k, x]) => [k, shapeOf(x)])) : undefined;
}

/** How many people a field holds: a list's length, or the list (or the count) inside an object. */
function peopleIn(v: unknown): number {
  if (Array.isArray(v)) {
    // sections, each with its own rows
    if (v.some((x) => Array.isArray((x as { rows?: unknown })?.rows)))
      return v.reduce((n: number, x) => n + peopleIn((x as { rows?: unknown }).rows), 0);
    return v.length;
  }
  if (!v || typeof v !== 'object') return 0;
  const o = v as Record<string, unknown>;
  if (typeof o.total === 'number') return o.total;
  if (typeof o.found === 'number') return o.found;
  if (typeof o.count === 'number') return o.count;
  for (const k of ['rows', 'people', 'matches']) if (Array.isArray(o[k])) return o[k].length;
  return 0;
}

function beyondIn(...payloads: unknown[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of payloads)
    for (const [k, v] of Object.entries((p as Record<string, unknown>) ?? {})) {
      if (!BEYOND.test(k)) continue;
      const n = peopleIn(v);
      if (n) out[k] = Math.max(out[k] ?? 0, n);
    }
  return out;
}

const YOU = { fullName: 'Jordan Lee', firstName: 'Jordan', lastName: 'Lee', email: 'jordan@example.edu' };

interface World {
  user: User;
  api?: FakeOrbitApi;
}

/** A fresh browser holding this network, signed in against the fake server when a friend shares theirs. */
async function seed(
  net: Network,
  facts: readonly CompanyFact[],
  shares?: readonly FriendShare[],
): Promise<World> {
  await wipeDatabase();
  resetSearchDataForTests();
  resetDocsForTests();
  const user = await createLocalUser({
    ...YOU,
    school: net.school ?? HOME_SCHOOL,
    onboardingCompletedAt: '2026-10-01T12:00:00.000Z',
  });
  await db.people.bulkPut(net.people.map((p) => ({ ...p, userId: user.id })));
  await db.affiliations.bulkPut(net.affiliations.map((a) => ({ ...a, userId: user.id })));
  await putFacts(facts);
  if (!shares) {
    setOrbitApiBaseForTests(null);
    return { user };
  }
  const api = createFakeOrbitApi({
    user: fakeAccountUser({ ...YOU, id: user.id, school: net.school ?? HOME_SCHOOL }),
  });
  // someone the friend and the student both know is one person: the server joins them by their LinkedIn handle
  const mine = new Map(net.people.filter((p) => p.linkedinSlug).map((p) => [p.linkedinSlug, p.id]));
  api.state.friends.push(
    fakeFriend({
      userId: '5b1f0c52-9a3e-4d4a-8a57-0d3c6b1e7f20',
      name: 'Riley Park',
      people: shares.map((s) => {
        const same = mine.get(s.linkedinSlug ?? slugOf(s.displayName));
        return same ? { ...s, matchesPersonId: same } : { ...s };
      }),
    }),
  );
  setOrbitApiBaseForTests(api.base);
  setOrbitApiFetchForTests(api.fetch);
  const signed = await completeSignIn(`#code=${api.code}`);
  if (!signed.ok) throw new Error(signed.message);
  return { user, api };
}

/** The facts as the browser keeps them, dated now so no search goes to fetch newer ones. */
async function putFacts(facts: readonly CompanyFact[]): Promise<void> {
  await db.searchCache.put({
    key: 'companyFacts',
    userId: '',
    at: new Date().toISOString(),
    value: { facts: [...facts], at: new Date().toISOString(), fetchedAt: Date.now() },
  });
}

type Module = Record<string, unknown>;
/** The search's own modules, so one added later is reset too. data.ts is left out: it holds the school list and the facts. */
const MODULES = import.meta.glob<Module>([
  '../../../../engine/networkSearch/*.ts',
  '!../../../../engine/networkSearch/*.test.ts',
  '!../../../../engine/networkSearch/data.ts',
]);

/** Every `reset...ForTests` the search folder has. */
async function resetSearchModules(): Promise<void> {
  for (const load of Object.values(MODULES))
    for (const [name, fn] of Object.entries(await load()))
      if (/^reset\w*ForTests$/.test(name) && typeof fn === 'function') (fn as () => void)();
}

async function forgetLastAsk(facts: readonly CompanyFact[], mode: JudgeMode): Promise<void> {
  await resetSearchModules();
  resetTurnSearchesForTests();
  await db.searchCache.clear();
  await putFacts(facts);
  setJudge(mode);
}

async function leave(): Promise<void> {
  await clearSession();
  resetSessionForTests();
  resetServerSyncForTests();
  setOrbitApiFetchForTests(undefined);
  setOrbitApiBaseForTests(undefined);
  setJudge('none');
}

type Ui = {
  setId?: string;
  rows?: { band: string }[];
  table?: { result: { rows: { aside?: string }[] } };
  fallback?: { tier: string; rows: unknown[] }[];
  onlyOne?: { setId?: string };
};

export async function runAsks(opts: {
  network: Network;
  asks: readonly Ask[];
  judge: JudgeMode;
  /** what one friend on Orbit shares; given, the student is signed in and has that friend */
  friendShares?: readonly FriendShare[];
  /** what Orbit knows about companies; none by default */
  facts?: readonly CompanyFact[];
  now?: Date;
}): Promise<AskRecord[]> {
  const facts = opts.facts ?? [];
  const now = opts.now ?? new Date();
  const out: AskRecord[] = [];
  const { user } = await seed(opts.network, facts, opts.friendShares);
  try {
    setJudge(opts.judge);
    if (claudeReachable('chat', 'judge') !== (opts.judge === 'scripted'))
      throw new Error(
        'The test file must mock integrations/anthropic with withScriptedJudge (see judge.ts).',
      );
    for (const a of opts.asks) {
      await forgetLastAsk(facts, opts.judge);
      const t0 = performance.now();
      const ctx = makeCtx(user, { caller: 'llm', now, conversationId: `net_${a.id}`, said: a.said });
      const env = await execute('search_network', a.input, ctx);
      out.push({ ...(await measure(a, env)), reads: judgeReads(), ms: Math.round(performance.now() - t0) });
    }
  } finally {
    await leave();
  }
  return out;
}

async function measure(
  a: Ask,
  env: Awaited<ReturnType<typeof execute>>,
): Promise<Omit<AskRecord, 'reads' | 'ms'>> {
  const ui = ((env.data as { ui?: Ui } | undefined)?.ui ?? {}) as Ui;
  const model = ((modelResult('search_network', env).data as object | undefined) ?? {}) as Record<
    string,
    unknown
  >;
  const setId = ui.setId ?? ui.onlyOne?.setId;
  const set = setId ? getSet(setId) : undefined;
  const counts = set?.result.counts;
  const unread = (set?.result.rows ?? []).filter(
    (r) =>
      (r.band === 'strong' || r.band === 'likely') && r.checks.some((c) => c.unread && c.need === 'must'),
  ).length;
  const next = typeof model.nextStep === 'string' ? model.nextStep : undefined;
  const named = ui.onlyOne ? 1 : 0;
  const tiers = Object.fromEntries((ui.fallback ?? []).map((f) => [f.tier, f.rows.length]));
  const extra = {
    ...(env.kind === 'error'
      ? {}
      : { model: unknownFields(model, MODEL_KEYS), ui: unknownFields(ui, UI_KEYS) }),
    set: unknownFields(set, SET_KEYS),
  };
  for (const k of Object.keys(extra) as (keyof typeof extra)[]) if (!extra[k]) delete extra[k];
  return {
    id: a.id,
    about: a.about,
    plan: !!a.plan,
    kind: env.kind,
    ...(env.kind === 'error' ? { error: env.summary } : {}),
    ...(counts ? { counts: { ...counts } } : {}),
    found: counts ? counts.strong + counts.likely - unread : 0,
    unread,
    // the closest people of a search that found nobody are rows of the table too, each with why: not people who fit
    listed:
      ui.table?.result.rows.filter((r) => !r.aside).length ??
      (ui.rows ?? []).filter((r) => r.band === 'strong' || r.band === 'likely').length,
    named,
    fallback: {
      shown: !!ui.fallback?.length,
      rows: Object.values(tiers).reduce((n, x) => n + x, 0),
      tiers,
    },
    nextStep: !!next,
    nextTools: [...new Set((next?.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter((w) => registry.has(w)))],
    ...(set?.relaxed ? { relaxed: set.relaxed } : {}),
    beyond: beyondIn(model, ui),
    extra,
  };
}
