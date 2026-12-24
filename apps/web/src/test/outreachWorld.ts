/** A small world for the outreach tests: one student, people made as a test needs them, no demo data. */
import type { CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { type BatchGroup, type BatchOutreach, type BatchRow, db } from '../db/schema';
import { createBatch } from '../engine/batch';
import { groupIdOf, groupIn, wantedFrom } from '../engine/outreachGroups';

const AT = '2026-01-05T12:00:00.000Z';

export const student: User = {
  id: 'u1',
  email: 'sam@state.edu',
  fullName: 'Sam Lee',
  firstName: 'Sam',
  lastName: 'Lee',
  school: 'State University',
  majors: [],
  timezone: 'America/New_York',
  onboardingStep: 11,
  createdAt: AT,
};

export async function addPerson(name: string, over: Partial<Person> = {}): Promise<Person> {
  const [first, ...rest] = name.split(' ');
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  const p = {
    id: `p_${slug}`,
    userId: student.id,
    displayName: name,
    firstName: first,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    primaryEmail: `${slug}@acme.com`,
    emails: [`${slug}@acme.com`],
    emailConfidence: 'verified',
    linkedinSlug: slug,
    linkedinUrl: `https://www.linkedin.com/in/${slug}`,
    currentTitle: 'Analyst',
    currentOrganizationRaw: 'Acme',
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
    ...over,
  } as unknown as Person;
  await db.people.put(p);
  return p;
}

export const addPeople = (names: string[], over: Partial<Person> = {}): Promise<Person[]> =>
  Promise.all(names.map((n) => addPerson(n, over)));

export async function addChat(personId: string, over: Partial<CoffeeChat> = {}): Promise<CoffeeChat> {
  const c = {
    id: `c_${personId}`,
    userId: student.id,
    personId,
    stage: 'identified',
    stageEnteredAt: AT,
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  } as CoffeeChat;
  await db.chats.put(c);
  return c;
}

export async function addDraft(
  b: BatchRow,
  personId: string,
  over: Partial<OutboundMessage> = {},
): Promise<OutboundMessage> {
  const linkedin = b.outreach?.channel === 'linkedin';
  const p = (await db.people.get(personId))!;
  const d: OutboundMessage = {
    id: `out_${personId}_${Math.random().toString(36).slice(2, 8)}`,
    userId: student.id,
    personId,
    channel: linkedin ? 'linkedin' : 'gmail',
    kind: 'first_touch',
    ...(linkedin ? {} : { subject: 'Your work', toEmail: p.primaryEmail }),
    bodyDraft: `Hi ${p.firstName}, I study at State and would love to hear how you started. Could we talk for 15 minutes?`,
    status: 'draft',
    generatedBy: 'template',
    createdAt: new Date().toISOString(),
    ...over,
  };
  await db.outbound.add(d);
  await db.batches
    .where('id')
    .equals(b.id)
    .modify((x) => {
      x.draftIds.push(d.id);
      const g = groupIn(x, groupIdOf(x, personId));
      if (g) x.wroteFrom = { ...(x.wroteFrom ?? {}), [d.id]: wantedFrom(x, g, personId) };
    });
  return d;
}

/** An outreach batch over these people, each group named with its members. */
export async function makeBatch(
  channel: BatchOutreach['channel'],
  groups: { name: string; people: Person[]; over?: Partial<BatchGroup> }[],
  over: Partial<BatchOutreach> = {},
): Promise<BatchRow> {
  return createBatch(
    student,
    groups.flatMap((g) => g.people.map((p) => p.id)),
    {
      name: 'Outreach',
      outreach: { channel, query: 'q', purpose: 'coffee', ...over },
      groups: groups.map((g) => ({
        id: `g_${g.name}`,
        name: g.name,
        mode: 'each' as const,
        say: '',
        ...g.over,
      })),
      groupOf: Object.fromEntries(groups.flatMap((g) => g.people.map((p) => [p.id, `g_${g.name}`]))),
    },
  );
}
