/**
 * One-time cleanup of what older versions of Orbit saved from guesses, for a student's own profile (never the demo):
 *
 * - chats Orbit opened from mail that only came in (a cold pitch, a newsletter) the student never wrote back to,
 *   with their proposed stage moves, cards, drafts and "replied" notifications;
 * - the alum label given to anyone who emailed from the student's school domain (staff, professors), when nothing
 *   else says they studied there (engine/alumni.ts: the school itself stays);
 * - closeness scores, recomputed under the rule that mail that only came in is not a relationship;
 * - the demo's sample rows, when the student moved from the demo to their own profile by signing in.
 *
 * Runs once per profile per cleanup version, recorded in `kv`; then the later repairs (engine/repair.ts), which have
 * their own versions.
 *
 * And, under its own version (`NOT_PEOPLE_VERSION`, so the steps above are not run a second time on what the student
 * has done since): records that are not people. An organisation, an event, a team or a system that older versions
 * kept as a person (a debate tournament's notification address, twice, and then "are these the same person?") is
 * marked not a person by today's rule (core entity/notPerson.ts), which takes it out of People, the map, Discover,
 * searches, suggestions and closeness. Nothing is deleted, and anyone the student wrote to, met, noted or tagged
 * stays. Every open "Possible duplicate" question about such a record is closed.
 */
import type { User } from '@orbit/core';
import { suggestionsIn } from '../db/reads';
import { recomputePeopleStrength } from '../db/repo';
import { allPeople } from '../db/rows';
import { db } from '../db/schema';
import { isServerUser } from '../integrations/orbitApi';
import { recomputeAlumni } from './alumni';
import { retireTwoProfileMerges } from './brief';
import { DEMO_USER_ID } from './demoUser';
import { isNonPerson, peopleActedOn } from './people';
import { repairClaims } from './repair';
import { repairFalseReplies } from './replyRepair';
import { retireSuggestions } from './stages';

export const CLEANUP_VERSION = '2026-10-22';
/** The rule that says what is not a person; bump it when the rule changes, and stored people are read again. */
export const NOT_PEOPLE_VERSION = '2026-12-06';
const OUTBOUND = new Set(['email_out', 'linkedin_out', 'meeting', 'manual_log']);

export interface CleanupStats {
  chats: number;
  alumni: number;
  people: number;
  demoRows: number;
}

/**
 * Stored records that are not people, marked so (once per profile per `NOT_PEOPLE_VERSION`), and the "Possible
 * duplicate" questions about them closed. With an Orbit account the server keeps the people and sets them aside
 * itself (functions/_shared/ingest/notPeople.ts); here only the questions are closed. Returns how many records were
 * marked.
 */
export async function setAsideNonPeople(user: User, now = new Date()): Promise<number> {
  if (user.id === DEMO_USER_ID) return 0;
  const key = `cleanup:not-people:${NOT_PEOPLE_VERSION}:${user.id}`;
  if (await db.kv.get(key)) return 0;
  let marked = 0;
  if (!isServerUser(user.id)) {
    const acted = await peopleActedOn(user.id);
    const people = await allPeople(user.id);
    const gone = new Set<string>();
    for (const p of people) {
      if (!p.isHuman || !isNonPerson(p, acted)) continue;
      gone.add(p.id);
    }
    // all at once: one write, not one for each of them
    if (gone.size) await db.people.bulkUpdate([...gone].map((key) => ({ key, changes: { isHuman: false } })));
    marked = gone.size;
    if (gone.size) {
      // what was waiting about them goes with them: cards in the brief, and people-to-meet picks
      const cards = (await suggestionsIn(user.id, 'pending', 'snoozed')).filter(
        (c) => !!c.personId && gone.has(c.personId),
      );
      if (cards.length) await retireSuggestions(cards, 'not_a_person', now);
      await db.recommendations
        .where('userId')
        .equals(user.id)
        .filter((r) => gone.has(r.personId) && (r.status === 'new' || r.status === 'saved'))
        .delete();
    }
  }
  // every open question with a side that is not a person, and the card that asks it
  const closed = await retireTwoProfileMerges(user.id, now);
  await db.kv.put({ key, value: { at: now.toISOString(), marked, closed } });
  return marked;
}

export async function cleanUpGuesses(user: User, now = new Date()): Promise<CleanupStats | undefined> {
  if (user.id === DEMO_USER_ID) return undefined;
  await setAsideNonPeople(user, now).catch(() => undefined);
  // plan 27: replies stored before reply readings existed get theirs, once
  await import('./rapport').then((m) => m.backfillRapport(user, now)).catch(() => undefined);
  // its own once-only repair: false "they replied" moves and the touches they invented (plan 17 B)
  await repairFalseReplies(user, now).catch(() => undefined);
  const key = `cleanup:${CLEANUP_VERSION}:${user.id}`;
  if (await db.kv.get(key)) {
    // the later repairs (engine/repair.ts) run on every visit, with their own versions
    await repairClaims(user, now);
    return undefined;
  }
  const stats: CleanupStats = { chats: 0, alumni: 0, people: 0, demoRows: 0 };

  // 1. chats opened from mail the student never answered
  const detected = await db.chats
    .where('userId')
    .equals(user.id)
    .filter((c) => c.source === 'detected')
    .toArray();
  for (const c of detected) {
    const tps = await db.touchpoints.where('personId').equals(c.personId).toArray();
    const studentActed = tps.some((t) => OUTBOUND.has(t.kind));
    const events = await db.stageEvents.where('chatId').equals(c.id).toArray();
    const studentMoved = events.some(
      (e) => e.actor === 'user' && (e.status === 'applied' || e.status === 'confirmed'),
    );
    if (studentActed || studentMoved) continue;
    await db.transaction(
      'rw',
      [db.chats, db.stageEvents, db.suggestions, db.outbound, db.notifications, db.threads],
      async () => {
        await db.stageEvents.where('chatId').equals(c.id).delete();
        await db.suggestions
          .where('chatId')
          .equals(c.id)
          .filter((s) => s.status === 'pending' || s.status === 'snoozed')
          .delete();
        await db.outbound
          .where('chatId')
          .equals(c.id)
          .filter((o) => o.status === 'draft')
          .delete();
        await db.notifications
          .where('userId')
          .equals(user.id)
          .filter((n) => n.kind === 'reply_received' && !!n.link && n.link.includes(c.personId))
          .delete();
        await db.threads.where('chatId').equals(c.id).modify({ chatId: undefined, isNetworking: false });
        await db.chats.delete(c.id);
      },
    );
    stats.chats++;
  }

  // 2. the alum label from the school's email domain alone: set again from evidence (engine/alumni.ts), keeping the
  // school itself (a classmate or a professor is at the student's school, just not an alum)
  if (user.school) stats.alumni = (await recomputeAlumni(user, now)).lost.length;

  // 3. closeness under the new rule
  const ids = await db.people.where('userId').equals(user.id).primaryKeys();
  await recomputePeopleStrength(ids, now);
  stats.people += ids.length;

  // 4. the demo's sample rows left behind
  if (await db.users.get(DEMO_USER_ID)) {
    for (const table of db.tables) {
      if (!table.schema.indexes.some((i) => i.name === 'userId')) continue;
      stats.demoRows += await table.where('userId').equals(DEMO_USER_ID).delete();
    }
    await db.users.delete(DEMO_USER_ID);
    await db.settings.delete(DEMO_USER_ID);
    await db.goals.delete(DEMO_USER_ID);
  }

  await db.kv.put({ key, value: { at: now.toISOString(), ...stats } });
  await repairClaims(user, now);
  return stats;
}
