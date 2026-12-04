import { describe, expect, it } from 'vitest';
import { CHIPS, STARTER_MESSAGE_CHIPS } from '../agent/chips';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { registry } from '../registry';

/**
 * The writing half of the no-key router (audit 2, CA-1 to CA-25 and NU-3 to NU-24): who a message is about, thank-yous,
 * reminders, groups, pasted text, "the first one", a nothing-to-confirm, and one steady voice.
 */

const person = (id: string, first: string, last: string, org: string, strength = 0.5): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: org,
  currentTitle: 'Engineer',
  strength,
  isHuman: true,
});

const PEOPLE = [
  person('p1', 'Priya', 'Hassan', 'Figma', 0.8),
  person('p2', 'Priya', 'Costa', 'Stripe', 0.6),
  person('p3', 'Daniel', 'Okafor', 'Ramp', 0.7),
  person('p4', 'Lena', 'Novak', 'Figma', 0.9),
  person('p5', 'Ethan', 'Park', 'Datadog', 0.4),
  person('p6', 'Omar', 'Haddad', 'Notion', 0.5),
  person('p7', 'Caleb', 'Weber', 'Notion', 0.4),
  person('p8', 'Mateo', 'Adeyemi', 'Notion', 0.3),
  person('p9', 'Jordan', 'Fischer', 'Ramp', 0.3),
  person('p10', 'Jordan', 'Khan', 'Jane Street', 0.3),
  person('p11', 'Maya', 'Chen', 'Stripe', 0.6),
];

const NOW = new Date('2026-10-06T14:00:00Z');

function ctx(over: Partial<RouterContext> = {}): RouterContext {
  return {
    registry,
    people: PEOPLE,
    companies: ['Figma', 'Stripe', 'Ramp', 'Datadog', 'Notion', 'Jane Street'],
    cards: [],
    drafts: [],
    now: NOW,
    modeNote: 'Turn the AI on in Settings, under Integrations.',
    settingsHref: '/settings/integrations',
    ...over,
  };
}

const run = (text: string, over: Partial<RouterContext> = {}) => routeUtterance(text, ctx(over));
const toolOf = (r: RouterIntent) => (r.kind === 'tool' ? r.tool : undefined);
const inputOf = (r: RouterIntent) => (r.kind === 'tool' ? r.input : undefined);
const textOf = (r: RouterIntent) => (r.kind === 'tool' ? (r.lead ?? '') : r.text);
const ref = (id: string) => {
  const p = PEOPLE.find((x) => x.id === id)!;
  return { id: p.id, name: p.displayName };
};

describe('the person named in the message wins over the one on screen (CA-1, CA-2)', () => {
  it('a note about Daniel goes to Daniel while the chat is about Priya', () => {
    const r = run('add a note about Daniel: he likes climbing', { thread: { focus: ref('p1') } });
    expect(toolOf(r)).toBe('add_note');
    expect(inputOf(r)).toMatchObject({ personId: 'p3' });
  });

  it('"she" in a message that names someone is about the named person', () => {
    const r = run('note about Lena: she likes jazz', { thread: { focus: ref('p1') } });
    expect(toolOf(r)).toBe('add_note');
    expect(inputOf(r)).toMatchObject({ personId: 'p4' });
  });

  it('a company in the message beats the earlier card: "all 3 at notion" drafts to Notion, not to the list', () => {
    const r = run('draft a message to all 3 at notion', {
      thread: { list: [ref('p2'), ref('p11')], listIsNewest: true },
    });
    expect(toolOf(r)).toBe('create_drafts');
    expect((inputOf(r)!.personIds as string[]).sort()).toEqual(['p6', 'p7', 'p8']);
  });

  it('a company nobody works at says so instead of using the list', () => {
    const r = run('draft a message to all 3 at nowhere inc', { thread: { list: [ref('p2')] } });
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/I don't know anyone at/);
  });
});

describe('nicknames find the person everywhere (CA-7)', () => {
  it.each([
    ['write to Dan', 'create_draft'],
    ['note about Dan: he likes climbing', 'add_note'],
    ['who is Danny', 'get_person'],
  ])('%s finds Daniel Okafor', (text, tool) => {
    const r = run(text);
    expect(toolOf(r)).toBe(tool);
    expect(inputOf(r)).toMatchObject({ personId: 'p3' });
  });

  it('an everyday word is not taken for a nickname: "will" never finds Willa', () => {
    const r = run('I will write to Priya Costa', {
      people: [...PEOPLE, person('p12', 'William', 'Ng', 'Ramp')],
    });
    expect(inputOf(r)).not.toMatchObject({ personId: 'p12' });
  });
});

describe('thank-yous write the draft at once (CA-6)', () => {
  it.each([
    'thank you note to Lena',
    'thank you to Lena',
    'a thank-you for Lena',
    'write Lena a thank you',
    'Thank you note to lena novak',
  ])('%s drafts the thank-you to Lena with no extra tap', (text) => {
    const r = run(text);
    expect(toolOf(r)).toBe('create_draft');
    expect(inputOf(r)).toMatchObject({ personId: 'p4', kind: 'thank_you' });
  });

  it('"Draft a thank-you." with a thank-you owed drafts it to that person', () => {
    const r = run('Draft a thank-you.', { owedThanks: [{ personId: 'p4', name: 'Lena Novak' }] });
    expect(toolOf(r)).toBe('create_draft');
    expect(inputOf(r)).toMatchObject({ personId: 'p4', kind: 'thank_you' });
    expect(textOf(r)).toBe('Here is your thank-you to Lena.');
  });

  it('says who else is waiting for a thank-you', () => {
    const r = run('who should I thank', {
      owedThanks: [
        { personId: 'p4', name: 'Lena Novak' },
        { personId: 'p5', name: 'Ethan Park' },
      ],
    });
    expect(toolOf(r)).toBe('create_draft');
    expect(textOf(r)).toBe('Lena first. Ethan is waiting for a thank-you too.');
  });

  it('with nobody owed it says so and asks who to thank', () => {
    expect(textOf(run('write a thank you'))).toMatch(
      /^Nobody is waiting on a thank-you from you right now\./,
    );
  });

  it('"send the thank you to Priya" sends the draft that exists, never a second one', () => {
    const r = run('send the thank you to Priya Hassan', {
      drafts: [{ id: 'out_1', personId: 'p1', status: 'draft', kind: 'thank_you' }],
    });
    expect(toolOf(r)).toBe('send_draft');
    expect(inputOf(r)).toMatchObject({ draftId: 'out_1' });
  });

  it('an unknown name keeps the case it was typed in', () => {
    expect(textOf(run('draft a thank you to Zed'))).toMatch(/could not find anyone called "Zed"/);
  });

  it('"thank you for your help" is small talk, never a note to "your help"', () => {
    const r = run('thank you for your help');
    expect(toolOf(r)).not.toBe('create_draft');
    expect(textOf(r)).not.toMatch(/could not find anyone/);
  });
});

describe('reminders become a task with a day, never a bare "Got it." (CA-5)', () => {
  it('"remind me to follow up with Daniel on Monday" saves a reminder for Daniel', () => {
    const r = run('remind me to follow up with Daniel on Monday');
    expect(toolOf(r)).toBe('add_reminder');
    expect(inputOf(r)).toMatchObject({
      personId: 'p3',
      when: expect.stringMatching(/Monday/),
      text: 'follow up with Daniel',
    });
  });

  it('"remind me in 3 days to email Priya Hassan" keeps the day as said', () => {
    const r = run('remind me in 3 days to email Priya Hassan');
    expect(toolOf(r)).toBe('add_reminder');
    expect(inputOf(r)).toMatchObject({ personId: 'p1', when: 'in 3 days' });
  });

  it('without a day it asks for one', () => {
    const r = run('remind me to follow up');
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/^When should I remind you\?/);
  });

  it('"remind me about this in 3 days" stays a snooze of the card on screen', () => {
    expect(toolOf(run('remind me about this in 3 days'))).not.toBe('add_reminder');
  });

  it('"I have a chat with Priya Hassan on Thursday at 2pm" sets the chat time', () => {
    const r = run('I have a chat with Priya Hassan on Thursday at 2pm');
    expect(toolOf(r)).toBe('schedule_chat');
    expect(inputOf(r)).toMatchObject({ personId: 'p1' });
  });

  it('"I have a chat with Priya Hassan" asks when', () => {
    expect(textOf(run('I have a chat with Priya Hassan'))).toMatch(/^When is the chat with Priya\?/);
  });
});

describe('groups: everyone, all my follow-ups, everyone I owe a reply (CA-8)', () => {
  const met = [
    { personId: 'p4', name: 'Lena Novak' },
    { personId: 'p5', name: 'Ethan Park' },
  ];
  it('"write to everyone I met this week" drafts to the people met this week', () => {
    const r = run('write to everyone I met this week', { metThisWeek: met });
    expect(toolOf(r)).toBe('create_drafts');
    expect(inputOf(r)).toMatchObject({ personIds: ['p4', 'p5'] });
  });

  it('with nobody met this week it says so', () => {
    expect(textOf(run('write to everyone I met this week'))).toMatch(/not had a chat this week/);
  });

  it('"draft all my follow-ups" uses the follow-ups waiting, ten at most (the card folds them)', () => {
    const many = PEOPLE.slice(0, 8).map((p) => ({ personId: p.id, name: p.displayName }));
    const r = run('draft all my follow-ups', { followUps: many });
    expect(toolOf(r)).toBe('create_drafts');
    expect((inputOf(r)!.personIds as string[]).length).toBe(8);
    expect(textOf(r)).toBe('');
    const more = [...PEOPLE, ...PEOPLE]
      .slice(0, 12)
      .map((p, i) => ({ personId: `${p.id}_${i}`, name: p.displayName }));
    const r2 = run('draft all my follow-ups', { followUps: more });
    expect((inputOf(r2)!.personIds as string[]).length).toBe(10);
    expect(textOf(r2)).toBe('Follow-ups waiting: 12 people. Writing to the first 10.');
  });

  it.each([
    'write to everyone who went quiet',
    "bump everyone who hasn't replied",
    'send a follow up to all my pending chats',
    'follow up with everyone I emailed last week',
  ])('"%s" drafts to the chats waiting on an answer', (say) => {
    const two = PEOPLE.slice(2, 4).map((p) => ({ personId: p.id, name: p.displayName }));
    const r = run(say, { followUps: two });
    expect(toolOf(r)).toBe('create_drafts');
    expect(inputOf(r)!.personIds).toEqual(['p3', 'p4']);
  });

  it('"reply to everyone I owe a reply" drafts replies to the people waiting', () => {
    const r = run('reply to everyone I owe a reply', {
      replyWaiting: [
        { personId: 'p6', name: 'Omar Haddad', when: 'today' },
        { personId: 'p7', name: 'Caleb Weber', when: 'today' },
      ],
    });
    expect(toolOf(r)).toBe('create_drafts');
    expect(inputOf(r)).toMatchObject({ personIds: ['p6', 'p7'], kind: 'reply' });
  });

  it('one person in the group gets a single draft, said plainly', () => {
    const r = run('draft all my follow-ups', { followUps: [{ personId: 'p6', name: 'Omar Haddad' }] });
    expect(toolOf(r)).toBe('create_draft');
    expect(textOf(r)).toBe('Follow-ups waiting: only Omar.');
  });
});

describe('pasted or long text never guesses a person (CA-12)', () => {
  const POST =
    'Here is a job post: Write design docs, scope projects, ship features across the stack and mentor interns. You will work with product managers and designers to build the next generation of payments tools. Requirements: 3 years of experience, strong communication.';

  it('says the simple rules only read short commands, and offers a note', () => {
    const r = run(POST);
    expect(r.kind).toBe('refuse');
    expect(textOf(r)).toMatch(/long message/);
    expect(textOf(r)).toMatch(/start it with "note:"/);
    expect(textOf(r)).not.toMatch(/When is the chat|What should we do about/);
  });

  it('does the same right after "write to Priya", whoever is in focus', () => {
    const r = run(POST, { thread: { focus: ref('p1') } });
    expect(r.kind).toBe('refuse');
  });

  it('a long line that starts like a command is not "someone called scope projects"', () => {
    const r = run(
      'Write design docs, scope projects, ship features across the stack and mentor interns. You will work with product managers and designers to build the next generation of payments tools.',
    );
    expect(textOf(r)).not.toMatch(/could not find anyone called/);
  });

  it('a note typed with "note:" is still kept', () => {
    const r = run('note about Lena: she works on payments and offered to refer me to the recruiter');
    expect(toolOf(r)).toBe('add_note');
  });
});

describe('"the first one", "yes do it" and "undo that" (CA-15, CA-16)', () => {
  it('"the first one" after "write to Priya" keeps the writing intent', () => {
    const r = run('the first one', {
      thread: {
        list: [ref('p1'), ref('p2')],
        listIsNewest: true,
        said: 'write to Priya',
      },
    });
    expect(toolOf(r)).toBe('create_draft');
    expect(inputOf(r)).toMatchObject({ personId: 'p1' });
  });

  it('"write to Priya" with two Priyas asks which one, from the people search (every Priya listed there)', () => {
    const r = run('write to Priya');
    expect(toolOf(r)).toBe('search_people');
    expect(inputOf(r)).toMatchObject({ query: 'Priya' });
    expect(textOf(r)).toBe('Which Priya?');
  });

  it('"yes do it" with nothing pending says there is nothing to confirm', () => {
    const r = run('yes do it');
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/^There is nothing to confirm right now\./);
  });

  it('"no, the other one" with nothing to switch says so', () => {
    expect(textOf(run('no, the other one'))).toMatch(/nothing to switch/);
  });

  it('a bare "ok" is still small talk, not a confirmation', () => {
    expect(textOf(run('ok'))).not.toMatch(/nothing to confirm/);
  });

  it('"undo that" with nothing done says "Nothing to undo."', () => {
    expect(textOf(run('undo that'))).toBe('Nothing to undo.');
  });
});

describe('one channel, one steady voice (CA-25, CA-24, NU-24)', () => {
  it('"linkedin message to Lena" keeps the channel', () => {
    const r = run('linkedin message to Lena Novak');
    expect(toolOf(r)).toBe('create_draft');
    expect(inputOf(r)).toMatchObject({ personId: 'p4', channel: 'linkedin' });
  });

  it('"email to Lena" asks for the email channel', () => {
    expect(inputOf(run('email to Lena Novak'))).toMatchObject({ channel: 'email' });
  });

  it.each(['hey', 'yo', 'wsp', 'thanks', 'ok', 'good morning', 'who are you', 'gm'])(
    '"%s" gets a reply that starts with a capital letter',
    (text) => {
      expect(textOf(run(text))).toMatch(/^[A-Z\d]/);
    },
  );

  it('"what can you do" gives examples to type', () => {
    expect(textOf(run('what can you do'))).toMatch(/Try typing "/);
  });

  it('"who are you" and "are you an AI" never claim an AI that is off', () => {
    for (const text of ['who are you', 'are you a bot', 'are you an ai', 'are you chatgpt']) {
      const said = textOf(run(text));
      expect(said, text).toMatch(/not using (?:any )?AI|simple rules/i);
      expect(said, text).not.toMatch(/\b(?:I'm|I am) (?:an )?AI\b|the AI (?:in|inside|built into) Orbit/);
    }
  });

  it('an unknown message lists three things to try, "Add a person" first on an empty account', () => {
    const r = run('flibbertigibbet quux', { people: [], companies: [] });
    expect(toolOf(r)).toBe('offer_choices');
    expect((inputOf(r)!.options as { label: string }[]).map((o) => o.label)).toEqual([
      'Add a person',
      'Import connections',
      'Write a message',
    ]);
  });
});

describe('what is waiting on me, and a word it does not know (CA-4)', () => {
  it('"what is waiting on me" goes to the drafts and the people waiting, not a glossary', () => {
    const r = run('what is waiting on me', {
      drafts: [{ id: 'd1', personId: 'p1', status: 'draft', kind: 'thank_you' }],
    });
    expect(toolOf(r)).toBe('list_drafts');
    expect(textOf(r)).toBe('Nobody is waiting on a reply from you. One draft is ready to look at.');
  });

  it('an unknown "what is X" says it does not know, never the glossary snippet of other words', () => {
    expect(textOf(run('what is a flibbertigibbet'))).toMatch(/I don't know "flibbertigibbet" yet/);
  });

  it('a word it does define still gets its answer', () => {
    expect(textOf(run('what is a superday'))).not.toMatch(/I don't know/);
  });
});

describe('adding someone by hand, then where you met (NU-3, NU-4, NU-5)', () => {
  it('"add Jordan Lee at Figma" adds at once: no email or link needed', () => {
    const r = run('add Jordan Lee at Figma');
    expect(toolOf(r)).toBe('add_person');
    expect(inputOf(r)).toMatchObject({ name: 'Jordan Lee', company: 'Figma' });
  });

  it('"add to people and draft a message to each of: A and B" is the card own phrase, never a person called "To People"', () => {
    const r = run('Add to People and draft a message to each of: Lena Novak and Omar Haddad');
    expect(toolOf(r)).toBe('create_drafts');
    expect(inputOf(r)).toMatchObject({ personIds: ['p4', 'p6'] });
  });

  it('the answer to "Where did you meet Jordan?" is saved as the first note, and starts no chat', () => {
    const r = run('at the career fair', { thread: { justAdded: { id: 'p9', name: 'Jordan Fischer' } } });
    expect(toolOf(r)).toBe('add_note');
    expect(inputOf(r)).toMatchObject({
      personId: 'p9',
      text: 'Met at the career fair',
      talked: false,
    });
  });

  it('"we met at the career fair" drops the "we met"', () => {
    const r = run('we met at the career fair', {
      thread: { justAdded: { id: 'p9', name: 'Jordan Fischer' } },
    });
    expect(inputOf(r)).toMatchObject({ text: 'Met at the career fair' });
  });

  it('"skip" leaves it', () => {
    const r = run('skip', { thread: { justAdded: { id: 'p9', name: 'Jordan Fischer' } } });
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/^Okay\. Jordan is saved\./);
  });

  it('a first name that fits two people asks "Which Jordan?" with name and company, for a note and for a draft', () => {
    for (const text of [
      'add a note for Jordan: likes climbing',
      'write to Jordan',
      'schedule coffee with Jordan',
    ]) {
      const r = run(text);
      const said = textOf(r);
      expect(said, text).toMatch(/Which Jordan\?/);
    }
  });
});

describe('buttons typed work like the buttons (CA-11)', () => {
  it('"Report back to Lena Novak" drafts a report back', () => {
    const r = run('Report back to Lena Novak');
    expect(toolOf(r)).toBe('create_draft');
    expect(inputOf(r)).toMatchObject({ personId: 'p4', kind: 'report_back' });
  });

  it('"Where my chats stand" shows the pipeline', () => {
    expect(toolOf(run('Where my chats stand'))).toBe('list_pipeline');
  });

  it('"Propose times to Lena Novak" drafts a scheduling message', () => {
    const r = run('Propose times to Lena Novak');
    expect(toolOf(r)).toBe('create_draft');
    expect(inputOf(r)).toMatchObject({ personId: 'p4', kind: 'schedule' });
  });

  it('"Find a route to a company" asks which company with real choices', () => {
    const r = run('Find a route to a company', {
      targets: [
        { id: 'tc1', name: 'Stripe', priority: 1 },
        { id: 'tc2', name: 'Ramp', priority: 2 },
      ],
    });
    expect(toolOf(r)).toBe('offer_choices');
    expect(textOf(r)).toMatch(/^Which company\?/);
  });

  it('every chip the app offers, typed as its label or as what it says for you, does what the chip does', () => {
    for (const chip of [...CHIPS, ...STARTER_MESSAGE_CHIPS]) {
      for (const said of [chip.label, chip.asUser]) {
        const r = run(said);
        // never the shrug the router gives to words it did not read
        expect(textOf(r), said).not.toMatch(/^Got it\.?$/);
        expect(textOf(r), said).not.toMatch(/did not follow|didn't follow/i);
        // a chip that runs a tool with no condition runs the same tool when typed
        // (the thank-you chip picks its target from the data when pressed, and the route chip asks which company)
        if (
          ['list_pipeline', 'get_today_brief', 'open_page'].includes(chip.tool) &&
          !['route', 'thank-you'].includes(chip.id)
        ) {
          expect(toolOf(r), said).toBe(chip.tool);
          if (chip.id !== 'prep') expect(inputOf(r), said).toEqual(chip.input);
        }
      }
    }
  });

  it('"Bring in my LinkedIn" (the first chip of an empty account) opens the import', () => {
    const r = run('Bring in my LinkedIn');
    expect(toolOf(r)).toBe('show_setup');
    expect(inputOf(r)).toEqual({ what: 'linkedin' });
  });
});

describe('changes to a draft on screen (CA-14)', () => {
  const shown = {
    thread: {
      focus: ref('p4'),
      lastKind: 'draft',
      drafts: [
        {
          id: 'out_1',
          personId: 'p4',
          name: 'Lena Novak',
          status: 'draft',
          body: 'Hi Lena, thank you for making time.',
        },
      ],
    },
  } as Partial<RouterContext>;

  it.each([
    'make it less formal',
    'make it more casual',
    'make it longer',
    'warmer',
    'more direct',
    'add a line about my marketplace project',
    'rewrite it',
  ])('"%s" says once that a rewrite needs the AI, with a button to its setting', (text) => {
    const r = run(text, shown);
    expect(toolOf(r)).toBe('open_page');
    expect(inputOf(r)).toEqual({ page: 'settings', setting: 'claude' });
    expect(textOf(r)).toMatch(/^Rewriting a message needs the AI, which is off in this copy of Orbit\./);
  });

  it.each([
    'add a note about Lena: she likes climbing',
    'add a note about Daniel: he likes climbing',
    'note: Lena likes climbing',
    'note that Lena likes climbing',
    'add a quick note about Lena, she likes jazz',
    'save a note on Lena: she is applying to Stripe',
    'Add a note: Lena likes rock climbing',
  ])('"%s" is a note even with a draft card open (V-9)', (text) => {
    const r = run(text, shown);
    expect(toolOf(r), text).toBe('add_note');
    expect(textOf(r)).not.toMatch(/needs the AI|Rewriting/);
  });

  it('a note about Dan goes to Dan, not to the person whose draft is open', () => {
    const r = run('add a note about Dan: he likes climbing', shown);
    expect(toolOf(r)).toBe('add_note');
    expect(inputOf(r)).toMatchObject({ personId: 'p3' });
  });

  it('"add a line about ..." and "make it shorter" are still edits of the draft', () => {
    expect(toolOf(run('add a line about my marketplace project', shown))).toBe('open_page');
  });

  it('"warmer" with no draft on screen is still the tone setting, not a rewrite', () => {
    expect(toolOf(run('warmer'))).not.toBe('open_page');
  });

  it('"make my messages warmer" stays the tone setting even with a draft on screen', () => {
    expect(toolOf(run('make my messages warmer', shown))).not.toBe('open_page');
  });

  it('"add my resume" points at the draft card own Attach resume', () => {
    const r = run('add my resume', shown);
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/Press Attach resume under the message/);
  });

  it('"turn on the AI" opens the AI setting with a button', () => {
    for (const text of ['turn on the AI', 'enable the AI', 'turn the AI on']) {
      const r = run(text);
      expect(toolOf(r), text).toBe('open_page');
      expect(inputOf(r)).toEqual({ page: 'settings', setting: 'claude' });
    }
  });
});

describe('good news about a company (CA-25)', () => {
  it('"I got an interview at Stripe!" marks Stripe as interviewing and offers who to ask next', () => {
    const r = run('I got an interview at Stripe!', { targets: [{ id: 't1', name: 'Stripe' }] } as never);
    expect(toolOf(r)).toBe('manage_target_company');
    expect(inputOf(r)).toMatchObject({ action: 'set_status', targetId: 't1', status: 'interviewing' });
    expect(textOf(r)).toBe(
      "Congrats, that's big. Stripe is marked as interviewing. Next, see who you know there.",
    );
    expect(r.kind === 'tool' && r.andThen).toEqual(['Who do I know at Stripe']);
  });

  it('a company that is not a target yet is added first, and the line says so (V-16e)', () => {
    const r = run('I got an interview at Stripe!', { targets: [] });
    expect(toolOf(r)).toBe('manage_target_company');
    expect(inputOf(r)).toMatchObject({ action: 'add', names: 'Stripe' });
    expect(textOf(r)).toBe("Congrats, that's big. Stripe was not on your targets, so I added it.");
    expect(textOf(r)).not.toMatch(/marked as interviewing/);
    // then it is marked, then who they know there
    expect(r.kind === 'tool' && r.andThen).toEqual([
      'I am interviewing at Stripe',
      'Who do I know at Stripe',
    ]);
  });
});
