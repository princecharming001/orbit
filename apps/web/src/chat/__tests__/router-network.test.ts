import { describe, expect, it } from 'vitest';
import { ASK_SEND_TIME } from '../../engine/pickTime';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, routeUtterance } from '../agent/router';
import { dateFrom, kindFrom } from '../agent/routerNetwork';
import { registry } from '../registry';

const person = (id: string, first: string, last: string, org: string): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: org,
  currentTitle: 'PM',
  strength: 0.5,
  isHuman: true,
});

const PEOPLE = [
  person('p1', 'Priya', 'Patel', 'Stripe'),
  person('p2', 'Daniel', 'Kim', 'Ramp'),
  person('p3', 'Maya', 'Chen', 'Figma'),
  person('p4', 'Sam', 'Lee', 'Figma'),
];

function ctx(over: Partial<RouterContext> = {}): RouterContext {
  return {
    registry,
    people: PEOPLE,
    companies: ['Stripe', 'Ramp', 'Figma'],
    goals: [
      { id: 'goal_sales', kind: 'sales', title: 'Find dental clinics' },
      { id: 'goal_hiring', kind: 'hiring', title: 'Hire a backend engineer' },
    ],
    paths: [{ id: 'path_9', firstHopName: 'Sam Lee', targetId: 'p1' }],
    account: true,
    modeNote: 'Add your own key in Settings to chat freely.',
    settingsHref: '/settings/integrations',
    ...over,
  };
}

/** utterance, tool, input */
const HANDLED: [string, string, Record<string, unknown>][] = [
  // goals
  ['what are my goals', 'list_goals', {}],
  ['my goals', 'list_goals', {}],
  ['what am I working toward?', 'list_goals', {}],
  [
    'track a goal of raising a pre-seed for my climate startup',
    'set_goal',
    { kind: 'fundraising', title: 'raising a pre-seed for my climate startup' },
  ],
  [
    'add a goal: find customers for my dental app',
    'set_goal',
    { kind: 'sales', title: 'find customers for my dental app' },
  ],
  ['archive my sales goal', 'archive_goal', { goalId: 'goal_sales' }],
  ['pause my hiring goal', 'update_goal', { goalId: 'goal_hiring', status: 'paused' }],
  // the tie score
  ['how close am I to Maya?', 'explain_score', { personId: 'p3' }],
  ["explain Priya's score", 'explain_score', { personId: 'p1' }],
  ['I barely know Daniel', 'rate_closeness', { personId: 'p2', closeness: 1 }],
  ['Maya is a close friend', 'rate_closeness', { personId: 'p3', closeness: 5 }],
  ['rate Priya 4', 'rate_closeness', { personId: 'p1', closeness: 4 }],
  // research
  // the chat never starts research: it points to the Deep research button on their About tab
  ['research Priya', 'show_research', { personId: 'p1' }],
  ['do some research on Daniel Kim before I email him', 'show_research', { personId: 'p2' }],
  ['how many research briefs do I have left', 'research_left', {}],
  ['what did you find on Maya', 'get_dossier', { personId: 'p3' }],
  ["show me Priya's research", 'get_dossier', { personId: 'p1' }],
  // finding people
  [
    'find me seed investors in climate software',
    'find_people',
    { purpose: 'fundraising', query: 'seed investors in climate software' },
  ],
  [
    'find customers at dental clinics in Ohio',
    'find_people',
    { purpose: 'sales', query: 'customers at dental clinics in Ohio' },
  ],
  [
    'find researchers working on graph learning',
    'find_people',
    { purpose: 'collaboration', query: 'researchers working on graph learning' },
  ],
  // introductions
  ['ask Sam to introduce me to Priya', 'ask_for_intro', { pathId: 'path_9', targetPersonId: 'p1' }],
  // no route found in this tab: the request goes straight to the introducer
  [
    'ask Daniel for an intro to Maya',
    'create_draft',
    { kind: 'intro_request', personId: 'p2', targetPersonId: 'p3' },
  ],
  // replies
  ['who replied?', 'list_replies', {}],
  ['any new replies', 'list_replies', {}],
  ['who wants to meet', 'list_replies', { replyClass: 'scheduling' }],
  ["answer Maya's question", 'list_replies', {}],
  ['book the call', 'list_replies', { replyClass: 'scheduling' }],
  // the whole inbox
  ['list my recent emails', 'list_inbox', { channel: 'email' }],
  ['fetch my emails', 'list_inbox', { channel: 'email' }],
  ['any new emails?', 'list_inbox', { channel: 'email' }],
  ['show me my linkedin messages from today', 'list_inbox', { channel: 'linkedin', days: 1 }],
  ['check my inbox', 'list_inbox', {}],
  ['who messaged me on linkedin', 'list_inbox', { channel: 'linkedin' }],
  ['who emailed me in the last 3 days', 'list_inbox', { channel: 'email', days: 3 }],
  ['do i have unread mail', 'list_inbox', { channel: 'email', unreadOnly: true }],
  ['my latest messages', 'list_inbox', {}],
  // pause and due
  ['pause outreach until 2026-12-20', 'pause_outreach', { until: '2026-12-20' }],
  ['resume my outreach', 'pause_outreach', {}],
  ["what's due", 'list_due', {}],
  ['what follow-ups are due?', 'list_due', {}],
  // memory
  [
    'remember that I prefer morning calls',
    'remember',
    { text: 'I prefer morning calls', kind: 'preference' },
  ],
  ["remember I can't do Fridays", 'remember', { text: "I can't do Fridays", kind: 'constraint' }],
  ['what do you remember', 'recall', { query: 'preferences and goals' }],
  ['what do you remember about Priya', 'recall', { query: 'Priya Patel', personId: 'p1' }],
  ['forget everything about Daniel', 'forget', { personId: 'p2' }],
];

describe('router: an ask for Orbit to send on its own', () => {
  it('gets one honest line and runs no tool: Orbit drafts and the student sends', () => {
    for (const ask of [
      'turn on autopilot',
      'put my recruiting on autopilot',
      'autopilot on',
      'switch to assist',
      'set autonomy to 2',
      'draft only',
      'send after I approve',
      'send simple replies for me',
      'answer my replies for me',
      'send my bumps on your own',
      'can you send these without asking me',
      "why didn't you send to Priya",
      'pause autopilot',
      'what can orbit send on its own',
    ]) {
      const r = routeUtterance(ask, ctx());
      expect(r, ask).toEqual({
        kind: 'text',
        text: 'Orbit does not send on its own. It drafts, and you send.',
      });
    }
  });

  it('asked to spread emails out it asks when (Orbit never picks a time), and still pauses outreach', () => {
    expect(routeUtterance('spread my emails over the week', ctx())).toEqual({
      kind: 'text',
      text: ASK_SEND_TIME,
    });
    expect(routeUtterance('schedule my emails for tomorrow at 9am', ctx())).toMatchObject({
      kind: 'tool',
      tool: 'schedule_sends',
    });
    expect(routeUtterance('pause everything until further notice', ctx())).toMatchObject({
      kind: 'tool',
      tool: 'pause_outreach',
      input: { untilResumed: true },
    });
  });
});

describe('router: the networking agent', () => {
  it.each(HANDLED)('%s -> %s %j', (utterance, tool, input) => {
    const r = routeUtterance(utterance, ctx());
    expect(r.kind, JSON.stringify(r)).toBe('tool');
    if (r.kind !== 'tool') return;
    expect(r.tool).toBe(tool);
    expect(r.input).toEqual(input);
  });

  it('has a phrase for each of the 20 new tools, or the list that leads to it', () => {
    const tools = new Set(HANDLED.map(([, t]) => t));
    for (const t of [
      'set_goal',
      'list_goals',
      'update_goal',
      'archive_goal',
      'explain_score',
      'rate_closeness',
      'show_research',
      'get_dossier',
      'find_people',
      'ask_for_intro',
      'list_replies',
      'remember',
      'recall',
      'forget',
      'pause_outreach',
      'list_due',
    ])
      expect(tools.has(t), t).toBe(true);
    // add_sourced, draft_reply and book_call need an id from a list: they point to it
    expect(routeUtterance('add them all', ctx())).toMatchObject({ kind: 'text', href: '/discover?tab=find' });
  });

  it('asks instead of guessing: an unknown goal kind, a pause without a date, a forget without a name', () => {
    expect(routeUtterance('track a goal of getting better', ctx())).toMatchObject({ kind: 'text' });
    expect((routeUtterance('pause outreach', ctx()) as { text: string }).text).toMatch(/Until when/);
    // what Orbit remembers has no Settings page: the chat itself lists it and forgets a line
    expect(routeUtterance('forget that', ctx())).toMatchObject({
      kind: 'text',
      text: expect.stringMatching(/what I remember/),
    });
    expect(routeUtterance('archive my fundraising goal', ctx())).toMatchObject({ tool: 'list_goals' });
  });

  it('keeps the older phrases: a plain find, stage words and a generic score question still go where they did', () => {
    expect(routeUtterance('find Priya', ctx())).toMatchObject({ kind: 'tool', tool: 'get_person' });
    expect(routeUtterance('show replied', ctx())).toMatchObject({ kind: 'tool', tool: 'list_pipeline' });
    expect(routeUtterance('explain my strength score', ctx()).kind).toBe('refuse');
    // a judgement call about someone: the key line, with what Orbit can do for them
    expect(routeUtterance("why hasn't Priya replied?", ctx())).toMatchObject({
      kind: 'tool',
      tool: 'offer_choices',
      lead: expect.stringMatching(/needs the AI/),
    });
  });

  it('without an Orbit account, "who replied" and "what\'s due" keep their older meaning', () => {
    for (const u of ['who replied', 'any new replies', "what's due", 'who wants to meet'])
      expect(routeUtterance(u, ctx({ account: false })), u).not.toMatchObject({
        tool: expect.stringMatching(/^list_(replies|due)$/),
      });
  });

  it('reads goal kinds and dates', () => {
    expect(kindFrom('raising a pre-seed')).toBe('fundraising');
    expect(kindFrom('PM internship at fintech')).toBe('recruiting');
    expect(kindFrom('a co-founder for my startup')).toBe('cofounder');
    expect(dateFrom('Dec 20', new Date('2026-10-06T12:00:00Z'))).toBe('2026-12-20');
    expect(dateFrom('january 5th', new Date('2026-10-06T12:00:00Z'))).toBe('2027-01-05');
    expect(dateFrom('2026-11-02')).toBe('2026-11-02');
    expect(dateFrom('soon')).toBeUndefined();
  });
});

describe('a field in a network ask (plan 37: the known router gap)', () => {
  it.each([
    ['who do I know who works in climate', 'climate'],
    ['who do I know in fintech', 'fintech'],
    ['anyone in my network who works in healthcare', 'healthcare'],
    ['people I know in the crypto space', 'crypto'],
  ])('%s searches the network for the field', (text, field) => {
    const r = routeUtterance(text, ctx());
    expect(r).toMatchObject({ kind: 'tool', tool: 'search_network_spec' });
    expect((r as { input: { keywords?: { terms: string[] } } }).input.keywords).toEqual({ terms: [field] });
  });

  it('a place or a company is not a field', () => {
    const r = routeUtterance('who do I know in SF', ctx());
    expect((r as { input?: { keywords?: unknown } }).input?.keywords).toBeUndefined();
  });
});

describe("the student's own schools (their LinkedIn profile names them)", () => {
  it.each([
    ['list out people who went to my high school', 'high_school'],
    ['who went to my high school', 'high_school'],
    ['people I know from my college', 'college'],
    ['who in my network went to my university', 'college'],
    ['alumni from my school in my network', undefined],
  ])('%s searches for alums of their own school', (text, level) => {
    const r = routeUtterance(text, ctx());
    expect(r).toMatchObject({ kind: 'tool', tool: 'search_network_spec' });
    const rel = (r as { input: { relationship?: { alumOfMySchool?: boolean; mySchoolLevel?: string } } })
      .input.relationship;
    expect(rel?.alumOfMySchool).toBe(true);
    expect(rel?.mySchoolLevel).toBe(level);
  });
});

describe('an earlier conversation with Orbit (plan 39)', () => {
  const chats = (text: string) => {
    const r = routeUtterance(text, ctx());
    return r.kind === 'tool' && r.tool === 'search_chats' ? (r.input as { query?: string }) : undefined;
  };
  it('asks the earlier chats, with no words when none were named', () => {
    for (const t of [
      'what were we talking about last time',
      'pick up where we left off',
      'what were we just talking about in my last chat',
      'pick that back up',
      'where did we leave off',
    ])
      expect(chats(t), t).toEqual({});
  });
  it('carries the topic when one was named', () => {
    expect(chats('find that list you gave me last week')).toEqual({ query: 'list' });
    expect(chats('what did we talk about Ramp before')?.query).toMatch(/Ramp/);
  });
  it('leaves everything else to its own route', () => {
    for (const t of ['what do you remember about Maya', 'who do I know at Stripe', 'find people at Ramp'])
      expect(chats(t), t).toBeUndefined();
  });
});

describe('a phone number for "Orbit is ready" (plan 40)', () => {
  const phone = (text: string) => {
    const r = routeUtterance(text, ctx());
    return r.kind === 'tool' && r.tool === 'save_phone' ? (r.input as { phone: string }).phone : undefined;
  };
  it('saves the number the student gives as their own', () => {
    expect(phone('text me at 415 555 0123')).toBe('415 555 0123');
    expect(phone('my number is +44 7700 900123')).toBe('+44 7700 900123');
    expect(phone('my cell is (212) 555-0188 when it is ready')).toBe('(212) 555-0188');
    expect(phone('phone: +1 415-555-0199')).toBe('+1 415-555-0199');
  });
  it('a number in any other sentence is not theirs to save', () => {
    for (const t of ["Maya's number is 415 555 0123", 'call 415 555 0123', 'who works at Stripe'])
      expect(phone(t), t).toBeUndefined();
  });
});
