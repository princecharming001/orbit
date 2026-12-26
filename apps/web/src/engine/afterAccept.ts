/**
 * Note now, follow up after they accept (the chat's LinkedIn card, plan 38 follow-up): a connection note is short and
 * asks nothing, and the real ask waits for the person to accept. The student writes the follow-up with the note; it is
 * kept here while the note waits to go.
 *
 * When Orbit sends the note as a request (an account's server, or LinkedIn connected live in this browser), that same
 * press approves the follow-up's exact words (`keepFollowUpAfterRequest`): it becomes the student's own LinkedIn draft
 * marked to wait (DRAFT_AFTER_ACCEPT, core linkedin/afterAccept.ts) and goes on its own about 5 to 15 minutes after
 * they accept, checked again at that time (the server's send job, or this browser's outbox while the app is open).
 * A note the student sends on LinkedIn themselves approves nothing: once LinkedIn shows them as a connection, Orbit
 * drafts the follow-up and raises a card ("Priya accepted. Your follow up is ready"), and it waits for a tap.
 */
import type { FollowUpFacts, OutboundMessage, Person, Suggestion, User } from '@orbit/core';
import {
  AFTER_ACCEPT_LOCAL_GAP_MS,
  afterAcceptHash,
  DRAFT_AFTER_ACCEPT,
  followUpWords,
  forbidsSchool,
  functionPhrase,
  newId,
  ownWordsOf,
  yearLabel,
} from '@orbit/core';
import { audit } from '../db/repo';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { wroteAfter } from './relationship';

const KEY = 'afteraccept:';

export interface AfterAccept {
  personId: string;
  text: string;
  /** the connection note it follows */
  noteDraftId: string;
  savedAt: string;
}

/** What else a default follow-up may draw on besides their name and company (core `FollowUpFacts`). */
export type FollowUpExtras = Omit<FollowUpFacts, 'first' | 'company'>;

/**
 * The follow-up the student would send once they accept: their own words, or Orbit's default (core `followUpWords`),
 * built from every fact it is given. With `note`, the note already said who the student is, so the default is a
 * thank-you and one specific question; without one it is the whole first message.
 */
export function defaultFollowUp(first: string, company?: string, more: FollowUpExtras = {}): string {
  return followUpWords({ first, company, ...more });
}

/**
 * What Orbit holds about them and the student that a follow-up can use, without a database read: their title, the
 * school they share with the student (an alum), and the student's year and school. `aim` is what the student is going
 * for ("product management"), from their goals (`studentFollowUpFacts`).
 */
export function followUpFacts(
  person: Pick<Person, 'currentTitle' | 'school' | 'isAlumni'> | undefined,
  user?: Pick<User, 'school' | 'graduationYear' | 'degree'>,
  opts: { aim?: string; noSchool?: boolean; now?: Date } = {},
): Pick<FollowUpFacts, 'title' | 'sharedSchool' | 'me'> {
  const school = opts.noSchool ? undefined : user?.school?.trim() || undefined;
  const shared = !opts.noSchool && person?.isAlumni ? person.school?.trim() || school : undefined;
  const year = user?.graduationYear
    ? yearLabel(user.graduationYear, user.degree, opts.now ?? new Date())
    : undefined;
  const me = year || school || opts.aim ? { year, school, aim: opts.aim } : undefined;
  return {
    ...(person?.currentTitle ? { title: person.currentTitle } : {}),
    ...(shared ? { sharedSchool: shared } : {}),
    ...(me ? { me } : {}),
  };
}

/** What the student is going for (their first target function) and whether they asked never to name their school. */
export async function studentFollowUpFacts(userId: string): Promise<{ aim?: string; noSchool: boolean }> {
  const goals = await db.goals.get(userId).catch(() => undefined);
  const fn = goals?.targetFunctions?.[0];
  const aim = fn ? functionPhrase(fn) : undefined;
  return { ...(aim ? { aim } : {}), noSchool: forbidsSchool(ownWordsOf(goals).neverDo) };
}

/**
 * Orbit's follow-up for someone, written from everything it holds: their name, company, title and shared school, the
 * student's year, school and aim, the note on the request (none: the follow-up is the whole first message) and what a
 * warm-up learned (`hook`).
 */
export async function writeFollowUp(
  user: Pick<User, 'id' | 'school' | 'graduationYear' | 'degree'>,
  person:
    | Pick<
        Person,
        'firstName' | 'displayName' | 'currentOrganizationRaw' | 'currentTitle' | 'school' | 'isAlumni'
      >
    | undefined,
  opts: { note?: string; hook?: string; now?: Date; first?: string } = {},
): Promise<string> {
  const first = opts.first ?? (person?.firstName || person?.displayName.split(/\s+/)[0] || '');
  const own = await studentFollowUpFacts(user.id).catch(() => ({ noSchool: false }) as const);
  return followUpWords({
    first,
    company: person?.currentOrganizationRaw,
    ...(opts.note ? { note: opts.note } : {}),
    ...(opts.hook ? { hook: opts.hook } : {}),
    ...followUpFacts(person, user, { ...own, now: opts.now }),
  });
}

export async function followUpFor(personId: string): Promise<AfterAccept | undefined> {
  return (await db.kv.get(`${KEY}${personId}`))?.value as AfterAccept | undefined;
}

export async function saveFollowUp(personId: string, text: string, noteDraftId: string): Promise<void> {
  const clean = text.trim();
  if (!clean) {
    await db.kv.delete(`${KEY}${personId}`);
    return;
  }
  await db.kv.put({
    key: `${KEY}${personId}`,
    value: { personId, text: clean, noteDraftId, savedAt: new Date().toISOString() } satisfies AfterAccept,
  });
}

/**
 * Every kept follow-up whose person has accepted (LinkedIn lists them as a connection) after their note went: drafted
 * as a LinkedIn message, with a card. One that was never sent (the note is still a draft) waits; one whose note was
 * dropped is let go.
 */
export async function draftAcceptedFollowUps(user: Pick<User, 'id'>, now = new Date()): Promise<number> {
  const rows = await db.kv.where('key').startsWith(KEY).toArray();
  let n = 0;
  for (const row of rows) {
    const f = row.value as AfterAccept;
    const [person, note] = await Promise.all([db.people.get(f.personId), db.outbound.get(f.noteDraftId)]);
    if (!person || person.userId !== user.id) continue;
    if (!note || note.status === 'cancelled') {
      await db.kv.delete(row.key);
      continue;
    }
    if (note.status !== 'sent' && note.status !== 'handed_off') continue;
    if (!person.linkedinConnectedOn) continue;
    // one of them wrote since these words were kept: they may not fit any more, and the card says so
    const since = await wroteAfter(user.id, person.id, note.sentAt ?? f.savedAt, [
      note.bodyFinal ?? note.bodyDraft,
    ]).catch(() => false);
    const draft: OutboundMessage = {
      id: newId('out'),
      userId: user.id,
      personId: person.id,
      chatId: note.chatId,
      ...(note.goalId ? { goalId: note.goalId } : {}),
      channel: 'linkedin',
      kind: 'bump',
      toLinkedinUrl: person.linkedinUrl,
      bodyDraft: f.text,
      status: 'draft',
      generatedBy: 'template',
      draftedAt: now.toISOString(),
      createdAt: now.toISOString(),
    };
    const dedupeKey = `afteraccept:${person.id}:${f.noteDraftId}`;
    const raised = await db.transaction('rw', db.suggestions, db.outbound, async () => {
      if (await db.suggestions.where('dedupeKey').equals(dedupeKey).first()) return false;
      await db.outbound.add(draft);
      const card: Suggestion = {
        id: newId('s'),
        userId: user.id,
        kind: 'follow_up_bump',
        status: 'pending',
        dedupeKey,
        personId: person.id,
        chatId: note.chatId,
        outboundMessageId: draft.id,
        priorityScore: since ? 0.5 : 0.85,
        reasonText: since
          ? `You and ${person.firstName} have written since you kept this follow up. Read it before you send it.`
          : `${person.firstName} accepted your request. Your follow up is ready to send.`,
        signals: {},
        payload: { afterAccept: true },
        carriedOver: 0,
        expiresAt: new Date(now.getTime() + 14 * 86_400_000).toISOString(),
        createdAt: now.toISOString(),
      };
      await db.suggestions.add(card);
      await db.outbound.update(draft.id, { suggestionId: card.id });
      return true;
    });
    await db.kv.delete(row.key);
    if (raised) n++;
  }
  return n;
}

/**
 * The note went from Orbit as a connection request: the press that sent it approves the follow-up kept with it, as the
 * student left it, to go on its own once they accept. An account's server keeps it as the student's draft under a new
 * id (`/drafts/approve` with `write` and `afterAccept`); without an account it is a draft in this browser. Either way it
 * waits marked DRAFT_AFTER_ACCEPT, in Drafts with the request. Nothing kept, or the server could not take it: the
 * follow-up stays kept here and is drafted for a tap once they accept, as before. Returns the new draft's id.
 */
export async function keepFollowUpAfterRequest(
  user: Pick<User, 'id'>,
  note: Pick<OutboundMessage, 'id' | 'personId' | 'chatId' | 'goalId' | 'toLinkedinUrl' | 'approvedAt'>,
  now = new Date(),
): Promise<string | undefined> {
  const f = await followUpFor(note.personId).catch(() => undefined);
  if (!f || f.noteDraftId !== note.id || !f.text.trim()) return undefined;
  const text = f.text.trim();
  const hash = afterAcceptHash(text);
  const approvedAt = note.approvedAt ?? now.toISOString();
  let id = newId('out');
  if (isServerUser(user.id)) {
    const sync = await import('./serverSync');
    const serverId = sync.serverIdOf(id);
    const personId = sync.serverIdOf(note.personId);
    if (!serverId || !personId) return undefined;
    const r = await callApi('/drafts/approve', {
      draftId: serverId,
      body: text,
      confirm: true,
      afterAccept: true,
      write: { personId, kind: 'bump', channel: 'linkedin' },
    }).catch(() => undefined);
    if (!r?.ok) return undefined;
    id = serverId;
    await sync.keepServerDraft(r.value.draft, user.id);
    // the person's chat and goal stay on this browser's row (the server finds the chat when it goes)
    await db.outbound
      .update(id, {
        ...(note.chatId ? { chatId: note.chatId } : {}),
        ...(note.goalId ? { goalId: note.goalId } : {}),
      })
      .catch(() => undefined);
  } else {
    const person = await db.people.get(note.personId);
    await db.outbound.add({
      id,
      userId: user.id,
      personId: note.personId,
      chatId: note.chatId,
      ...(note.goalId ? { goalId: note.goalId } : {}),
      channel: 'linkedin',
      kind: 'bump',
      toLinkedinUrl: note.toLinkedinUrl ?? person?.linkedinUrl,
      bodyDraft: text,
      status: 'draft',
      error: DRAFT_AFTER_ACCEPT,
      afterAccept: { hash, approvedAt },
      generatedBy: 'template',
      draftedAt: now.toISOString(),
      createdAt: now.toISOString(),
    });
  }
  await db.kv.delete(`${KEY}${note.personId}`).catch(() => undefined);
  await audit(user.id, 'message.approved', {
    objectTable: 'outbound',
    objectId: id,
    metadata: { channel: 'linkedin', kind: 'bump', hash, reason: 'after_accept', note: note.id },
  }).catch(() => undefined);
  return id;
}

/**
 * The student's explicit press to send a waiting follow-up on its own after the accept, with the words as they are
 * now (after an edit, which dropped the earlier approval). Only for a draft still waiting for a request to be accepted.
 */
export async function approveAfterAccept(
  user: Pick<User, 'id'>,
  draftId: string,
  body: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
  const d = await db.outbound.get(draftId);
  if (
    !d ||
    d.userId !== user.id ||
    d.channel !== 'linkedin' ||
    d.status !== 'draft' ||
    d.error !== DRAFT_AFTER_ACCEPT
  )
    return { ok: false, error: 'This message is not waiting for a request.' };
  const text = body.trim();
  if (!text) return { ok: false, error: 'The message is empty.' };
  const hash = afterAcceptHash(text);
  if (isServerUser(user.id)) {
    const sync = await import('./serverSync');
    const serverId = sync.serverIdOf(d.id);
    if (!serverId) return { ok: false, error: 'Orbit has not saved this message to your account yet.' };
    await sync.flushQueue().catch(() => undefined);
    const r = await callApi('/drafts/approve', {
      draftId: serverId,
      body: text,
      confirm: true,
      afterAccept: true,
    });
    if (!r.ok) return { ok: false, error: r.message };
    if (serverId === d.id) await sync.keepServerDraft(r.value.draft, user.id);
    else
      await db.outbound.update(d.id, {
        bodyFinal: text,
        afterAccept: r.value.draft.afterAccept ?? { hash, approvedAt: now.toISOString() },
      });
  } else
    await db.outbound.update(d.id, { bodyFinal: text, afterAccept: { hash, approvedAt: now.toISOString() } });
  await audit(user.id, 'message.approved', {
    objectTable: 'outbound',
    objectId: d.id,
    metadata: { channel: 'linkedin', kind: d.kind, hash, reason: 'after_accept' },
  }).catch(() => undefined);
  return { ok: true };
}

const watchKey = (userId: string) => `afteraccept:watch:${userId}`;

/**
 * Without an account: whether this browser was watching for accepts just now (the check before this one ran within
 * AFTER_ACCEPT_LOCAL_GAP_MS), so an accept it sees now happened in the last few minutes. Notes this check's time.
 */
export async function watchingForAccepts(userId: string, now = new Date()): Promise<boolean> {
  const before = (await db.kv.get(watchKey(userId)).catch(() => undefined))?.value;
  await db.kv.put({ key: watchKey(userId), value: now.toISOString() }).catch(() => undefined);
  if (typeof before !== 'string') return false;
  const gap = now.getTime() - Date.parse(before);
  return Number.isFinite(gap) && gap >= 0 && gap <= AFTER_ACCEPT_LOCAL_GAP_MS;
}
