/**
 * Asks the no-key router used to send the wrong way (fix-chat-ux audit, docs in the branch report): a word like
 * "Google", "calendar", "everything" or "cycle" answered with a page of Settings; "log notes from my chat with Ethan"
 * added a person called Notes; "on LinkedIn" drafted an email; trailing words were read as the name; roles, the week
 * and "who at Stripe should I talk to first" went to the wrong place.
 */
import { describe, expect, it } from 'vitest';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, type RouterIntent, routeUtterance, saidChannel } from '../agent/router';
import { resolveReferences } from '../agent/routerFollowUp';
import { registry } from '../registry';
import type { ResultEnvelope } from '../types';
import { cardSteps } from '../ui/cards/steps';

const person = (id: string, first: string, last: string, org = 'Stripe'): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: org,
  strength: 0.5,
  isHuman: true,
});

const ctx = (over: Partial<RouterContext> = {}): RouterContext => ({
  registry,
  people: [
    person('p1', 'Ethan', 'Park'),
    person('p2', 'Daniel', 'Okafor', 'Ramp'),
    person('p3', 'Lena', 'Novak', 'Ramp'),
  ],
  companies: ['Stripe', 'Ramp', 'Figma'],
  cards: [],
  drafts: [],
  modeNote: 'Add your own key in Settings, Integrations to chat freely.',
  settingsHref: '/settings/integrations',
  firstName: 'Alex',
  ...over,
});
const run = (say: string, over: Partial<RouterContext> = {}): RouterIntent => routeUtterance(say, ctx(over));
const said = (i: RouterIntent) => (i.kind === 'tool' ? (i.lead ?? '') : i.text);

describe('a word that is also a setting is not a settings question', () => {
  it.each([
    'do everything you can to help me land Stripe',
    'ask my friends for intros to Google',
    "what's the deadline for Google internships",
    'how am I doing this cycle',
    'how many emails did I send this week',
  ])('%s', (say) => {
    expect(said(run(say))).not.toMatch(/Settings/);
  });

  it('a real settings question still gets its place', () => {
    expect(said(run('how many emails can I send a day'))).toMatch(/Settings, Limits and schedule/);
    expect(said(run('delete my account'))).toMatch(/Settings, Data and privacy/);
    expect(run('is my gmail connected')).toMatchObject({
      kind: 'tool',
      tool: 'show_setup',
      input: { what: 'google' },
    });
    expect(run('is my linkedin synced')).toMatchObject({
      kind: 'tool',
      tool: 'show_setup',
      input: { what: 'linkedin' },
    });
  });
});

describe('notes from a chat go on the person', () => {
  it('"log notes from my chat with Ethan: ..." saves a note on Ethan, never a person called Notes', () => {
    const i = run('log notes from my chat with Ethan: he said apply by Friday and mention his name');
    expect(i).toMatchObject({
      kind: 'tool',
      tool: 'add_note',
      input: { personId: 'p1', text: 'he said apply by Friday and mention his name' },
    });
  });
});

describe('the channel and the name as said', () => {
  it('"on LinkedIn" drafts on LinkedIn', () => {
    expect(run('message Daniel on LinkedIn')).toMatchObject({
      kind: 'tool',
      tool: 'create_draft',
      input: { personId: 'p2', channel: 'linkedin' },
    });
    expect(saidChannel('DM Lena')).toBe('linkedin');
    expect(saidChannel('email Lena')).toBeUndefined();
  });

  it('what follows a name is not part of it', () => {
    expect(said(run('draft an email to Zain about the internship'))).toBe(
      'I could not find anyone called "Zain" in your people. Check the spelling, or add them from the People page.',
    );
    expect(run('send Lena a thank you note for the chat yesterday')).toMatchObject({
      kind: 'tool',
      tool: 'create_draft',
      input: { personId: 'p3', kind: 'thank_you' },
    });
  });
});

describe('roles, the week, and who to start with at a company', () => {
  it.each(['find PM internships', 'show my roles', 'software engineering internships in NYC'])(
    '%s',
    (say) => {
      expect(run(say)).toMatchObject({ kind: 'tool', tool: 'find_roles' });
    },
  );

  it('a goal is not a role search', () => {
    expect(run('change my goal to PM internships')).not.toMatchObject({ tool: 'find_roles' });
  });

  it.each(['what does my week look like', "what's on my calendar this week", 'when is my next chat'])(
    '%s',
    (say) => {
      expect(run(say)).toMatchObject({ kind: 'tool', tool: 'list_upcoming_chats' });
    },
  );

  it.each(['how am I doing this cycle', 'how many emails did I send this week'])('%s', (say) => {
    expect(run(say)).toMatchObject({ kind: 'tool', tool: 'week_review' });
  });

  it.each([
    ['who at Stripe should I talk to first', 'Stripe'],
    ['best route into Figma', 'Figma'],
  ])('%s', (say, company) => {
    expect(run(say)).toMatchObject({ kind: 'tool', tool: 'find_routes', input: { company } });
  });

  it('"invite my friend to Orbit" asks for their email, not "to Orbit"\'s', () => {
    expect(said(run('invite my friend to Orbit'))).toBe(
      'What is their email? The invite goes there, or you can send a link from Friends.',
    );
  });
});

describe('a group, someone to reconnect with, and what Orbit remembers', () => {
  const list = {
    list: [
      { id: 'p1', name: 'Ethan Park' },
      { id: 'p3', name: 'Lena Novak' },
    ],
    listIsNewest: true,
  };
  it.each(['email these people', 'email all of them', 'message them'])(
    '%s, after a list, drafts to each',
    (say) => {
      expect(run(resolveReferences(say, list))).toMatchObject({
        kind: 'tool',
        tool: 'create_drafts',
        input: { personIds: ['p1', 'p3'] },
      });
    },
  );

  it('"email these 10 people" with no list asks which people', () => {
    expect(said(run('email these 10 people'))).toMatch(/^Which people\? Ask for a list first/);
  });

  it('"message all my targets" says targets are companies and how to write to one', () => {
    const out = said(run('message all my targets', { targets: [{ id: 't1', name: 'Stripe' }] }));
    expect(out).toBe(
      'Your targets are companies (Stripe). Say: write to everyone at Stripe, or: who should I meet.',
    );
  });

  it('a bare verb with words that are not names is still one message', () => {
    expect(run('message Ethan about the internship and the role')).not.toMatchObject({
      tool: 'create_drafts',
    });
  });

  it.each(['people I should reconnect with', 'anyone I should check in with'])(
    '%s lists who went quiet',
    (say) => {
      expect(run(say)).toMatchObject({ kind: 'tool', tool: 'list_pipeline', input: { quietOnly: true } });
    },
  );

  it('"delete what you remember about" a person forgets them (with Approve); a topic shows what is kept', () => {
    expect(run('delete what you remember about Ethan')).toMatchObject({
      kind: 'tool',
      tool: 'forget',
      input: { personId: 'p1' },
    });
    expect(run('delete what you remember about my schedule')).toMatchObject({
      kind: 'tool',
      tool: 'recall',
      input: { query: 'schedule' },
    });
  });
});

describe('people skipped for no email', () => {
  const env = (names: [string, string][]): ResultEnvelope => ({
    kind: 'drafts',
    data: {
      drafts: [],
      skipped: names.map(([id, name]) => ({ person: { id, name }, why: 'no email on file' })),
    },
    summary: 'Drafted 2 messages.',
  });

  it('get one tap that writes the same message on LinkedIn', () => {
    const [step] = cardSteps(
      'create_drafts',
      env([
        ['p1', 'Ethan Park'],
        ['p3', 'Lena Novak'],
      ]),
    );
    expect(step?.label).toBe('Write to the others on LinkedIn');
    expect(run(step!.message)).toMatchObject({
      kind: 'tool',
      tool: 'create_drafts',
      input: { personIds: ['p1', 'p3'], channel: 'linkedin' },
    });
    const [one] = cardSteps('create_drafts', env([['p1', 'Ethan Park']]));
    expect(one?.label).toBe('Write to Ethan on LinkedIn');
    expect(run(one!.message)).toMatchObject({
      kind: 'tool',
      tool: 'create_draft',
      input: { personId: 'p1', channel: 'linkedin' },
    });
  });
});

describe('the second audit pass', () => {
  it('"send Ethan a thank you note for the chat" drafts a thank-you to Ethan, or sends the one written', () => {
    expect(run('send Ethan a thank you note for the chat yesterday')).toMatchObject({
      kind: 'tool',
      tool: 'create_draft',
      input: { personId: 'p1', kind: 'thank_you' },
    });
    const drafts = [{ id: 'd1', personId: 'p1', status: 'draft', kind: 'thank_you' }];
    expect(run('send Ethan a thank you note for the chat', { drafts })).toMatchObject({
      kind: 'tool',
      tool: 'send_draft',
      input: { draftId: 'd1' },
    });
  });

  it('"ask Daniel to intro me to someone on his team" drafts the intro ask to Daniel', () => {
    expect(run('ask Daniel to intro me to someone on his team')).toMatchObject({
      kind: 'tool',
      tool: 'create_draft',
      input: { personId: 'p2', kind: 'intro_request' },
    });
  });

  it('"find recruiters at Stripe" searches for recruiters there', () => {
    expect(run('find recruiters at Stripe')).toMatchObject({
      kind: 'tool',
      tool: 'find_people',
      input: { organization: 'Stripe' },
    });
  });

  it('"how many people at Stripe do I know" shows the company', () => {
    expect(run('how many people at Stripe do I know')).toMatchObject({
      kind: 'tool',
      tool: 'find_routes',
      input: { company: 'Stripe' },
    });
  });

  it('"who are my targets" names them; "email someone" asks who', () => {
    expect(said(run('who are my targets', { targets: [{ id: 't1', name: 'Stripe' }] }))).toMatch(/Stripe/);
    expect(said(run('email someone'))).toBe(
      'Who should it go to? Say a name, like: email Maya. Or say: who should I meet.',
    );
  });
});
