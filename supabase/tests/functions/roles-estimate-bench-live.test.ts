/**
 * Plan 47, how close the estimate is to the close read: the Roles bench's made-up people and real postings
 * (fixtures/roles), each pair scored twice. Once by the real close read through the real server path (as
 * roles-bench-live.test.ts does), and once by `estimateFit` from the listing alone, with no model: first as a role
 * nobody has read yet (its text only), then as a role read once for someone else (its requirements known). The bench
 * prints the two side by side with their rank correlation (Spearman) and mean absolute error, which is how the
 * weights in core `ESTIMATE_WEIGHTS` were set.
 *
 * Run by hand, never in CI, and never with an API key: every model call goes through the developer's own Claude
 * login, as in roles-bench-live.test.ts.
 *
 *   ORBIT_ROLES_BENCH=1 ROLES_BENCH_VIA=cli \
 *     pnpm --filter @orbit/supabase-tests exec vitest run functions/roles-estimate-bench-live.test.ts
 *
 * ROLES_BENCH_OUT=<file> also writes every pair as JSON (the profile as read, the role, its requirements, the close
 * read's score and parts), so the weights can be tried again without another model call:
 *
 *   ROLES_ESTIMATE_PAIRS=<that file> pnpm --filter @orbit/supabase-tests exec vitest run \
 *     functions/roles-estimate-bench-live.test.ts
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimateFit } from '../../../packages/core/src/roles/estimate.ts';
import type {
  Fit,
  Job,
  JobListing,
  JobRequirement,
  JobSource,
  ProfileLines,
  RoleProfile,
} from '../../../packages/core/src/roles/types.ts';
import type { RoleSources } from '../../functions/_shared/roles/contracts.ts';
import { keep } from '../../functions/_shared/roles/intake.ts';
import { readProfile, saveProfile } from '../../functions/_shared/roles/profile.ts';
import { ROLE_TIMEOUTS } from '../../functions/_shared/roles/score.ts';
import { scoreOne } from '../../functions/_shared/roles/search.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import { agentConfig, fakeNet, type NetCall, signedInUser } from '../helpers/agents.ts';
import { cliMessages, cliTotals } from '../helpers/cli-anthropic.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

const VIA_CLI = process.env.ROLES_BENCH_VIA === 'cli';
const SHIM = process.env.ROLES_BENCH_SHIM?.replace(/\/+$/, '');
const KEPT = process.env.ROLES_ESTIMATE_PAIRS;
const LIVE = !!process.env.ORBIT_ROLES_BENCH && (VIA_CLI || !!SHIM);
const PARALLEL = Math.max(1, Number(process.env.ROLES_BENCH_PARALLEL ?? 8));

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/roles/${name}`, import.meta.url), 'utf8'));

interface Posting {
  id: string;
  source: JobSource;
  company: string;
  title: string;
  location: string;
  url: string;
  text: string;
}

/** One pair as the bench keeps it. */
export interface EstimatePair {
  student: string;
  posting: string;
  profile: RoleProfile;
  job: Job;
  text: string;
  requirements: JobRequirement[];
  model: Pick<Fit, 'score' | 'raw' | 'parts' | 'caps'>;
}

/** Ranks with ties shared, for Spearman. */
function ranks(xs: number[]): number[] {
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.x === order[i]!.x) j++;
    for (let k = i; k <= j; k++) out[order[k]!.i] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

export function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export const spearman = (a: number[], b: number[]) => pearson(ranks(a), ranks(b));
export const meanAbs = (a: number[], b: number[]) =>
  a.reduce((s, x, i) => s + Math.abs(x - b[i]!), 0) / Math.max(1, a.length);

/** The table and the agreement, for pairs already scored by the close read. */
export function agreement(pairs: EstimatePair[]): {
  lines: string[];
  listing: { spearman: number; mae: number };
  known: { spearman: number; mae: number };
  n: number;
} {
  const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));
  const model: number[] = [];
  const fromListing: number[] = [];
  const fromKnown: number[] = [];
  const lines: string[] = [];
  for (const p of pairs) {
    const a = estimateFit(p.job, p.text, p.profile);
    const b = estimateFit(p.job, p.text, p.profile, { requirements: p.requirements });
    model.push(p.model.score);
    fromListing.push(a.score);
    fromKnown.push(b.score);
    const parts = (f: Pick<Fit, 'parts'>) =>
      (['skills', 'experience', 'education', 'level', 'goals'] as const)
        .map((k) => (f.parts[k] === undefined ? ' --' : pad(String(Math.round(f.parts[k]! * 100)), 3)))
        .join(' ');
    lines.push(
      `${pad(p.student, 20)} ${pad(p.job.title, 40)} read ${pad(String(p.model.score), 3)} [${parts(p.model)}]  listing ${pad(String(a.score), 3)} [${parts(a)}]  known ${pad(String(b.score), 3)} [${parts(b)}]`,
    );
  }
  return {
    lines,
    listing: { spearman: spearman(model, fromListing), mae: meanAbs(model, fromListing) },
    known: { spearman: spearman(model, fromKnown), mae: meanAbs(model, fromKnown) },
    n: pairs.length,
  };
}

function report(pairs: EstimatePair[]) {
  const a = agreement(pairs);
  console.log(
    [
      `\n${'student'.padEnd(20)} ${'role'.padEnd(40)} the close read [sk ex ed lv go]  the estimate from the listing  with the requirements known`,
      ...a.lines,
      `\npairs: ${a.n}`,
      `estimate from the listing alone: Spearman ${a.listing.spearman.toFixed(3)}, mean absolute error ${a.listing.mae.toFixed(1)}`,
      `estimate with requirements known: Spearman ${a.known.spearman.toFixed(3)}, mean absolute error ${a.known.mae.toFixed(1)}`,
    ].join('\n'),
  );
  return a;
}

describe.skipIf(!KEPT || !existsSync(KEPT))('Roles estimate against kept close reads (no model)', () => {
  it('ranks roles as the close read does', () => {
    const pairs: EstimatePair[] = JSON.parse(readFileSync(KEPT!, 'utf8')).pairs;
    const a = report(pairs);
    expect(a.listing.spearman).toBeGreaterThanOrEqual(0.6);
  });
});

describe.skipIf(!LIVE)('Roles estimate against the close read (live, through the CLI)', () => {
  let t: TestDb;
  if (LIVE) Object.assign(ROLE_TIMEOUTS, { text: 30_000, requirements: 240_000, score: 240_000 });
  beforeAll(async () => {
    t = await freshDb();
  });
  afterAll(async () => {
    await t?.pg.close();
    console.log(`model calls: ${cliTotals.calls}, tokens in ${cliTotals.input}, out ${cliTotals.output}`);
  });

  it('ranks roles as the close read does', async () => {
    const PROFILES: { profiles: { id: string; lines: ProfileLines }[] } = fixture('profiles.json');
    const POSTINGS: { postings: Posting[] } = fixture('postings.json');
    const net = fakeNet((c: NetCall) => {
      if (!c.url.startsWith('https://api.anthropic.com/')) return undefined;
      if (VIA_CLI) return cliMessages(c.body as Parameters<typeof cliMessages>[0]);
      return fetch(`${SHIM}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(c.body),
      });
    });
    const s = makeServices(agentConfig(net, { anthropicKey: 'sk-ant-bench-placeholder' }), { db: t.db });
    const sources: RoleSources = {
      keep,
      async text(db, _net, jobId) {
        const [r] = await db.sql<{ text: string | null }>`
          select text from orbit_private.jobs where id = ${jobId}::uuid`;
        return r?.text ?? undefined;
      },
      linkedinSearch: async () => [],
      async readUrl(_net, url) {
        const p = POSTINGS.postings.find((x) => x.url === url);
        if (!p) return { problem: 'not in the fixtures' };
        return {
          source: p.source,
          externalId: p.id,
          companyName: p.company,
          title: p.title,
          locations: p.location
            .split(/;\s*/)
            .map((x) => x.trim())
            .filter(Boolean),
          url: p.url,
          text: p.text,
        } satisfies JobListing;
      },
    };
    const pool = async <T>(n: number, jobs: (() => Promise<T>)[]): Promise<T[]> => {
      const out: T[] = new Array(jobs.length);
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(n, jobs.length) }, async () => {
          while (next < jobs.length) {
            const i = next++;
            out[i] = await jobs[i]!();
          }
        }),
      );
      return out;
    };
    const people = await pool(
      PARALLEL,
      PROFILES.profiles.map((student) => async () => {
        const u = await signedInUser(t);
        const read = await readProfile(s, u.userId, student.lines);
        const proposed = read.proposed!;
        const profile: RoleProfile = { ...proposed, kinds: proposed.kinds.map((k) => ({ ...k, on: true })) };
        await saveProfile(t.db, u.userId, profile, new Date());
        return { id: student.id, userId: u.userId, profile };
      }),
    );
    const one = async (who: (typeof people)[number], p: Posting): Promise<EstimatePair | undefined> => {
      const r = await scoreOne(s, { sources }, who.userId, { url: p.url }).catch(() => undefined);
      const f = r?.match?.fit;
      if (!r?.match || !f || f.estimated) return undefined;
      const [row] = await t.db.sql<{ text: string | null; requirements: JobRequirement[] | null }>`
        select text, requirements from orbit_private.jobs where id = ${r.match.job.id}::uuid`;
      return {
        student: who.id,
        posting: p.id,
        profile: who.profile,
        job: r.match.job,
        text: row?.text ?? p.text,
        requirements: row?.requirements ?? [],
        model: { score: f.score, raw: f.raw, parts: f.parts, caps: f.caps },
      };
    };
    // the first person reads every posting, so its requirements are read once and kept for the others
    const first = await pool(
      PARALLEL,
      POSTINGS.postings.map((p) => () => one(people[0]!, p)),
    );
    const rest = await pool(
      PARALLEL,
      people.slice(1).flatMap((who) => POSTINGS.postings.map((p) => () => one(who, p))),
    );
    const pairs = [...first, ...rest].filter((x): x is EstimatePair => !!x);
    if (process.env.ROLES_BENCH_OUT)
      writeFileSync(process.env.ROLES_BENCH_OUT, JSON.stringify({ at: new Date().toISOString(), pairs }));
    const a = report(pairs);
    expect(pairs.length).toBeGreaterThan(PROFILES.profiles.length * POSTINGS.postings.length * 0.9);
    expect(a.listing.spearman).toBeGreaterThanOrEqual(0.6);
  }, 3_600_000);
});
