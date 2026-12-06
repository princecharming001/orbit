/**
 * The exact next action for a person (suggestions/nextAction.ts): each tile says what it is, on which channel, for
 * whom and about what, derived from synced data only; cards already covering an action, dismissals and people kept
 * out of suggestions leave it out.
 */
import { describe, expect, it } from 'vitest';
import {
  type ActionChat,
  type ActionPerson,
  firstContactAction,
  firstMessageTopic,
  followUpAction,
  looksLikeSentence,
  type NextActionInput,
  nameSlot,
  nextActions,
  targetRolesOf,
  thankYouAction,
  topicOrg,
} from '../suggestions/nextAction';

const TZ = 'America/New_York';
/** Wednesday 21 October 2026, 15:00 in New York */
const NOW = new Date('2026-10-21T19:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const person = (o: Partial<ActionPerson> & Pick<ActionPerson, 'id' | 'displayName'>): ActionPerson => ({
  firstName: o.displayName.split(' ')[0]!,
  isHuman: true,
  sources: ['manual'],
  createdAt: ago(0.1),
  ...o,
});
const chat = (o: Partial<ActionChat> & Pick<ActionChat, 'id' | 'personId' | 'stage'>): ActionChat => ({
  bumpCount: 0,
  ...o,
});
const input = (o: Partial<NextActionInput>): NextActionInput => ({
  now: NOW,
  tz: TZ,
  people: [],
  chats: [],
  suggestions: [],
  outbound: [],
  ...o,
});

const isa = person({
  id: 'isa',
  displayName: 'Isa Jailani',
  currentTitle: 'Product Manager',
  currentOrganizationRaw: 'Stealth Startup',
  primaryEmail: 'isa@stealth.dev',
});
const lena = person({
  id: 'lena',
  displayName: 'Lena Ortiz',
  currentTitle: 'Designer',
  currentOrganizationRaw: 'Figma',
  linkedinUrl: 'https://www.linkedin.com/in/lena-ortiz',
});

describe('the first message to someone added by hand', () => {
  it('emails when there is an address, about the target role at their company, with a subject line', () => {
    const a = firstContactAction(isa, { now: NOW, tz: TZ, roles: ['Product'] })!;
    expect(a).toMatchObject({
      kind: 'email',
      channel: 'email',
      personId: 'isa',
      messageKind: 'outreach',
      topic: 'product roles at Stealth Startup',
      subject: 'Product roles at Stealth Startup',
      label: 'Email Isa about product roles at Stealth Startup',
      reason: 'Added today',
      key: 'first:isa',
    });
  });

  it('asks for a LinkedIn connection when they are not connected, and messages them when they are', () => {
    expect(firstContactAction(lena, { now: NOW, tz: TZ })).toMatchObject({
      kind: 'linkedin_connect',
      channel: 'linkedin',
      label: 'LinkedIn connection request to Lena',
    });
    expect(
      firstContactAction({ ...lena, linkedinConnectedOn: '2025-01-01' }, { now: NOW, tz: TZ }),
    ).toMatchObject({
      kind: 'linkedin_message',
      label: 'Message Lena on LinkedIn about their work at Figma',
    });
    // no address and no profile: nothing to suggest
    expect(firstContactAction(person({ id: 'x', displayName: 'No Way' }), { now: NOW })).toBeUndefined();
  });

  it('messages someone LinkedIn lets the student write to, whatever their degree (linkedin/reach.ts)', () => {
    // not a connection, but a conversation with them is open: a message, never a second connection request
    expect(firstContactAction(lena, { now: NOW, tz: TZ, messageable: true })).toMatchObject({
      kind: 'linkedin_message',
      label: 'Message Lena on LinkedIn about their work at Figma',
    });
    expect(firstContactAction(lena, { now: NOW, tz: TZ, messageable: false })).toMatchObject({
      kind: 'linkedin_connect',
    });
    const base = { now: NOW, tz: TZ, chats: [], suggestions: [], outbound: [] };
    const fresh = { ...lena, sources: ['manual' as const], createdAt: NOW.toISOString() };
    expect(nextActions({ ...base, people: [fresh] })[0]).toMatchObject({ kind: 'linkedin_connect' });
    expect(nextActions({ ...base, people: [fresh], messageable: new Set([fresh.id]) })[0]).toMatchObject({
      kind: 'linkedin_message',
    });
    // the set given and they are not in it: a request, unless they are a connection
    expect(nextActions({ ...base, people: [fresh], messageable: new Set() })[0]).toMatchObject({
      kind: 'linkedin_connect',
    });
    expect(
      nextActions({
        ...base,
        people: [{ ...fresh, linkedinConnectedOn: '2025-01-01' }],
        messageable: new Set(),
      })[0],
    ).toMatchObject({ kind: 'linkedin_message' });
  });

  it('asks the friend on the warm route for an introduction', () => {
    const maya = person({
      id: 'maya',
      displayName: 'Maya Chen',
      primaryEmail: 'maya@x.com',
      sources: ['gmail'],
    });
    const julian = person({ id: 'julian', displayName: 'Julian Park', primaryEmail: 'j@park.com' });
    expect(firstContactAction(julian, { now: NOW, introducer: maya })).toMatchObject({
      kind: 'intro_ask',
      channel: 'email',
      personId: 'julian',
      viaPersonId: 'maya',
      messageKind: 'intro_request',
      label: 'Ask Maya to introduce you to Julian',
      reason: 'Maya knows Julian',
    });
  });

  it('names the topic from what is known, without claiming an opening', () => {
    expect(
      firstMessageTopic({ currentTitle: 'Investment Banking Analyst', currentOrganizationRaw: 'Lazard' }, [
        'Consulting',
        'Investment Banking',
      ]),
    ).toBe('investment banking roles at Lazard');
    expect(firstMessageTopic({ currentOrganizationRaw: 'Ramp' }, [])).toBe('their work at Ramp');
    // the kind of role, not the posting's level or season
    expect(
      firstMessageTopic({ currentOrganizationRaw: 'Ramp' }, ['Summer 2027 Product Management Internship']),
    ).toBe('product management roles at Ramp');
    expect(firstMessageTopic({ currentOrganizationRaw: 'Ramp' }, ['Intern'])).toBe('their work at Ramp');
    // a title that fits none of the student's roles: their work, never a role they do not do
    expect(
      firstMessageTopic({ currentTitle: 'APM', currentOrganizationRaw: 'Linear' }, ['Software Engineering']),
    ).toBe('their work at Linear');
    expect(firstMessageTopic({ currentTitle: 'Engineer' }, [])).toBe('their work as an Engineer');
    expect(firstMessageTopic({}, ['Product'])).toBeUndefined();
    expect(
      targetRolesOf(
        [
          {
            status: 'active',
            targets: { roles: ['Product'], organizations: [], geographies: [], people: [] },
          },
          { status: 'paused', targets: { roles: ['Sales'], organizations: [], geographies: [], people: [] } },
        ],
        { targetRoles: ['Product', 'Design'] },
      ),
    ).toEqual(['Product', 'Design']);
  });
});

describe('follow-ups and thank-yous', () => {
  const marcus = person({
    id: 'marcus',
    displayName: 'Marcus Webb',
    primaryEmail: 'm@webb.com',
    sources: ['gmail'],
    createdAt: ago(60),
  });

  it('never makes the first word of a sentence into a name (audit PL-44)', () => {
    // a sentence typed where the name goes reads "them", not "Email Quick about ..."
    const typed = person({
      id: 'q',
      displayName: 'Quick intro at Stripe',
      firstName: 'Quick',
      primaryEmail: 'q@stripe.com',
      currentTitle: 'Software Engineer',
      currentOrganizationRaw: 'Stripe',
    });
    expect(nameSlot(typed)).toBe('them');
    expect(firstContactAction(typed, { now: NOW, roles: ['Software Engineering'] })?.label).toBe(
      'Email them about software engineering roles at Stripe',
    );
    // real names keep the first name, whatever their shape
    for (const [full, first] of [
      ['Priya Shah', 'Priya'],
      ['Ludwig van Beethoven', 'Ludwig'],
      ['Maria de la Cruz Gomez', 'Maria'],
      ['Quick Priya', 'Quick'],
      ['erodriguez', 'erodriguez'],
    ] as const) {
      expect(looksLikeSentence(full)).toBe(false);
      expect(nameSlot(person({ id: 'x', displayName: full, firstName: first }))).toBe(first);
    }
    for (const sentence of [
      'PM at Stripe',
      'Quick test 2027',
      'someone I met (career fair)',
      'one two three four five six',
    ]) {
      expect(looksLikeSentence(sentence)).toBe(true);
    }
  });

  it('says a long company in a few words (audit PL-44)', () => {
    expect(topicOrg('Goldman Sachs Group, Inc. (Investment Banking Division)')).toBe('Goldman Sachs');
    expect(topicOrg('Stripe')).toBe('Stripe');
    expect(topicOrg('The Massachusetts Institute of Technology Lincoln Laboratory - Group 42')).toBe(
      'Massachusetts Institute',
    );
    expect(topicOrg(undefined)).toBeUndefined();
    const long = person({
      id: 'l',
      displayName: 'Nora Quinn',
      primaryEmail: 'n@x.com',
      currentOrganizationRaw: 'Northwestern Mutual Wealth Management Company Financial Advisory Services',
    });
    const label = firstContactAction(long, { now: NOW })?.label ?? '';
    expect(label).toBe('Email Nora about their work at Northwestern Mutual Wealth');
    expect(label.length).toBeLessThan(70);
    expect(firstMessageTopic({ currentTitle: 'Senior Associate, Investment Banking (TMT)' }, [])).toBe(
      'their work as a Senior Associate',
    );
  });

  it('follows up on an unanswered email once it is due, naming the day and the thread', () => {
    // Monday 12 October, 10:00 in New York: seven business days before Wednesday the 21st
    const quiet = chat({
      id: 'c1',
      personId: 'marcus',
      stage: 'outreach_sent',
      lastOutboundAt: '2026-10-12T14:00:00Z',
    });
    expect(followUpAction(marcus, quiet, { now: NOW, tz: TZ, subject: 'Coffee next week?' })).toMatchObject({
      kind: 'follow_up',
      channel: 'email',
      chatId: 'c1',
      messageKind: 'bump',
      subject: 'Re: Coffee next week?',
      label: 'Follow up with Marcus on your Oct 12 email',
      reason: 'No reply in 7 business days',
      key: 'follow_up:c1:2026-10-12',
    });
    // not yet due, answered, or past the cap
    expect(
      followUpAction(marcus, { ...quiet, lastOutboundAt: ago(2) }, { now: NOW, tz: TZ }),
    ).toBeUndefined();
    expect(followUpAction(marcus, { ...quiet, lastInboundAt: ago(1) }, { now: NOW, tz: TZ })).toBeUndefined();
    expect(followUpAction(marcus, { ...quiet, bumpCount: 1 }, { now: NOW, tz: TZ })).toBeUndefined();
    // LinkedIn waits ten business days
    expect(
      followUpAction(
        marcus,
        { ...quiet, outreachChannel: 'linkedin', lastOutboundAt: '2026-10-05T14:00:00Z' },
        { now: NOW, tz: TZ },
      )?.label,
    ).toBe('Follow up with Marcus on your Oct 5 LinkedIn message');
  });

  it('thanks them while the chat is fresh, and not once something went out', () => {
    const tom = person({ id: 'tom', displayName: 'Tom Alvarez', sources: ['gmail'], createdAt: ago(30) });
    const done = chat({ id: 'c2', personId: 'tom', stage: 'completed', completedAt: ago(1) });
    expect(thankYouAction(tom, done, { now: NOW, tz: TZ })).toMatchObject({
      kind: 'thank_you',
      channel: 'linkedin',
      label: 'Thank Tom for the chat',
      reason: 'You talked yesterday',
      key: 'thank_you:c2',
    });
    expect(thankYouAction(tom, { ...done, lastOutboundAt: ago(0.5) }, { now: NOW })).toBeUndefined();
    expect(thankYouAction(tom, { ...done, completedAt: ago(4) }, { now: NOW })).toBeUndefined();
  });
});

describe('the strip: every action worth a tile', () => {
  it('lists thank-yous, then follow-ups, then the people added by hand, one per person', () => {
    const tom = person({ id: 'tom', displayName: 'Tom Alvarez', sources: ['gmail'], createdAt: ago(30) });
    const marcus = person({
      id: 'marcus',
      displayName: 'Marcus Webb',
      sources: ['gmail'],
      createdAt: ago(60),
    });
    const out = nextActions(
      input({
        people: [isa, lena, tom, marcus],
        chats: [
          chat({
            id: 'c1',
            personId: 'marcus',
            stage: 'outreach_sent',
            lastOutboundAt: '2026-10-12T14:00:00Z',
          }),
          chat({ id: 'c2', personId: 'tom', stage: 'completed', completedAt: ago(1) }),
          chat({ id: 'c3', personId: 'isa', stage: 'identified' }),
        ],
        recruiting: { targetRoles: ['Product'] },
      }),
    );
    expect(out.map((a) => a.label)).toEqual([
      'Thank Tom for the chat',
      'Follow up with Marcus on your Oct 12 email',
      'Email Isa about product roles at Stealth Startup',
      'LinkedIn connection request to Lena',
    ]);
  });

  it('leaves out what a card already covers, what was dismissed, and who was started or kept out', () => {
    const base = input({ people: [isa, lena] });
    expect(nextActions(base)).toHaveLength(2);
    // a pending First message card for Isa, and Lena dismissed from the strip
    const covered = nextActions({
      ...base,
      suggestions: [{ personId: 'isa', kind: 'new_outreach', status: 'pending', createdAt: ago(0) }],
      dismissed: new Set(['first:lena']),
    });
    expect(covered).toEqual([]);
    // a card dismissed long ago no longer holds the action back
    expect(
      nextActions({
        ...base,
        suggestions: [
          {
            personId: 'isa',
            kind: 'new_outreach',
            status: 'dismissed',
            createdAt: ago(40),
            decidedAt: ago(40),
          },
        ],
      }).map((a) => a.personId),
    ).toEqual(['isa', 'lena']);
    // a draft started for Isa, Lena hidden; an old hand-added person; a do-not-contact one
    expect(
      nextActions({
        ...base,
        people: [
          isa,
          { ...lena, hiddenAt: ago(0) },
          person({ id: 'old', displayName: 'Old Add', primaryEmail: 'o@x.com', createdAt: ago(30) }),
          person({ id: 'dnc', displayName: 'Do Not', primaryEmail: 'd@x.com', doNotContact: true }),
        ],
        outbound: [{ personId: 'isa', kind: 'outreach', status: 'draft' }],
      }),
    ).toEqual([]);
  });

  it('turns a hand-added person with a warm route into an intro ask', () => {
    const maya = person({ id: 'maya', displayName: 'Maya Chen', sources: ['gmail'], createdAt: ago(90) });
    const julian = person({ id: 'julian', displayName: 'Julian Park', primaryEmail: 'j@park.com' });
    const out = nextActions(
      input({
        people: [maya, julian],
        recommendations: [
          {
            personId: 'julian',
            status: 'new',
            bestPath: {
              hops: [
                { fromId: 'user', toId: 'maya', weight: 0.8, type: 'strength', text: '' },
                { fromId: 'maya', toId: 'julian', weight: 0.6, type: 'strength', text: '' },
              ],
            } as never,
          },
        ],
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'intro_ask', personId: 'julian', viaPersonId: 'maya' });
  });

  it('never words a tile with a dash or an exclamation mark', () => {
    const labels = nextActions(
      input({ people: [isa, lena], recruiting: { targetRoles: ['Product'] } }),
    ).flatMap((a) => [a.label, a.reason]);
    for (const l of labels) expect(l).not.toMatch(/[–—!]/);
  });
});
