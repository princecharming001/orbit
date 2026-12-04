/**
 * Edit details, Merge duplicates and Remove on the person page (audit PL-13): the engine under each of them. The student's
 * own words are final, a clash with another record is named instead of copied, and a removed person comes back whole.
 */
import { newId, type Person } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { editPersonDetails, possibleDuplicatesOf, restorePersonEdit } from './people';
import { aboutPerson, removePerson, restoreRemoved } from './removePerson';

const U = 'u_edit';

async function stored(id: string, displayName: string, over: Partial<Person> = {}): Promise<Person> {
  const [firstName = '', ...rest] = displayName.split(' ');
  const p = {
    id,
    userId: U,
    displayName,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: displayName.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  } as Person;
  await db.people.add(p);
  return p;
}

beforeEach(async () => {
  await wipeDatabase();
});

const blank = { name: '', company: '', title: '', email: '', linkedinUrl: '' };

describe('editPersonDetails', () => {
  it('writes the name, company, title, email and LinkedIn link, as the student own word', async () => {
    await stored('p1', 'Quick Priya', {
      primaryEmail: 'old@gmail.com',
      emails: ['old@gmail.com'],
      namePlaceholder: true,
    });
    const r = await editPersonDetails(U, 'p1', {
      name: 'Priya  Shah',
      company: 'Evercore',
      title: 'Analyst',
      email: 'Priya@Evercore.com',
      linkedinUrl: 'linkedin.com/in/priya-shah',
    });
    expect(r.ok).toBe(true);
    const p = (await db.people.get('p1'))!;
    expect(p).toMatchObject({
      displayName: 'Priya Shah',
      firstName: 'Priya',
      lastName: 'Shah',
      namePlaceholder: false,
      currentTitle: 'Analyst',
      currentOrganizationRaw: 'Evercore',
      primaryEmail: 'priya@evercore.com',
      linkedinUrl: 'https://www.linkedin.com/in/priya-shah',
      linkedinSlug: 'priya-shah',
    });
    // the old address stays on the record: mail from it is still theirs
    expect(p.emails).toEqual(['priya@evercore.com', 'old@gmail.com']);
    expect(p.currentOrganizationId).toBeTruthy();
    expect(p.fieldSources).toMatchObject({ displayName: 'manual', currentTitle: 'manual' });
  });

  it('a field left empty is cleared, and Undo puts every field back', async () => {
    await stored('p2', 'Maya Wu', {
      currentTitle: 'Engineer',
      currentOrganizationRaw: 'Datadog',
      primaryEmail: 'maya@datadog.com',
      emails: ['maya@datadog.com'],
      linkedinUrl: 'https://www.linkedin.com/in/maya-wu',
      linkedinSlug: 'maya-wu',
    });
    const r = await editPersonDetails(U, 'p2', { ...blank, name: 'Maya Wu' });
    if (!r.ok) throw new Error('should save');
    const cleared = (await db.people.get('p2'))!;
    expect(cleared.currentTitle).toBeUndefined();
    expect(cleared.currentOrganizationRaw).toBeUndefined();
    expect(cleared.primaryEmail).toBeUndefined();
    expect(cleared.linkedinUrl).toBeUndefined();
    await restorePersonEdit('p2', r.before);
    expect(await db.people.get('p2')).toMatchObject({
      currentTitle: 'Engineer',
      currentOrganizationRaw: 'Datadog',
      primaryEmail: 'maya@datadog.com',
      linkedinUrl: 'https://www.linkedin.com/in/maya-wu',
      linkedinSlug: 'maya-wu',
    });
  });

  it('refuses a missing name, an email that is not one and a link that is not a LinkedIn profile', async () => {
    await stored('p3', 'Noah Lee');
    expect(await editPersonDetails(U, 'p3', blank)).toMatchObject({ ok: false, reason: 'name' });
    expect(await editPersonDetails(U, 'p3', { ...blank, name: 'Noah Lee', email: 'noah' })).toMatchObject({
      ok: false,
      reason: 'email',
    });
    expect(
      await editPersonDetails(U, 'p3', { ...blank, name: 'Noah Lee', linkedinUrl: 'javascript:alert(1)' }),
    ).toMatchObject({ ok: false, reason: 'linkedin' });
    expect(
      await editPersonDetails(U, 'p3', {
        ...blank,
        name: 'Noah Lee',
        linkedinUrl: 'https://example.com/in/noah',
      }),
    ).toMatchObject({ ok: false, reason: 'linkedin' });
    expect((await db.people.get('p3'))!.displayName).toBe('Noah Lee');
  });

  it('names the other person when an email or a profile already belongs to one, and saves nothing', async () => {
    await stored('a', 'Priya Shah', { primaryEmail: 'priya@evercore.com', emails: ['priya@evercore.com'] });
    await stored('b', 'Priya S', {
      linkedinUrl: 'https://www.linkedin.com/in/priya-shah',
      linkedinSlug: 'priya-shah',
    });
    await stored('c', 'Someone Else');
    const email = await editPersonDetails(U, 'c', {
      ...blank,
      name: 'Someone Else',
      email: 'PRIYA@evercore.com',
    });
    expect(email).toEqual({ ok: false, reason: 'email', otherId: 'a' });
    const link = await editPersonDetails(U, 'c', {
      ...blank,
      name: 'Someone Else',
      linkedinUrl: 'www.linkedin.com/in/priya-shah/',
    });
    expect(link).toEqual({ ok: false, reason: 'linkedin', otherId: 'b' });
    expect(await db.people.get('c')).toMatchObject({ displayName: 'Someone Else', emails: [] });
  });

  it('is never another student person', async () => {
    await stored('x', 'Theirs Only', { userId: 'u_other' });
    expect(await editPersonDetails(U, 'x', { ...blank, name: 'Mine Now' })).toMatchObject({
      ok: false,
      reason: 'missing',
    });
  });
});

describe('possibleDuplicatesOf', () => {
  it('lists the other record of the same person, and not a colleague or a stranger', async () => {
    await stored('pf', 'Priya Patel', {
      primaryEmail: 'priya@figma.com',
      emails: ['priya@figma.com'],
      currentOrganizationRaw: 'Figma',
    });
    await stored('pgm', 'Priya Patel', {
      primaryEmail: 'priya.patel@gmail.com',
      emails: ['priya.patel@gmail.com'],
    });
    await stored('arj', 'Arjun Patel', { currentOrganizationRaw: 'Figma' });
    expect((await possibleDuplicatesOf(U, 'pf')).map((p) => p.id)).toEqual(['pgm']);
    expect((await possibleDuplicatesOf(U, 'pgm')).map((p) => p.id)).toEqual(['pf']);
    expect(await possibleDuplicatesOf(U, 'arj')).toEqual([]);
  });

  it('puts the pair Orbit already asked about first, even when the names differ', async () => {
    await stored('m1', 'Matt Rivera', { primaryEmail: 'matt@ramp.com', emails: ['matt@ramp.com'] });
    await stored('m2', 'Matthew R', { primaryEmail: 'mr@gmail.com', emails: ['mr@gmail.com'] });
    await db.merges.add({
      id: newId('m'),
      userId: U,
      personAId: 'm1',
      personBId: 'm2',
      score: 0.8,
      features: {},
      status: 'pending',
      createdAt: '2026-02-01T00:00:00.000Z',
    });
    expect((await possibleDuplicatesOf(U, 'm2')).map((p) => p.id)).toEqual(['m1']);
  });
});

describe('removePerson and restoreRemoved', () => {
  const setup = async () => {
    await stored('gone', 'Lena Novak', { primaryEmail: 'lena@ramp.com', emails: ['lena@ramp.com'] });
    await stored('stay', 'Hannah Brooks');
    const now = '2026-03-01T00:00:00.000Z';
    await db.chats.add({
      id: 'c1',
      userId: U,
      personId: 'gone',
      stage: 'identified',
      stageEnteredAt: now,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: now,
      updatedAt: now,
    });
    await db.chats.add({
      id: 'c2',
      userId: U,
      personId: 'stay',
      stage: 'identified',
      stageEnteredAt: now,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: now,
      updatedAt: now,
    });
    await db.outbound.add({ id: 'o1', userId: U, personId: 'gone', chatId: 'c1', status: 'sent' } as never);
    await db.touchpoints.add({
      id: 't1',
      userId: U,
      personId: 'gone',
      occurredAt: now,
      kind: 'email',
    } as never);
    await db.notes.add({
      id: 'n1',
      userId: U,
      body: 'Coffee with Lena and Hannah',
      personIds: ['gone', 'stay'],
      createdAt: now,
    } as never);
    await db.edges.add({
      id: 'e1',
      userId: U,
      personAId: 'gone',
      personBId: 'stay',
    } as never);
  };

  it('counts what goes with them, for the words that ask first', async () => {
    await setup();
    expect(await aboutPerson(U, 'gone')).toEqual({ messages: 1, notes: 1 });
    expect(await aboutPerson(U, 'stay')).toEqual({ messages: 0, notes: 1 });
  });

  it('takes the person and what hangs on them, and leaves everyone else and the note itself', async () => {
    await setup();
    const removed = await removePerson(U, 'gone');
    expect(removed?.person.displayName).toBe('Lena Novak');
    expect(await db.people.get('gone')).toBeUndefined();
    expect(await db.chats.where('personId').equals('gone').count()).toBe(0);
    expect(await db.outbound.where('personId').equals('gone').count()).toBe(0);
    expect(await db.touchpoints.where('personId').equals('gone').count()).toBe(0);
    expect(await db.edges.count()).toBe(0);
    // the other person and their chat are untouched
    expect(await db.people.get('stay')).toBeTruthy();
    expect(await db.chats.get('c2')).toBeTruthy();
    // the note is the student's own writing: it stays, no longer pointing at someone who is gone
    expect((await db.notes.get('n1'))!.personIds).toEqual(['stay']);
  });

  it('Undo puts all of it back as it was', async () => {
    await setup();
    const removed = await removePerson(U, 'gone');
    await restoreRemoved(removed!);
    expect(await db.people.get('gone')).toMatchObject({
      displayName: 'Lena Novak',
      primaryEmail: 'lena@ramp.com',
    });
    expect(await db.chats.get('c1')).toBeTruthy();
    expect(await db.outbound.get('o1')).toBeTruthy();
    expect(await db.touchpoints.get('t1')).toBeTruthy();
    expect(await db.edges.get('e1')).toBeTruthy();
    expect((await db.notes.get('n1'))!.personIds).toEqual(['gone', 'stay']);
  });

  it('never removes another student person', async () => {
    await stored('theirs', 'Theirs Only', { userId: 'u_other' });
    expect(await removePerson(U, 'theirs')).toBeUndefined();
    expect(await db.people.get('theirs')).toBeTruthy();
  });
});
