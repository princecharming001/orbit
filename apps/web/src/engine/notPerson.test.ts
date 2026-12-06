/**
 * What is not a person is never treated as one in this browser. The owner's report: a debate tournament's
 * notification address ("National Parliamentary Debate Invitational" at npdical_1731807630@www.tabroom.com) was kept
 * as two people, and Drafts then asked "Possible duplicate. Are National Parliamentary Debate Invitational and
 * National Parliamentary Debate Invitational the same person?".
 *
 *   - new mail: ingesting it creates no person, no duplicate question and no card;
 *   - what is already stored: the one-time pass marks such records not a person and closes the question and its card,
 *     deleting nothing and leaving everyone the student dealt with alone;
 *   - a question that still arrives (from the server, or saved by an older version) is never shown.
 */
import type { MergeSuggestion, Person, Suggestion, User } from '@orbit/core';
import { buildDemoDataset } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { generateBrief, retireTwoProfileMerges } from './brief';
import { cleanUpGuesses, setAsideNonPeople } from './cleanup';
import { ingestEmails, type RawEmail } from './ingest';
import {
  addPersonByHand,
  isNonPerson,
  openDuplicateQuestions,
  peopleActedOn,
  suggestDuplicateMerges,
} from './people';

const NOW = new Date('2026-12-03T16:00:00Z');
const NPDI = 'National Parliamentary Debate Invitational';
const TAB_A = 'npdical_1731807630@www.tabroom.com';
const TAB_B = 'npdical_1731784118@www.tabroom.com';
const ALEX = 'Alex Rivera <alex@cornell.edu>';
let user: User;
let seq = 0;

function raw(p: Partial<RawEmail> & { from: string; bodyText: string; sentAt: string }): RawEmail {
  seq++;
  return {
    externalMessageId: `np-m${seq}`,
    externalThreadId: `np-t${seq}`,
    to: [ALEX],
    cc: [],
    subject: 'Pairings are posted',
    headers: {},
    ...p,
  };
}

function person(id: string, displayName: string, email: string, over: Partial<Person> = {}): Person {
  const [firstName = '', ...rest] = displayName.split(' ');
  return {
    id,
    userId: user.id,
    displayName,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: displayName.toLowerCase(),
    primaryEmail: email,
    emails: [email],
    relationshipType: 'unknown',
    strength: 0.1,
    interactionCount: 1,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...over,
  };
}

function merge(id: string, a: string, b: string): MergeSuggestion {
  return {
    id,
    userId: user.id,
    personAId: a,
    personBId: b,
    score: 0.8,
    features: {},
    status: 'pending',
    createdAt: '2026-11-17T00:00:00.000Z',
  };
}

function card(id: string, mergeId: string, a: string, b: string, text: string): Suggestion {
  return {
    id,
    userId: user.id,
    kind: 'confirm_merge',
    personId: a,
    status: 'pending',
    dedupeKey: `merge:${mergeId}`,
    reasonText: text,
    signals: {},
    payload: { mergeId, otherPersonId: b },
    priorityScore: 0.25,
    createdAt: '2026-11-17T00:00:00.000Z',
  } as unknown as Suggestion;
}

const mergeCards = async () =>
  (await db.suggestions.toArray()).filter((s) => s.kind === 'confirm_merge' && s.status === 'pending');

beforeEach(async () => {
  await wipeDatabase();
  const ds = buildDemoDataset({ now: NOW });
  user = {
    ...ds.user,
    id: 'u-not-person',
    email: 'alex@cornell.edu',
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    lastName: 'Rivera',
    school: 'Cornell University',
    schoolDomain: 'cornell.edu',
  };
  await db.users.put(user);
  await db.settings.put({ ...ds.settings, userId: user.id });
  await db.goals.put({ ...ds.goals, userId: user.id });
});

describe('new mail', () => {
  it('the tournament’s notices create no person, no duplicate question and no card', async () => {
    await ingestEmails(
      user,
      [
        raw({
          from: `${NPDI} <${TAB_A}>`,
          to: [ALEX, 'Jordan Reyes <jordan.reyes@lakesidehigh.org>'],
          bodyText: 'Round 3 pairings are posted. Check Tabroom for your room and judge.',
          sentAt: '2026-11-17T01:00:00Z',
        }),
        raw({
          from: `${NPDI} <${TAB_B}>`,
          bodyText: 'Results for the invitational are posted on Tabroom.',
          sentAt: '2026-11-17T08:00:00Z',
        }),
        raw({
          from: 'Priya Patel <priya.patel@figma.com>',
          subject: 'Coffee next week',
          bodyText: 'Happy to chat next week. Does Tuesday at 2pm work?',
          sentAt: '2026-11-18T08:00:00Z',
        }),
      ],
      { useLlm: false, now: NOW },
    );
    const people = await db.people.toArray();
    expect(people.map((p) => p.primaryEmail)).toEqual(['priya.patel@figma.com']);
    expect(people.every((p) => p.isHuman)).toBe(true);
    // its mail is a machine's
    const tab = await db.messages.filter((m) => m.fromEmail.endsWith('tabroom.com')).toArray();
    expect(tab).toHaveLength(2);
    expect(tab.every((m) => m.isAutomated && !m.fromPersonId)).toBe(true);
    expect(await db.merges.count()).toBe(0);
    await generateBrief(user, 'daily', NOW);
    expect(await mergeCards()).toEqual([]);
  });

  it('an organisation the student wrote to is a person; a shared inbox is not, whoever wrote to it', async () => {
    await ingestEmails(
      user,
      [
        raw({
          externalThreadId: 'club',
          from: ALEX,
          to: ['Lakeside Debate Society <lakesidedebate@gmail.com>'],
          subject: 'Joining this fall',
          bodyText: 'Hi, I would like to join the team this fall. When are tryouts?',
          sentAt: '2026-11-17T01:00:00Z',
        }),
        raw({
          externalThreadId: 'club',
          from: 'Lakeside Debate Society <lakesidedebate@gmail.com>',
          subject: 'Re: Joining this fall',
          bodyText: 'Tryouts are the first week of September. See you there.',
          sentAt: '2026-11-17T09:00:00Z',
        }),
        raw({
          externalThreadId: 'careers',
          from: ALEX,
          to: ['Stripe Careers <careers@stripe.com>'],
          subject: 'Application question',
          bodyText: 'Hello, is the summer application reviewed on a rolling basis?',
          sentAt: '2026-11-17T10:00:00Z',
        }),
        raw({
          externalThreadId: 'recruiter',
          from: 'Jane Doe <careers@figma.com>',
          subject: 'Your application',
          bodyText: 'Thanks for applying. I would like to set up a call this week.',
          sentAt: '2026-11-17T11:00:00Z',
        }),
      ],
      { useLlm: false, now: NOW },
    );
    const by = new Map((await db.people.toArray()).map((p) => [p.primaryEmail, p]));
    expect(by.get('lakesidedebate@gmail.com')?.isHuman).toBe(true);
    expect(by.get('careers@stripe.com')?.isHuman).toBe(false);
    // a recruiter writing from the shared inbox under their own name
    expect(by.get('careers@figma.com')?.isHuman).toBe(true);
    const reply = await db.messages.filter((m) => m.fromEmail === 'lakesidedebate@gmail.com').first();
    expect(reply?.isAutomated).toBe(false);
  });
});

describe('what is already stored', () => {
  /** What an older version left behind: the tournament twice, a question about it, and the card that asks it. */
  async function legacy() {
    await db.people.bulkPut([
      person('p_tab_a', NPDI, TAB_A),
      person('p_tab_b', NPDI, TAB_B),
      person('p_priya', 'Priya Patel', 'priya.patel@figma.com'),
      person('p_priya2', 'Priya Patel', 'priya@gmail.com'),
      person('p_club', 'Lakeside Debate Society', 'lakesidedebate@gmail.com'),
      person('p_brew', 'Morning Brew', 'crew@morningbrew.com'),
      person('p_handle', 'erodriguez', 'erodriguez@goldmansachs.com', { namePlaceholder: true }),
      person('p_typed', 'Campus Bookstore', 'books@campusbookstore.com', { sources: ['gmail', 'manual'] }),
      person('p_li', 'Acme Ventures', 'hello@acmeventures.io', {
        linkedinUrl: 'https://www.linkedin.com/in/acme-ventures',
      }),
    ]);
    // the student wrote to the club
    await db.touchpoints.put({
      id: 'tp_club',
      userId: user.id,
      personId: 'p_club',
      kind: 'email_out',
      occurredAt: '2026-11-17T01:00:00Z',
      weight: 0.6,
    } as never);
    await db.merges.bulkPut([
      merge('mrg_tab', 'p_tab_a', 'p_tab_b'),
      merge('mrg_priya', 'p_priya', 'p_priya2'),
    ]);
    await db.suggestions.bulkPut([
      card('sg_tab', 'mrg_tab', 'p_tab_a', 'p_tab_b', `Are ${NPDI} and ${NPDI} the same person?`),
      card(
        'sg_priya',
        'mrg_priya',
        'p_priya',
        'p_priya2',
        'Are Priya Patel and Priya Patel the same person?',
      ),
    ]);
  }

  it('the one-time pass marks them not a person, closes the question and its card, and deletes nothing', async () => {
    await legacy();
    expect(await setAsideNonPeople(user, NOW)).toBe(3);
    const by = new Map((await db.people.toArray()).map((p) => [p.id, p]));
    expect(by.size).toBe(9);
    expect(
      [...by.values()]
        .filter((p) => !p.isHuman)
        .map((p) => p.id)
        .sort(),
    ).toEqual(['p_brew', 'p_tab_a', 'p_tab_b']);
    // the student's own action wins: the club they wrote to, the record they typed in; a profile is a person
    expect(by.get('p_club')?.isHuman).toBe(true);
    expect(by.get('p_typed')?.isHuman).toBe(true);
    expect(by.get('p_li')?.isHuman).toBe(true);
    expect((await db.merges.get('mrg_tab'))?.status).toBe('stale');
    expect((await db.merges.get('mrg_priya'))?.status).toBe('pending');
    // the real question stays a question, but never a card: it waits on People
    expect(await mergeCards()).toEqual([]);
    expect((await openDuplicateQuestions(user.id)).map((q) => q.mergeId)).toEqual(['mrg_priya']);
    // once per profile
    await db.people.update('p_brew', { isHuman: true });
    expect(await setAsideNonPeople(user, NOW)).toBe(0);
    expect((await db.people.get('p_brew'))?.isHuman).toBe(true);
  });

  it('runs with the cleanup when the app opens', async () => {
    await legacy();
    await cleanUpGuesses(user, NOW);
    expect((await db.people.get('p_tab_a'))?.isHuman).toBe(false);
    expect(await mergeCards()).toEqual([]);
    expect((await openDuplicateQuestions(user.id)).map((q) => q.mergeId)).toEqual(['mrg_priya']);
  });

  it('the brief never asks the question, with or without the pass', async () => {
    await legacy();
    await generateBrief(user, 'daily', NOW);
    // no duplicate question is a card in the brief any more, the real one included (it waits on People)
    expect(await mergeCards()).toEqual([]);
    expect((await db.merges.get('mrg_tab'))?.status).toBe('stale');
    expect((await db.merges.get('mrg_priya'))?.status).toBe('pending');
  });

  it('no new question is made about them, and the app closes one that arrives', async () => {
    await legacy();
    await db.merges.clear();
    await db.suggestions.clear();
    await suggestDuplicateMerges(user.id, NOW);
    const asked = (await db.merges.toArray()).map((m) => [m.personAId, m.personBId].sort().join('+'));
    expect(asked).toEqual(['p_priya+p_priya2']);
    // from the server: the two records set aside there, and a question still open about them
    await db.people.bulkPut([
      person('p_srv_a', NPDI, TAB_A, { hiddenAt: NOW.toISOString(), hiddenReason: 'not_person' }),
      person('p_srv_b', NPDI, TAB_B, { hiddenAt: NOW.toISOString(), hiddenReason: 'not_person' }),
    ]);
    await db.merges.put(merge('mrg_srv', 'p_srv_a', 'p_srv_b'));
    await db.suggestions.put(card('sg_srv', 'mrg_srv', 'p_srv_a', 'p_srv_b', 'x'));
    await retireTwoProfileMerges(user.id, NOW);
    expect((await db.merges.get('mrg_srv'))?.status).toBe('stale');
    expect((await mergeCards()).map((c) => c.id)).toEqual([]);
  });

  it('adding one by hand makes it a person again', async () => {
    await legacy();
    await setAsideNonPeople(user, NOW);
    const acted = await peopleActedOn(user.id);
    expect(isNonPerson((await db.people.get('p_tab_a'))!, acted)).toBe(true);
    const r = await addPersonByHand(user.id, { name: NPDI, email: TAB_A });
    expect(r?.created).toBe(false);
    expect((await db.people.get('p_tab_a'))?.isHuman).toBe(true);
    expect(isNonPerson((await db.people.get('p_tab_a'))!, acted)).toBe(false);
  });
});

describe('LinkedIn Member', () => {
  it('is not a person: LinkedIn only stands it in for a private profile', async () => {
    const { isNonPerson } = await import('./people');
    const base = {
      id: 'p_lm',
      userId: 'u1',
      firstName: 'LinkedIn',
      lastName: 'Member',
      isHuman: true,
      tags: [],
      sources: ['linkedin_csv'],
      emails: [],
      linkedinUrl: 'https://www.linkedin.com/in/ACoAAxxxx',
    };
    expect(isNonPerson({ ...base, displayName: 'LinkedIn Member' } as never)).toBe(true);
    expect(isNonPerson({ ...base, displayName: 'linkedin  member ' } as never)).toBe(true);
    expect(isNonPerson({ ...base, displayName: 'Lin Kedin' } as never)).toBe(false);
  });
});
