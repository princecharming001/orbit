/**
 * Everything else that asks "have they talked" (plan 48 §8): the People filters, the choice between a first message
 * and a follow-up, the chat's search tools, and opening the filter up without a second outside search.
 */
import type { ContactFact, Person } from '@orbit/core';
import { describeUserTie, draftKindLabel } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const src = vi.hoisted(() => ({ searchPeople: vi.fn() }));
vi.mock('./sourcing', async (orig) => ({ ...(await orig<typeof import('./sourcing')>()), ...src }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => true,
  callApi: async () => ({ ok: false, message: 'offline' }),
}));

import { statedAsk, withContact } from '../chat/tools/network';
import { specOfFlat } from '../chat/tools/search';
import { db, wipeDatabase } from '../db/schema';
import { contactsFrom, inTouchAt, talkedSets } from './contact';
import { interpretAsk, onlyWidensContact, runPeopleSearch, widenContact } from './peopleSearch';
import { filterCounts, filterPeople, lastTouch } from './search';

const U = { id: 'u_readers', school: 'Berkeley' };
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
    createdAt: at,
    updatedAt: at,
    ...(contact ? { contact } : {}),
    ...over,
  }) as Person;
const people = [
  person('new', 'Nora New', { state: 'none' }),
  person('talk', 'Tariq Talked', { state: 'talked', lastAt: at, via: 'email' }),
  person('wrote', 'Wren Wrote', { state: 'reached_out', lastAt: at, via: 'email' }),
  person('group', 'Gia Group', { state: 'group', lastAt: at, via: 'meeting' }),
  person('said', 'Sam Said', { state: 'none' }, { contactMark: { verdict: 'talked', by: 'student', at } }),
];

describe('the People filters', () => {
  it('Talked to and Haven’t talked to: a group thread is in neither, and neither is a message nobody answered', () => {
    const sets = talkedSets(contactsFrom(people, []));
    const opts = { activeChat: new Set<string>(), targetNames: new Set<string>(), ...sets };
    const ids = (filter: 'talked' | 'not_talked') =>
      filterPeople(people, { ...opts, filter })
        .map((p) => p.id)
        .sort();
    expect(ids('talked')).toEqual(['said', 'talk']);
    expect(ids('not_talked')).toEqual(['new']);
    expect(filterCounts(people, people, opts)).toMatchObject({ talked: 2, not_talked: 1 });
  });
});

describe('a first message or a follow-up', () => {
  it('a connection request is not a message; one nobody answered, or the student’s word, is contact', () => {
    const asked = person('r', 'Rae Request', { state: 'reached_out', lastAt: at, via: 'request' });
    expect(lastTouch(asked)).toBeUndefined();
    expect(lastTouch(people[2]!)).toBe(at);
    const said = people[4]!;
    expect(lastTouch(said)).toBeUndefined();
    expect(draftKindLabel('outreach', inTouchAt(said, lastTouch(said)))).not.toBe(
      draftKindLabel('outreach', undefined),
    );
  });
  it('the tie is said from what the server worked out', () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    expect(describeUserTie(people[1]!, now)).toMatch(/^You and Tariq were last in touch/);
    expect(describeUserTie(people[2]!, now)).toBe("You've written to Wren and haven't heard back yet");
  });
});

describe('the chat’s tools', () => {
  it('search_network takes the filter, or reads it from the sentence when the model left it there', () => {
    expect(specOfFlat({ ask: 'investors', contact: 'no_reply' }).relationship?.contact).toBe('no_reply');
    expect(specOfFlat({ ask: 'investors i havent talked to' }).relationship?.contact).toBe('not_talked');
    expect(specOfFlat({ ask: 'investors in SF' }).relationship).toBeUndefined();
  });
  it('find_people: "only the ones I haven’t talked to" keeps who the search is for', async () => {
    const read = (await interpretAsk('seed investors in fintech')).form;
    for (const own of [
      'only show ones i havent talked to',
      'just the people I haven’t talked to',
      'remove the ones ive talked to',
      'and only people i havent met',
    ]) {
      const mine = (await interpretAsk(own)).form;
      const kept = statedAsk(read, mine, own, 'seed investors in fintech', { purpose: 'fundraising' });
      expect(kept.ask, own).toBe('seed investors in fintech');
      expect(withContact(kept.form, mine.filters.contact).filters.contact, own).toBe('not_talked');
    }
  });
});

describe('opening the filter up', () => {
  beforeEach(async () => {
    await wipeDatabase();
    src.searchPeople.mockReset();
    src.searchPeople.mockResolvedValue({
      ok: true,
      value: {
        batchId: 'b',
        relaxed: [],
        unconfigured: [],
        results: [
          {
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
          },
        ],
      },
    });
    await db.people.bulkPut(people);
  });
  it('taking it off lists everyone again and keeps the people found outside, with no second outside search', async () => {
    const first = await runPeopleSearch(U, (await interpretAsk('investors i havent talked to')).form);
    expect(src.searchPeople).toHaveBeenCalledTimes(1);
    const { contact: _, ...open } = first.form.filters;
    expect(onlyWidensContact(first.form.filters, open)).toBe(true);
    const all = await widenContact(U, first, open);
    expect(src.searchPeople).toHaveBeenCalledTimes(1);
    expect(all.form.filters.reach).toBe('everyone');
    expect(all.rows.map((r) => r.name).sort()).toEqual([
      'Gia Group',
      'Nora New',
      'Olga Outside',
      'Sam Said',
      'Tariq Talked',
      'Wren Wrote',
    ]);
  });
  it('any other change searches again', () => {
    const f = { titles: [], families: [], contact: 'not_talked' } as never as Parameters<
      typeof onlyWidensContact
    >[0];
    expect(onlyWidensContact(f, { ...f, places: ['London'] })).toBe(false);
    expect(onlyWidensContact(f, { ...f, contact: 'talked' })).toBe(false);
    // "never messaged" also lists who wrote to the student: going to it only opens up, coming back from it does not
    expect(onlyWidensContact(f, { ...f, contact: 'not_contacted' })).toBe(true);
    expect(onlyWidensContact({ ...f, contact: 'not_contacted' }, { ...f, contact: undefined })).toBe(true);
    expect(onlyWidensContact({ ...f, contact: 'not_contacted' }, f)).toBe(false);
    expect(onlyWidensContact({ ...f, contact: 'talked' }, { ...f, contact: undefined })).toBe(false);
  });
});
