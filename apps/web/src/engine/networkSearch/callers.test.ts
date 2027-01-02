/**
 * Going further on a thin answer is the chat's own search and nobody else's: the People page (Discover's Find people)
 * runs the real search here and gets what it always had, and the chat, on the same people, goes further.
 */
import type { Person } from '@orbit/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const llm = vi.hoisted(() => ({ judge: vi.fn() }));
vi.mock('../../integrations/anthropic', async (orig) => ({
  ...(await orig<typeof import('../../integrations/anthropic')>()),
  claudeReachable: () => true,
  llmSearchJudge: llm.judge,
}));

import { db, wipeDatabase } from '../../db/schema';
import { EMPTY_FILTERS, type FilterForm, newCriterion, runPeopleSearch } from '../peopleSearch';
import { resetDocsForTests } from './docs';
import { getSet, resetSearchSetsForTests, runNetworkSearch } from './index';

const USER = { id: 'u_page', school: '' };
const at = '2026-11-20T12:00:00.000Z';
const DENVER = 'Denver, Colorado, United States';
const BOSTON = 'Boston, Massachusetts, United States';

const recruiters = (n: number, over: (i: number) => Partial<Person> = () => ({ location: BOSTON })) =>
  Array.from(
    { length: n },
    (_, i) =>
      ({
        id: `p${i}`,
        userId: USER.id,
        displayName: `Pat Number${i}`,
        firstName: 'Pat',
        lastName: `Number${i}`,
        nameNormalized: `pat number${i}`,
        emails: [],
        relationshipType: 'unknown',
        strength: 0.5,
        interactionCount: 0,
        sources: ['linkedin'],
        isHuman: true,
        tags: [],
        createdAt: at,
        updatedAt: at,
        headline: `Technical Recruiter at Brightpan ${i}`,
        currentTitle: 'Technical Recruiter',
        currentOrganizationRaw: `Brightpan ${i}`,
        ...over(i),
      }) as unknown as Person,
  );

const page = (filters: Partial<FilterForm>, criteria: string[] = []) =>
  runPeopleSearch(USER, {
    ask: 'recruiters',
    filters: { ...EMPTY_FILTERS, families: ['people_recruiting'], ...filters },
    criteria: criteria.map((c) => newCriterion(c, 'must')),
  });

beforeEach(async () => {
  await wipeDatabase();
  resetDocsForTests();
  resetSearchSetsForTests();
  llm.judge.mockReset();
});

describe('the People page', () => {
  it('a city nobody lives in stays a city nobody lives in', async () => {
    await db.people.bulkPut(recruiters(6));
    const r = await page({ places: ['Denver'] });
    expect(r.rows).toEqual([]);
    expect(r.notes.join(' ')).not.toMatch(/left out/);
    // the same people, asked about in the chat
    const chat = await runNetworkSearch(
      USER,
      {
        ask: 'recruiters in Denver',
        positions: [{ role: { families: ['people_recruiting'] } }],
        places: [{ names: ['Denver'] }],
      },
      { caller: 'llm', goFurther: true },
    );
    expect(chat.ok && chat.set.relaxed).toBe('any city');
  });

  it('someone listed as possible still holds widening back, and no widening is worked out', async () => {
    await db.people.bulkPut(recruiters(3, (i) => (i ? { location: BOSTON } : {})));
    const r = await page({ places: ['Denver'] });
    expect(r.rows.map((x) => x.personId)).toEqual(['p0']);
    await db.people.bulkPut(recruiters(3, (i) => ({ location: i < 2 ? DENVER : BOSTON })));
    resetDocsForTests();
    await page({ places: ['Denver'] });
    for (const id of ['rs1', 'rs2']) expect(getSet(id)?.widen, id).toBeUndefined();
    expect(getSet('rs2')).toBeDefined();
  });

  it('reads the list once: eighty people, however few of them fit', async () => {
    await db.people.bulkPut(recruiters(200));
    // the first pass keeps everyone; the close read says nobody fits
    llm.judge.mockImplementation(
      async (system: string, build: (w: (t: string, s: string) => string) => string) => {
        const said = build((_t, s) => s);
        if (system.startsWith('You make a first pass'))
          return { keep: [...said.matchAll(/^(P\d+): /gm)].map((m) => m[1]) };
        return {
          people: [...said.matchAll(/^(P\d+) \(answer /gm)].map((m) => ({
            person: m[1],
            answers: [{ question: 'Q1', answer: 'no', quote: 'Technical Recruiter' }],
          })),
        };
      },
    );
    await page({}, ['hires interns']);
    const close = llm.judge.mock.calls.filter((c) => !(c[0] as string).startsWith('You make a first pass'));
    expect(close).toHaveLength(8);
  });
});
