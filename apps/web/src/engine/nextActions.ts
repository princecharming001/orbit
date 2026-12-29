/**
 * The suggestion strip's actions in the browser: core's nextActions (suggestions/nextAction.ts) over what this browser
 * holds, the student's dismissals (actionDismissals, synced to the account through /sync/push and /sync/pull), and
 * what a press writes for each kind. Nothing here sends: the press opens the message, or the intro ask's card, to
 * review.
 */
import { type MessageKind, type NextAction, newId, nextActions, type Person, type User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { allPeople, usePeople } from '../db/rows';
import { type ActionDismissalRow, db } from '../db/schema';
import { composeDraft, requestIntro } from './drafts';
import { messageableAmong } from './linkedinReach';

/** Where the people put away from the old "write to the people you added" card were kept: still honoured. */
export const TO_WRITE_SKIP = (userId: string) => `drafts:toWrite:skip:${userId}`;

/** The keys of the actions the student put away (and not taken back). */
export async function dismissedKeys(userId: string): Promise<Set<string>> {
  const [rows, legacy] = await Promise.all([
    db.actionDismissals.where('userId').equals(userId).toArray(),
    db.kv.get(TO_WRITE_SKIP(userId)),
  ]);
  const keys = new Set(rows.filter((r) => !r.deletedAt).map((r) => r.actionKey));
  for (const id of (legacy?.value as string[] | undefined) ?? []) keys.add(`first:${id}`);
  return keys;
}

/**
 * Every action worth a tile for this student now, read live from the database. `known`: the people, when the page
 * already has them (they are the big read, and a photo landing on one of them changes no action).
 */
export async function loadNextActions(
  userId: string,
  now = new Date(),
  known?: readonly Person[],
): Promise<NextAction[]> {
  const [
    everyone,
    chats,
    suggestions,
    outbound,
    recommendations,
    goals,
    recruiting,
    settings,
    user,
    dismissed,
  ] = await Promise.all([
    known ?? allPeople(userId),
    db.chats.where('userId').equals(userId).toArray(),
    db.suggestions.where('userId').equals(userId).toArray(),
    db.outbound.where('userId').equals(userId).toArray(),
    db.recommendations.where('userId').equals(userId).toArray(),
    db.userGoals.where('userId').equals(userId).toArray(),
    db.goals.get(userId),
    db.settings.get(userId),
    db.users.get(userId),
    dismissedKeys(userId),
  ]);
  const people = [...everyone];
  const subjects = new Map<string, string>();
  const threadIds = chats.filter((c) => c.stage === 'outreach_sent' && c.threadId).map((c) => c.threadId!);
  if (threadIds.length) {
    const threads = await db.threads.bulkGet(threadIds);
    for (const c of chats) {
      const t = c.threadId ? threads[threadIds.indexOf(c.threadId)] : undefined;
      if (t?.subject) subjects.set(c.id, t.subject);
    }
  }
  // the one LinkedIn rule: someone with an open conversation gets "Message", never a second connection request
  const messageable = await messageableAmong(
    people.filter(
      (p) => p.sources.includes('manual') && !p.primaryEmail && (p.linkedinUrl || p.linkedinSlug),
    ),
  );
  return nextActions({
    now,
    tz: user?.timezone,
    messageable,
    people,
    chats,
    suggestions,
    outbound,
    recommendations,
    goals,
    recruiting,
    settings,
    subjects,
    dismissed,
  });
}

export function useNextActions(userId: string | undefined): NextAction[] | undefined {
  const everyone = usePeople(userId);
  return useLiveQuery(async () => {
    if (!userId) return [];
    // undefined until the people are read: the page waits for the strip, so it never pushes the cards down
    return everyone && loadNextActions(userId, new Date(), everyone.list);
  }, [userId, everyone]);
}

/** Put one action away; returns the row's id, for Undo. */
export async function dismissAction(userId: string, a: NextAction, now = new Date()): Promise<string> {
  const row: ActionDismissalRow = {
    id: newId('dis'),
    userId,
    personId: a.personId,
    actionKey: a.key,
    kind: a.kind,
    dismissedAt: now.toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await db.actionDismissals.add(row);
  return row.id;
}

/** Undo: the action is back on the strip (on every device, through the sync). */
export async function undoDismissAction(id: string, now = new Date()): Promise<void> {
  await db.actionDismissals.update(id, { deletedAt: now.toISOString(), updatedAt: now.toISOString() });
}

/** What a press on a next step opens: a row of the Drafts list (a card or a started draft), or a page. */
export type StepTarget = { row: string } | { page: string };

/**
 * Write to someone from the Drafts page: the draft is made (or the one already started is found) and named by its row
 * there. Someone Orbit has no way to reach has no draft: their page asks for an email or a LinkedIn link.
 */
export async function writeTarget(
  user: User,
  personId: string,
  kind: MessageKind = 'outreach',
  channel?: 'gmail' | 'linkedin',
): Promise<StepTarget> {
  const r = await composeDraft(user, personId, kind, { channel });
  if (r.kind === 'draft') return { row: r.draft.suggestionId ?? r.draft.id };
  return { page: `/people/${personId}${r.kind === 'no_way_to_reach' ? `?draft=${kind}` : ''}` };
}

/** What the press on an action opens: that message on the action's channel, or, for an intro, the ask to the friend. */
export async function actionTarget(user: User, a: NextAction): Promise<StepTarget> {
  const channel = a.channel === 'email' ? 'gmail' : 'linkedin';
  switch (a.kind) {
    case 'intro_ask': {
      const r = a.viaPersonId ? await requestIntro(user, a.viaPersonId, a.personId) : undefined;
      return r ? { row: r.suggestion.id } : { page: `/people/${a.personId}` };
    }
    case 'follow_up':
      return writeTarget(user, a.personId, 'bump', channel);
    case 'thank_you':
      return writeTarget(user, a.personId, 'thank_you', channel);
    default:
      return writeTarget(user, a.personId, 'outreach', channel);
  }
}
