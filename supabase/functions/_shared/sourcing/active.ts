/**
 * "Only people active on LinkedIn" (docs/plan/49, D3): of the people at the top of a search, who has posted nothing in
 * a year. Off unless the student turned it on, since most people who answer do not post, and since this is the one part
 * of the filter that asks LinkedIn anything.
 *
 * What it costs: one read of someone's posts, and one of their profile first when only their address is known. Both
 * come out of the day's profile allowance, at the share a search may use, so background reading keeps its own. An
 * answer is kept for a month and shared (whether someone posted is the same for every student), so a second search
 * over the same people reads nobody. Whoever could not be read is never left out.
 */

import { linkedinActivityMark } from '@orbit/core/linkedin/activity';
import type { SourceActiveResponse } from '@orbit/core/server/api';
import type { LinkedinActivityMark } from '@orbit/core/types';
import type { Db } from '../db.ts';
import { createUnipilePosts } from '../providers/unipilePosts';
import { cleanLinkedInUrl, linkedInSlugOf } from '../providers/unipileResearch';
import { sqlSharedCache } from '../research/web';
import { spendRead } from '../search/reading.ts';
import type { Services } from '../services.ts';
import { switchGate } from '../switches.ts';
import { activeLinkedIn } from './photos.ts';
import type { Candidate } from './search';

/** People asked about in one request: the first screen of a list. */
export const ACTIVE_MAX = 20;
/** Read at once, and for how long: past it the rest are left as not known. */
const AT_ONCE = 4;
const DEADLINE_MS = 15_000;
const KEEP_MS = 30 * 86_400_000;
/** How many of someone's latest posts are read. */
const POSTS_READ = 10;

/** One LinkedIn call, in the honest daily count (plan 41 F). Never fails the caller. */
async function countCall(db: Db, accountId: string, kind: string): Promise<void> {
  await db.sql`select public.orbit_linkedin_calls_add(${accountId}, ${kind}, 'active', 1, 0, 0)`.catch(
    () => undefined,
  );
}

export async function onlyActiveOn(db: Db, userId: string): Promise<boolean> {
  const [u] = await db.sql<{ on: boolean }>`
    select coalesce((settings->>'only_active_linkedin')::boolean, false) as on
      from orbit.users where id = ${userId}::uuid`;
  return u?.on === true;
}

interface Who {
  id: string;
  personId?: string;
  memberId?: string;
  slug?: string;
  mark?: LinkedinActivityMark | null;
}

const slugOf = (url: string | null | undefined) =>
  linkedInSlugOf(cleanLinkedInUrl(url ?? undefined))?.toLowerCase();
const cacheKeys = (w: Who) =>
  [w.memberId && `li-active:${w.memberId}`, w.slug && `li-active:${w.slug}`].filter((k): k is string => !!k);
const fresh = (m: LinkedinActivityMark | null | undefined, now: Date) =>
  !!m && now.getTime() - Date.parse(m.at) < KEEP_MS;

async function load(db: Db, userId: string, recIds: string[], personIds: string[]): Promise<Who[]> {
  // in the order they were asked: when the day's allowance is short, the top of the list is read first
  const order = [...personIds, ...recIds];
  const [people, recs] = await Promise.all([
    personIds.length
      ? db.sql<{ id: string; member: string | null; slug: string | null; mark: LinkedinActivityMark | null }>`
          select id, linkedin_member_id as member, lower(linkedin_slug) as slug, linkedin_activity as mark
            from orbit.people
           where user_id = ${userId}::uuid and id = any(${personIds}::uuid[]) and deleted_at is null`
      : [],
    recIds.length
      ? db.sql<{ id: string; candidate: Candidate }>`
          select id, candidate from orbit.recommendations
           where user_id = ${userId}::uuid and id = any(${recIds}::uuid[])`
      : [],
  ]);
  return [
    ...people.map((p) => ({
      id: p.id,
      personId: p.id,
      memberId: p.member ?? undefined,
      slug: p.slug ?? undefined,
      mark: p.mark,
    })),
    ...recs
      .filter((r) => r.candidate?.entity === 'person')
      .map((r) => ({ id: r.id, memberId: r.candidate.memberId, slug: slugOf(r.candidate.linkedinUrl) })),
  ]
    .filter((w) => w.memberId || w.slug)
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

export async function quietAmong(
  s: Pick<Services, 'db' | 'fetch' | 'env' | 'targetTake' | 'now'>,
  userId: string,
  ask: { recommendationIds: string[]; personIds: string[] },
): Promise<SourceActiveResponse> {
  const { db } = s;
  const asked = ask.recommendationIds.length + ask.personIds.length;
  if (!asked || !(await onlyActiveOn(db, userId))) return { quiet: [], unread: 0 };
  const now = s.now();
  const cache = sqlSharedCache(db, () => now.getTime());
  const who = await load(db, userId, ask.recommendationIds, ask.personIds);
  const marks = new Map<string, LinkedinActivityMark>();
  await Promise.all(
    who.map(async (w) => {
      if (fresh(w.mark, now)) return void marks.set(w.id, w.mark!);
      for (const k of cacheKeys(w)) {
        const m = (await cache.get(k)) as LinkedinActivityMark | undefined;
        if (fresh(m, now)) return void marks.set(w.id, m!);
      }
    }),
  );
  const left = who.filter((w) => !marks.has(w.id));
  const account = left.length ? await activeLinkedIn(db, userId) : undefined;
  const engage = createUnipilePosts({
    fetch: s.fetch,
    apiKey: s.env.unipileKey,
    baseUrl: s.env.unipileBase,
    gate: switchGate(db, 'unipile_reads'),
    targetTake: s.targetTake,
  });
  if (account && engage.configured) {
    const until = Date.now() + DEADLINE_MS;
    let stop = false;
    const readOne = async (w: Who): Promise<void> => {
      let memberId = w.memberId;
      if (!memberId) {
        if (!(await spendRead(db, 'profile', account, now, 'ask'))) return void (stop = true);
        const p = await engage.profile(account, w.slug!, { visible: false });
        await countCall(db, account, 'profile');
        // the account needs the student, or LinkedIn says slow down: nobody else is asked about
        if (!p.ok) return void (stop ||= p.kind !== 'not_found');
        memberId = p.value.memberId;
        if (!memberId) return;
      }
      if (!(await spendRead(db, 'profile', account, now, 'ask'))) return void (stop = true);
      const posts = await engage.posts(account, memberId, { limit: POSTS_READ });
      await countCall(db, account, 'posts');
      if (!posts.ok)
        return void (stop ||= ['account', 'rate_limited', 'busy', 'off', 'unconfigured'].includes(
          posts.kind,
        ));
      const mark = linkedinActivityMark(posts.value, now);
      marks.set(w.id, mark);
      await Promise.all([
        ...cacheKeys({ ...w, memberId }).map((k) => cache.put(k, 'li-active', mark, KEEP_MS)),
        w.personId
          ? db.sql`
              update orbit.people set linkedin_activity = ${mark}::jsonb
               where id = ${w.personId}::uuid and user_id = ${userId}::uuid`
          : undefined,
      ]);
    };
    const queue = [...left];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        while (!stop && Date.now() < until) {
          const w = queue.shift();
          if (!w) return;
          await readOne(w).catch(() => undefined);
        }
      }),
    );
  }
  return {
    quiet: who.filter((w) => marks.get(w.id)?.yearQuiet).map((w) => w.id),
    unread: asked - marks.size,
  };
}
