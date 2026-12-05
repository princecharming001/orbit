/**
 * Answers the no-key router gives in words (CH-04, CH-19, CH-26, CH-31, CH-32, CH-33): a how-it-works question is
 * answered with the short version itself (the thread draws a playbook lookup as one quiet line), "what is my weekly
 * target" gives the number, "which companies am I targeting" lists them, small talk nudges once, Friends without an
 * account says so and opens its own page, typing "send all my drafts" opens the plan on the drafts card, and a refusal uses plain
 * words.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { clearPrefs } from '../../integrations/prefs';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { termAsked } from '../agent/routerAsks';
import type { ThreadContext } from '../agent/routerThread';
import { CAPABILITIES } from '../capabilities';
import { registry } from '../registry';
import { Session } from './sim/offline/runner';

const person = (id: string, first: string, last: string): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: 'Stripe',
  strength: 0.5,
  isHuman: true,
});

const ctx = (over: Partial<RouterContext> = {}): RouterContext => ({
  registry,
  people: [person('p1', 'Priya', 'Raman'), person('p2', 'Aisha', 'Khan')],
  companies: ['Stripe', 'Figma'],
  cards: [{ id: 's_p1', personId: 'p1', kind: 'thank_you' }],
  drafts: [],
  modeNote: 'Add your own key in Settings, Integrations to chat freely.',
  settingsHref: '/settings/integrations',
  firstName: 'Alex',
  ...over,
});
const run = (say: string, over: Partial<RouterContext> = {}): RouterIntent => routeUtterance(say, ctx(over));
const lead = (i: RouterIntent) => (i.kind === 'tool' ? (i.lead ?? '') : i.text);
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe('a how-it-works question is answered in words', () => {
  const asked = CAPABILITIES.find((c) => c.id === 'playbook_lookup')!.utterances;

  it.each([...asked, 'when do banks recruit', 'what is a SAFE'])('%s', (say) => {
    const i = run(say);
    expect(i).toMatchObject({ kind: 'tool', tool: 'lookup_playbook' });
    // the lookup is drawn as one quiet line: these words are the answer
    expect(lead(i)).not.toBe('The short version.');
    expect(words(lead(i))).toBeGreaterThanOrEqual(12);
    expect(words(lead(i))).toBeLessThanOrEqual(45);
    expect(lead(i)).not.toMatch(/[—–!]/);
  });

  it('what is a superday says what a superday is, in the glossary line that defines it', () => {
    expect(lead(run('what is a superday'))).toMatch(/^Superday: a bank's final round/);
    expect(lead(run('what does OA mean'))).toMatch(/^OA \(online assessment\): a timed test/);
    expect(lead(run('what is a SAFE'))).toMatch(/^SAFE: a simple agreement/);
  });

  it('the word a question asks about', () => {
    expect(termAsked('what is a superday')).toBe('superday');
    expect(termAsked("what's the carry")).toBe('carry');
    expect(termAsked('what does OA mean')).toBe('OA');
    expect(termAsked('what is the difference between a seed and series a round for me')).toBeUndefined();
    expect(termAsked('how does vc recruiting work')).toBeUndefined();
  });
});

describe('questions about your own numbers are not playbook questions', () => {
  it('what is my weekly target gives the number', () => {
    const i = run('what is my weekly target', { weeklyTarget: 6 });
    expect(i).toMatchObject({ kind: 'tool', tool: 'get_settings', input: { section: 'limits' } });
    expect(lead(i)).toMatch(/^Your weekly target is 6 first messages\./);
    expect(lead(run("what's my weekly target", { weeklyTarget: 1 }))).toMatch(/is 1 first message\./);
  });

  it('without the number it shows the limits, never the playbook', () => {
    const i = run('what is my weekly target');
    expect(i).toMatchObject({ kind: 'tool', tool: 'get_settings', input: { section: 'limits' } });
  });

  it('what are my research briefs left is the research count', () => {
    expect(run('what are my research briefs left')).toMatchObject({ kind: 'tool', tool: 'research_left' });
  });
});

describe('which companies am I targeting lists them', () => {
  it('the names, first, in a sentence', () => {
    const targets = ['Stripe', 'Figma', 'Anthropic', 'Ramp', 'Notion', 'Linear'].map((name, n) => ({
      id: `t${n}`,
      name,
    }));
    const i = run('which companies am I targeting', { targets });
    expect(i).toMatchObject({ kind: 'text', href: '/settings/goals' });
    expect(lead(i)).toBe('You are targeting Stripe, Figma, Anthropic, Ramp, Notion and Linear.');
    expect(lead(run('what companies am I targeting', { targets }))).toMatch(/^You are targeting Stripe/);
  });

  it('with none, says so and how to add one', () => {
    expect(lead(run('which companies am I targeting', { targets: [] }))).toMatch(
      /no target companies yet.*add Stripe to my target companies/,
    );
  });
});

describe('small talk nudges once per conversation', () => {
  const offered: ThreadContext = { offered: ["What's on today?", 'Not now'] };

  it('the first hello nudges with the two pills', () => {
    const i = run('hi');
    expect(i).toMatchObject({ kind: 'tool', tool: 'offer_choices' });
    expect(lead(i)).toMatch(/waiting to hear from you/);
  });

  it.each(['thanks', 'ok', 'lol', 'who are you', 'hi again'])(
    '%s, after the nudge, is only the line',
    (say) => {
      const i = run(say, { thread: offered });
      expect(i.kind, say).toBe('text');
      expect(lead(i), say).not.toMatch(/waiting to hear from you/);
    },
  );
});

describe('Friends without an account says so and opens its own page', () => {
  it('no account: a line and the Friends page', () => {
    const i = run('who are my friends on orbit');
    expect(i).toMatchObject({ kind: 'tool', tool: 'open_page', input: { page: 'friends' } });
    expect(lead(i)).toBe('Friends needs an Orbit account. The Friends page says how it works.');
    expect(lead(i)).not.toMatch(/this copy of Orbit/i);
  });

  it('with an account: the friends', () => {
    expect(run('who are my friends on orbit', { account: true })).toMatchObject({
      kind: 'tool',
      tool: 'list_friends',
    });
  });
});

describe('typing "send all my drafts" opens Send all on the drafts card', () => {
  const drafts = [
    { id: 'd1', personId: 'p1', status: 'draft', kind: 'outreach', body: 'Hi', suggestionId: undefined },
    { id: 'd2', personId: 'p2', status: 'draft', kind: 'outreach', body: 'Hi', suggestionId: undefined },
  ];

  it.each(['send all my drafts', 'send to everyone', 'send them all'])('%s', (say) => {
    const i = run(say, { drafts: drafts as RouterContext['drafts'] });
    expect(i).toMatchObject({ kind: 'tool', tool: 'list_drafts' });
    expect((i as { input?: { sendAll?: boolean } }).input?.sendAll).toBe(true);
    // pacing off (docs/pacing.md): Send all sends on the press, after one question
    expect(lead(i)).toMatch(/Nothing goes until you press Send/);
  });

  it('with no drafts, says there are none', () => {
    expect(lead(run('send all my drafts', { drafts: [] }))).toMatch(/no drafts to send yet/);
  });
});

describe('a second part that is only a way to deliver is not a second ask', () => {
  const drafts = [{ id: 'd1', personId: 'p1', status: 'draft', kind: 'thank_you', body: 'Hi' }];

  it('"approve the thank-you and open it in my mail app" is the approval alone', () => {
    const i = run('approve the thank-you and open it in my mail app', {
      drafts: drafts as RouterContext['drafts'],
    });
    expect(i).toMatchObject({ kind: 'tool', tool: 'send_draft' });
    expect((i as { andThen?: string[] }).andThen).toBeUndefined();
  });

  it('two real asks still run one after the other', () => {
    const i = run('show my pipeline and show my drafts');
    expect(i).toMatchObject({ kind: 'tool', tool: 'list_pipeline' });
    expect((i as { andThen?: string[] }).andThen).toEqual(['show my drafts']);
  });
});

describe('a refusal uses plain words', () => {
  it('no "Claude key" in what the router says it cannot do', () => {
    for (const say of ['should I email Marcus again', 'what is the meaning of life and my career']) {
      const i = run(say);
      expect(`${lead(i)} ${i.kind === 'refuse' ? i.text : ''}`, say).not.toMatch(/Claude key/);
    }
  });
});

describe('in a real thread', () => {
  let steps: Awaited<ReturnType<Session['runThread']>>['steps'];
  beforeAll(async () => {
    await clearPrefs();
    window.open = () => null;
    const s = new Session('demo');
    await s.open();
    const say = [
      'hi',
      'thanks',
      'ok',
      'lol',
      'who are you',
      'how does vc recruiting work',
      'what is my weekly target',
      'which companies am I targeting',
    ];
    const r = await s.runThread({
      id: 'words',
      account: 'demo',
      area: 'words',
      title: 'words',
      steps: say.map((x) => ({ say: x })),
    });
    steps = r.steps;
  }, 300_000);

  it('only the first small-talk reply nudges', () => {
    expect(steps[0]!.tools).toEqual(['offer_choices']);
    for (const n of [1, 2, 3, 4]) {
      expect(steps[n]!.tools, steps[n]!.student).toEqual([]);
      expect(steps[n]!.lead, steps[n]!.student).not.toMatch(/waiting to hear from you/);
    }
  });

  it('the playbook answer has real words', () => {
    expect(steps[5]!.tools).toEqual(['lookup_playbook']);
    expect(words(steps[5]!.lead)).toBeGreaterThanOrEqual(12);
  });

  it('the weekly target is a number and the companies are named', () => {
    expect(steps[6]!.lead).toMatch(/^Your weekly target is \d+ first messages?\./);
    expect(steps[7]!.lead).toMatch(/^You are targeting /);
  });
});

describe('"send them all" after drafts to several people', () => {
  it('answers with those drafts and Send all, one press away, instead of one approval at a time', async () => {
    await clearPrefs();
    window.open = () => null;
    const s = new Session('demo');
    await s.open();
    const r = await s.runThread({
      id: 'send-them-all',
      account: 'demo',
      area: 'drafts',
      title: 'send them all',
      steps: ['who do I know at Ramp', 'draft a message to each of them', 'send them all'].map((say) => ({
        say,
      })),
    });
    const [, drafted, all] = r.steps;
    expect(drafted!.tools).toEqual(['create_drafts']);
    expect(all!.tools).toEqual(['list_drafts']);
    expect(all!.pending).toBeUndefined();
    expect(all!.lead).toBe('Here they are. Nothing goes until you press Send.');
    expect(all!.summary).toMatch(/^\d+ drafts ready\. Nothing goes until you press Send\.$/);
  }, 300_000);
});
