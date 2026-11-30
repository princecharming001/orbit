/**
 * The Map's search box and the other boxes a LinkedIn link can be pasted into: a profile link is a person (never a job
 * posting), names that are what was typed come before LinkedIn's spelling guesses, and more results come a page at a
 * time with LinkedIn's cursor, one search per page.
 */
import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setConnectorsMockForTests } from '../integrations/connectorsMock';
import { isJobLink, linkedInProfileLink } from '../integrations/postings';
import {
  lookUpLinkedInPeople,
  lookUpLinkedInProfile,
  mergeFoundPages,
  nameMatch,
  rankFoundByName,
} from './linkedinSearch';
import { planFromInput } from './targetPlan';

const MEMBER = 'ACoAABcdEfGhIjKlMnOpQrStUvWxYz012345';

describe('a pasted LinkedIn link: a profile is a person, a posting is a job', () => {
  it.each([
    ['https://www.linkedin.com/in/reddysanya/', 'https://www.linkedin.com/in/reddysanya'],
    ['https://www.linkedin.com/in/reddysanya', 'https://www.linkedin.com/in/reddysanya'],
    ['linkedin.com/in/reddysanya', 'https://www.linkedin.com/in/reddysanya'],
    ['www.linkedin.com/in/reddysanya/', 'https://www.linkedin.com/in/reddysanya'],
    ['http://linkedin.com/in/ReddySanya', 'https://www.linkedin.com/in/reddysanya'],
    [
      'https://www.linkedin.com/in/reddysanya?utm_source=share&utm_campaign=share_via&utm_medium=member_ios',
      'https://www.linkedin.com/in/reddysanya',
    ],
    ['https://www.linkedin.com/in/reddysanya/#about', 'https://www.linkedin.com/in/reddysanya'],
    ['https://m.linkedin.com/in/reddysanya', 'https://www.linkedin.com/in/reddysanya'],
    ['https://in.linkedin.com/in/reddysanya/', 'https://www.linkedin.com/in/reddysanya'],
    ['https://www.linkedin.com/mwlite/in/reddysanya', 'https://www.linkedin.com/in/reddysanya'],
    ['  https://www.linkedin.com/in/reddysanya/  ', 'https://www.linkedin.com/in/reddysanya'],
    // a member id keeps its case: LinkedIn knows it no other way
    [`https://www.linkedin.com/in/${MEMBER}/`, `https://www.linkedin.com/in/${MEMBER}`],
    [`https://www.linkedin.com/in/${MEMBER}?miniProfileUrn=x`, `https://www.linkedin.com/in/${MEMBER}`],
  ])('%s is a profile, not a job', (pasted, url) => {
    expect(linkedInProfileLink(pasted)).toBe(url);
    expect(isJobLink(pasted)).toBe(false);
  });

  it.each([
    'https://www.linkedin.com/jobs/view/4012345678/',
    'https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4012345678',
    'https://boards.greenhouse.io/stripe/jobs/6123456',
    'https://jobs.lever.co/ramp/8c1f',
    'stripe.com/jobs/listing/software-engineer/123',
  ])('%s is a job, not a profile', (pasted) => {
    expect(linkedInProfileLink(pasted)).toBeUndefined();
    expect(isJobLink(pasted)).toBe(true);
  });

  it.each([
    'sanya reddy',
    'https://www.linkedin.com/company/bxp/',
    'https://www.linkedin.com/in/',
    'see https://www.linkedin.com/in/reddysanya for her',
    'https://notlinkedin.com/in/reddysanya',
  ])('%s is no profile link', (text) => {
    expect(linkedInProfileLink(text)).toBeUndefined();
  });

  it('a profile handed to the job plan (the chat, a goal) is never read as a posting', async () => {
    const r = await planFromInput({ id: 'u_plan' } as User, 'https://www.linkedin.com/in/reddysanya/');
    expect(r).toEqual({
      ok: false,
      message:
        "That's a LinkedIn profile, not a job posting. Paste it in the Map's search to see how to reach them.",
    });
  });
});

describe('names that are what was typed come first', () => {
  const page = [
    { memberId: 'a', name: 'Sasya Reddy' },
    { memberId: 'b', name: 'Sanya Reddy' },
    { memberId: 'c', name: 'Satya Reddy' },
    { memberId: 'd', name: 'Sanya K. Reddy, CPA' },
    { memberId: 'e', name: 'Sanyã Réddy' },
  ];

  it('scores the same name, every word, a word still being typed, and a near miss', () => {
    expect(nameMatch('sanya reddy', 'Sanya Reddy')).toBe(3);
    expect(nameMatch('sanya reddy', 'Sanyã Réddy')).toBe(3);
    expect(nameMatch('sanya reddy', 'Sanya K. Reddy, CPA')).toBe(2);
    expect(nameMatch('sanya red', 'Sanya Reddy')).toBe(1);
    expect(nameMatch('sanya reddy', 'Sasya Reddy')).toBe(0);
    expect(nameMatch('', 'Sasya Reddy')).toBe(0);
  });

  it("puts the exact names first and keeps LinkedIn's order otherwise", () => {
    expect(rankFoundByName('sanya reddy', page).map((p) => p.memberId)).toEqual(['b', 'e', 'd', 'a', 'c']);
  });

  it('adds the next page below, each person once, and still ranks exact names first', () => {
    const first = rankFoundByName('sanya reddy', page.slice(0, 3));
    const next = [
      { memberId: 'b', name: 'Sanya Reddy' },
      ...page.slice(3),
      { memberId: 'f', name: 'Sai Reddy' },
    ];
    expect(mergeFoundPages('sanya reddy', first, next).map((p) => p.memberId)).toEqual([
      'b',
      'e',
      'd',
      'a',
      'c',
      'f',
    ]);
  });
});

describe('looking people up from the sample LinkedIn', () => {
  const user: Pick<User, 'id' | 'school'> = { id: 'u_lookup', school: 'Purdue University' };
  const connect = () =>
    db.integrations.put({
      id: 'int_li_lookup',
      userId: user.id,
      provider: 'linkedin_live',
      status: 'active',
      externalAccountId: 'acc_mock',
      scopes: [],
      syncState: {},
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    } as never);
  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
  });
  afterEach(async () => {
    setConnectorsMockForTests(undefined);
    await wipeDatabase();
  });

  it('shows the first page of ten, exact names first with each degree, and pages on with the cursor', async () => {
    await connect();
    const first = await lookUpLinkedInPeople(user, 'sanya reddy');
    if (!first.ok) throw new Error('no first page');
    expect(first.people).toHaveLength(10);
    expect(first.people[0]).toMatchObject({ name: 'Sanya Reddy', headline: 'Accounting Co-op at BXP' });
    // LinkedIn's spelling guesses come after her, never before
    expect(first.people.slice(1, 3).map((p) => p.name)).toEqual(['Sasya Reddy', 'Satya Reddy']);
    expect(first.people.map((p) => p.distance)).toContain(1);
    expect(first.cursor).toBe('mock:10');
    const next = await lookUpLinkedInPeople(user, 'sanya reddy', { cursor: first.cursor });
    if (!next.ok) throw new Error('no next page');
    const all = mergeFoundPages('sanya reddy', first.people, next.people);
    expect(all.slice(0, 2).map((p) => p.headline)).toEqual([
      'Accounting Co-op at BXP',
      'exploring + building',
    ]);
    expect(new Set(all.map((p) => p.memberId)).size).toBe(all.length);
  });

  it('says LinkedIn is not connected, for a name and for a profile Orbit does not have', async () => {
    expect(await lookUpLinkedInPeople(user, 'sai reddy')).toEqual({ ok: false, reason: 'not_connected' });
    expect(await lookUpLinkedInProfile(user, 'https://www.linkedin.com/in/sanya-reddy-bxp/')).toEqual({
      ok: false,
      reason: 'not_connected',
    });
  });

  it('finds someone already in People by their link, in any form, with LinkedIn or without', async () => {
    const person = {
      id: 'p_sanya',
      userId: user.id,
      displayName: 'Sanya Reddy',
      firstName: 'Sanya',
      lastName: 'Reddy',
      isHuman: true,
      strength: 40,
      linkedinUrl: 'https://www.linkedin.com/in/reddysanya',
      linkedinSlug: 'reddysanya',
      linkedinMemberId: MEMBER,
    } as Person;
    await db.people.put(person);
    for (const link of [
      'https://m.linkedin.com/in/ReddySanya/?utm_source=share',
      `https://www.linkedin.com/in/${MEMBER}/`,
    ]) {
      const r = await lookUpLinkedInProfile(user, link);
      expect(r).toMatchObject({ ok: true, person: { id: 'p_sanya' } });
    }
  });

  it('reads someone Orbit does not have from LinkedIn as one row, and adds nobody', async () => {
    await connect();
    const r = await lookUpLinkedInProfile(user, 'linkedin.com/in/reddysanya/');
    if (!r.ok || !('found' in r)) throw new Error('not found');
    expect(r.found).toMatchObject({
      name: 'Sanya Reddy',
      headline: 'exploring + building',
      distance: 2,
      profileUrl: 'https://www.linkedin.com/in/reddysanya',
    });
    expect(r.found.id).toMatch(/^li:/);
    expect(await db.people.count()).toBe(0);
    expect(await db.chats.count()).toBe(0);
    expect(await lookUpLinkedInProfile(user, 'https://www.linkedin.com/in/no-such-person-here')).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });
});
