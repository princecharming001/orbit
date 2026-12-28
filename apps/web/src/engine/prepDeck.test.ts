import type { Affiliation } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import type { PrepPlan } from './prep';
import { buildPrepDeck, countdown, messageGist, type PrepCard, type PrepDeckInput } from './prepDeck';
import type { DossierView } from './research';

const NOW = new Date('2026-10-25T15:00:00Z');
const plan: PrepPlan = {
  audience: 'mid',
  fn: 'swe',
  goal: 'Understand what the work at Stripe is really like.',
  ask: 'A pointer to one more person to talk to.',
  intro: "I'm Ravi, a junior at Michigan studying Computer Science.",
  logistics: { when: 'Tuesday, Oct 27, 3:00 PM', link: 'https://meet.google.com/abc' },
  logisticsTips: ['Join two minutes early.'],
  research: [
    { label: "Read Dana's LinkedIn profile and recent posts", url: 'https://www.linkedin.com/in/dana' },
    { label: 'Open with your shared University of Michigan connection' },
  ],
  questions: ['What drew you to Stripe?', 'What does a good intern do in week one?'],
  closing: "Is there anyone else you'd suggest I talk to?",
  followUps: ['Send a thank-you within a day.'],
};
const aff = (over: Partial<Affiliation>): Affiliation =>
  ({
    id: Math.random().toString(36),
    userId: 'u1',
    personId: 'p1',
    kind: 'employment',
    nameRaw: 'Stripe',
    source: 'linkedin_profile',
    isCurrent: false,
    ...over,
  }) as Affiliation;

const base = (over: Partial<PrepDeckInput> = {}): PrepDeckInput => ({
  person: {
    firstName: 'Dana',
    displayName: 'Dana Lee',
    headline: 'Software Engineer at Stripe',
    location: 'San Francisco',
    isAlumni: true,
  },
  user: { school: 'University of Michigan' },
  plan,
  now: NOW,
  affiliations: [],
  timeline: [],
  openItems: [],
  facts: [],
  when: (iso) => iso.slice(0, 10),
  ...over,
});

const kinds = (d: ReturnType<typeof buildPrepDeck>) => d.cards.map((c) => c.kind);
const card = <K extends PrepCard['kind']>(d: ReturnType<typeof buildPrepDeck>, k: K) =>
  d.cards.find((c) => c.kind === k) as Extract<PrepCard, { kind: K }>;

describe('the Prep deck', () => {
  it('is six cards at most, in the order of a call, and leaves out a card with nothing of its own', () => {
    const d = buildPrepDeck(base());
    // no path, no messages: no story and no thread; the cover, the intro, the game plan and after the call stay
    expect(kinds(d)).toEqual(['call', 'intro', 'questions', 'after']);
    expect(d.start).toBe(0);
    const full = buildPrepDeck(
      base({
        affiliations: [aff({ title: 'Engineer', startDate: '2024-07', isCurrent: true })],
        messages: [{ at: '2026-10-20T10:00:00Z', mine: false, text: 'Sounds good, talk Tuesday.' }],
      }),
    );
    expect(kinds(full)).toEqual(['call', 'who', 'left_off', 'intro', 'questions', 'after']);
  });

  it('the cover: when for you and for them, how soon, the join link, the ask, and the common ground as chips', () => {
    const d = buildPrepDeck(
      base({
        user: { school: 'University of Michigan', timezone: 'America/New_York' },
        event: {
          startAt: '2026-10-27T19:00:00Z',
          endAt: '2026-10-27T19:30:00Z',
          conferenceUrl: 'https://meet.google.com/abc',
        },
        affiliations: [
          aff({ title: 'Software Engineer', nameRaw: 'Stripe', startDate: '2024-07', isCurrent: true }),
        ],
        mutuals: [{ personId: 'k', name: 'Kenji Ito', phrase: 'worked with Dana' }],
      }),
    );
    const c = card(d, 'call');
    expect(c).toMatchObject({
      title: 'Dana Lee',
      day: 'Tuesday, Oct 27',
      time: '3:00 PM',
      minutes: 30,
      countdown: 'in 2 days',
      theirTime: '12:00 PM for Dana',
      join: 'https://meet.google.com/abc',
      role: 'Software Engineer',
      org: { name: 'Stripe' },
      tenure: '2 yrs 4 mos in',
      ask: plan.ask,
    });
    expect(c.chips.map((x) => x.text)).toEqual(['University of Michigan alum', '1 mutual knows them']);
    // the homework is one row of small links; the opener waits on the game plan
    expect(c.links).toEqual([{ label: 'LinkedIn', href: 'https://www.linkedin.com/in/dana' }]);
  });

  it('says how soon in words a student reads at a glance', () => {
    const now = new Date('2026-10-25T15:00:00Z');
    expect(countdown('2026-10-25T15:20:00Z', undefined, now)).toBe('in 20 min');
    expect(countdown('2026-10-25T18:00:00Z', undefined, now)).toBe('in 3 hrs');
    expect(countdown('2026-10-26T15:00:00Z', undefined, now)).toBe('tomorrow');
    expect(countdown('2026-10-25T14:50:00Z', '2026-10-25T15:20:00Z', now)).toBe('now');
    expect(countdown('2026-10-25T14:00:00Z', '2026-10-25T14:30:00Z', now)).toBe('ended');
  });

  it('their story: the path current first with how long, the shared school and employer marked, the mutuals', () => {
    const d = buildPrepDeck(
      base({
        affiliations: [
          aff({ title: 'Intern', nameRaw: 'Lazard', startDate: '2022-06', endDate: '2022-08' }),
          aff({ title: 'Software Engineer', nameRaw: 'Stripe', startDate: '2024-07', isCurrent: true }),
          aff({ title: 'Analyst', nameRaw: 'Evercore', startDate: '2023-01', endDate: '2024-06' }),
          aff({
            kind: 'education',
            nameRaw: 'University of Michigan',
            degree: 'BS',
            field: 'Computer Science',
          }),
        ],
        mine: { orgs: ['Evercore'] },
        mutuals: [{ personId: 'k', name: 'Kenji Ito', phrase: 'worked with Dana (2022 to 2025)' }],
      }),
    );
    const who = card(d, 'who');
    expect(who.title).toBe("Dana's story");
    expect(who.roles.map((r) => [r.org, r.now, r.mine])).toEqual([
      ['Stripe', true, false],
      ['Evercore', false, true],
      ['Lazard', false, false],
    ]);
    expect(who.roles[1]).toMatchObject({ dates: 'Jan 2023 to Jun 2024', length: '1 yr 6 mos' });
    expect(who.schools[0]).toMatchObject({
      name: 'University of Michigan',
      detail: 'BS, Computer Science',
      mine: true,
    });
    expect(who.mutuals[0]!.name).toBe('Kenji Ito');
    expect(card(d, 'call').chips.map((c) => c.text)).toContain('You both worked at Evercore');
  });

  it('lately and common ground come from the brief with their sources; what the path marks is not said twice', () => {
    const brief = {
      who: 'A payments engineer who writes about reliability.',
      recently: [{ text: 'Spoke at a payments meetup.', sources: [2], date: 'Sep 2026' }],
      inCommon: [
        { text: 'Both did FIRST Robotics.', sources: [3] },
        { text: 'Both went to University of Michigan.', sources: [3] },
      ],
      openers: [
        { text: 'Your meetup talk on retries', sources: [2], support: 'full' },
        { text: 'Your move to the risk team', sources: [4], support: 'partial' },
      ],
      careful: [],
      carefulClaims: [{ text: 'Stripe had layoffs this spring.', sources: [5] }],
      sources: [{ n: 2, url: 'https://example.com/talk' }],
    } as unknown as DossierView;
    const d = buildPrepDeck(base({ brief }));
    const who = card(d, 'who');
    expect(who.summary?.text).toMatch(/payments engineer/);
    expect(who.lately[0]).toMatchObject({ sources: [2], label: 'Sep 2026' });
    expect(who.inCommon.map((l) => l.text)).toEqual(['Both did FIRST Robotics.']);
    const game = card(d, 'questions');
    expect(game.openers.map((o) => o.text)).toEqual(['Your meetup talk on retries']);
    expect(game.avoid[0]).toMatchObject({ sources: [5] });
    expect(d.sources).toHaveLength(1);
  });

  it('with no brief, the game plan opens with the common ground and asks the questions, closing with the referral', () => {
    const game = card(buildPrepDeck(base()), 'questions');
    expect(game.openers.map((o) => o.text)).toEqual(['Your shared University of Michigan connection']);
    expect(game.questions).toEqual(plan.questions);
    expect(game.close).toBe(plan.closing);
    expect(game.avoid).toEqual([]);
  });

  it('a job change and their latest posts, newest first, without reading anything new', () => {
    const d = buildPrepDeck(
      base({
        jobChange: {
          from: { company: 'Plaid' },
          to: { company: 'Stripe', title: 'Software Engineer' },
          observedAt: '2026-09-01',
          startedAt: '2026-08',
        },
        posts: [{ id: '7001', at: '2026-09-01' }, { id: '7003', at: '2026-10-20' }, { id: '7002' }],
      }),
    );
    const who = card(d, 'who');
    expect(who.lately[0]).toMatchObject({
      label: 'Aug 2026',
      text: 'Moved to Stripe as Software Engineer, from Plaid.',
    });
    expect(who.posts.map((l) => l.text)).toEqual(['Posted 2026-10-20', 'Posted 2026-09-01']);
    expect(who.posts[0]?.href).toBe('https://www.linkedin.com/feed/update/urn:li:activity:7003/');
  });

  it('where you left off quotes the messages, oldest first, each once, and says when they last wrote', () => {
    const d = buildPrepDeck(
      base({
        messages: [
          {
            at: '2026-10-20T10:00:00Z',
            mine: false,
            text: 'Hi Ravi,\n\nTuesday at 3 works. Talk then.\n\nDana',
          },
          {
            at: '2026-10-19T10:00:00Z',
            mine: true,
            text: 'Hi Dana, would Tuesday work for a quick chat?\n\nThanks,\nRavi',
          },
          { at: '2026-10-19T10:01:00Z', mine: true, text: 'Hi Dana, would Tuesday work for a quick chat?' },
        ],
        timeline: [{ at: '2026-10-19', text: 'Email to Dana: Coffee?' }],
        openItems: [{ text: 'Send her your resume' }],
        facts: [
          { type: 'advice', text: 'Apply early, the payments team fills by November.' },
          { type: 'role_detail', text: 'Works on payouts' },
        ],
      }),
    );
    const left = card(d, 'left_off');
    expect(left.thread.map((m) => [m.mine, m.text])).toEqual([
      [true, 'would Tuesday work for a quick chat?'],
      [false, 'Tuesday at 3 works. Talk then.'],
    ]);
    expect(left.lastHeard).toBe('5 days ago');
    expect(left.owe).toEqual(['Send her your resume']);
    expect(left.told).toEqual([
      { label: 'Their advice', text: 'Apply early, the payments team fills by November.' },
    ]);
  });

  it('with no messages, the other things that happened, each once: three emails with one subject are one line', () => {
    const d = buildPrepDeck(
      base({
        timeline: [
          { at: '2026-10-02', text: 'Email to Dana: Re: Coffee next week?' },
          { at: '2026-10-02', text: 'Email from Dana: Re: Coffee next week?' },
          { at: '2026-09-25', text: 'Email to Dana: Coffee next week?' },
          { at: '2026-09-01', text: 'Connected on LinkedIn' },
        ],
      }),
    );
    expect(card(d, 'left_off').thread.map((m) => m.text)).toEqual([
      'Connected on LinkedIn',
      'You emailed about "Coffee next week?"',
    ]);
  });

  it('what has no words is said as a line, never as a message the student wrote', () => {
    const d = buildPrepDeck(
      base({
        timeline: [
          { at: '2026-10-19', text: 'LinkedIn message from Dana' },
          { at: '2026-10-19', text: 'LinkedIn message to Dana' },
          { at: '2026-10-18', text: 'Email to Dana: Re: Coffee?' },
          { at: '2026-10-17', text: 'Email from Dana: Coffee?' },
        ],
      }),
    );
    const { thread } = card(d, 'left_off');
    expect(thread.map((m) => m.text)).toEqual([
      'You emailed about "Coffee?"',
      'Dana messaged you on LinkedIn',
    ]);
    expect(thread.every((m) => m.note)).toBe(true);
  });

  it('the cover says who they are, what is shared and where the two of them stand', () => {
    const d = buildPrepDeck(
      base({
        person: { ...base().person, isAlumni: false },
        affiliations: [
          aff({ nameRaw: 'Tidewater', title: 'Co-Founder', startDate: '2026-01', isCurrent: true }),
          aff({ nameRaw: 'Harbor, Inc.', startDate: '2025-11', endDate: '2025-12' }),
        ],
        mutuals: [{ personId: 'k', name: 'Kenji Ito', phrase: 'co-founded Tidewater with Dana' }],
        messages: [{ at: '2026-10-20T10:00:00Z', mine: false, text: 'Happy to talk about how we started.' }],
      }),
    );
    expect(card(d, 'call').summary).toBe(
      'Dana co-founded Tidewater 10 months ago. Before that: Harbor, Inc. Dana last wrote to you 5 days ago: "Happy to talk about how we started." You have Kenji Ito in common, who co-founded Tidewater with Dana.',
    );
  });

  it('a job said in a sentence, and the research line in its place when it says more than the job', () => {
    const work = [aff({ title: 'Engineer', startDate: '2024-07', isCurrent: true })];
    const who = (line?: string) =>
      card(
        buildPrepDeck(
          base({
            affiliations: work,
            ...(line
              ? {
                  brief: {
                    who: line,
                    recently: [],
                    inCommon: [],
                    openers: [],
                    careful: [],
                    carefulClaims: [],
                    sources: [],
                  } as unknown as DossierView,
                }
              : {}),
          }),
        ),
        'call',
      ).summary;
    const plain =
      'Dana is an Engineer at Stripe and has been there 2 years. You both went to University of Michigan. Your goal: understand what the work at Stripe is really like.';
    expect(who()).toBe(plain);
    expect(who('Dana Lee, Engineer at Stripe.')).toBe(plain);
    expect(who('Dana runs payments reliability at Stripe.')).toBe(
      'Dana runs payments reliability at Stripe. You both went to University of Michigan. Your goal: understand what the work at Stripe is really like.',
    );
  });

  it('someone just matched to a call, with nothing read yet, still has a summary', () => {
    const summary = (headline: string) =>
      card(
        buildPrepDeck(
          base({
            person: {
              ...base().person,
              isAlumni: false,
              headline,
              currentTitle: 'Prompt overlord',
              currentOrganizationRaw: 'Tidewater',
            },
          }),
        ),
        'call',
      ).summary;
    const goal = 'Your goal: understand what the work at Stripe is really like.';
    expect(summary('Prompt overlord at Tidewater')).toBe(`Dana is a Prompt overlord at Tidewater. ${goal}`);
    expect(summary('Building marketing agents for small teams')).toBe(
      `Dana is a Prompt overlord at Tidewater. On LinkedIn, Dana says "Building marketing agents for small teams". ${goal}`,
    );
  });

  it('who wrote last is the newest message, even a bare Thanks that is no line of the thread', () => {
    const deck = buildPrepDeck(
      base({
        messages: [
          { at: '2026-10-10T10:00:00Z', mine: true, text: 'Does Tuesday at 3 work for you?' },
          { at: '2026-10-20T10:00:00Z', mine: false, text: 'Thanks!' },
        ],
      }),
    );
    const cover = deck.cards[0] as { summary?: string };
    expect(cover.summary).toContain('last wrote to you');
    expect(cover.summary).not.toContain('You wrote last');
  });

  it('a message is its gist: no greeting, no sign-off, at most a few sentences', () => {
    expect(messageGist('Hi Alex, Thanks for the note. Good luck with the search. Caleb')).toBe(
      'Thanks for the note. Good luck with the search.',
    );
    expect(messageGist('Hey Sam,\n\nSure, Thursday works.\n\nBest,\nMaya')).toBe('Sure, Thursday works.');
    expect(messageGist('word '.repeat(80)).length).toBeLessThanOrEqual(181);
  });

  it('the intro says how long it takes out loud', () => {
    const intro = card(buildPrepDeck(base()), 'intro');
    expect(intro.words).toBe(9);
    expect(intro.seconds).toBe(4);
  });

  it('opens on After the call once the chat happened or its time has passed', () => {
    const last = (d: ReturnType<typeof buildPrepDeck>) => d.cards.length - 1;
    const done = buildPrepDeck(base({ chat: { stage: 'completed', completedAt: '2026-10-24' } }));
    expect(done.start).toBe(last(done));
    // after the chat the last card is After the call; before it, You're ready (with the join link)
    expect(card(done, 'after')).toMatchObject({ title: 'After the call', happened: true });
    expect(card(buildPrepDeck(base()), 'after')).toMatchObject({ title: "You're ready", happened: false });
    const ended = buildPrepDeck(
      base({ event: { startAt: '2026-10-25T13:00:00Z', endAt: '2026-10-25T13:30:00Z' } }),
    );
    expect(ended.start).toBe(last(ended));
    expect(
      buildPrepDeck(base({ event: { startAt: '2026-10-26T13:00:00Z', endAt: '2026-10-26T13:30:00Z' } }))
        .start,
    ).toBe(0);
  });

  it('a person marked do not contact is a warning on the cover; no line anywhere has an em or en dash', () => {
    const d = buildPrepDeck(
      base({
        person: { firstName: 'Dana', displayName: 'Dana Lee', doNotContact: true },
        affiliations: [aff({ title: 'Engineer', startDate: '2021-03', endDate: '2023-04' })],
      }),
    );
    expect(card(d, 'call').chips[0]).toEqual({ text: 'You marked Dana do not contact', tone: 'warn' });
    expect(JSON.stringify(d.cards)).not.toMatch(/[–—]/);
  });
});
