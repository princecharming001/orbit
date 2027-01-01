/**
 * "Investors I haven't talked to", end to end (plan 48 §10): an Orbit account's people, whose contact state the
 * server worked out, searched by the sentence as the student types it. No model is reachable here.
 */
import type { ContactFact, Person, SourcedCandidate } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const src = vi.hoisted(() => ({ searchPeople: vi.fn() }));
vi.mock('./sourcing', async (orig) => ({ ...(await orig<typeof import('./sourcing')>()), ...src }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => true,
  callApi: async () => ({ ok: false, message: 'offline' }),
}));

import { db, wipeDatabase } from '../db/schema';
import { runNetworkSearch } from './networkSearch';
import { climbLadder } from './networkSearch/ladder';
import { interpretAsk, resultsCsv, runPeopleSearch } from './peopleSearch';

const U = { id: 'u_contact', school: 'University of California, Berkeley' };
const at = '2026-11-20T12:00:00.000Z';
const person = (id: string, name: string, contact?: ContactFact, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: U.id,
    displayName: name,
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1] ?? '',
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.2,
    interactionCount: 0,
    sources: ['linkedin'],
    isHuman: true,
    tags: [],
    currentTitle: 'Investor',
    currentOrganizationRaw: 'Accel',
    headline: 'Investor at Accel',
    createdAt: at,
    updatedAt: at,
    ...(contact ? { contact } : {}),
    ...over,
  }) as Person;

const outside = (over: Partial<SourcedCandidate>): SourcedCandidate =>
  ({
    id: 'r1',
    name: 'Olga Outside',
    title: 'Investor',
    org: 'Index',
    fit: 0.9,
    reach: 0,
    responsiveness: 0.5,
    rank: 0.5,
    reasons: ['fits'],
    source: 'unipile',
    emailStatus: 'not looked up',
    ...over,
  }) as SourcedCandidate;

const names = (r: { rows: { name: string }[] }) => r.rows.map((x) => x.name);
const ask = async (text: string) => runPeopleSearch(U, (await interpretAsk(text)).form);

beforeEach(async () => {
  await wipeDatabase();
  src.searchPeople.mockReset();
  src.searchPeople.mockResolvedValue({
    ok: true,
    value: { batchId: 'b', relaxed: [], unconfigured: [], results: [outside({})] },
  });
  await db.people.bulkPut([
    person('p_new', 'Nora New', { state: 'none' }),
    person('p_talk', 'Tariq Talked', { state: 'talked', lastAt: '2026-09-14T12:00:00.000Z', via: 'meeting' }),
    person('p_wrote', 'Wren Wrote', {
      state: 'reached_out',
      lastAt: '2026-10-03T12:00:00.000Z',
      via: 'email',
    }),
    person('p_they', 'Theo Theywrote', {
      state: 'they_wrote',
      lastAt: '2026-10-05T12:00:00.000Z',
      via: 'email',
    }),
    person('p_group', 'Gus Group', { state: 'group', lastAt: '2026-10-06T12:00:00.000Z', via: 'email' }),
    // the LinkedIn record of the person the student talked to under their Gmail record
    person('p_twin', 'Dana Lee', { state: 'none' }),
    person(
      'p_mail',
      'Dana Lee',
      { state: 'talked', lastAt: '2026-06-01T12:00:00.000Z', via: 'email' },
      { currentTitle: undefined, headline: undefined, currentOrganizationRaw: undefined },
    ),
    // not worked out yet, with mail on file
    person('p_old', 'Omar Old', undefined, {
      lastInteractionAt: '2026-08-01T12:00:00.000Z',
      interactionCount: 4,
    }),
    // no message on file, and a card at First message sent
    person('p_card', 'Cara Card', { state: 'none' }),
  ]);
  await db.chats.put({
    id: 'c1',
    userId: U.id,
    personId: 'p_card',
    stage: 'outreach_sent',
    createdAt: at,
    updatedAt: at,
  } as never);
  await db.merges.put({
    id: 'm1',
    userId: U.id,
    personAId: 'p_mail',
    personBId: 'p_twin',
    score: 0.7,
    features: {},
    status: 'pending',
    createdAt: at,
  });
});

describe('investors I haven’t talked to', () => {
  it('leaves out anyone with a message either way, and never asks outside with the phrase', async () => {
    const r = await ask('investors at good firms i havent talked to');
    expect(r.form.filters.contact).toBe('not_talked');
    expect(r.form.filters.families).toEqual(['investing']);
    expect(r.form.filters.currentCompanies).toEqual([]);
    expect(r.form.criteria.map((c) => c.text)).toEqual(['Works at good firms']);
    // not Wren (written to, no reply), Theo (wrote, not answered) or Cara (a card at First message sent)
    expect(names(r).sort()).toEqual(['Nora New', 'Olga Outside']);
    const row = (n: string) => r.rows.find((x) => x.name === n)!;
    expect(row('Nora New').contact).toBe('No direct contact found');
    expect(row('Olga Outside').contact).toBeUndefined();
    expect(r.leftOut).toEqual({ group: 1, talked: 6 });
    expect(src.searchPeople.mock.calls[0]![1].query).toBe('investors at good firms');
    expect(resultsCsv(r)).toContain('Contact with you');
  });

  it('leaves out someone whose state has not come down yet, with messages from the day they connected', async () => {
    // as an Orbit account holds them before the tie score arrives: no count, and the server's last date
    await db.people.put(
      person('p_same', 'Sana Sameday', undefined, {
        lastInteractionAt: '2026-01-25T06:36:36.314+00:00',
        linkedinConnectedOn: '2026-01-25T06:29:58+00:00',
      }),
    );
    expect(names(await ask("investors I haven't talked to"))).not.toContain('Sana Sameday');
  });

  it('asks outside for the same thing as without the phrase', async () => {
    await ask('investors');
    await ask("investors I haven't talked to");
    const [a, b] = src.searchPeople.mock.calls.map((c) => c[1]);
    expect(b).toEqual(a);
  });

  it('"haven’t reached out to" also leaves out who has not answered', async () => {
    expect(names(await ask("investors I haven't reached out to")).sort()).toEqual([
      'Nora New',
      'Olga Outside',
      'Theo Theywrote',
    ]);
  });

  it('shows the group ones when asked', async () => {
    const { form } = await interpretAsk("investors I haven't talked to");
    const r = await runPeopleSearch(U, { ...form, filters: { ...form.filters, contactGroup: true } });
    expect(names(r)).toContain('Gus Group');
    expect(r.leftOut?.group).toBe(0);
  });

  it('drops someone the student has who comes back through the outside search', async () => {
    src.searchPeople.mockResolvedValue({
      ok: true,
      value: {
        batchId: 'b',
        relaxed: [],
        unconfigured: [],
        results: [
          outside({ id: 'r2', name: 'Tariq Talked', knownPersonId: 'p_talk' }),
          outside({ id: 'r3', name: 'Merged Away', knownPersonId: 'p_gone' }),
          outside({ id: 'r4', name: 'Server Knows', knownPersonId: 'p_far', contactState: 'none' }),
        ],
      },
    });
    const r = await ask("investors I haven't talked to");
    expect(names(r)).not.toContain('Tariq Talked');
    expect(names(r)).not.toContain('Merged Away');
    expect(names(r)).toContain('Server Knows');
  });
});

describe('the other ways to ask', () => {
  it('"I’ve talked to" lists only them and never searches outside', async () => {
    const r = await ask("investors I've talked to");
    // Omar has mail on file the server has not worked out yet: listed after them, and said so
    expect(names(r).slice(0, 2).sort()).toEqual(['Dana Lee', 'Tariq Talked']);
    const [omar] = r.rows.slice(2);
    expect(r.rows).toHaveLength(3);
    expect(omar!.name).toBe('Omar Old');
    // the year is said too once it is not this one
    expect(omar!.contact).toMatch(/^Some contact, last Aug 1(, 2026)?$/);
    expect(r.form.filters.reach).toBe('mine');
    expect(src.searchPeople).not.toHaveBeenCalled();
  });

  it('"who never replied to me" lists who has not answered', async () => {
    expect(
      names(await ask('investors who never replied to me'))
        .slice(0, 2)
        .sort(),
    ).toEqual(['Cara Card', 'Wren Wrote']);
    expect(src.searchPeople).not.toHaveBeenCalled();
  });

  it('nothing but the phrase stays in the student’s own network', async () => {
    const r = await ask("people I haven't talked to");
    expect(names(r)).toContain('Nora New');
    expect(names(r)).not.toContain('Tariq Talked');
    expect(src.searchPeople).not.toHaveBeenCalled();
  });

  it('a time reads the last contact either way', async () => {
    const run = async (rel: object) => {
      const r = await runNetworkSearch(
        U,
        { ask: 'x', positions: [{ role: { families: ['investing'] } }], relationship: rel },
        { caller: 'ui' },
      );
      return r.ok ? r.set.result.rows.filter((x) => x.band !== 'unchecked').map((x) => x.id) : [];
    };
    vi.useFakeTimers({ now: new Date('2026-10-10T12:00:00Z'), toFake: ['Date'] });
    try {
      expect(await run({ talkedWithinDays: 30 })).toEqual(['p_talk']);
      expect(await run({ quietForDays: 14 })).toContain('p_talk');
      // written to last week: not quiet
      expect(await run({ quietForDays: 14 })).not.toContain('p_wrote');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an empty answer says who was left out, and widening it never brings them back', async () => {
    await db.people.bulkDelete([
      'p_new',
      'p_wrote',
      'p_they',
      'p_card',
      'p_old',
      'p_twin',
      'p_mail',
      'p_group',
    ]);
    const r = await runNetworkSearch(
      U,
      {
        ask: 'investors at Accel',
        positions: [{ role: { families: ['investing'] }, company: { names: ['Accel'] } }],
        relationship: { contact: 'not_talked' },
      },
      { caller: 'ui' },
    );
    if (!r.ok) throw new Error('no set');
    expect(r.set.result.rows).toEqual([]);
    expect(r.set.result.contactOut).toEqual([{ id: 'p_talk', state: 'talked' }]);
    const ladder = await climbLadder(U, r.set);
    const answers = ladder.rungs
      .filter((x) => x.tier === 'related' || x.tier === 'former')
      .flatMap((x) => x.rows);
    expect(answers.map((x) => x.name)).not.toContain('Tariq Talked');
  });
});
