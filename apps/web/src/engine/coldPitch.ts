/**
 * Cold pitches in the browser (core text/coldPitch.ts): people who wrote to the student to sell something are kept
 * out of every suggestion. Four things live here:
 *
 * - `sweepColdPitches` reads everyone's messages in this browser and marks the pitchers (local mode and the demo; an
 *   account's people are read on the server, ingest/coldPitch.ts, and the mark comes down with them);
 * - `notVolunteeredAmong` says, of a few people, who Orbit never brings up on its own (the greeting, "who is waiting
 *   on me", the chat's context and nudges): the flagged, and anyone whose messages here read as selling, signed in or
 *   not, so a pitcher the rules have not flagged yet is still never raised as waiting on the student;
 * - `settleColdPitches` puts away what is still waiting for a flagged person, quietly: their pending and snoozed
 *   cards are retired (an untouched draft with them) and their Discover picks dropped;
 * - `markColdPitch` is the student's own word from the person's page, "Not a cold pitch" or "This is a cold pitch",
 *   final either way. It goes up to the server with the person's hand-edited fields.
 */
import type { ColdPitchInput, ColdPitchMark, EmailMessage, Person, Suggestion } from '@orbit/core';
import {
  coldPitchVerdict,
  isColdPitch,
  nextColdPitchMark,
  notVolunteered,
  openingKey,
  type PitchMessage,
  studentColdPitchMark,
} from '@orbit/core';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { retireSuggestions } from './stages';

/** Relationships only the student sets (nothing infers them), which say they know the person. */
const KNOWN_KINDS = new Set<Person['relationshipType']>([
  'mentor',
  'family_friend',
  'professor',
  'colleague',
]);
/** A pipeline card the student made (not one Orbit opened from a thread). */
const BY_HAND = new Set(['manual', 'recommendation', 'reach', 'tracker_import']);

const unsubscribed = (m: EmailMessage) =>
  !!m.headers && Object.keys(m.headers).some((k) => k.toLowerCase() === 'list-unsubscribe' && !!m.headers[k]);

/** One person's conversation, read for a cold pitch: their row and what `coldPitchVerdict` reads. */
interface PitchRead {
  person: Person;
  input: ColdPitchInput;
  /** any message either way with them, on any channel */
  any: boolean;
}

/**
 * Everyone's conversations in this browser, shaped for `coldPitchVerdict`: their messages both ways (and what the
 * student sent from Orbit), whether they met or are marked warm, and whether others sent the same opening. `only`
 * limits the read to those people (the chat asks about a handful at a time); without it, everyone.
 */
async function readPitchInputs(userId: string, only?: ReadonlySet<string>): Promise<PitchRead[]> {
  const [allPeople, allThreads, outbound, events, notes, labels, chats, texts] = await Promise.all([
    only
      ? db.people
          .bulkGet([...only])
          .then((rows) => rows.filter((p): p is Person => !!p && p.userId === userId))
      : db.people.where('userId').equals(userId).toArray(),
    db.threads.where('userId').equals(userId).toArray(),
    db.outbound.where('userId').equals(userId).toArray(),
    db.events.where('userId').equals(userId).toArray(),
    db.notes.where('userId').equals(userId).toArray(),
    db.tieLabels.where('userId').equals(userId).toArray(),
    db.chats.where('userId').equals(userId).toArray(),
    db.textThreads.where('userId').equals(userId).toArray(),
  ]);
  const people = only ? allPeople.filter((p) => only.has(p.id)) : allPeople;
  let messages: EmailMessage[];
  if (only) {
    // their threads, and anything they sent on a thread that does not list them (an account keeps the sender only)
    const threadIds = allThreads
      .filter((t) => (t.participantPersonIds ?? []).some((id) => only.has(id)))
      .map((t) => t.id);
    const [onThreads, fromThem] = await Promise.all([
      threadIds.length ? db.messages.where('threadId').anyOf(threadIds).toArray() : [],
      db.messages
        .where('fromPersonId')
        .anyOf([...only])
        .toArray(),
    ]);
    const seen = new Set<string>();
    messages = [...onThreads, ...fromThem].filter(
      (m) => m.userId === userId && !seen.has(m.id) && !!seen.add(m.id),
    );
  } else messages = await db.messages.where('userId').equals(userId).toArray();
  const threadById = new Map(allThreads.map((t) => [t.id, t]));
  const byPerson = new Map<string, PitchMessage[]>();
  const push = (pid: string | undefined, m: PitchMessage) => {
    if (!pid || (only && !only.has(pid))) return;
    const list = byPerson.get(pid) ?? [];
    list.push(m);
    byPerson.set(pid, list);
  };
  for (const m of messages) {
    const t = threadById.get(m.threadId);
    const kind = (t as { contentType?: string } | undefined)?.contentType;
    const base = {
      text: [m.subject, m.bodyText].filter(Boolean).join('\n'),
      at: m.sentAt,
      ...(kind === 'inmail' ? { inmail: true } : {}),
      ...(kind === 'sponsored' ? { sponsored: true } : {}),
    };
    if (m.direction === 'inbound')
      push(m.fromPersonId, { ...base, direction: 'in', unsubscribe: unsubscribed(m) });
    else {
      const sentTo = (m as { toPersonIds?: unknown }).toPersonIds;
      const to = Array.isArray(sentTo)
        ? (sentTo as string[])
        : (t?.participantPersonIds ?? []).length === 1
          ? t!.participantPersonIds
          : [];
      for (const pid of to) push(pid, { ...base, direction: 'out' });
    }
  }
  // what the student sent from Orbit counts as written by them, whether or not the read of the channel brought it back
  for (const o of outbound)
    if (o.status === 'sent' && o.sentAt)
      push(o.personId, { direction: 'out', text: o.bodyFinal ?? o.bodyDraft ?? '', at: o.sentAt });

  const met = new Set<string>([
    ...events.filter((e) => e.status !== 'cancelled').flatMap((e) => e.attendeePersonIds),
    ...notes.flatMap((n) => n.personIds ?? []),
  ]);
  const warm = new Set<string>([
    ...labels.map((l) => l.personId),
    ...chats.filter((c) => BY_HAND.has(c.source)).map((c) => c.personId),
    ...texts.filter((x) => x.outCount > 0).map((x) => x.personId),
  ]);
  // the same opening from several senders: a template
  const senders = new Map<string, Set<string>>();
  const openingOf = new Map<string, string>();
  for (const [pid, list] of byPerson) {
    const first = list.filter((m) => m.direction === 'in').sort((a, b) => a.at.localeCompare(b.at))[0];
    const key = first ? openingKey(first.text) : '';
    if (!key) continue;
    openingOf.set(pid, key);
    const s = senders.get(key) ?? new Set<string>();
    s.add(pid);
    senders.set(key, s);
  }
  return people.map((p) => {
    const list = byPerson.get(p.id) ?? [];
    const key = openingOf.get(p.id);
    return {
      person: p,
      any: list.length > 0,
      input: {
        messages: list,
        title: p.currentTitle,
        headline: p.headline,
        met: met.has(p.id) || !!p.notes?.trim(),
        warm: warm.has(p.id) || (p.tags ?? []).length > 0 || KNOWN_KINDS.has(p.relationshipType),
        connectedAt: p.linkedinConnectedOn,
        sameOpeningElsewhere: key ? (senders.get(key)?.size ?? 1) - 1 : 0,
      },
    };
  });
}

/**
 * Read every person's messages here and mark who cold-pitched (or clear Orbit's own mark when a later exchange says
 * otherwise). The student's word is never changed. Returns the people newly marked and cleared. An account's people
 * are read on the server, so this does nothing for one.
 */
export async function sweepColdPitches(
  userId: string,
  now = new Date(),
): Promise<{ flagged: string[]; cleared: string[] }> {
  const out = { flagged: [] as string[], cleared: [] as string[] };
  if (isServerUser(userId)) return out;
  for (const { person: p, input, any } of await readPitchInputs(userId)) {
    if (p.coldPitch?.by === 'student') continue;
    if (!any && !p.coldPitch) continue;
    const next = nextColdPitchMark(p.coldPitch, coldPitchVerdict(input), now);
    if (next === undefined) continue;
    await db.people.update(p.id, { coldPitch: next ?? undefined });
    if (next) out.flagged.push(p.id);
    else out.cleared.push(p.id);
  }
  return out;
}

/**
 * Of these people, the ones Orbit never brings up on its own (core `notVolunteered`): flagged as a cold pitch (here or
 * on the server), or whose messages in this browser read as selling. The greeting, "who is waiting on me", the chat's
 * context and its nudges all ask here, signed in or not, so a pitcher the rules have not flagged yet is still not
 * raised as someone waiting on the student. Never throws: a failed read keeps only the marks.
 */
export async function notVolunteeredAmong(
  userId: string,
  personIds: Iterable<string | undefined>,
): Promise<Set<string>> {
  const only = new Set([...personIds].filter((id): id is string => !!id));
  const out = new Set<string>();
  if (!only.size) return out;
  try {
    for (const { person, input, any } of await readPitchInputs(userId, only))
      if (notVolunteered(person, any ? coldPitchVerdict(input) : undefined)) out.add(person.id);
  } catch {
    for (const p of await db.people.bulkGet([...only]).catch(() => []))
      if (p && notVolunteered(p)) out.add(p.id);
  }
  return out;
}

/**
 * Whatever still waits for a flagged person is put away without a word: pending and snoozed cards (an untouched draft
 * with each), and their Discover picks. Returns how many cards were retired.
 */
export async function settleColdPitches(userId: string, now = new Date()): Promise<number> {
  const flagged = new Set(
    (await db.people.where('userId').equals(userId).toArray()).filter(isColdPitch).map((p) => p.id),
  );
  if (!flagged.size) return 0;
  const cards = await db.suggestions
    .where('userId')
    .equals(userId)
    .filter(
      (s: Suggestion) =>
        (s.status === 'pending' || s.status === 'snoozed') && !!s.personId && flagged.has(s.personId),
    )
    .toArray();
  if (cards.length) await retireSuggestions(cards, 'cold_pitch', now);
  await db.recommendations
    .where('userId')
    .equals(userId)
    .filter((r) => flagged.has(r.personId) && (r.status === 'new' || r.status === 'saved'))
    .delete();
  return cards.length;
}

/** Sweep, then settle: what the brief, Today and a sync run before they suggest anyone. Never throws. */
export async function refreshColdPitches(userId: string, now = new Date()): Promise<void> {
  try {
    await sweepColdPitches(userId, now);
    await settleColdPitches(userId, now);
  } catch {
    // a failed read leaves the marks as they were; suggestions still skip anyone already marked
  }
}

/**
 * The student's word from the person's page: `pitch` false is "Not a cold pitch" (and brings back someone Orbit had
 * hidden as a marketer), true is "This is a cold pitch". Final: later reads leave it alone.
 */
export async function markColdPitch(personId: string, pitch: boolean, now = new Date()): Promise<void> {
  const p = await db.people.get(personId);
  if (!p) return;
  const mark: ColdPitchMark = studentColdPitchMark(pitch, now);
  const changes: Partial<Person> = { coldPitch: mark };
  if (!pitch && p.hiddenAt && p.hiddenReason === 'marketer') {
    changes.hiddenAt = undefined;
    changes.hiddenReason = 'kept';
  }
  await db.people.update(personId, changes);
  if (pitch) await settleColdPitches(p.userId, now);
}

/** Undo of either word: the mark as it was before (none, or Orbit's own). */
export async function restoreColdPitch(personId: string, mark: ColdPitchMark | undefined): Promise<void> {
  await db.people.update(personId, { coldPitch: mark });
}
