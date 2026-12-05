/**
 * The mail mark beside a name opens Orbit's own email draft to that person: written when there is none, the one
 * already started when there is, and moved to email when Orbit wrote it for LinkedIn and the student has not touched
 * it. Never a second draft beside the first.
 */
import type { Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setOrbitApiBaseForTests } from '../integrations/orbitApi';
import { createLocalUser } from './account';
import { composeDraft } from './drafts';
import { emailDraftFor } from './emailDraft';

const at = '2026-10-01T12:00:00.000Z';
let user: User;

async function person(id: string, name: string, extra: Partial<Person> = {}): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const p = {
    id,
    userId: user.id,
    displayName: name,
    firstName: first!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.3,
    tieScore: 30,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    currentTitle: 'Product Manager',
    currentOrganizationRaw: 'Amazon',
    createdAt: at,
    updatedAt: at,
    ...extra,
  } as Person;
  await db.people.put(p);
  return p;
}

beforeEach(async () => {
  await wipeDatabase();
  setOrbitApiBaseForTests(null);
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
});

describe('the email draft a mail mark opens', () => {
  it('nobody by that id: nothing is written', async () => {
    expect(await emailDraftFor(user, 'missing')).toEqual({ kind: 'no_person' });
    expect(await db.outbound.count()).toBe(0);
  });

  it('writes an email draft when there is none, and opens the same one the next time', async () => {
    await person('p1', 'Rhea Kapoor', { primaryEmail: 'rhea@amazon.com', emails: ['rhea@amazon.com'] });
    const first = await emailDraftFor(user, 'p1');
    expect(first.kind).toBe('draft');
    if (first.kind !== 'draft') return;
    expect(first.draft.channel).toBe('gmail');
    expect(first.draft.status).toBe('draft');
    expect(first.draft.personId).toBe('p1');
    expect(await db.outbound.count()).toBe(1);

    const again = await emailDraftFor(user, 'p1');
    expect(again).toMatchObject({ kind: 'draft', reopened: true });
    if (again.kind !== 'draft') return;
    expect(again.draft.id).toBe(first.draft.id);
    expect(await db.outbound.count()).toBe(1);
  });

  it('someone on LinkedIn with an email too is written to by email, with no question about a warm-up', async () => {
    await person('p1', 'Rhea Kapoor', {
      primaryEmail: 'rhea@amazon.com',
      emails: ['rhea@amazon.com'],
      linkedinUrl: 'https://www.linkedin.com/in/rhea',
      linkedinSlug: 'rhea',
    });
    const r = await emailDraftFor(user, 'p1');
    expect(r.kind).toBe('draft');
    if (r.kind !== 'draft') return;
    expect(r.draft.channel).toBe('gmail');
  });

  it('a LinkedIn draft Orbit wrote and the student never touched becomes the email: the same draft, not a second', async () => {
    await person('p1', 'Rhea Kapoor', {
      primaryEmail: 'rhea@amazon.com',
      emails: ['rhea@amazon.com'],
      linkedinUrl: 'https://www.linkedin.com/in/rhea',
      linkedinSlug: 'rhea',
    });
    const li = await composeDraft(user, 'p1', 'outreach', {
      channel: 'linkedin',
      confirmed: true,
      skipWarmUp: true,
    });
    expect(li.kind).toBe('draft');
    if (li.kind !== 'draft') return;
    expect(li.draft.channel).toBe('linkedin');

    const r = await emailDraftFor(user, 'p1');
    expect(r.kind).toBe('draft');
    if (r.kind !== 'draft') return;
    expect(r.draft.id).toBe(li.draft.id);
    expect(r.draft.channel).toBe('gmail');
    expect(await db.outbound.count()).toBe(1);
  });

  it('a draft the student has edited stays as they wrote it, and is the one that opens', async () => {
    await person('p1', 'Rhea Kapoor', {
      primaryEmail: 'rhea@amazon.com',
      emails: ['rhea@amazon.com'],
      linkedinUrl: 'https://www.linkedin.com/in/rhea',
      linkedinSlug: 'rhea',
    });
    const li = await composeDraft(user, 'p1', 'outreach', {
      channel: 'linkedin',
      confirmed: true,
      skipWarmUp: true,
    });
    if (li.kind !== 'draft') throw new Error('no draft');
    await db.outbound.update(li.draft.id, { bodyFinal: 'Hi Rhea, my own words.' });

    const r = await emailDraftFor(user, 'p1');
    expect(r.kind).toBe('draft');
    if (r.kind !== 'draft') return;
    expect(r.draft.id).toBe(li.draft.id);
    expect(r.draft.channel).toBe('linkedin');
    expect((await db.outbound.get(li.draft.id))?.bodyFinal).toBe('Hi Rhea, my own words.');
    expect(await db.outbound.count()).toBe(1);
  });

  it('no email and no LinkedIn: nothing is written, and the caller is told', async () => {
    await person('p1', 'Nobody Contact');
    const r = await emailDraftFor(user, 'p1');
    expect(r.kind).toBe('no_way_to_reach');
    expect(await db.outbound.count()).toBe(0);
  });
});
