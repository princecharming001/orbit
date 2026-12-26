/**
 * Saying who a call is with (Conversations). A calendar often knows someone only by an address, so the call sits under
 * a bare handle. The student picks the real person, from their own people or from LinkedIn, and the handle's record is
 * folded into them: the call, its messages and its notes are theirs from then on, and so is the next invite from that
 * address. A call with nobody on it just gets the person. Either way it can be taken back.
 *
 * With an account the server folds first (POST /people/merge). It reads the calendar, so a match made only in this
 * browser would come undone with the next change to the invite.
 */
import type { Person, User } from '@orbit/core';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { addLinkedInFound, type FoundView } from './linkedinSearch';
import { undoMerged } from './merged';
import { listMerged } from './mergeUndo';
import { mergePeople } from './people';
import { rankPeople } from './search';
import { pullNow, pushOutbox, serverIdOf } from './serverSync';

/** Nobody, or someone with no LinkedIn profile: the calls it helps to match. */
export const canMatch = (p: Person | undefined): boolean =>
  !p || !(p.linkedinUrl || p.linkedinSlug || p.linkedinMemberId);

/** Letters only, without accents: "Zoë Ng-Hall" and "zoenghall" are one word. */
const squash = (s: string | undefined) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/[^\p{L}]/gu, '')
    .toLowerCase();

const addresses = (p: Person) => [p.primaryEmail, ...(p.emails ?? [])].filter((e): e is string => !!e);

const others = (people: Person[], except?: string) =>
  people.filter((p) => p.isHuman && !p.hiddenAt && p.id !== except);

/** The student's people for what was typed: name, company or role first, then any of their addresses. */
export function matchesFor(people: Person[], q: string, except?: string, limit = 5): Person[] {
  const rest = others(people, except);
  const typed = q.trim().toLowerCase();
  const joined = squash(typed);
  const more = rest
    .filter(
      (p) =>
        addresses(p).some((e) => e.toLowerCase().includes(typed)) ||
        (!typed.includes('@') && joined.length >= 4 && squash(p.displayName).startsWith(joined)),
    )
    .sort((a, b) => b.strength - a.strength);
  return [...new Set([...rankPeople(rest, typed, limit), ...more])].slice(0, limit);
}

/** Who a handle probably is, before anything is typed: "priyashah", "pshah" and "shahpriya" are all Priya Shah. */
export function likelyFor(people: Person[], handle: Person | undefined, limit = 4): Person[] {
  if (!handle) return [];
  const keys = new Set(
    [handle.displayName, ...addresses(handle).map((e) => e.split('@')[0])]
      .map(squash)
      .filter((k) => k.length > 3),
  );
  if (!keys.size) return [];
  return others(people, handle.id)
    .filter((p) => {
      const first = squash(p.firstName);
      const last = squash(p.lastName);
      if (!first || !last) return false;
      return [first + last, last + first, first[0] + last, first + last[0]].some((f) => keys.has(f));
    })
    .sort((a, b) => b.strength - a.strength)
    .slice(0, limit);
}

export type MatchPick = { person: Person } | { found: FoundView };

export type MatchResult =
  | { ok: true; name: string; undo: () => Promise<boolean> }
  /** `message` is plain words */
  | { ok: false; message: string };

const FAILED = 'Could not match them just now.';

/** Match a call to who the student picked. `eventId` is the calendar event; `personId` who the call is under now. */
export async function matchCall(
  user: Pick<User, 'id' | 'school'>,
  call: { eventId: string; personId?: string },
  pick: MatchPick,
): Promise<MatchResult> {
  let target: Person | undefined;
  if ('person' in pick) target = pick.person;
  else {
    // kept as a person, with no card: matching a call is not adding someone to write to
    const r = await addLinkedInFound(user, [pick.found.id], new Date(), { lookUp: true });
    if (!r.ok) return r;
    target = r.people[0] && (await db.people.get(r.people[0].id));
  }
  if (!target) return { ok: false, message: FAILED };
  const { id: keep, displayName: name } = target;
  const { personId: from, eventId } = call;

  if (!from) {
    const ev = await db.events.get(eventId);
    if (!ev || ev.userId !== user.id) return { ok: false, message: FAILED };
    await db.events.update(eventId, { attendeePersonIds: [keep, ...ev.attendeePersonIds] });
    return {
      ok: true,
      name,
      undo: async () => {
        const now = await db.events.get(eventId);
        if (!now) return false;
        await db.events.update(eventId, {
          attendeePersonIds: now.attendeePersonIds.filter((id) => id !== keep),
        });
        return true;
      },
    };
  }
  // the LinkedIn profile picked turned out to be the person the call is under already
  if (from === keep) return { ok: true, name, undo: async () => false };

  let serverId: string | undefined;
  if (isServerUser(user.id)) {
    const [k, m] = [serverIdOf(keep), serverIdOf(from)];
    if (!k || !m) return { ok: false, message: FAILED };
    // someone just found on LinkedIn has to be there before the two can be one
    await pushOutbox().catch(() => undefined);
    const r = await callApi('/people/merge', { keep: k, merge: m });
    if (!r.ok) return { ok: false, message: r.status === 404 ? FAILED : r.message };
    serverId = r.value.mergeId;
  }
  await mergePeople(user.id, keep, from);
  const localId = (await listMerged(user.id)).find((x) => x.personId === keep && x.mergedId === from)?.id;
  if (serverId) void pullNow(user.id).catch(() => undefined);
  return {
    ok: true,
    name,
    undo: async () => (await undoMerged(user.id, { localId, serverId })).status === 'undone',
  };
}
