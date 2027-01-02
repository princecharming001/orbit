import type {
  ChatStage,
  DismissSignal,
  OutreachExample,
  Person,
  Recommendation,
  Touchpoint,
} from '@orbit/core';
import { feedback } from '../db/repo';
import { db } from '../db/schema';
import { addToPipeline, removeFromPipeline } from './pipelineAdd';

/** Why a recommendation was not a fit, as Discover offers them. */
export const RECOMMENDATION_DISMISS_REASONS = {
  wrong_role: 'Wrong role',
  wrong_company: 'Wrong company',
  know_them: 'Already know them',
  not_now: 'Not now',
} as const;
export type RecommendationDismissReason = keyof typeof RECOMMENDATION_DISMISS_REASONS;

/** Saved people stay at the top of Discover until the student writes to them. */
export async function saveRecommendation(id: string): Promise<boolean> {
  const r = await db.recommendations.get(id);
  if (!r) return false;
  await db.recommendations.update(id, { status: 'saved' });
  return true;
}

/**
 * Save someone Discover suggested: saving a person is putting them at To contact, so they get a card there (someone
 * with an open card keeps it where it is) and the suggestion is kept as saved. `chatId` is the card this save opened,
 * for Undo (undoSaveRecommendedPerson); undefined when they had one already or the suggestion is gone.
 */
export async function saveRecommendedPerson(
  user: { id: string },
  id: string,
): Promise<{ saved: boolean; chatId?: string }> {
  const r = await db.recommendations.get(id);
  if (!r || r.userId !== user.id) return { saved: false };
  await saveRecommendation(id);
  const got = await addToPipeline(user, r.personId, { reason: 'discover:saved' });
  return { saved: true, chatId: got?.added ? got.chat.id : undefined };
}

/** Undo for saveRecommendedPerson: the card it opened goes (if nothing happened on it), and the save is taken back. */
export async function undoSaveRecommendedPerson(id: string, chatId?: string): Promise<void> {
  if (chatId) await removeFromPipeline([chatId]);
  await unsaveRecommendation(id);
}

/** Unsave: back among the others, ranked by its score. */
export async function unsaveRecommendation(id: string): Promise<boolean> {
  const r = await db.recommendations.get(id);
  if (r?.status !== 'saved') return false;
  await db.recommendations.update(id, { status: 'new' });
  return true;
}

/** Not a fit: Orbit learns from the reason for the next list. Undo puts it back as new. */
export async function dismissRecommendation(
  userId: string,
  id: string,
  reason: RecommendationDismissReason,
): Promise<boolean> {
  const r = await db.recommendations.get(id);
  if (!r || r.userId !== userId) return false;
  await db.recommendations.update(id, { status: 'dismissed', dismissedReason: reason });
  await feedback(userId, 'recommendation_dismiss', { reason, refTable: 'recommendations', refId: id });
  return true;
}

export async function restoreRecommendation(id: string): Promise<boolean> {
  const r = await db.recommendations.get(id);
  if (!r) return false;
  await db.recommendations.update(id, { status: 'new', dismissedReason: undefined });
  return true;
}

/**
 * A cold recommendation: someone known only from LinkedIn, never talked to, and not pointed to by anyone or in the
 * student's own club. Discover suggests an intro when someone on the best route knows them, else a first message.
 */
export function isColdRecommendation(
  person: Pick<Person, 'strength' | 'primaryEmail'>,
  rec: Pick<Recommendation, 'reasons'>,
): boolean {
  return (
    person.strength < 0.2 &&
    !person.primaryEmail &&
    !rec.reasons.some((x) => x.code === 'referred' || x.code === 'shared_org_now')
  );
}

/** The channel a first message to this person goes on: email when there is an address, LinkedIn otherwise. */
export function outreachChannelFor(person: Pick<Person, 'primaryEmail'>): 'gmail' | 'linkedin' {
  return person.primaryEmail ? 'gmail' : 'linkedin';
}

/** Who on the best route could introduce the student: the first hop of a route with at least two hops. */
export function introducerIdFor(rec: Pick<Recommendation, 'bestPath'>): string | undefined {
  return rec.bestPath && rec.bestPath.hops.length >= 2 ? rec.bestPath.hops[0]!.toId : undefined;
}

/** Stages a chat reaches once the student's first message went out. */
const SENT_STAGES = new Set<ChatStage>([
  'outreach_sent',
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
  'nurturing',
  'declined',
  'no_response',
]);
/** Stages that mean the person wrote back and the conversation went on. */
const REPLIED_STAGES = new Set<ChatStage>([
  'replied',
  'scheduling',
  'scheduled',
  'completed',
  'followed_up',
  'nurturing',
]);

/**
 * What Discover learns from: the people the student wrote to (their titles and companies; those who replied count
 * double when ranked) and the cards they turned down with a reason (a wrong company or role). Read by the network
 * recommendations and by the feed of new people alike.
 */
export async function loadDiscoverSignals(
  userId: string,
  extraDismissed: DismissSignal[] = [],
): Promise<{ outreach: OutreachExample[]; dismissed: DismissSignal[] }> {
  const [chats, recs] = await Promise.all([
    db.chats.where('userId').equals(userId).toArray(),
    db.recommendations
      .where('userId')
      .equals(userId)
      .filter((r) => r.status === 'dismissed' && !!r.dismissedReason)
      .toArray(),
  ]);
  const sent = chats.filter((c) => SENT_STAGES.has(c.stage));
  const ids = [...new Set([...sent.map((c) => c.personId), ...recs.map((r) => r.personId)])];
  const people = new Map(
    (await db.people.bulkGet(ids)).filter((p): p is Person => !!p).map((p) => [p.id, p]),
  );
  const outreach: OutreachExample[] = [];
  const seen = new Set<string>();
  for (const c of sent) {
    const p = people.get(c.personId);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    outreach.push({
      name: p.firstName || undefined,
      title: p.currentTitle,
      company: p.currentOrganizationRaw,
      replied:
        REPLIED_STAGES.has(c.stage) || chats.some((x) => x.personId === p.id && REPLIED_STAGES.has(x.stage)),
    });
  }
  const dismissed: DismissSignal[] = [
    ...recs.map((r) => {
      const p = people.get(r.personId);
      return { reason: r.dismissedReason!, title: p?.currentTitle, company: p?.currentOrganizationRaw };
    }),
    ...extraDismissed,
  ];
  return { outreach, dismissed };
}

/** The student wrote to them (outside a chat) lately and they have not answered: they are not suggested again. */
const WAITING_DAYS = 90;
export function waitingOnThem(
  personId: string,
  touches: Pick<Touchpoint, 'personId' | 'kind' | 'occurredAt'>[],
  now: Date,
): boolean {
  const mine = touches.filter((t) => t.personId === personId);
  const out = mine
    .filter((t) => t.kind === 'email_out' || t.kind === 'linkedin_out')
    .map((t) => t.occurredAt)
    .sort()
    .at(-1);
  if (!out || now.getTime() - new Date(out).getTime() > WAITING_DAYS * 86_400_000) return false;
  return !mine.some((t) => (t.kind === 'email_in' || t.kind === 'linkedin_in') && t.occurredAt > out);
}

/** Everyone the student is waiting on (waitingOnThem), from all their touches at once. */
export function waitingSet(
  touches: Pick<Touchpoint, 'personId' | 'kind' | 'occurredAt'>[],
  now: Date,
): Set<string> {
  const byPerson = new Map<string, typeof touches>();
  for (const t of touches) byPerson.set(t.personId, [...(byPerson.get(t.personId) ?? []), t]);
  return new Set([...byPerson].filter(([id, ts]) => waitingOnThem(id, ts, now)).map(([id]) => id));
}
