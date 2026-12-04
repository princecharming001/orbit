/**
 * What the no-key router does with a message nothing matched (CH-07, CH-27): it is never taken for a person's name,
 * a company typed with a slip is offered back as the company it is close to, a string with no letters is never a
 * company to target, and the way out is always the same three chips and one line to type.
 */
import { describe, expect, it } from 'vitest';
import type { MatchablePerson } from '../agent/people-match';
import { NOT_FOLLOWED_LEAD, type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { registry as realRegistry } from '../registry';

const person = (
  id: string,
  first: string,
  last: string,
  org: string,
  title: string,
  strength: number,
): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: org,
  currentTitle: title,
  strength,
  isHuman: true,
});

const PEOPLE: MatchablePerson[] = [
  person('p1', 'Priya', 'Patel', 'Stripe', 'Product Manager', 0.8),
  person('p1b', 'Priya', 'Shah', 'Ramp', 'Designer', 0.4),
  person('p2', 'Daniel', 'Kim', 'Ramp', 'Engineering Manager', 0.6),
  person('p4', 'Mei', 'Chen', 'Stripe', 'Software Engineer', 0.7),
  person('p5', 'Elena', 'Moreno', 'Figma', 'Engineer', 0.3),
  person('p6', 'Jordan', 'Moreno', 'Bain', 'Consultant', 0.2),
  person('p7', 'Sam', 'Lee', 'Datadog', 'Engineer', 0.5),
];

function ctx(overrides: Partial<RouterContext> = {}): RouterContext {
  return {
    registry: realRegistry,
    people: PEOPLE,
    companies: ['Stripe', 'Ramp', 'Datadog', 'Figma', 'Notion', 'Bain'],
    cards: [{ id: 's_p1', personId: 'p1', kind: 'thank_you' }],
    drafts: [],
    modeNote: 'Add your own key in Settings, Integrations to chat freely.',
    settingsHref: '/settings/integrations',
    ...overrides,
  };
}

const run = (say: string, over: Partial<RouterContext> = {}): RouterIntent => routeUtterance(say, ctx(over));
const tool = (i: RouterIntent) => (i.kind === 'tool' ? i.tool : `(${i.kind})`);
const lead = (i: RouterIntent) => (i.kind === 'tool' ? (i.lead ?? '') : i.text);
const chips = (i: RouterIntent) =>
  i.kind === 'tool' && i.tool === 'offer_choices'
    ? (i.input.options as { label: string; message: string }[])
    : [];

describe('an ask that was understood is answered, not read as a name', () => {
  it('who is waiting on me: says what the badge, the Home line and the brief card say (V-3)', () => {
    const i = run('who is waiting on me');
    expect(tool(i)).toBe('get_today_brief');
    // one message card: the shared count, never a count of people
    expect(lead(i)).toBe('1 message to send.');
    // the engine's counts, with the decisions named once
    expect(lead(run('who is waiting on me', { toSend: { messages: 6, batches: 0, decisions: 4 } }))).toBe(
      '6 messages to send, 4 things to decide.',
    );
    expect(lead(run('what is waiting on me', { toSend: { messages: 7, batches: 1, decisions: 0 } }))).toBe(
      '6 messages and 1 batch to send.',
    );
    // "hi" says the same number in a sentence
    expect(lead(run('hi', { toSend: { messages: 6, batches: 0, decisions: 4 }, cards: [] }))).toMatch(
      /6 messages are waiting for you\./,
    );
    // never the claim that nobody has that name
    expect(JSON.stringify(i)).not.toMatch(/Nobody named/);
    expect(tool(run("who's waiting for my reply"))).toBe('get_today_brief');
  });

  it('who is waiting on me, when nobody is: says so and offers the other way round', () => {
    const i = run('who is waiting on me', { cards: [], waiting: 0 });
    expect(tool(i)).toBe('offer_choices');
    expect(lead(i)).toMatch(/Nobody is waiting/);
    expect(chips(i).map((c) => c.label)).toEqual(['Who went quiet', 'Show my pipeline']);
  });

  it('show my pipeline by stage is the pipeline', () => {
    expect(run('show my pipeline by stage')).toMatchObject({ tool: 'list_pipeline', input: {} });
  });

  it('who is the closest, with nothing to pick from, shows the strongest ties', () => {
    const i = run('who is the closest');
    expect(i).toMatchObject({ kind: 'tool', tool: 'search_network_spec' });
    expect((i as { input: { relationship?: unknown } }).input.relationship).toMatchObject({
      warmthAtLeast: 'strong',
    });
  });

  it('a place is a search over the people you know', () => {
    const i = run('show me people in Austin');
    expect(i).toMatchObject({ kind: 'tool', tool: 'search_network_spec' });
    expect((i as { input: { places?: unknown } }).input.places).toEqual([{ names: ['Austin'] }]);
  });

  it('find warm paths asks where, with the companies the student is after', () => {
    const i = run('find warm paths');
    expect(tool(i)).toBe('offer_choices');
    expect(chips(i).map((c) => c.message)).toContain('Who can introduce me to Stripe');
    expect(lead(i)).toMatch(/Where do you want one/);
  });

  it('snoozing "the Priya follow-up" with two Priyas asks which Priya, not for "Priya follow-up"', () => {
    const i = run('snooze the Priya follow-up for a week');
    expect(i).toMatchObject({ kind: 'tool', tool: 'search_people', input: { query: 'Priya' } });
    expect(lead(i)).toBe('Which Priya?');
  });
});

describe('two companies in one message', () => {
  it('who do I know at Datadog and Linear: Datadog now, Linear after', () => {
    expect(run('who do I know at Datadog and Linear')).toMatchObject({
      kind: 'tool',
      tool: 'find_routes',
      input: { company: 'Datadog' },
      andThen: ['who do I know at Linear'],
    });
  });

  it('routes to Anthropic and Stripe: Anthropic now, Stripe after', () => {
    expect(run('routes to Anthropic and Stripe')).toMatchObject({
      kind: 'tool',
      tool: 'find_routes',
      input: { company: 'Anthropic' },
      andThen: ['routes to Stripe'],
    });
  });

  it('one company with "and" in its name stays one company', () => {
    const c = ctx({ companies: ['Johnson and Johnson', 'Stripe'] });
    expect(routeUtterance('who do I know at Johnson and Johnson', c)).toMatchObject({
      tool: 'find_routes',
      input: { company: 'Johnson and Johnson' },
    });
  });
});

describe('a slip in a company, and strings that are not companies', () => {
  it('strpe is offered back as Stripe, with the way to look for strpe anyway', () => {
    const i = run('who do I know at strpe');
    expect(tool(i)).toBe('offer_choices');
    expect(lead(i)).toMatch(/Did you mean Stripe\?/);
    expect(chips(i)[0]).toEqual({ label: 'Yes, Stripe', message: 'who do I know at Stripe' });
    expect(chips(i)[1]!.message).toBe('who do I know at "strpe"');
  });

  it('quotes say it is the company as typed', () => {
    expect(run('who do I know at "strpe"')).toMatchObject({
      tool: 'find_routes',
      input: { company: 'strpe' },
    });
  });

  it('a company Orbit does not know and that is not a slip is looked up as typed', () => {
    expect(run('who do I know at Evercore')).toMatchObject({
      tool: 'find_routes',
      input: { company: 'Evercore' },
    });
  });

  it('a stray bracket after the company is not part of its name', () => {
    expect(run('who do I know at Stripe)')).toMatchObject({
      tool: 'find_routes',
      input: { company: 'Stripe' },
    });
  });

  it.each(['who do I know at (', 'who do I know at *', 'who do I know at ***', 'who do I know at 12'])(
    '%s is never a company to look up or to target',
    (say) => {
      const i = run(say);
      expect(tool(i)).not.toBe('find_routes');
      expect(JSON.stringify(i)).not.toMatch(/to targets/i);
    },
  );

  it('a message in Chinese that names a company puts that company first, in the same three chips', () => {
    const i = run('我在Stripe认识谁');
    expect(tool(i)).toBe('offer_choices');
    expect(chips(i)).toHaveLength(3);
    expect(chips(i)[0]).toEqual({ label: 'Who do I know at Stripe', message: 'Who do I know at Stripe' });
    expect(lead(i)).toMatch(/or type: who do I know at Stripe/);
    expect(lead(i)).toMatch(NOT_FOLLOWED_LEAD);
  });
});

describe('a name is still a name', () => {
  it('find Zorblax searches people by that name', () => {
    expect(run('find Zorblax')).toMatchObject({ tool: 'search_people', input: { query: 'Zorblax' } });
    expect(run('who is Zara Quill')).toMatchObject({ tool: 'search_people', input: { query: 'Zara Quill' } });
  });

  it('more is not Moreno', () => {
    for (const say of ['more', 'show more', 'find more']) {
      const i = run(say);
      expect(JSON.stringify(i), say).not.toMatch(/Moreno/);
      expect(tool(i), say).not.toBe('search_people');
    }
  });

  it('a word that is a surname and an everyday word still finds the person when it is the whole name', () => {
    const c = ctx({ people: [...PEOPLE, person('g1', 'Grace', 'Lopez', 'Bain', 'Analyst', 0.3)] });
    expect(routeUtterance('who is Grace', c)).toMatchObject({
      tool: 'get_person',
      input: { personId: 'g1' },
    });
  });
});

describe('the one fallback', () => {
  const nonsense = [
    'blorp flarn',
    'who is waiting on the moon landing',
    'what about the weather in june',
    'find warm tacos',
  ];

  it.each(nonsense)('%s: exactly three chips and the line to type, never a search for a name', (say) => {
    const i = run(say);
    expect(tool(i)).toBe('offer_choices');
    expect(chips(i)).toHaveLength(3);
    expect(lead(i)).toMatch(NOT_FOLLOWED_LEAD);
    expect(lead(i)).toMatch(/or type: who do I know at \{company\}|or type: who do I know at \w+/);
    expect(lead(i).length).toBeLessThan(140);
  });

  it('the same line in words when the chips cannot be shown, and never the long quoted list', () => {
    const bare = new Map([...realRegistry].filter(([name]) => name !== 'offer_choices'));
    const i = routeUtterance('blorp flarn', ctx({ registry: bare }));
    expect(i.kind).toBe('text');
    const text = (i as { text: string }).text;
    expect(text).toMatch(/who do I know at Stripe/);
    expect(text.length).toBeLessThan(180);
    expect(text).not.toMatch(/draft a thank you|set my tone/);
  });
});
