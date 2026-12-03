/**
 * The owner's Triumph Arcade: nobody the student knows there, no alumni, one way in through Anika to Blaise with both
 * links faint. Weak ways in count as none: the answer leads with the best people at the company to write to directly
 * (found on LinkedIn without being asked, ranked for the student's goals), in one sentence, and the faint way stays
 * as a long shot under them. One strong way in and the answer is the usual one, with no search.
 */
import type { Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import type { CompanyReach } from '../../engine/graph';
import type { LinkedInFound } from '../../integrations/unipile';

const fake = vi.hoisted(() => ({
  reach: undefined as unknown,
  calls: 0,
}));
vi.mock('../../engine/graph', async (orig) => ({
  ...(await orig<typeof import('../../engine/graph')>()),
  // the reach is the test's own; the company is the one the name resolved to, as reachCompany returns it
  reachCompany: async (_u: string, q: string) => {
    const { db } = await import('../../db/schema');
    return { ...(fake.reach as object), org: await db.organizations.get(q) };
  },
}));
const TRIUMPH: LinkedInFound[] = [
  { memberId: 't1', name: 'Rhea Stone', headline: 'Head of Marketing at Triumph Arcade', distance: 2 },
  { memberId: 't2', name: 'Jon Vale', headline: 'Senior Product Manager at Triumph Arcade', distance: 3 },
  {
    memberId: 't3',
    name: 'Ada Brooks',
    headline: 'Product Manager at Triumph Arcade | Michigan alum',
    distance: 3,
  },
];
vi.mock('../../engine/linkedinSearch', async (orig) => {
  const real = await orig<typeof import('../../engine/linkedinSearch')>();
  return {
    ...real,
    linkedInLookupReady: async () => true,
    searchLinkedInLive: async () => {
      fake.calls++;
      return {
        ok: true,
        people: TRIUMPH.map((p) => ({ ...p, id: real.rememberFound(p), knownPersonId: undefined })),
      };
    },
  };
});

const { execute, modelResult } = await import('../registry');
const { resetCompanyFindsForTests } = await import('../../engine/companyFinds');
const { addPersonByHand } = await import('../../engine/people');
const { makeCtx } = await import('./helpers');

let user: User;
let anika: Person;
let blaise: Person;

const row = (person: Person, route: CompanyReach['people'][number]['route']) => ({
  person,
  team: 'product' as const,
  alum: false,
  route,
  action: route.kind === 'warm' ? ('ask' as const) : ('write' as const),
});

beforeEach(async () => {
  await wipeDatabase();
  resetCompanyFindsForTests();
  fake.calls = 0;
  user = await createLocalUser({
    fullName: 'Ravi Jain',
    email: 'ravi@umich.edu',
    school: 'University of Michigan',
  });
  await db.goals.put({
    userId: user.id,
    cycleLabel: 'Summer 2027 internship',
    targetRoles: ['Product Manager Intern'],
    targetFunctions: ['pm'],
    targetIndustries: [],
    targetLocations: [],
    ambition: 2,
  });
  anika = (await addPersonByHand(user.id, { name: 'Anika Rao', company: 'Ramp', title: 'Analyst' }))!.person;
  blaise = (await addPersonByHand(user.id, {
    name: 'Blaise Moreau',
    company: 'Triumph Arcade',
    title: 'Designer',
  }))!.person;
}, 60_000);

describe('a company whose only ways in are faint', { timeout: 60_000 }, () => {
  it('leads with the best people there to write to directly, and keeps the faint way as a long shot', async () => {
    fake.reach = {
      direct: [],
      saved: [{ person: blaise, strength: 0.05 }],
      former: [],
      alumni: [],
      twoHop: [],
      twoHopAll: [],
      people: [
        row(blaise, {
          kind: 'warm',
          score: 0.06,
          band: 'long_shot',
          via: { id: anika.id, name: 'Anika' },
          line: 'via Anika (a faint tie · 12)',
        }),
      ],
    } satisfies Omit<CompanyReach, 'org'>;
    const people = await db.people.count();
    const ctx = makeCtx(user, { caller: 'llm', said: 'warm paths to Triumph Arcade' });
    const env = await execute('find_routes', { company: 'Triumph Arcade' }, ctx);
    expect(env.kind).toBe('company');
    // the reply line says it in one sentence, then who leads, then the long shot
    expect(env.summary).toMatch(
      /^No strong way in, so here are the best people at Triumph Arcade to write to directly: /,
    );
    // ranked for the goals: product people first (the alum ahead), then the rest
    expect(env.summary).toContain(
      'Ada Brooks (Product Manager), Jon Vale (Senior Product Manager), Rhea Stone',
    );
    expect(env.summary).toMatch(/A long shot: Anika knows Blaise a little\.$/);
    expect(env.summary).not.toMatch(/[—–!]/);
    const ui = (env.data as { ui: { waysIn?: string; longShots?: string[] } }).ui;
    expect(ui.waysIn).toBe('weak');
    expect(ui.longShots).toEqual(['A long shot: Anika knows Blaise a little']);
    const model = modelResult('find_routes', env).data as {
      onLinkedIn?: { people: { name: string }[] };
      longShots?: string[];
    };
    expect(model.onLinkedIn?.people.map((p) => p.name)).toEqual(['Ada Brooks', 'Jon Vale', 'Rhea Stone']);
    expect(model.longShots).toEqual(['A long shot: Anika knows Blaise a little']);
    // looking adds nobody, and the same turn asking again spends no second search
    expect(await db.people.count()).toBe(people);
    await execute('find_routes', { company: 'Triumph Arcade' }, makeCtx(user, { said: ctx.said }));
    expect(fake.calls).toBe(1);
  });

  it('one strong way in: the usual answer, and no search', async () => {
    fake.reach = {
      direct: [{ person: blaise, strength: 0.6 }],
      saved: [],
      former: [],
      alumni: [],
      twoHop: [],
      twoHopAll: [],
      people: [row(blaise, { kind: 'direct', score: 0.6, band: 'strong', line: 'You know Blaise directly' })],
    } satisfies Omit<CompanyReach, 'org'>;
    const env = await execute('find_routes', { company: 'Triumph Arcade' }, makeCtx(user));
    expect(env.summary).toMatch(/^Triumph Arcade: /);
    expect((env.data as { ui: { waysIn?: string } }).ui.waysIn).toBeUndefined();
    expect(fake.calls).toBe(0);
  });
});
