/**
 * Follow-ups after a card (CH-13, CH-16): "draft to him" never picks a person by a guess (two people in play, or a list
 * just shown: it asks, with the people as buttons), "who is the closest", "the others", "show more" and "why" mean the
 * list that was just shown, and a search table or a found-people list is a list the next message can point at.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { clearPrefs } from '../../integrations/prefs';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, routeUtterance } from '../agent/router';
import type { ThreadContext } from '../agent/routerThread';
import { registry } from '../registry';
import { Session } from './sim/offline/runner';

const person = (id: string, first: string, last: string, strength: number): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: 'Stripe',
  strength,
  isHuman: true,
});

const PEOPLE = [
  person('p1', 'Priya', 'Raman', 0.4),
  person('p2', 'Aisha', 'Khan', 0.9),
  person('p3', 'Jake', 'Morrison', 0.6),
  person('p4', 'Daniel', 'Okafor', 0.2),
];

const route = (text: string, thread?: ThreadContext) =>
  routeUtterance(text, {
    registry,
    people: PEOPLE,
    companies: ['Stripe'],
    cards: [],
    drafts: [],
    modeNote: 'Add your own key in Settings, Integrations to chat freely.',
    settingsHref: '/settings/integrations',
    thread,
  } as RouterContext);

const options = (i: ReturnType<typeof route>) =>
  i.kind === 'tool' && i.tool === 'offer_choices'
    ? (i.input.options as { label: string; message: string }[])
    : [];

describe('a pronoun with two people in play, or after a list, asks which', () => {
  it('"draft to him" after a draft to Aisha for Daniel offers both, never one of them', () => {
    const thread: ThreadContext = {
      focus: { id: 'p2', name: 'Aisha Khan' },
      others: [{ id: 'p4', name: 'Daniel Okafor' }],
      target: { id: 'p4', name: 'Daniel Okafor' },
    };
    const i = route('draft to him', thread);
    expect(i).toMatchObject({ kind: 'tool', tool: 'offer_choices', lead: 'Who do you mean?' });
    expect(options(i)).toEqual([
      { label: 'Aisha Khan', message: 'draft to Aisha Khan' },
      { label: 'Daniel Okafor', message: 'draft to Daniel Okafor' },
    ]);
  });

  it('a list and nobody it is about: the first three are the buttons', () => {
    const thread: ThreadContext = {
      list: [
        { id: 'p1', name: 'Priya Raman' },
        { id: 'p2', name: 'Aisha Khan' },
        { id: 'p3', name: 'Jake Morrison' },
        { id: 'p4', name: 'Daniel Okafor' },
      ],
      listIsNewest: true,
    };
    const i = route('draft a message to him', thread);
    expect(options(i).map((o) => o.label)).toEqual(['Priya Raman', 'Aisha Khan', 'Jake Morrison']);
    expect(options(i)[0]!.message).toBe('draft a message to Priya Raman');
    expect(JSON.stringify(i)).not.toMatch(/Say their name/);
  });

  it('one person in play: the pronoun is that person, as before', () => {
    const i = route('write to him', { focus: { id: 'p3', name: 'Jake Morrison' } });
    expect(i).toMatchObject({ kind: 'tool', tool: 'create_draft', input: { personId: 'p3' } });
  });

  it('"her draft" is not a pronoun for a person', () => {
    const thread: ThreadContext = {
      focus: { id: 'p2', name: 'Aisha Khan' },
      others: [{ id: 'p4', name: 'Daniel Okafor' }],
    };
    expect(options(route('show her draft', thread))).toEqual([]);
  });
});

describe('who is the closest, the others, more and why mean the list just shown', () => {
  const list: ThreadContext = {
    list: [
      { id: 'p1', name: 'Priya Raman' },
      { id: 'p2', name: 'Aisha Khan' },
      { id: 'p3', name: 'Jake Morrison' },
    ],
    listIsNewest: true,
  };

  it('the closest of the people above is the one with the strongest tie', () => {
    const i = route('who is the closest', list);
    expect(i).toMatchObject({ kind: 'tool', tool: 'get_person', input: { personId: 'p2' } });
    expect((i as { lead?: string }).lead).toBe('Aisha is the closest of the 3 above.');
  });

  it('the others after a list that was shown whole says so', () => {
    for (const say of ['what about the others', 'the rest', 'and the others']) {
      const i = route(say, list);
      expect(i, say).toMatchObject({ kind: 'text', text: 'That was everyone on the list above.' });
    }
  });

  it('after a search table: show more and the others go to the same search, why says where the reason is', () => {
    const table: ThreadContext = { ...list, lastKind: 'people_table', table: { setId: 'rs7' } };
    for (const say of ['show more', 'what about the others', 'the rest', 'more'])
      expect(route(say, table), say).toMatchObject({
        kind: 'tool',
        tool: 'search_network_more',
        input: { setId: 'rs7', action: 'more' },
      });
    expect(route('why', table)).toMatchObject({
      kind: 'text',
      text: 'The line under each name says why they are in the list.',
    });
  });

  it('more is not a name', () => {
    expect(JSON.stringify(route('more'))).not.toMatch(/search_people/);
  });
});

describe('the same follow-ups in a real thread', () => {
  let steps: Awaited<ReturnType<Session['runThread']>>['steps'][];
  const threads = [
    ['routes to Daniel Okafor', 'ask the second one', 'draft to him'],
    ['who do I know at McKinsey', 'draft a message to him', 'who is the closest', 'what did he say'],
    ['PMs at Stripe', 'show more', 'why'],
    ['find people at Goldman Sachs', 'draft to the second one'],
    ['Bankers in my network', 'show more', 'why'],
  ];

  beforeAll(async () => {
    await clearPrefs();
    window.open = () => null;
    const s = new Session('demo');
    await s.open();
    steps = [];
    for (const t of threads) {
      const r = await s.runThread({
        id: 'fu',
        account: 'demo',
        area: 'fu',
        title: t.join(' > '),
        steps: t.map((say) => ({ say })),
      });
      steps.push(r.steps);
    }
  }, 300_000);

  it('after routes and an intro draft, "draft to him" asks between the two people', () => {
    const last = steps[0]![2]!;
    expect(last.tools).toEqual(['offer_choices']);
    expect(last.chips.map((c) => c.label)).toEqual(['Amara Adeyemi', 'Daniel Okafor']);
    // no draft was written to the wrong person
    expect(last.card).not.toMatch(/Email to/);
  });

  it('after a company card, "him" asks which of the people shown, then the closest and what he said follow', () => {
    const [, ask, closest, said] = steps[1]!;
    expect(ask!.tools).toEqual(['offer_choices']);
    expect(ask!.chips).toHaveLength(3);
    expect(closest!.tools).toEqual(['get_person']);
    expect(closest!.lead).toMatch(/is the closest of the 5 above/);
    expect(said!.tools).toEqual(['show_conversation']);
  });

  it('after one person said in a sentence: new people follow in the same turn, never a list of one', () => {
    const [first, more, why] = steps[2]!;
    // one person, then new people in the same turn: the chat takes that step itself when no AI does
    expect(first!.summaries[0]).toMatch(/is the one person you know who fits/);
    expect(first!.tools).toEqual(['search_network_spec', 'find_people']);
    // "show more" after that never lists the same new people again
    expect(more!.tools).toEqual([]);
    expect(more!.lead).toMatch(/^Those are all the people I found for that\./);
    expect(why!.tools).toEqual(['search_network_more']);
  });

  it('after a search table: show more answers and why points at the lines', () => {
    const [, more, why] = steps[4]!;
    expect(more!.tools).toEqual(['search_network_more']);
    expect(more!.card).not.toMatch(/No exact match/);
    expect(why!.lead).toBe('The line under each name says why they are in the list.');
  });

  it('after find people, the second one is the second person shown', () => {
    const last = steps[3]![1]!;
    expect(last.tools).toEqual(['create_draft']);
    expect(last.card).toMatch(/Victor Castro/);
  });
});
