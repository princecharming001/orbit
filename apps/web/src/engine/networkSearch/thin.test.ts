/**
 * A search that finds fewer than five people keeps going: it reads past the first forty, and says what widening the
 * ask would add. One that found five stops where it always did.
 */
import type { Person } from '@orbit/core';
import type { QuerySpec } from '@orbit/core/search';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';

const llm = vi.hoisted(() => ({ judge: vi.fn(), reachable: true }));
vi.mock('../../integrations/anthropic', async (orig) => ({
  ...(await orig<typeof import('../../integrations/anthropic')>()),
  claudeReachable: () => llm.reachable,
  llmSearchJudge: llm.judge,
}));

import { resetDocsForTests } from './docs';
import {
  moreOfSet,
  notAllRead,
  resetSearchSetsForTests,
  runNetworkSearch,
  THIN,
  THIN_JUDGE_MAX,
  THIN_READ_MS,
} from './index';
import { JUDGE_BATCH, JUDGE_FIRST } from './judge';

const USER = { id: 'u_thin', school: 'University of California, Berkeley' };
const at = '2026-11-20T12:00:00.000Z';

const person = (id: string, headline: string, over: Partial<Person> = {}): Person =>
  ({
    id,
    userId: USER.id,
    displayName: `Person ${id}`,
    firstName: 'Person',
    lastName: id,
    nameNormalized: `person ${id}`,
    emails: [],
    relationshipType: 'unknown',
    strength: 0.5,
    interactionCount: 0,
    sources: ['linkedin'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
    headline,
    ...over,
  }) as unknown as Person;

/** Engineers in the order they are read (closest first); the ones at `matches` build kites. */
const engineers = (n: number, matches: number[]) =>
  Array.from({ length: n }, (_, i) =>
    person(
      `e${String(i).padStart(3, '0')}`,
      matches.includes(i) ? `Engineer @ Kitework ${i}` : `Engineer @ Plainco ${i}`,
      {
        currentTitle: 'Engineer',
        currentOrganizationRaw: matches.includes(i) ? `Kitework ${i}` : `Plainco ${i}`,
        strength: 0.9 - i * 0.003,
      },
    ),
  );

const KITES: QuerySpec = {
  ask: 'engineers who build kites',
  positions: [{ role: { families: ['engineering'] } }],
  criteria: [{ text: 'builds kites' }],
};

const text = (call: unknown[]) =>
  (call[1] as (w: (tag: string, t: string) => string) => string)((_t, t) => t);
const blocksOf = (said: string) =>
  said.split(/\n(?=P\d+ \(answer )/).filter((b) => /^P\d+ \(answer /.test(b));
/** how many people the reader was shown, over every call */
const read = () => llm.judge.mock.calls.reduce((n, c) => n + blocksOf(text(c)).length, 0);

/** A reader that says yes to anyone at Kitework, and "not known" to the rest. */
function reader(opts: { failFrom?: number } = {}) {
  let calls = 0;
  llm.judge.mockImplementation(async (system: string, build: unknown) => {
    if (++calls > (opts.failFrom ?? Infinity)) return undefined;
    return {
      people: blocksOf(text([system, build])).map((b) => ({
        person: /^P\d+/.exec(b)![0],
        answers: [...(/\(answer ([^)]*)\)/.exec(b)![1]!.split(', ') ?? [])].map((question) =>
          /Kitework/.test(b)
            ? { question, answer: 'yes', quote: 'Kitework' }
            : { question, answer: 'unknown', quote: null },
        ),
      })),
    };
  });
}

async function search(spec: QuerySpec, opts: Parameters<typeof runNetworkSearch>[2] = {}) {
  const out = await runNetworkSearch(USER, spec, { caller: 'llm', goFurther: true, ...opts });
  if (!out.ok) throw new Error(out.message);
  return out;
}
const strong = (out: Awaited<ReturnType<typeof search>>) => out.set.result.counts.strong;

beforeEach(async () => {
  await wipeDatabase();
  resetDocsForTests();
  resetSearchSetsForTests();
  llm.judge.mockReset();
  llm.reachable = true;
  reader();
});

describe('reading further when few are found', () => {
  it('reads past the first forty and ends with the five that sit beyond it', async () => {
    await db.people.bulkPut(engineers(120, [5, 50, 55, 60, 65]));
    const out = await search(KITES);
    expect(strong(out)).toBe(THIN);
    // one more batch was enough: the last forty were left alone
    expect(read()).toBe(JUDGE_FIRST * 2);
    expect(out.remaining).toBe(40);
  });

  it('stops at the most one search may read', async () => {
    await db.people.bulkPut(engineers(260, [250]));
    const out = await search(KITES);
    expect(read()).toBe(THIN_JUDGE_MAX);
    expect(strong(out)).toBe(0);
    expect(out.remaining).toBe(60);
  });

  it('starts no new batch once it has read for ten seconds, and keeps what it found', async () => {
    await db.people.bulkPut(engineers(200, [50, 90]));
    const answer = llm.judge.getMockImplementation()!;
    const start = Date.now();
    let passed = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => start + passed);
    try {
      // the first read is not counted; of the further ones, the first is quick and the second uses the time up
      llm.judge.mockImplementation(async (...a: unknown[]) => {
        const calls = llm.judge.mock.calls.length;
        if (calls === 1) passed += THIN_READ_MS * 2;
        if (calls === 5) passed += THIN_READ_MS - 5_000;
        if (calls === 9) passed += 5_000;
        return answer(...a);
      });
      const out = await search(KITES);
      expect(llm.judge).toHaveBeenCalledTimes(12);
      expect(read()).toBe(JUDGE_FIRST * 3);
      expect(strong(out)).toBe(2);
      expect(out.remaining).toBe(80);
    } finally {
      clock.mockRestore();
    }
  });

  it('a reader that hangs holds the answer back ten seconds, not ninety, and the quick answers are kept', async () => {
    await db.people.bulkPut(engineers(120, [50, 75]));
    const answer = llm.judge.getMockImplementation()!;
    const late: (() => void)[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      llm.judge.mockImplementation(async (...a: unknown[]) => {
        // of the further read, the batch that holds person 75 never comes back in time
        if (/Kitework 75\b/.test(text(a))) await new Promise<void>((res) => late.push(res));
        return answer(...a);
      });
      let out: Awaited<ReturnType<typeof search>> | undefined;
      const thin = vi.fn();
      const done = search(KITES, { onThin: thin }).then((o) => {
        out = o;
      });
      await vi.waitFor(() => expect(late).toHaveLength(1));
      // the friends' lookup may start here, while this read still hangs
      expect(thin).toHaveBeenCalledTimes(1);
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(THIN_READ_MS - 500);
      expect(out).toBeUndefined();
      await vi.advanceTimersByTimeAsync(600);
      await done;
      expect(strong(out!)).toBe(1);
      expect(notAllRead(out!.set)).toBe('some');
      // what comes late changes nothing that was said, and "show more" has it without asking again
      late[0]!();
      vi.useRealTimers();
      await vi.waitFor(async () => expect(await db.searchCache.count()).toBeGreaterThanOrEqual(80));
      expect(strong(out!)).toBe(1);
      const calls = llm.judge.mock.calls.length;
      await moreOfSet(out!.set.id);
      expect(strong(out!)).toBe(2);
      expect(llm.judge.mock.calls.length - calls).toBeLessThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Stop ends a read under way, and the reader is handed the signal', async () => {
    const stop = new AbortController();
    await db.people.bulkPut(engineers(120, []));
    const answer = llm.judge.getMockImplementation()!;
    llm.judge.mockImplementation(async (...a: unknown[]) => {
      expect(a[4]).toBe(stop.signal);
      if (llm.judge.mock.calls.length <= 4) return answer(...a);
      if (llm.judge.mock.calls.length === 8) setTimeout(() => stop.abort(), 0);
      return new Promise(() => undefined);
    });
    const out = await search(KITES, { signal: stop.signal });
    expect(out.set.judgedIds.size).toBe(JUDGE_FIRST);
  });

  it('reads no further when the first pass found five', async () => {
    await db.people.bulkPut(engineers(120, [1, 2, 3, 4, 5, 90]));
    const out = await search(KITES);
    expect(strong(out)).toBe(5);
    expect(llm.judge).toHaveBeenCalledTimes(JUDGE_FIRST / JUDGE_BATCH);
  });

  it('with no reader, nothing extra runs', async () => {
    llm.reachable = false;
    await db.people.bulkPut(engineers(120, [50]));
    await search(KITES);
    await search(KITES, { caller: 'router' });
    expect(llm.judge).not.toHaveBeenCalled();
  });

  it('a reader that answers nobody is not asked again', async () => {
    reader({ failFrom: 0 });
    await db.people.bulkPut(engineers(120, [50]));
    const out = await search(KITES);
    expect(llm.judge).toHaveBeenCalledTimes(4);
    expect(out.set.judgeFailed).toBe(40);
  });

  it('a reader that stops answering part way ends the search there', async () => {
    reader({ failFrom: 4 });
    await db.people.bulkPut(engineers(200, [150]));
    const out = await search(KITES);
    expect(llm.judge).toHaveBeenCalledTimes(8);
    expect(out.set.judgeFailed).toBe(40);
  });

  it('a stopped search reads no further', async () => {
    const stop = new AbortController();
    await db.people.bulkPut(engineers(200, [150]));
    const answer = llm.judge.getMockImplementation()!;
    llm.judge.mockImplementation(async (...a: unknown[]) => {
      if (llm.judge.mock.calls.length === 4) stop.abort();
      return answer(...a);
    });
    await search(KITES, { signal: stop.signal });
    expect(llm.judge).toHaveBeenCalledTimes(4);
  });

  it('after a first look over everyone, only the people it kept are read', async () => {
    const close = llm.judge.getMockImplementation()!;
    llm.judge.mockImplementation(async (system: string, build: unknown) => {
      if (!system.startsWith('You make a first pass')) return close(system, build);
      const lines = text([system, build])
        .split('\n')
        .filter((l) => /^P\d+: /.test(l));
      // everyone whose number is even, sixty people
      return {
        keep: lines.filter((l) => /(?:Plainco|Kitework) \d*[02468]\b/.test(l)).map((l) => l.split(':')[0]),
      };
    });
    await db.people.bulkPut(engineers(120, [100, 101]));
    const out = await search(KITES, { screen: true });
    const close_ = llm.judge.mock.calls.filter((c) => !(c[0] as string).startsWith('You make a first pass'));
    expect(out.set.screened).toEqual({ of: 120, kept: 60 });
    expect(close_.reduce((n, c) => n + blocksOf(text(c)).length, 0)).toBe(60);
    expect(strong(out)).toBe(1);
  });
});

describe('how many people a search ran over', () => {
  it('counts the searchable ones only', async () => {
    await db.people.bulkPut([...engineers(7, []), person('bot', 'Newsletter', { isHuman: false })]);
    expect((await search(KITES)).set.networkSize).toBe(7);
  });
});

describe('what widening would add', () => {
  const inCity = (id: string, city: string) =>
    person(id, 'Engineer @ Plainco', {
      currentTitle: 'Engineer',
      currentOrganizationRaw: 'Plainco',
      location: city,
    });
  const DENVER = 'Denver, Colorado, United States';
  const BOSTON = 'Boston, Massachusetts, United States';
  const PLACE: QuerySpec = {
    ask: 'engineers in Denver',
    positions: [{ role: { families: ['engineering'] } }],
    places: [{ names: ['Denver'] }],
  };
  const seed = (here: number, there: number) =>
    db.people.bulkPut([
      ...Array.from({ length: here }, (_, i) => inCity(`d${i}`, DENVER)),
      ...Array.from({ length: there }, (_, i) => inCity(`b${i}`, BOSTON)),
      person('chef', 'Chef @ Saltpan', {
        currentTitle: 'Chef',
        currentOrganizationRaw: 'Saltpan',
        location: BOSTON,
      }),
    ]);

  it('says how many more people any city would bring, and leaves the answer as it was', async () => {
    await seed(2, 6);
    const out = await search(PLACE);
    expect(out.set.widen).toEqual([{ label: 'any city', adds: 6 }]);
    expect(out.rows.map((r) => r.personId).sort()).toEqual(['d0', 'd1']);
    expect(out.set.relaxed).toBeUndefined();
    expect(llm.judge).not.toHaveBeenCalled();
  });

  describe('which one is offered first', () => {
    const scientist = (id: string, title: string, city: string) =>
      person(id, `${title} @ Plainco`, {
        currentTitle: title,
        currentOrganizationRaw: 'Plainco',
        location: city,
      });
    const SCIENTISTS: QuerySpec = {
      ask: 'data scientists in Denver',
      positions: [{ role: { titles: ['data scientist'] } }],
      places: [{ names: ['Denver'] }],
    };
    /** One who fits, `field` others in the same field in Denver, and `away` data scientists elsewhere. */
    const field = (near: number, away: number) =>
      db.people.bulkPut([
        scientist('d0', 'Data Scientist', DENVER),
        ...Array.from({ length: near }, (_, i) => scientist(`f${i}`, 'Machine Learning Engineer', DENVER)),
        ...Array.from({ length: away }, (_, i) => scientist(`b${i}`, 'Data Scientist', BOSTON)),
      ]);
    const offered = async (near: number, away: number) => {
      await field(near, away);
      return (await search(SCIENTISTS)).set.widen;
    };
    const FIELD = 'any title in the same field';

    it('the narrowest one that makes it five, though a wider one adds more', async () => {
      expect(await offered(4, 7)).toEqual([
        { label: FIELD, adds: 4 },
        { label: 'any city', adds: 7 },
      ]);
    });
    it('the narrowest does not make it five and the next does: the next', async () => {
      expect(await offered(2, 7)).toEqual([
        { label: 'any city', adds: 7 },
        { label: FIELD, adds: 2 },
      ]);
    });
    it('none makes it five: the one that adds the most', async () => {
      expect(await offered(1, 3)).toEqual([
        { label: 'any city', adds: 3 },
        { label: FIELD, adds: 1 },
      ]);
    });
    it('none makes it five and they add as many: the narrower', async () => {
      expect(await offered(2, 2)).toEqual([
        { label: FIELD, adds: 2 },
        { label: 'any city', adds: 2 },
      ]);
    });
  });

  it('"more" starts after the rows handed over, whatever the first page held', async () => {
    await seed(12, 0);
    const first = await search(PLACE, { shown: 3 });
    const ids = first.rows.map((r) => r.personId);
    for (const size of [5, 4, 0]) {
      const next = await moreOfSet(first.set.id, { pageSize: 5 });
      if (!next.ok) throw new Error(next.message);
      expect(next.rows).toHaveLength(size);
      ids.push(...next.rows.map((r) => r.personId));
    }
    expect(new Set(ids).size).toBe(12);
    expect(ids).toHaveLength(12);
  });

  it('says nothing when five were found or when nothing would be added', async () => {
    await seed(5, 6);
    expect((await search(PLACE)).set.widen).toBeUndefined();
    await db.people.clear();
    await seed(2, 0);
    expect((await search(PLACE)).set.widen).toBeUndefined();
  });

  it('never counts someone the table lists already, their city unknown', async () => {
    await db.people.bulkPut([
      ...[0, 1, 2].map((i) => inCity(`d${i}`, DENVER)),
      { ...inCity('u0', DENVER), location: undefined } as Person,
    ]);
    const out = await search(PLACE);
    expect(out.set.result.counts).toMatchObject({ strong: 3, uncheckedListed: 1 });
    expect(out.set.widen).toBeUndefined();
  });

  it('says nothing beside a criterion they must meet', async () => {
    await seed(2, 6);
    const out = await search({ ...PLACE, criteria: [{ text: 'builds kites' }] });
    expect(out.set.widen).toBeUndefined();
  });

  it('nobody in the city at all: the search itself drops the place and says so', async () => {
    await seed(0, 3);
    const out = await search(PLACE);
    expect(out.set.relaxed).toBe('any city');
    expect(out.rows.map((r) => r.personId).sort()).toEqual(['b0', 'b1', 'b2']);
  });

  it('widened, nobody fits, and back to the ask: who was read for nothing that still counts is read again', async () => {
    // a "VC Scout" may be an investor: the widened ask has all three read about it, and their own words say no
    const scout = (id: string, location?: string) =>
      person(id, `VC Scout at Plainco ${id}`, {
        currentTitle: 'VC Scout',
        currentOrganizationRaw: `Plainco ${id}`,
        location,
      });
    await db.people.bulkPut([scout('m0', BOSTON), scout('m1', BOSTON), scout('m2')]);
    llm.judge.mockImplementation(async (system: string, build: unknown) => ({
      people: blocksOf(text([system, build])).map((b) => ({
        person: /^P\d+/.exec(b)![0],
        answers: [{ question: 'Q1', answer: 'no', quote: 'VC Scout at Plainco' }],
      })),
    }));
    const out = await search({
      ask: 'investors in Denver',
      positions: [{ role: { families: ['investing'] } }],
      places: [{ names: ['Denver'] }],
    });
    expect(read()).toBe(3);
    expect(out.set.relaxed).toBeUndefined();
    expect(out.set.judged.size).toBe(0);
    expect(out.set.judgedIds.size).toBe(0);
    // the one whose city is unknown could still fit, and "show more" may read them
    expect(out.remaining).toBe(1);
  });
});

describe('a caller that does not ask to go further', () => {
  it('reads forty, offers nothing wider and keeps the city, as it always has', async () => {
    await db.people.bulkPut(engineers(120, [50]));
    const thin = vi.fn();
    const out = await search(KITES, { goFurther: undefined, onThin: thin });
    expect(read()).toBe(JUDGE_FIRST);
    expect(thin).not.toHaveBeenCalled();
    expect(out.set.widen).toBeUndefined();
    await db.people.clear();
    resetDocsForTests();
    await db.people.bulkPut([
      person('b', 'Engineer @ Plainco', {
        currentTitle: 'Engineer',
        currentOrganizationRaw: 'Plainco',
        location: 'Boston, Massachusetts, United States',
      }),
    ]);
    for (const caller of ['llm', 'router', 'ui'] as const) {
      const r = await search(
        {
          ask: 'engineers in Denver',
          positions: [{ role: { families: ['engineering'] } }],
          places: [{ names: ['Denver'] }],
        },
        { caller, goFurther: undefined },
      );
      expect(r.set.relaxed, caller).toBeUndefined();
      expect(r.rows, caller).toEqual([]);
    }
  });
});
