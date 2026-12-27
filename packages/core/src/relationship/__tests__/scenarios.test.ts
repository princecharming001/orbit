/**
 * The edge cases of plan 53 §3 that are decided without a model, one row each: what stands between two people, what
 * was asked for, and what the plan, the brief and the register make of it. All of it is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  type BriefInput,
  buildBrief,
  buildRegister,
  type DraftPlan,
  fitCheck,
  isContinuation,
  type PlanOptions,
  pickExamples,
  planDraft,
  quotesThem,
  type RelationshipBrief,
  registerText,
  relationshipText,
  type SentMessage,
  type TalkMessage,
} from '../index';

const NOW = new Date('2026-12-26T18:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
let n = 0;
type Row = [days: number, who: 'me' | 'them', text: string | null, x?: Partial<TalkMessage>];
const talk = (rows: Row[]): TalkMessage[] =>
  rows.map(([days, who, text, x]) => ({
    id: `m${++n}`,
    at: ago(days),
    out: who === 'me',
    channel: 'linkedin',
    text,
    ...x,
  }));

const CASUAL: Row[] = [
  [40, 'me', 'yo how was the hackathon'],
  [40, 'them', 'so good haha'],
  [30, 'me', 'nice lmk if u do another'],
  [29, 'them', 'bet'],
];

interface Case {
  id: string;
  what: string;
  rows: Row[];
  asked: Parameters<typeof planDraft>[0];
  o?: Partial<PlanOptions>;
  in?: Partial<BriefInput>;
  plan?: Partial<DraftPlan>;
  brief?: Partial<RelationshipBrief>;
  waits?: string[];
}

const CASES: Case[] = [
  {
    id: 'E1',
    what: 'an intro ask inside a long casual conversation is the next message, not a first one',
    rows: CASUAL,
    asked: 'intro_request',
    plan: { do: 'write', kind: 'intro_request', move: 'restart' },
    brief: { known: true, depth: 'light' },
    waits: [],
  },
  {
    id: 'E2',
    what: 'their question is answered in the message that asks',
    rows: [...CASUAL, [3, 'them', 'are you still working on the app?']],
    asked: 'intro_request',
    plan: { do: 'combine', kind: 'intro_request' },
    waits: ['are you still working on the app?'],
  },
  {
    id: 'E3',
    what: 'a last word with nothing in it to answer is not something that waits',
    rows: [...CASUAL, [2, 'them', 'sounds good']],
    asked: 'intro_request',
    plan: { do: 'write' },
    waits: [],
  },
  {
    id: 'E4',
    what: 'what the student said they would send, months ago, is picked up',
    rows: [
      [200, 'them', 'could you send me the plan?'],
      [199, 'me', "yes! i'll send you the plan this week"],
    ],
    asked: 'nurture',
    plan: { do: 'combine' },
  },
  {
    id: 'E5',
    what: "Orbit starts nothing while the student's own question is unanswered",
    rows: [...CASUAL, [4, 'me', 'are you free to talk this week?']],
    asked: 'nurture',
    o: { orbitStarted: true },
    plan: { do: 'hold' },
  },
  {
    id: 'E5',
    what: 'and a draft the student asks for is still written',
    rows: [...CASUAL, [4, 'me', 'are you free to talk this week?']],
    asked: 'intro_request',
    plan: { do: 'write' },
  },
  {
    id: 'E6',
    what: 'after a no Orbit starts nothing',
    rows: [[9, 'them', 'not interested, sorry', { replyClass: 'decline' }]],
    asked: 'nurture',
    o: { orbitStarted: true },
    plan: { do: 'skip' },
  },
  {
    id: 'E6',
    what: 'and what the student asks for carries no ask',
    rows: [[9, 'them', 'not interested, sorry', { replyClass: 'decline' }]],
    asked: 'intro_request',
    plan: { do: 'write', noAsk: true },
  },
  {
    id: 'E7',
    what: 'a LinkedIn history is known whatever channel the draft is for',
    rows: CASUAL,
    asked: 'first_touch',
    brief: { known: true, liveChannel: 'linkedin' },
  },
  {
    id: 'E9',
    what: 'only a group thread between them: strangers',
    rows: [[5, 'them', 'hi all, notes attached', { group: true }]],
    asked: 'first_touch',
    brief: { stage: 'never', known: false },
    plan: { do: 'write', move: 'first' },
  },
  {
    id: 'E10',
    what: 'met on a call, never wrote: known, and a first message',
    rows: [],
    in: { calls: [{ at: ago(10) }] },
    asked: 'first_touch',
    brief: { stage: 'never', met: true, known: true },
    plan: { move: 'first' },
  },
  {
    id: 'E12',
    what: 'they write in Spanish',
    rows: [
      [5, 'me', 'hola Marta, muchas gracias por la charla de ayer, aprendimos muchísimo contigo'],
      [4, 'them', 'gracias a ti, espero que nos veamos pronto en Madrid para seguir hablando'],
    ],
    asked: 'nurture',
    brief: { otherLanguage: true },
  },
  {
    id: 'E15',
    what: 'an out-of-office answer is not them writing back',
    rows: [
      [6, 'me', 'are you free to talk?'],
      [6, 'them', 'I am out of the office until January 4.', { replyClass: 'out_of_office' }],
    ],
    asked: 'bump',
    brief: { stage: 'reached_out', known: false },
    waits: [],
  },
  {
    id: 'E19',
    what: "Orbit's own draft waits while another to them does",
    rows: CASUAL,
    asked: 'nurture',
    o: { orbitStarted: true, otherDraft: true },
    plan: { do: 'hold' },
  },
  {
    id: 'E20',
    what: 'no ask for a call when one is booked',
    rows: CASUAL,
    in: { calls: [{ at: ago(-3) }] },
    asked: 'reengage',
    o: { ask: 'call' },
    plan: { noAsk: true },
  },
  {
    id: 'E37',
    what: 'three questions are three things to answer, in order',
    rows: [[1, 'them', 'when do you graduate? what are you looking for? have you applied anywhere yet?']],
    asked: 'reply',
    waits: ['when do you graduate?', 'what are you looking for?', 'have you applied anywhere yet?'],
  },
  {
    id: 'E38',
    what: 'they asked for a resume',
    rows: [[1, 'them', 'Can you send me your resume?']],
    asked: 'reply',
    waits: ['Can you send me your resume?'],
  },
  {
    id: 'E39',
    what: 'they offered an introduction: it is dealt with before the ask',
    rows: [...CASUAL, [1, 'them', "happy to intro you to our recruiter if that's useful"]],
    asked: 'intro_request',
    plan: { do: 'combine' },
  },
  {
    id: 'E40',
    what: 'they asked to hear back in January',
    rows: [...CASUAL, [2, 'them', 'Swamped now, ping me again in January']],
    asked: 'nurture',
    o: { orbitStarted: true },
    plan: { do: 'hold' },
  },
  {
    id: 'E53',
    what: 'someone who asked not to be written to',
    rows: CASUAL,
    in: { doNotContact: true },
    asked: 'nurture',
    o: { orbitStarted: true },
    brief: { stage: 'closed' },
    plan: { do: 'skip' },
  },
  {
    id: 'E56',
    what: 'messages without their text are counted and nothing is said about them',
    rows: [
      [20, 'me', null],
      [19, 'them', null],
    ],
    asked: 'nurture',
    brief: { known: true, conversation: [] },
  },
  {
    id: 'E63',
    what: 'a check-in written as the answer keeps the kind that was asked for',
    rows: [...CASUAL, [1, 'them', 'what are you working on now?']],
    asked: 'reengage',
    plan: { do: 'answer_first', kind: 'reply', askedKind: 'reengage' },
  },
  ...['all good, hbu?', "that's downtown, right?", 'lmk if you have any questions'].map((text) => ({
    id: 'E64',
    what: `"${text}" waits on nothing`,
    rows: [...CASUAL, [1, 'them', text] as Row],
    asked: 'intro_request' as const,
    waits: [],
    plan: { do: 'write' as const },
  })),
];

const briefOf = (rows: Row[], x: Partial<BriefInput> = {}) =>
  buildBrief({ messages: talk(rows), now: NOW, ...x });

describe('where two people stand decides what is written', () => {
  it.each(CASES)('$id: $what', (c) => {
    const b = briefOf(c.rows, c.in);
    const p = planDraft(c.asked, b, { now: NOW, first: 'Sam', ...c.o });
    if (c.brief) expect(b).toMatchObject(c.brief);
    if (c.plan) expect(p).toMatchObject(c.plan);
    if (c.waits) expect(p.addresses.map((x) => x.text)).toEqual(c.waits);
  });

  it('E1: a first message asked for, to someone they talk to, is a continuation', () => {
    expect(isContinuation('first_touch', briefOf(CASUAL))).toBe(true);
    expect(isContinuation('first_touch', briefOf([]))).toBe(false);
  });

  it('E8: two channels are one conversation, by time', () => {
    const b = briefOf([
      [3, 'them', 'see you then'],
      [9, 'me', 'emailed you the doc', { channel: 'gmail' }],
      [5, 'them', 'got it, thanks', { channel: 'gmail' }],
    ]);
    expect(b.conversation.map((m) => m.text)).toEqual([
      'emailed you the doc',
      'got it, thanks',
      'see you then',
    ]);
  });

  it('E22: what they already know about the student is listed, and saying it again is sent back', () => {
    const b = briefOf(
      [
        [20, 'me', "hey! i'm a junior at Cornell studying history"],
        [19, 'them', 'oh nice'],
      ],
      { student: { school: 'Cornell University', majors: ['history'], org: null } },
    );
    expect(b.told.join(' ')).toMatch(/school \(Cornell\).*year \(junior\)/);
    expect(relationshipText(b, 'Sam', NOW)).toContain('already knows');
    const plan = planDraft('intro_request', b, { now: NOW, first: 'Sam' });
    const body = "Hi Sam, I'm a junior at Cornell. Could you introduce me to Theo?";
    expect(fitCheck({ body }, { brief: b, plan, first: 'Sam' }).rewrite[0]).toMatch(/^stranger_line/);
  });

  it('E49: the note to pass on never carries their private words', () => {
    const theirs = ['between us the team is about to lose half its budget next quarter'];
    expect(quotesThem('I heard the team is about to lose half its budget.', theirs)).toBeTruthy();
  });

  it('E61: an answer and an ask may run to twice the usual length without a remark', () => {
    const b = briefOf([...CASUAL, [1, 'them', 'what are you working on now?']]);
    const plan = planDraft('intro_request', b, { now: NOW, first: 'Sam' });
    const r = buildRegister(
      Array.from({ length: 8 }, (_, i) => sent(i, `a message of about ten words in total here ${i}`)),
      { move: 'restart', firstName: 'Alex' },
    );
    const body = `working on a crm for students. ${'also could you intro me to theo '.repeat(2)}`;
    expect(fitCheck({ body }, { brief: b, plan, register: r, first: 'Sam' }).notes).not.toContainEqual(
      expect.stringMatching(/^Longer/),
    );
  });
});

const sent = (days: number, text: string, x: Partial<SentMessage> = {}): SentMessage => ({
  at: ago(days),
  text,
  move: 'restart',
  toThem: false,
  ...x,
});

describe('how the student writes decides how it is written', () => {
  it('E23: nothing sent yet: the style card leads', () => {
    expect(registerText(buildRegister([], { move: 'first', firstName: 'Alex' }), 'Sam')).toBe('');
  });

  it('E28: one-word messages count for the length and are never an example', () => {
    const all = ['yep', 'bet', 'ok', 'cool', 'nice one, talk then', 'sure lets do it'].map((t, i) =>
      sent(i, t, { move: 'reply' }),
    );
    const r = buildRegister(all, { move: 'reply', firstName: 'Alex' });
    expect(r.words!.p50).toBeLessThanOrEqual(3);
    expect(pickExamples(all, r).every((e) => e.text.includes(' '))).toBe(true);
  });

  it('E29 and E30: formal with one person, casual with another, whatever the other person sounds like', () => {
    const mixed = [
      ...Array.from({ length: 6 }, (_, i) => sent(i, `yo u around later ${i}`)),
      ...Array.from({ length: 6 }, (_, i) =>
        sent(10 + i, `Dear Ms. Reyes,\n\nThank you for your time on day ${i}. It helped.\n\nBest,\nAlex`, {
          toThem: true,
        }),
      ),
    ];
    const r = buildRegister(mixed, { move: 'restart', firstName: 'Alex' });
    expect(r).toMatchObject({ basis: 'person', casing: 'proper' });
    expect(r.greets).toBeGreaterThan(0.5);
    expect(r.signs).toBeGreaterThan(0.5);
  });

  it('E62: both ways to one person: no casing is asked for', () => {
    const r = buildRegister(
      Array.from({ length: 10 }, (_, i) =>
        sent(i, i % 2 ? `Sounds good to me ${i}` : `sounds good to me ${i}`, { toThem: true }),
      ),
      { move: 'restart', firstName: 'Alex' },
    );
    expect(r.casing).toBe('mixed');
    expect(registerText(r, 'Sam')).toContain('casing: either way');
  });
});
