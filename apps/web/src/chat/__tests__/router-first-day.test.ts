/**
 * F-4: the questions a new student types on the first day get an answer by rules, with no Claude in this copy. "What
 * should I do first" is the same answer as Today (the first person to write to), "who are my recruiters" is a list of
 * them, "who do I have at Google" is the route card, "who didn't write back" is the quiet list. And a refusal never
 * tells the student to turn on something Settings cannot turn on.
 */
import { describe, expect, it } from 'vitest';
import { PLAIN_NOTE } from '../agent/mode';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, routeUtterance } from '../agent/router';
import { registry as realRegistry } from '../registry';

const person = (id: string, first: string, last: string, org: string, title: string): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: org,
  currentTitle: title,
  strength: 0.1,
  isHuman: true,
});

const ctx = (over: Partial<RouterContext> = {}): RouterContext => ({
  registry: realRegistry,
  people: [
    person('p1', 'Chloe', 'Muller', 'Google', 'University Recruiter'),
    person('p2', 'Hannah', 'Lindqvist', 'Stripe', 'Technical Recruiter'),
    person('p3', 'Priya', 'Natarajan', 'Google', 'Software Engineer'),
  ],
  companies: ['Google', 'Stripe', 'McKinsey & Company'],
  cards: [],
  drafts: [],
  modeNote: PLAIN_NOTE,
  settingsHref: '/settings/integrations',
  ...over,
});

const route = (say: string, over: Partial<RouterContext> = {}) =>
  routeUtterance(say, ctx(over)) as {
    kind: string;
    tool?: string;
    input?: Record<string, unknown>;
    text?: string;
  };

describe('what to do first (F-4)', () => {
  it.each([
    'what should I do first',
    'What should I do first?',
    'what do I do first',
    'whats my first step',
    "what's the first thing I should do",
    'who should I start with',
    'how do I get started',
    'get me started',
    'I am new here',
  ])('%s is Today, which names the first person', (say) => {
    const r = route(say);
    expect(r.kind).toBe('tool');
    expect(r.tool).toBe('get_today_brief');
  });

  it('with nobody in the account yet, the first step is the LinkedIn file, not an empty Today', () => {
    const r = route('what should I do first', { people: [] });
    expect(r.tool).toBe('show_setup');
    expect(r.input).toEqual({ what: 'linkedin' });
  });

  it("where do I start stays Orbi's own answer, which reads what is waiting", () => {
    expect(route('where do I start').tool).not.toBe('get_today_brief');
  });

  it('a phrase another rule reads keeps going to it', () => {
    expect(route('what should I do today').tool).toBe('get_today_brief');
    expect(route('who went quiet').tool).toBe('list_pipeline');
    expect(route('my recruiters').tool).toBe('search_network_spec');
  });
});

describe('recruiters, and who the student has at a company (F-4)', () => {
  it('who are my recruiters is the list of them, not the "not sure what you mean" fallback', () => {
    const r = route('who are my recruiters');
    expect(r.tool).toBe('search_network_spec');
    expect(JSON.stringify(r.input)).toContain('people_recruiting');
    expect(JSON.stringify(r.input)).not.toContain('company');
  });

  it('who recruits at Stripe is the recruiters at that company', () => {
    const r = route('who recruits at Stripe');
    expect(r.tool).toBe('search_network_spec');
    expect(JSON.stringify(r.input)).toContain('Stripe');
    expect(JSON.stringify(r.input)).toContain('people_recruiting');
  });

  it.each([
    ['do I have anyone at Google', 'Google'],
    ['who do I have at Google?', 'Google'],
    ['any contacts at Stripe', 'Stripe'],
    ['does anyone I know work at Stripe', 'Stripe'],
    ['do I have anyone at McKinsey and Company', 'McKinsey & Company'],
    ['do I have anyone at Anthropic', 'Anthropic'],
  ])('%s is the route card for %s', (say, company) => {
    const r = route(say);
    expect(r.tool).toBe('find_routes');
    expect(r.input).toEqual({ company });
  });
});

describe('who went quiet, said the way students say it (F-4)', () => {
  it.each([
    'who didnt reply',
    "who didn't reply",
    'who hasnt written back',
    'who isnt answering me',
    'who is ignoring me',
    'who ghosted me',
    'who never wrote back',
  ])('%s is the quiet list', (say) => {
    const r = route(say);
    expect(r.tool).toBe('list_pipeline');
    expect(r.input).toEqual({ quietOnly: true });
  });

  it('a question with a person or a company in it is not read as the quiet list', () => {
    expect(route('who at Stripe never replied').tool).not.toBe('list_pipeline');
  });
});

describe('with no Claude in this copy, nothing says to turn it on (F-4)', () => {
  it('the grey line is what to type, with no mention of AI, rules or Settings', () => {
    expect(PLAIN_NOTE).toBe('Type a company or a name, or tap a button.');
    expect(PLAIN_NOTE).not.toMatch(/\bAI\b|rules|commands|Settings|[—–!]/);
  });

  it('a question that needs Claude is refused with what to do, not with "turn the AI on in Settings"', () => {
    for (const say of ['what should I send Omar next', 'explain my goal']) {
      const r = route(say);
      expect(r.kind, say).toBe('refuse');
      expect(r.text, say).toContain(PLAIN_NOTE);
      expect(r.text, say).not.toMatch(/turn the AI on|Settings/i);
    }
  });

  it('where Settings can help, the refusal still says so', () => {
    const r = route('explain my goal', {
      modeNote: 'Chat with Claude is turned off, so Orbit understands a fixed set.',
    });
    expect(r.text).toContain('Turn the AI on in AI settings');
  });
});
