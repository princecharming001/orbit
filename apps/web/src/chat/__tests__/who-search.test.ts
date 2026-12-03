/**
 * "give me 10 brown girls who go to berkeley that im connected with": an ask about who people are is a search like
 * any other. The chat's network search reads it into a school filter and criteria read from each person's name
 * ("Has a South Asian name", "Is a woman"), a first pass reads the names in one batched call, the card's columns say
 * "A guess from their name", the reply is one line that says these are guesses, and nothing of the guess is kept on
 * the person.
 */
import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const llm = vi.hoisted(() => ({ judge: vi.fn() }));
vi.mock('../../integrations/anthropic', async (orig) => ({
  ...(await orig<typeof import('../../integrations/anthropic')>()),
  claudeReachable: () => true,
  llmSearchJudge: llm.judge,
}));

import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { resetSearchSetsForTests } from '../../engine/networkSearch';
import { setOrbitApiBaseForTests } from '../../integrations/orbitApi';
import { routeUtterance } from '../agent/router';
import { STABLE_SYSTEM_VERSION, stableSystemText } from '../agent/system';
import { execute, modelResult, registry } from '../registry';
import { nameReadLine, specOfFlat, UNSUPPORTED_RULE, WHO_RULE } from '../tools/search';
import { makeCtx } from './helpers';

describe('find_people in the network: the tool says who someone is goes to criteria', () => {
  const tool = registry.get('search_network')!;
  const shape = (tool.input as unknown as { shape: Record<string, { description?: string }> }).shape;

  it('criteria take gender and heritage, read from the name; unsupported is only what cannot be checked', () => {
    expect(shape.criteria!.description).toContain(WHO_RULE);
    // short: the tool is loaded on every turn (the context budget), and the system prompt carries the rest
    for (const said of [
      "'Is a woman' (girls)",
      "'Is a man' (guys)",
      "'Has a South Asian name' (brown, Desi)",
      "'Has a Korean name' and so on",
      "'Is Black'",
      'Never unsupported.',
    ])
      expect(WHO_RULE).toContain(said);
    expect(shape.unsupported!.description).toBe(UNSUPPORTED_RULE);
    expect(UNSUPPORTED_RULE).toBe(
      'Only age, salary, religion, sexuality, health, politics: said back, never guessed.',
    );
    // the old rule sent ethnicity there, "never guessed": that is what made the chat refuse
    expect(UNSUPPORTED_RULE).not.toMatch(/ethnicity/);
    expect(tool.description).toMatch(/who they are \(brown girls, Latinas\)/);
    for (const t of [WHO_RULE, UNSUPPORTED_RULE, tool.description]) expect(t).not.toMatch(/[—–!]/);
    // the router's full spec says the same
    const spec = registry.get('search_network_spec')!.input as unknown as {
      shape: Record<string, { description?: string }>;
    };
    expect(spec.shape.criteria!.description).toContain(WHO_RULE);
    expect(spec.shape.unsupported!.description).toBe(UNSUPPORTED_RULE);
  });

  it('the system prompt sends these asks to the search and never refuses them', () => {
    expect(STABLE_SYSTEM_VERSION).toBeGreaterThanOrEqual(32);
    const text = stableSystemText();
    expect(text).toMatch(
      /Who people are \(girls, guys, brown, Indian, Latina, Black\) goes to search_network as criteria read from names, never refused; say in one clause these are guesses from names, and never use a guess in a draft\./,
    );
  });

  it('the model\'s form of "brown girls who go to berkeley" is the school and two criteria, ten rows', () => {
    const spec = specOfFlat({
      ask: 'give me 10 brown girls who go to berkeley that im connected with',
      schools: ['Berkeley'],
      criteria: ['Has a South Asian name', 'Is a woman'],
      limit: 10,
    });
    expect(spec).toEqual({
      ask: 'give me 10 brown girls who go to berkeley that im connected with',
      schools: [{ names: ['Berkeley'] }],
      criteria: [{ text: 'Has a South Asian name' }, { text: 'Is a woman' }],
      limit: 10,
    });
  });
});

describe('the reply line', () => {
  it('says how many, who and where, what the names read as, and that it is a guess', () => {
    const brown = {
      ask: 'x',
      schools: [{ names: ['Berkeley'] }],
      criteria: [{ text: 'Is a woman' }, { text: 'Has a South Asian name' }],
    };
    expect(nameReadLine(brown, 10)).toBe(
      '10 people at Berkeley you know whose names read South Asian and female. These are guesses from names.',
    );
    expect(nameReadLine(brown, 1)).toBe(
      '1 person at Berkeley you know whose name reads South Asian and female. This is a guess from names.',
    );
    expect(
      nameReadLine(
        {
          ask: 'x',
          positions: [{ role: { founder: true } }],
          criteria: [{ text: 'Has a Hispanic or Latino name' }, { text: 'Is a woman' }],
        },
        3,
      ),
    ).toBe('3 founders you know whose names read Latina. These are guesses from names.');
    // however the model words the criterion
    expect(
      nameReadLine(
        { ask: 'x', criteria: [{ text: 'Is a woman' }, { text: 'Has a Latina/Hispanic name' }] },
        2,
      ),
    ).toBe('2 people you know whose names read Latina. These are guesses from names.');
    expect(
      nameReadLine(
        {
          ask: 'x',
          positions: [{ role: { families: ['product'] }, company: { names: ['Stripe'] } }],
          criteria: [{ text: 'Is a woman' }],
        },
        2,
      ),
    ).toBe('2 PMs at Stripe you know whose names read female. These are guesses from names.');
    // a name rarely says it, and the line says so
    const black = {
      ask: 'x',
      keywords: { terms: ['finance'] },
      criteria: [{ text: 'Is Black' }, { text: 'Is a woman' }],
    };
    expect(nameReadLine(black, 1)).toBe(
      '1 person in finance you know whose name reads Black and female. This is a guess from names. A name rarely shows whether someone is Black, so most could not be read either way.',
    );
    expect(nameReadLine(black, 0, 12)).toBe(
      'From their names alone, none of the 12 people in finance you know read as Black and female. A name rarely shows whether someone is Black, so most could not be read either way.',
    );
    expect(nameReadLine(black, 0, 0)).toBe(
      'Nobody in finance you know has a name that reads Black and female. A name rarely shows whether someone is Black, so most could not be read either way.',
    );
    // fewer than asked for ("give me 10"): said, so six is not read as a sample
    expect(nameReadLine({ ...brown, limit: 10 }, 6)).toBe(
      'Only 6 people at Berkeley you know have names that read South Asian and female. These are guesses from names.',
    );
    // nothing read from a name: no such line
    expect(nameReadLine({ ask: 'x', criteria: [{ text: 'Works on AI agents' }] }, 4)).toBeUndefined();
    for (const l of [nameReadLine(brown, 10)!, nameReadLine(black, 0, 12)!]) {
      expect(l).not.toMatch(/[—–!]/);
      expect(l).not.toMatch(/can't|cannot|won't/i);
    }
  });
});

describe('search_network over names, end to end', () => {
  let user: User;
  const SOUTH_ASIAN_WOMEN = ['Priya Raman', 'Ananya Iyer', 'Neha Kapoor', 'Divya Reddy', 'Shreya Patel'];
  const OTHERS = [
    'Rahul Sharma',
    'Maria Garcia',
    ...['Michael', 'David', 'Emily', 'Sarah', 'Kevin', 'Jessica', 'Brian', 'Ashley'].flatMap((f) =>
      ['Smith', 'Johnson', 'Miller', 'Brown', 'Davis'].map((l) => `${f} ${l}`),
    ),
  ];

  const add = async (name: string, school: string): Promise<Person> => {
    const now = new Date().toISOString();
    const [first, last] = name.split(' ');
    const p = {
      id: `p_${name.replace(/\s+/g, '_').toLowerCase()}`,
      userId: user.id,
      displayName: name,
      firstName: first,
      lastName: last,
      emails: [],
      isHuman: true,
      headline: 'Student',
      sources: ['linkedin_profile'],
      relationshipType: 'unknown',
      createdAt: now,
      updatedAt: now,
    } as unknown as Person;
    await db.people.add(p);
    await db.affiliations.add({
      id: `a_${p.id}`,
      userId: user.id,
      personId: p.id,
      kind: 'education',
      nameRaw: school,
      isCurrent: true,
      source: 'linkedin_profile',
    } as never);
    return p;
  };

  /** The model: the first pass keeps the names that read South Asian and female; the close read answers likely. */
  const answer = (system: string, buildUser: (w: (t: string, s: string) => string) => string) => {
    const text = buildUser((_t, s) => s);
    if (system.startsWith('You make a first pass')) {
      const keep = [...text.matchAll(/^P(\d+): name: ([^|]+)/gm)]
        .filter((m) => SOUTH_ASIAN_WOMEN.includes(m[2]!.trim()))
        .map((m) => `P${m[1]}`);
      return { keep };
    }
    const q = (crit: string) => [...text.matchAll(/^(Q\d+): (.+)$/gm)].find((m) => m[2] === crit)![1]!;
    const people = [...text.matchAll(/^P(\d+) \(answer [^)]*\):\nName: (.+)$/gm)].map((m) => {
      const name = m[2]!.trim();
      const fits = SOUTH_ASIAN_WOMEN.includes(name);
      return {
        person: `P${m[1]}`,
        answers: [
          // a reader that says yes on a name alone is held to likely
          { question: q('Has a South Asian name'), answer: fits ? 'yes' : 'no', quote: name },
          {
            question: q('Is a woman'),
            answer: fits ? 'likely' : 'unknown',
            quote: fits ? name.split(' ')[0]! : null,
          },
        ],
      };
    });
    return { people };
  };

  beforeEach(async () => {
    await wipeDatabase();
    resetSearchSetsForTests();
    setOrbitApiBaseForTests(null);
    llm.judge.mockReset();
    llm.judge.mockImplementation(async (system: string, buildUser: never) => answer(system, buildUser));
    user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'UC Berkeley' });
    for (const n of [...SOUTH_ASIAN_WOMEN, ...OTHERS]) await add(n, 'UC Berkeley');
    // someone who fits the names but not the school
    await add('Pooja Menon', 'Stanford University');
  });
  afterEach(() => setOrbitApiBaseForTests(undefined));

  const run = () =>
    execute(
      'search_network',
      {
        ask: 'give me 10 brown girls who go to berkeley that im connected with',
        schools: ['Berkeley'],
        criteria: ['Has a South Asian name', 'Is a woman'],
        limit: 10,
      },
      makeCtx(user, { caller: 'llm' }),
    );

  it('lists the people whose names read that way, each column a guess from their name, in one line', async () => {
    const env = await run();
    expect(env.kind).toBe('people_table');
    const ui = (env.data as { ui: { table?: { result: { rows: Record<string, unknown>[] } } } }).ui;
    const rows = ui.table!.result.rows as {
      name: string;
      match: number;
      checks: { answer: string; evidence?: string }[];
    }[];
    expect(rows.map((r) => r.name).sort()).toEqual([...SOUTH_ASIAN_WOMEN].sort());
    for (const r of rows) {
      // read from a name: likely, never yes, said as a guess, and never a full match
      expect(r.checks).toEqual([
        { id: expect.any(String), answer: 'likely', evidence: 'A guess from their name' },
        { id: expect.any(String), answer: 'likely', evidence: 'A guess from their name' },
      ]);
      expect(r.match).toBeLessThanOrEqual(85);
    }
    // ten were asked for and five names read that way: "only" says that is everyone
    expect(env.summary).toBe(
      'Only 5 people at Berkeley you know have names that read South Asian and female. These are guesses from names.',
    );
    const m = modelResult('search_network', env) as { data: { replyStyle: string } };
    expect(m.data.replyStyle).toContain(`Reply line: "${env.summary}"`);
    expect(m.data.replyStyle).toMatch(/never "I can't"/);
  }, 60_000);

  it('reads the names in batched calls: one first pass over everyone, then a close read of its picks', async () => {
    await run();
    const systems = llm.judge.mock.calls.map((c) => String(c[0]));
    const passes = systems.filter((s) => s.startsWith('You make a first pass'));
    const reads = systems.filter((s) => !s.startsWith('You make a first pass'));
    // 46 people at Berkeley, one call for all their names
    expect(passes).toHaveLength(1);
    // the five it picked, read closely in one batch: never a call per person
    expect(reads).toHaveLength(1);
  }, 60_000);

  it('the no-key router sends the sentence to the same search, and says first that nobody was checked for it', async () => {
    const text = 'give me 10 brown girls who go to berkeley that im connected with';
    const r = routeUtterance(text, {
      registry,
      people: [],
      companies: [],
      goals: [],
      paths: [],
      account: false,
      modeNote: 'Add your own key in Settings to chat freely.',
      settingsHref: '/settings/integrations',
    });
    expect(r).toMatchObject({ kind: 'tool', tool: 'search_network_spec' });
    // the first words say that who someone is was not checked, before any list
    expect((r as { lead?: string }).lead).toBe(
      "I can't tell who is South Asian and female from a name without the AI, and it is off right now. So nothing below was checked for that: it is everyone who fits the rest of your ask.",
    );
    const input = (r as { input: Record<string, unknown> }).input;
    const env = await execute('search_network_spec', input, makeCtx(user, { caller: 'router' }));
    expect(env.kind).toBe('people_table');
    expect(env.summary).toMatch(/^Nothing was checked for who they are \(South Asian and female\)/);
    expect(env.summary).toMatch(/needs the AI, which is off right now\./);
    expect(env.summary).not.toMatch(/unsupported|can't|cannot|won't/i);
    // nobody was asked to read a name
    expect(llm.judge).not.toHaveBeenCalled();
    // the table lists them, but never at 100: each person's two columns say "not checked yet", and the match shows it
    const result = (
      env.data as {
        ui: {
          table: {
            result: {
              unchecked: boolean;
              notes: string[];
              form: { criteria: { text: string }[] };
              rows: { match: number; checks: { answer: string; evidence?: string }[] }[];
            };
          };
        };
      }
    ).ui.table.result;
    expect(result.form.criteria.map((c) => c.text)).toEqual(['Has a South Asian name', 'Is a woman']);
    expect(result.unchecked).toBe(true);
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) {
      expect(row.match).toBeLessThan(100);
      expect(row.checks).toEqual([
        { id: expect.any(String), answer: 'unknown', evidence: 'Not checked yet' },
        { id: expect.any(String), answer: 'unknown', evidence: 'Not checked yet' },
      ]);
    }
    // nothing the model reads about the student's schools is shown to the student
    expect(result.notes.join(' ')).not.toMatch(/The student's|judgment checks/i);
  }, 60_000);

  it('an ask that is only about who someone is, with nobody to read names, says so and what to say instead', async () => {
    const env = await execute(
      'search_network_spec',
      { ask: 'indian girls', criteria: [{ text: 'Has an Indian name' }, { text: 'Is a woman' }] },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind).toBe('text');
    expect(env.summary).toBe(
      "I can't tell who is Indian and female from a name without the AI, and it is off right now. Name a company, a school or a place and I will list the people you know there.",
    );
    expect(llm.judge).not.toHaveBeenCalled();
  }, 60_000);

  it('keeps nothing of the guess on the person: their rows, facts and memories are as they were', async () => {
    const tables = [
      db.people,
      db.affiliations,
      db.facetAssertions,
      db.memories,
      db.tieLabels,
      db.tieScores,
      db.dossiers,
      db.profileReads,
    ] as const;
    const before = await Promise.all(tables.map((t) => (t as typeof db.people).toArray()));
    await run();
    const after = await Promise.all(tables.map((t) => (t as typeof db.people).toArray()));
    expect(after).toEqual(before);
    // the reader's answers are kept only as the search's own cache, keyed by what was read and asked, never by person
    const cache = await db.searchCache.toArray();
    for (const row of cache) expect(row.key).not.toMatch(/p_/);
    expect(JSON.stringify(after)).not.toMatch(/South Asian|guess from their name/i);
  }, 60_000);
});
