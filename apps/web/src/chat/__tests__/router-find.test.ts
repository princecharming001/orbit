/**
 * The finding half of the no-key chat (agent/routerFind.ts): a job at a company, a field of work, a company said short
 * or with a slip, a company-level way in, and the numbers about the student's own replies. Each phrase the audit typed
 * (CA-3, CA-9, CA-10, CA-18, CA-19, CA-20) is here, and each must get a tool the chat has, or one honest sentence.
 */
import type { PositionSpec } from '@orbit/core/search';
import { describe, expect, it } from 'vitest';
import type { MatchablePerson } from '../agent/people-match';
import { openTargets, routePick, WHO_TODAY_LEAD } from '../agent/routePick';
import { type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { asName, readCompany, readRole, tidy } from '../agent/routerFind';
import { registry } from '../registry';

const person = (
  id: string,
  displayName: string,
  org: string,
  title: string,
  strength = 0.5,
): MatchablePerson => ({
  id,
  displayName,
  firstName: displayName.split(' ')[0]!,
  lastName: displayName.split(' ').slice(1).join(' '),
  currentOrganizationRaw: org,
  currentTitle: title,
  strength,
  isHuman: true,
});

const PEOPLE: MatchablePerson[] = [
  person('p1', 'Felix Garcia', 'Stripe', 'Product Manager', 0.8),
  person('p2', 'Maya Chen', 'Stripe', 'Product Designer', 0.7),
  person('p3', 'Daniel Okafor', 'Ramp', 'Engineering Manager', 0.6),
  person('p4', 'Amara Adeyemi', 'Ramp', 'Senior Analyst', 0.5),
  person('p5', 'Jordan Wells', 'Goldman Sachs', 'Vice President', 0.5),
  person('p6', 'Sofia Rossi', 'Jane Street', 'Trader', 0.4),
  person('p7', 'Lena Novak', 'Figma', 'Product Designer', 0.3),
  person('p8', 'Sam Park', 'Datadog', 'Software Engineer', 0.5),
  person('p9', 'Priya Nair', 'McKinsey & Company', 'Associate', 0.5),
  person('p10', 'Tom Hale', 'Notion', 'Recruiter', 0.5),
];

const COMPANIES = [
  'Stripe',
  'Ramp',
  'Goldman Sachs',
  'Jane Street',
  'McKinsey & Company',
  'Bain & Company',
  'Figma',
  'Datadog',
  'Notion',
  'Juniper Capital',
  'Anthropic',
  'Linear',
];

const ORGS = [
  { name: 'Stripe', industry: 'Fintech' },
  { name: 'Ramp', industry: 'Fintech' },
  { name: 'Goldman Sachs', industry: 'Investment banking' },
  { name: 'Jane Street', industry: 'Trading' },
  { name: 'McKinsey & Company', industry: 'Consulting' },
  { name: 'Bain & Company', industry: 'Consulting' },
  { name: 'Juniper Capital', industry: 'Venture capital' },
  { name: 'Figma', industry: 'Software' },
];

function ctx(overrides: Partial<RouterContext> = {}): RouterContext {
  return {
    registry,
    people: PEOPLE,
    companies: COMPANIES,
    orgs: ORGS,
    targets: [
      { id: 't1', name: 'Stripe', priority: 1 },
      { id: 't2', name: 'Ramp', priority: 2 },
      { id: 't3', name: 'Jane Street', priority: 2 },
      { id: 't4', name: 'Figma', priority: 3 },
      { id: 't5', name: 'Notion', priority: 3, closed: true },
    ],
    cards: [{ id: 's1', personId: 'p3', kind: 'follow_up_bump' }],
    funnel: {
      wrote: 20,
      replied: 8,
      booked: 3,
      repliedNames: ['Priya', 'Daniel', 'Ines', 'Felix', 'Omar', 'Hannah', 'Caleb', 'Lena'],
    },
    replyWaiting: [{ personId: 'p1', name: 'Felix Garcia', firstName: 'Felix', when: 'today' }],
    modeNote: 'Add your own key in Settings, Integrations to chat freely.',
    settingsHref: '/settings/integrations',
    ...overrides,
  };
}

const ask = (text: string, c: RouterContext = ctx()): RouterIntent => routeUtterance(text, c);

function tool(intent: RouterIntent) {
  expect(intent.kind, JSON.stringify(intent)).toBe('tool');
  return intent as Extract<RouterIntent, { kind: 'tool' }>;
}

const text = (intent: RouterIntent) => {
  expect(intent.kind).toBe('text');
  return (intent as Extract<RouterIntent, { kind: 'text' }>).text;
};

/** The one search a spec asks for. */
const positions = (intent: RouterIntent) =>
  (tool(intent).input as { positions?: PositionSpec[] }).positions ?? [];

describe('reading words', () => {
  it('tidy drops emoji, curly quotes and the trailing punctuation', () => {
    expect(tidy('  who do I know at Stripe 😀?? ')).toBe('who do I know at Stripe');
    expect(tidy('who’s at Datadog!')).toBe("who's at Datadog");
  });

  it('asName capitalises a name typed in lowercase and leaves one with capitals alone', () => {
    expect(asName('jane street')).toBe('Jane Street');
    expect(asName('McKinsey & Company')).toBe('McKinsey & Company');
  });

  it('readRole reads a field, a level, and both', () => {
    expect(readRole('product')?.role).toEqual({ families: ['product'] });
    expect(readRole('design people')?.role).toEqual({ families: ['design'] });
    expect(readRole('VPs')).toMatchObject({ role: { seniority: ['vp'] }, rung: 'vp', said: 'a VP' });
    expect(readRole('VP of product')?.role).toEqual({ families: ['product'], seniority: ['vp'] });
    expect(readRole('engineering manager')?.role).toEqual({
      families: ['engineering'],
      seniority: ['manager'],
    });
    expect(readRole('the quick brown fox jumped over')).toBeUndefined();
    expect(readRole('Stripe')).toBeUndefined();
  });

  it('readCompany: whole, short, a slip, a name Orbit knows, and one nobody has heard of', () => {
    expect(readCompany('stripe', COMPANIES)).toEqual({ kind: 'known', name: 'Stripe' });
    expect(readCompany('bain', COMPANIES)).toEqual({ kind: 'known', name: 'Bain & Company' });
    expect(readCompany('gooldman', COMPANIES)).toMatchObject({ kind: 'near', name: 'Goldman Sachs' });
    expect(readCompany('stripee', COMPANIES)).toMatchObject({ kind: 'near', name: 'Stripe' });
    expect(readCompany('google', COMPANIES)).toEqual({ kind: 'known', name: 'Google' });
    expect(readCompany('Zorptech', COMPANIES)).toEqual({ kind: 'unknown', typed: 'Zorptech' });
    // quoted: the student insisting on it
    expect(readCompany('"Zorptech"', COMPANIES)).toEqual({ kind: 'known', name: 'Zorptech' });
    // nothing to compare with yet: nothing is called unknown
    expect(readCompany('Zorptech', [])).toEqual({ kind: 'known', name: 'Zorptech' });
  });
});

describe('CA-3 and CA-10: a job at a company', () => {
  it('a level nobody holds there is said plainly, with the closest people and the ways in', () => {
    const r = tool(ask('VP at Ramp'));
    expect(r.tool).toBe('find_routes');
    expect(r.input).toEqual({ company: 'Ramp', intro: true });
    expect(r.lead).toMatch(/^You don't know a VP at Ramp\./);
    expect(r.lead).toContain('Daniel Okafor (Engineering Manager)');
    expect(r.lead).toMatch(/These are the ways in\.$/);
  });

  it.each([
    'who do I know in product at stripe',
    'anyone in product at Stripe',
    'anyone in product at stripe?',
    'who works in product at Stripe',
  ])('%s searches the people in product at Stripe', (said) => {
    const r = tool(ask(said));
    expect(r.tool).toBe('search_network_spec');
    expect(positions(r)).toEqual([
      { role: { families: ['product'] }, company: { names: ['Stripe'] }, when: 'current' },
    ]);
  });

  it('who works in design at figma, in lowercase', () => {
    const r = tool(ask('who works in design at figma'));
    expect(r.tool).toBe('search_network_spec');
    expect(positions(r)[0]).toMatchObject({ role: { families: ['design'] }, company: { names: ['Figma'] } });
  });

  it.each(['any VPs at goldman', 'who is a VP at Goldman Sachs'])(
    '%s searches for a VP at Goldman Sachs',
    (said) => {
      const r = tool(ask(said));
      expect(r.tool).toBe('search_network_spec');
      expect(positions(r)[0]).toMatchObject({
        role: { seniority: ['vp'] },
        company: { names: ['Goldman Sachs'] },
      });
    },
  );

  it('"how do I get to the VP at Ramp" is the same honest answer, as a way in', () => {
    const r = tool(ask('how do I get to the VP at Ramp'));
    expect(r.input).toEqual({ company: 'Ramp', intro: true });
    expect(r.lead).toMatch(/^You don't know a VP at Ramp\./);
  });

  it('"a company that does climate" says Orbit cannot search companies by what they do', () => {
    const r = tool(ask('find me a company that does climate'));
    expect(r.tool).toBe('search_network_spec');
    expect(r.lead).toMatch(/can't search companies by what they do/);
  });

  it('"a company that does fintech" searches by industry when the student\'s companies say it', () => {
    const r = tool(ask('find me a company that does fintech'));
    expect(r.tool).toBe('search_network_spec');
    expect(r.lead).toMatch(/^Stripe, Ramp and Goldman Sachs fit fintech in what Orbit has on them/);
    expect(positions(r)[0]?.company?.names).toEqual(['Stripe', 'Ramp', 'Goldman Sachs']);
  });
});

describe('CA-9: fields of work are the companies in them', () => {
  it('finance is the banks, the trading firms and the funds, as well as the people with a finance job', () => {
    const r = tool(ask('who do I know in finance'));
    expect(r.tool).toBe('search_network_spec');
    const [job, firm] = positions(r);
    expect(job).toMatchObject({ id: 'job', role: { families: ['finance', 'banking', 'investing'] } });
    expect(firm?.company?.names).toEqual(['Goldman Sachs', 'Jane Street', 'Juniper Capital']);
    expect((r.input as { anyOf?: string[][] }).anyOf).toEqual([['job', 'firm']]);
  });

  it('consulting is McKinsey and Bain', () => {
    const r = tool(ask('anyone in consulting'));
    const firm = positions(r).find((p) => p.id === 'firm');
    expect(firm?.company?.names).toEqual(['McKinsey & Company', 'Bain & Company']);
  });

  it('a field word on its own is the same search', () => {
    expect(tool(ask('banking')).tool).toBe('search_network_spec');
    expect(tool(ask('consulting')).tool).toBe('search_network_spec');
  });

  it('a field no company of the student is in still searches the job, never a made-up company', () => {
    const r = tool(ask('who do I know in banking', ctx({ orgs: [] })));
    expect(positions(r)).toEqual([{ id: 'job', role: { families: ['banking'] }, when: 'current' }]);
  });
});

describe('CA-18: companies said short, with a slip, or never heard of', () => {
  it('bain is Bain & Company', () => {
    const r = tool(ask('bain'));
    expect(r).toMatchObject({ tool: 'find_routes', input: { company: 'Bain & Company' } });
  });

  it.each([
    ['who do I know at gooldman', 'Goldman Sachs'],
    ['who do i knw at stripee', 'Stripe'],
  ])('%s asks "did you mean %s"', (said, did) => {
    const r = tool(ask(said));
    expect(r.tool).toBe('offer_choices');
    expect(r.lead).toContain(`Did you mean ${did}?`);
    const options = (r.input as { options: { label: string; message: string }[] }).options;
    expect(options[0]!.message).toContain(did);
  });

  it('a name Orbit has never heard of is not made a target: it is said, with a way to look it up anyway', () => {
    const r = tool(ask('who do I know at Zorptech'));
    expect(r.tool).toBe('offer_choices');
    expect(r.lead).toMatch(/I don't know a company called Zorptech/);
    const options = (r.input as { options: { label: string; message: string }[] }).options;
    expect(options.map((o) => o.label)).toEqual(['Look it up anyway', 'Not now']);
    // the pill's words are read as the student insisting on the name
    const again = tool(ask(options[0]!.message));
    expect(again).toMatchObject({ tool: 'find_routes', input: { company: 'Zorptech' } });
  });

  it('whos at datadog, friends at notion, a trailing emoji, a capital for Google', () => {
    expect(tool(ask('whos at datadog')).input).toEqual({ company: 'Datadog' });
    expect(tool(ask('friends at notion')).input).toEqual({ company: 'Notion' });
    expect(tool(ask('who do I know at Stripe 😀')).input).toEqual({ company: 'Stripe' });
    expect(tool(ask('who do I know at google')).input).toEqual({ company: 'Google' });
  });

  it('"who do I know at McKinsey and who\'s a VP there" answers the company, then the VP', () => {
    const r = tool(ask("who do I know at McKinsey and who's a VP there"));
    expect(r.input).toEqual({ company: 'McKinsey & Company' });
    expect(r.andThen).toEqual(['Who is a VP at McKinsey & Company']);
  });

  it('a typo is never added as a target company: it is asked about first', () => {
    const r = tool(ask('add gooldman to my targets'));
    expect(r.tool).toBe('offer_choices');
    expect(r.lead).toContain('Did you mean Goldman Sachs?');
    const options = (r.input as { options: { message: string }[] }).options;
    expect(options.map((o) => o.message)).toEqual([
      'Add Goldman Sachs to my target companies',
      'Add "gooldman" to my target companies',
    ]);
    // the student insisting on it, a company Orbit has no slip of, and a name that is right as typed are added
    expect(tool(ask('add "gooldman" to my targets'))).toMatchObject({
      tool: 'manage_target_company',
      input: { action: 'add', names: 'gooldman' },
    });
    expect(tool(ask('add Evercore to my targets')).input).toEqual({ action: 'add', names: 'Evercore' });
    expect(tool(ask('add Stripe to my targets')).input).toEqual({ action: 'add', names: 'Stripe' });
  });

  it("a search over the student's own people is not a company question", () => {
    const r = ask('people at my college');
    if (r.kind === 'tool') expect(r.input).not.toHaveProperty('company');
  });

  it('a person goes by name even when it starts like a company', () => {
    expect(tool(ask('who is Daniel Okafor'))).toMatchObject({
      tool: 'get_person',
      input: { personId: 'p3' },
    });
  });
});

describe("CA-19: the student's own numbers and who to ask", () => {
  it.each([
    'how many replies have I got',
    'what is my reply rate',
    "what's my reply rate",
    'any replies?',
    'did anyone reply',
  ])('%s: one answer, the count the Home reply rate shows (V-4)', (said) => {
    const r = ask(said);
    expect(r.kind).toBe('text');
    // the people who replied are named once; Felix is among them, so he is not said again as waiting
    expect(text(r)).toBe(
      '8 people replied (Priya, Daniel, Ines and 5 more) out of the 20 you wrote first to in the last 30 days, 40%.',
    );
    expect((r as { href?: string }).href).toBe('/chats');
  });

  it('names who replied, never says nobody replied beside them, and keeps the rate to three first messages', () => {
    const three = ctx({
      funnel: { wrote: 5, replied: 3, booked: 0, repliedNames: ['Caleb', 'Hannah', 'Omar'] },
    });
    expect(text(ask("what's my reply rate", three))).toBe(
      '3 people replied (Caleb, Hannah, Omar) out of the 5 you wrote first to in the last 30 days, 60%. Felix is waiting for your answer.',
    );
    // the same words for every way of asking
    for (const said of ['how many replies have I got', 'any replies?']) {
      expect(text(ask(said, three))).toBe(text(ask("what's my reply rate", three)));
    }
    const two = ctx({ funnel: { wrote: 2, replied: 1, booked: 0, repliedNames: ['Omar'] } });
    expect(text(ask('any replies?', two))).toMatch(
      /^1 person replied \(Omar\) out of the 2 you wrote first to in the last 30 days\./,
    );
    expect(text(ask('any replies?', two))).not.toMatch(/%/);
    expect(
      text(ask('any replies?', ctx({ funnel: { wrote: 1, replied: 1, booked: 0, repliedNames: ['Omar'] } }))),
    ).toMatch(/out of the 1 person you wrote first to/);
    const none = text(
      ask('any replies?', ctx({ funnel: { wrote: 4, replied: 0, booked: 0, repliedNames: [] } })),
    );
    expect(none).toMatch(/^Nobody has replied yet, out of the 4 you wrote first to in the last 30 days\./);
    // never "nobody has replied" and "replied" in one answer
    for (const t of [text(ask('any replies?', three)), none]) {
      expect(/nobody has replied/i.test(t) && /\d+ (?:person|people) replied/.test(t)).toBe(false);
    }
  });

  it('without the numbers it points at the Chats page', () => {
    expect(text(ask('how many replies have I got', ctx({ funnel: undefined })))).toMatch(
      /^The Conversations page counts/,
    );
  });

  it('nobody written to yet is said', () => {
    const t = text(ask('reply rate', ctx({ funnel: { wrote: 0, replied: 0, booked: 0 } })));
    expect(t).toMatch(/not written first to anyone in the last 30 days/);
  });

  it('how many people do I know', () => {
    expect(text(ask('how many people do I know'))).toBe(
      'You know 10 people in Orbit, 6 of them at your target companies.',
    );
  });

  it('who should I follow up with includes the quiet person with a follow-up waiting', () => {
    const r = tool(ask('who should I follow up with'));
    expect(r.tool).toBe('list_pipeline');
    expect(r.input).toEqual({ quietOnly: true });
    expect(r.lead).toContain('Daniel Okafor has gone quiet and a follow-up is waiting.');
    expect(r.lead).toContain('Felix Garcia wrote to you and is waiting for an answer.');
  });

  it('with only replies waiting, who to follow up with lists the replied stage', () => {
    const r = tool(ask('who should I follow up with', ctx({ cards: [] })));
    expect(r.input).toEqual({ stage: 'replied' });
  });

  it('nobody waiting is said, with two ways on', () => {
    const r = tool(ask('who should I follow up with', ctx({ cards: [], replyWaiting: [] })));
    expect(r.tool).toBe('offer_choices');
    expect(r.lead).toMatch(/^Nobody needs a follow-up right now\./);
  });

  it('a referral at a company names the closest person there', () => {
    const r = tool(ask('who is the best person to ask for a referral at Stripe'));
    expect(r.tool).toBe('find_routes');
    expect(r.input).toEqual({ company: 'Stripe' });
    expect(r.lead).toBe('Felix Garcia is the one to ask: the closest of the 2 people you know at Stripe.');
  });

  it('a referral with nobody known there says so', () => {
    const r = tool(ask('who should I ask for a referral at Linear'));
    expect(r.lead).toMatch(/You don't know anyone at Linear yet/);
  });

  it('a referral with no company offers the target companies', () => {
    const r = tool(ask('who should I ask for a referral'));
    expect(r.tool).toBe('offer_choices');
    const options = (r.input as { options: { message: string }[] }).options;
    expect(options.map((o) => o.message)).toEqual([
      'Who is the best person to ask for a referral at Stripe',
      'Who is the best person to ask for a referral at Jane Street',
      'Who is the best person to ask for a referral at Ramp',
    ]);
  });
});

describe('CA-20: a way in to a company is not the same card as who I know there', () => {
  it.each([
    ['warm intro to jane street', 'Jane Street'],
    ['path to linear', 'Linear'],
    ['who can introduce me to someone at anthropic', 'Anthropic'],
    ['who can introduce me to Stripe', 'Stripe'],
  ])('%s shows the ways in to %s', (said, company) => {
    const r = tool(ask(said));
    expect(r.tool).toBe('find_routes');
    expect(r.input).toEqual({ company, intro: true });
  });

  it('who do I know at a company is still the people there, without the ways-in focus', () => {
    expect(tool(ask('who do I know at Jane Street')).input).toEqual({ company: 'Jane Street' });
  });

  it('a person asked about by name is routed to the person, not a company', () => {
    expect(tool(ask('who can introduce me to Daniel Okafor'))).toMatchObject({
      tool: 'find_routes',
      input: { personId: 'p3' },
    });
  });

  it('two companies in one ask: the first now, the second after', () => {
    const r = tool(ask('warm intro to Jane Street and Stripe'));
    expect(r.input).toEqual({ company: 'Jane Street', intro: true });
    expect(r.andThen).toEqual(['warm intro to Stripe']);
  });
});

describe('CA-11: the chips and their words give the same answer', () => {
  it('Find a route to a company offers the open targets, the closed one left out', () => {
    expect(openTargets(ctx().targets!)).toEqual(['Stripe', 'Jane Street', 'Ramp', 'Figma']);
    const r = tool(ask('Find a route to a company'));
    expect(r.tool).toBe('offer_choices');
    expect(r.input).toEqual({
      options: [
        { label: 'Stripe', message: 'Find a route to Stripe' },
        { label: 'Jane Street', message: 'Find a route to Jane Street' },
        { label: 'Ramp', message: 'Find a route to Ramp' },
      ],
    });
    expect(r.lead).toMatch(/^Which company\?/);
  });

  it('the typed words and the chip pick the same thing', () => {
    const typed = tool(ask('Find a route to a company.'));
    const chip = routePick(ctx().targets!);
    expect(typed).toMatchObject({ tool: chip.tool, input: chip.input });
  });

  it('with one target the route runs at once; with none the page says how to name one', () => {
    const one = routePick([{ name: 'Stripe', priority: 1 }]);
    expect(one).toEqual({ tool: 'find_routes', input: { company: 'Stripe' } });
    const none = routePick([]);
    expect(none.tool).toBe('open_page');
    expect(none.lead).toMatch(/^Name a company/);
  });

  it('Who should I message today is the brief, with one line that says what it is', () => {
    const r = tool(ask('Who should I message today?'));
    expect(r).toMatchObject({ tool: 'get_today_brief', input: {}, lead: WHO_TODAY_LEAD });
  });
});
