import { describe, expect, it } from 'vitest';
import { holdsQuestion } from '../../email/nextAction';
import {
  agoWords,
  type BriefInput,
  buildBrief,
  buildRegister,
  dealsWith,
  fitCheck,
  leavesOpen,
  moveOf,
  openItems,
  openText,
  pickExamples,
  planDraft,
  promiseIn,
  quotesThem,
  registerText,
  relationshipText,
  type SentMessage,
  stampOf,
  type TalkMessage,
  tidyToRegister,
} from '../index';

const NOW = new Date('2026-12-26T18:00:00Z');
const ago = (days: number, hours = 0) =>
  new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString();
let id = 0;
const msg = (days: number, out: boolean, text: string | null, x: Partial<TalkMessage> = {}): TalkMessage => ({
  id: `m${++id}`,
  at: ago(days),
  out,
  channel: 'linkedin',
  text,
  ...x,
});
const brief = (messages: TalkMessage[], x: Partial<BriefInput> = {}) =>
  buildBrief({ messages, now: NOW, ...x });
const plan = (asked: Parameters<typeof planDraft>[0], b: ReturnType<typeof brief>, x = {}) =>
  planDraft(asked, b, { now: NOW, first: 'Sam', ...x });

describe('what counts as a question', () => {
  it('leaves out links, tag questions and closing lines', () => {
    for (const t of [
      'here you go https://cal.com/sam?month=1',
      'all good, hbu?',
      'you?',
      "that's the one downtown, right?",
      'Let me know if you have any questions.',
      'Feel free to reach out if you have any other questions!',
      'lmk how it goes',
    ])
      expect(holdsQuestion(t), t).toBe(false);
  });
  it('keeps the ones that wait on an answer', () => {
    for (const t of [
      'whats your email?',
      'Good to hear from you. Have you applied yet?',
      'curious what team you are aiming for',
      'Let me know if Thursday works for you.',
    ])
      expect(holdsQuestion(t), t).toBe(true);
  });
});

describe('open items', () => {
  it('reads a sentence that plain-text mail cut into two lines as one', () => {
    const cut = 'Hi Alex, could you please send $20 to 5550100 on Venmo whenever you\ncan? Thanks!';
    expect(leavesOpen(cut)).toEqual([
      { kind: 'request', text: 'Hi Alex, could you please send $20 to 5550100 on Venmo whenever you can?' },
    ]);
    expect(leavesOpen('hey!\nare you around tomorrow?\n\nSam')[0]!.text).toBe('are you around tomorrow?');
  });
  it('names what each message leaves for the student', () => {
    expect(leavesOpen('can you send me your resume?')[0]?.kind).toBe('request');
    expect(leavesOpen('Please send over the deck when you get a chance')[0]?.kind).toBe('request');
    expect(leavesOpen('could u help with the booth on friday?')[0]?.kind).toBe('request');
    expect(leavesOpen('Can you believe it?').some((x) => x.kind === 'request')).toBe(false);
    expect(leavesOpen('are you free thursday?')[0]?.kind).toBe('time');
    expect(leavesOpen("I'm free tomorrow after 3")[0]?.kind).toBe('time');
    expect(leavesOpen('happy to intro you to our recruiter')[0]?.kind).toBe('offer');
    expect(leavesOpen('What year are you?')[0]?.kind).toBe('question');
    expect(leavesOpen('sounds good, talk soon')).toEqual([]);
    expect(leavesOpen('Things are slammed. Ping me again in January.')[0]?.kind).toBe('later');
  });
  it('reads every message since the student last wrote, not only the newest', () => {
    const items = openItems(
      [
        msg(9, true, 'hey hows it going'),
        msg(8, false, 'what are you building?'),
        msg(7, false, 'also happy new year'),
      ],
      NOW,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      owner: 'student',
      kind: 'question',
      text: 'what are you building?',
      age: 'fresh',
    });
  });
  it('closes when the student writes again, and turns stale after three weeks', () => {
    expect(openItems([msg(5, false, 'what are you building?'), msg(4, true, 'a crm')], NOW)).toEqual([]);
    expect(openItems([msg(40, false, 'what are you building?')], NOW)[0]?.age).toBe('stale');
  });
  it('knows a promise the student never kept, and what the other person owes', () => {
    expect(promiseIn("I'll send you the deck tonight")).toContain('deck');
    expect(promiseIn("I'll let you know")).toBeUndefined();
    const items = openItems(
      [msg(6, false, 'yes send it'), msg(5, true, "will send the deck tonight. what's your email?")],
      NOW,
    );
    expect(items.map((i) => [i.owner, i.kind])).toEqual([
      ['student', 'promise'],
      ['them', 'question'],
    ]);
  });
  it('ignores group threads, automated mail and out-of-office replies', () => {
    expect(
      openItems(
        [
          msg(3, false, 'who is in for friday?', { group: true }),
          msg(3, false, 'can you confirm your address?', { automated: true }),
          msg(2, false, 'Back Jan 5. Can you email my colleague?', { replyClass: 'out_of_office' }),
        ],
        NOW,
      ),
    ).toEqual([]);
  });
});

describe('the brief', () => {
  it('tells strangers, one-way notes, live, dormant and closed apart', () => {
    expect(brief([]).stage).toBe('never');
    expect(brief([msg(4, true, 'hi there, a question')])).toMatchObject({
      stage: 'reached_out',
      known: false,
    });
    expect(brief([msg(4, false, 'saw your post')])).toMatchObject({ stage: 'they_wrote', known: true });
    const both = (d: number) => [msg(d + 1, true, 'hey'), msg(d, false, 'hey whats up')];
    expect(brief(both(10)).stage).toBe('active');
    expect(brief(both(90)).stage).toBe('dormant');
    expect(brief([...both(10), msg(1, false, 'no thanks', { replyClass: 'decline' })]).stage).toBe('closed');
    expect(brief(both(3), { doNotContact: true }).stage).toBe('closed');
  });
  it("takes the student's own word over what is on record", () => {
    expect(brief([], { mark: 'talked' })).toMatchObject({ known: true, met: true });
    expect(brief([], { talked: true }).known).toBe(true);
    expect(brief([msg(3, false, 'hi')], { mark: 'not' }).known).toBe(false);
  });
  it('keeps the newest twelve messages, oldest first, across channels', () => {
    const many = Array.from({ length: 20 }, (_, i) => msg(20 - i, i % 2 === 0, `message number ${i}`));
    const b = brief([...many, msg(0, false, 'on email now', { channel: 'gmail' })]);
    expect(b.conversation).toHaveLength(12);
    expect(b.conversation.at(-1)).toMatchObject({ channel: 'gmail', from: 'them' });
    expect(b.depth).toBe('deep');
    // the student has not written by email, so the talk still lives on LinkedIn
    expect(b.liveChannel).toBe('linkedin');
  });
  it('cuts long messages but gives their newest one more room', () => {
    const b = brief([msg(3, true, 'a '.repeat(600)), msg(2, false, 'b '.repeat(600))]);
    expect(b.conversation[0]!.text.length).toBeLessThanOrEqual(400);
    expect(b.conversation[1]!.text.length).toBeGreaterThan(400);
  });
  it('counts messages it cannot read and says nothing about them', () => {
    const b = brief([msg(3, true, 'hey'), msg(2, false, null)]);
    expect(b.counts.withoutText).toBe(1);
    expect(b.known).toBe(true);
    expect(relationshipText(b, 'Sam', NOW)).toContain('without the text');
  });
  it('knows what the student already said about themselves', () => {
    const b = brief(
      [msg(30, true, "Hi Sam, I'm a sophomore at Michigan studying economics."), msg(29, false, 'nice')],
      {
        student: { school: 'University of Michigan', majors: ['Economics'], gradYear: 2029 },
      },
    );
    expect(b.told.join(' ')).toMatch(/year \(sophomore\).*major \(Economics\)/);
  });
  it('gives both sides the same version for the same messages, and a new one when they write', () => {
    const base = [msg(5, true, 'hey'), msg(4, false, 'hey')];
    const v = brief(base).version;
    expect(brief(base.map((m) => ({ ...m, id: `x${m.id}`, at: m.at.replace('.000Z', 'Z') }))).version).toBe(
      v,
    );
    expect(brief([...base, msg(1, false, 'you there?')]).version).not.toBe(v);
    expect(brief([...base, msg(1, true, 'yes')]).version).not.toBe(v);
  });
  it('notices when they do not write to each other in English', () => {
    const es =
      'Hola, muchas gracias por escribirme ayer, espero que todo vaya bien con tus clases y con la familia, hablamos pronto';
    expect(brief([msg(2, true, es), msg(1, false, es)]).otherLanguage).toBe(true);
    expect(
      brief([msg(1, false, 'hey, how have you been? let me know when you are back in town')]).otherLanguage,
    ).toBe(false);
  });
});

const sent = (days: number, text: string, x: Partial<SentMessage> = {}): SentMessage => ({
  text,
  at: ago(days),
  move: 'follow_on',
  ...x,
});

describe('the register', () => {
  it('reads the move from the message before', () => {
    expect(moveOf(undefined, NOW)).toBe('first');
    expect(moveOf({ out: false, at: ago(1) }, NOW)).toBe('reply');
    expect(moveOf({ out: true, at: ago(1) }, NOW)).toBe('follow_on');
    expect(moveOf({ out: false, at: ago(5) }, NOW)).toBe('restart');
  });
  const mixed = [
    ...Array.from({ length: 8 }, (_, i) =>
      sent(
        i + 10,
        `Hi Dana,\n\nThank you for the time last week. I wanted to share note ${i} on the project we discussed.\n\nBest,\nAlex`,
        {
          move: 'reply',
        },
      ),
    ),
    ...Array.from({ length: 6 }, (_, i) =>
      sent(i + 1, `yo when u back number ${i}`, { move: 'reply', toThem: true }),
    ),
  ];
  it('writes to a close friend the way the student does, not the way they write to everyone', () => {
    const friend = buildRegister(mixed, { move: 'reply', firstName: 'Alex' });
    expect(friend).toMatchObject({ basis: 'person', n: 6, casing: 'lower' });
    expect(friend.signs).toBeLessThan(0.5);
    const other = buildRegister(
      mixed.map((m) => ({ ...m, toThem: false })),
      { move: 'reply', firstName: 'Alex' },
    );
    expect(other.basis).toBe('channel');
    expect(other.signs).toBeGreaterThan(0.5);
    expect(other.signoff).toBe('Best');
  });
  it('uses people of the same standing for a first message', () => {
    const firsts = [
      ...Array.from({ length: 4 }, (_, i) =>
        sent(i, `hey saw u at the club thing ${i}`, { move: 'first', standing: 'student' }),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        sent(i, `Hi there, I read your piece on payments and had one question about part ${i}.`, {
          move: 'first',
          standing: 'exec',
        }),
      ),
    ];
    expect(buildRegister(firsts, { move: 'first', firstName: 'Alex', standing: 'student' })).toMatchObject({
      basis: 'peers',
      casing: 'lower',
    });
    expect(buildRegister(firsts, { move: 'first', firstName: 'Alex', standing: 'exec' })).toMatchObject({
      basis: 'peers',
      casing: 'proper',
    });
  });
  it("does not learn from Orbit's own words, nor many times from one mass message", () => {
    const orbit =
      'Hi Sam, I read your piece on payments and would love to hear how you got into it. Would you have 15 minutes?';
    const r = buildRegister([sent(1, orbit, { orbitWrote: orbit }), sent(2, 'yo', { toThem: true })], {
      move: 'reply',
      firstName: 'Alex',
    });
    expect(r.n).toBe(1);
    const mass = Array.from({ length: 9 }, (_, i) =>
      sent(i, `Hey P${i} we are looking for people to try our new app this week and would love your help`, {
        move: 'first',
      }),
    );
    expect(buildRegister(mass, { move: 'first', firstName: 'Alex' }).basis).toBe('preset');
  });
  it('never holds anyone to the length of one message, nor to an exact one', () => {
    const long = Array(238).fill('word').join(' ');
    const one = buildRegister([sent(3, long, { toThem: true, move: 'reply' })], {
      move: 'reply',
      firstName: 'Alex',
    });
    expect(one.words).toBeUndefined();
    const same = Array.from({ length: 6 }, (_, i) =>
      sent(i + 1, Array.from({ length: 47 }, (_, k) => `w${i}x${k}`).join(' '), { move: 'first' }),
    );
    expect(buildRegister(same, { move: 'first', firstName: 'Alex' }).words).toEqual({
      p25: 33,
      p50: 47,
      p75: 61,
      p90: 71,
    });
  });
  it('says nothing with nothing to go on', () => {
    const r = buildRegister([], { move: 'first', firstName: 'Alex' });
    expect(r.basis).toBe('preset');
    expect(r.words).toBeUndefined();
    expect(registerText(r, 'Sam')).toBe('');
  });
  it('puts messages to this person first and never two that start alike', () => {
    const r = buildRegister(mixed, { move: 'reply', firstName: 'Alex' });
    const ex = pickExamples(mixed, r);
    expect(ex[0]!.toThem).toBe(true);
    const starts = ex.map((e) => e.text.toLowerCase().split(/\s+/).slice(0, 3).join(' '));
    expect(new Set(starts).size).toBe(starts.length);
    expect(ex.every((e) => e.text.split(/\s+/).length > 1)).toBe(true);
  });
});

describe('the plan', () => {
  const asked = [
    msg(3, true, 'hey hows it going'),
    msg(2, false, 'good! what are you working on these days?'),
  ];
  it('puts what they are waiting on into an intro ask', () => {
    const p = plan('intro_request', brief(asked), { ask: 'intro' });
    expect(p).toMatchObject({ do: 'combine', kind: 'intro_request', askedKind: 'intro_request' });
    expect(p.addresses[0]!.text).toContain('what are you working on');
    expect(p.reason).toMatch(/^Answers Sam's question from \w+ first$/);
    expect(openText(p, brief(asked), 'Sam', NOW)).toContain('what are you working on');
  });
  it('turns a check-in to someone who is waiting into the answer', () => {
    expect(plan('nurture', brief(asked))).toMatchObject({
      do: 'answer_first',
      kind: 'reply',
      askedKind: 'nurture',
    });
  });
  it('never answers for the student when Orbit started it', () => {
    expect(plan('nurture', brief(asked), { orbitStarted: true }).do).toBe('ask_student');
    expect(
      plan('nurture', brief([msg(2, false, 'Swamped now, ping me again in January')]), { orbitStarted: true })
        .do,
    ).toBe('hold');
    expect(plan('nurture', brief([msg(2, true, 'any time this week?')]), { orbitStarted: true }).do).toBe(
      'hold',
    );
    expect(plan('bump', brief([msg(6, true, 'any time this week?')]), { orbitStarted: true }).do).toBe(
      'write',
    );
    expect(
      plan('nurture', brief([msg(2, false, 'no', { replyClass: 'decline' })]), { orbitStarted: true }).do,
    ).toBe('skip');
  });
  it('writes without an ask after a no, or when the call it would ask for is booked', () => {
    expect(plan('outreach', brief([msg(2, false, 'no', { replyClass: 'decline' })]))).toMatchObject({
      do: 'write',
      noAsk: true,
    });
    expect(
      plan('nurture', brief([msg(20, false, 'yes')], { calls: [{ at: ago(-2) }] }), { ask: 'call' }),
    ).toMatchObject({ noAsk: true });
  });
  it('leaves the plain cases alone', () => {
    expect(plan('outreach', brief([]))).toMatchObject({
      do: 'write',
      kind: 'outreach',
      move: 'first',
      addresses: [],
    });
    expect(plan('forwardable_blurb', brief(asked))).toMatchObject({ do: 'write', addresses: [] });
    expect(plan('reply', brief(asked))).toMatchObject({ do: 'write', kind: 'reply' });
  });
  it('drops an item the student chose to leave out', () => {
    const b = brief(asked);
    expect(plan('intro_request', b, { leaveOut: new Set([b.open[0]!.messageId]) }).addresses).toEqual([]);
  });
});

describe('a yes to something they asked for', () => {
  const asked = msg(50, false, 'Can you cover $12 for the poster printing?');
  const open = (...rest: TalkMessage[]) =>
    openItems([msg(60, true, 'thanks for reading it'), asked, ...rest], NOW).map((o) => [
      o.owner,
      o.kind,
      o.text,
    ]);
  it('is a promise until it is done', () => {
    expect(open(msg(49, true, 'Yes for sure, thanks for sorting the posters.'))).toEqual([
      [
        'student',
        'promise',
        'Yes for sure, thanks for sorting the posters, to "Can you cover $12 for the poster printing?"',
      ],
    ]);
  });
  it('is not one when it went with the yes, when they have it, or when the answer was no', () => {
    expect(open(msg(49, true, 'yes just sent it'))).toEqual([]);
    expect(open(msg(49, true, 'sure'), msg(48, false, 'got it, thanks!'))).toEqual([]);
    expect(open(msg(49, true, 'i already did last week'))).toEqual([]);
    expect(open(msg(49, true, 'sure'), msg(48, false, 'thanks!'))[0]?.[1]).toBe('promise');
  });
});

describe('the clock times are told on', () => {
  const late = '2026-12-26T05:30:00Z'; // half past nine on the 25th in Los Angeles
  const at = new Date('2026-12-26T18:00:00Z');
  it("counts days by the calendar on the student's own clock", () => {
    expect(agoWords(late, at, 'America/Los_Angeles')).toBe('yesterday');
    expect(agoWords(late, at, 'UTC')).toBe('today');
    expect(stampOf(late, 'America/Los_Angeles')).toBe('2026-12-25 21:30');
    expect(stampOf('2026-12-26T08:00:00Z', 'America/Los_Angeles')).toBe('2026-12-26 00:00');
  });
  it('says the weekday they wrote on, not the one it was in London', () => {
    const b = buildBrief({
      messages: [
        { id: 'q', at: '2026-12-24T03:00:00Z', out: false, channel: 'gmail', text: 'when do you graduate?' },
      ],
      now: at,
    });
    const p = planDraft('intro_request', b, { now: at, first: 'Sam', tz: 'America/Los_Angeles' });
    expect(p.reason).toBe("Answers Sam's question from Wednesday first");
    expect(relationshipText(b, 'Sam', at, 'America/Los_Angeles')).toContain('last message: 3 days ago');
  });
});

describe('the fit check', () => {
  const b = brief([
    msg(3, true, 'hey hows it going'),
    msg(2, false, 'good! what are you working on these days?'),
  ]);
  const p = plan('intro_request', b);
  const check = (body: string, x = {}) => fitCheck({ body }, { brief: b, plan: p, first: 'Sam', ...x });
  it('sends back a stranger’s line to someone the student knows', () => {
    const r = check(
      "Hi Sam, I'm a sophomore at Michigan. I'm working on a crm. Could you introduce me to Theo?",
    );
    expect(r.rewrite.some((x) => x.startsWith('stranger_line'))).toBe(true);
    expect(check('been working on a crm for students. also could you intro me to theo?').rewrite).toEqual([]);
  });
  it('sends back a draft that skips what they asked', () => {
    expect(check('hey could you intro me to theo at ramp?').rewrite[0]).toMatch(/^skipped/);
  });
  it("takes the writer's word for how it answered, when the message bears it out", () => {
    const kai = brief([
      msg(3, true, 'random q, is ur team taking interns next summer'),
      msg(1, false, 'yeah i think so. i can tell my manager about u, what should i say'),
    ]);
    const reply = plan('reply', kai);
    const body = 'say i built coursewise, 2,300 students at tech used it';
    const on = { brief: kai, plan: reply, first: 'Kai' };
    expect(fitCheck({ body }, on).rewrite[0]).toMatch(/^skipped/);
    expect(fitCheck({ body, addressed: ['What to say: the Coursewise line'] }, on).rewrite).toEqual([]);
    // an account the message does not bear out changes nothing
    expect(
      fitCheck({ body: 'lol ok. u free friday', addressed: ['What to say: the Coursewise line'] }, on)
        .rewrite[0],
    ).toMatch(/^skipped/);
  });
  it('does not ask again for what the writer said the inputs do not hold', () => {
    const dan = brief([
      msg(5, true, 'Would you have 15 minutes for a call?'),
      msg(1, false, 'Happy to. I can do Thursday after 3pm or Friday before 10. Which works?'),
    ]);
    const on = { brief: dan, plan: plan('reply', dan), first: 'Daniel' };
    const body = 'Thank you, a call sounds good. I will confirm which of the two after I check my schedule';
    const before = fitCheck({ body }, on).rewrite.filter((x) => x.includes('Which works'));
    expect(before).toHaveLength(1);
    expect(
      fitCheck(
        { body, unanswered: ['which of Thursday after 3pm or Friday before 10 works for you'] },
        on,
      ).rewrite.filter((x) => x.includes('Which works')),
    ).toEqual([]);
  });
  it('only points at what is left out when the student said what the message says', () => {
    const r = check('hey could you intro me to theo at ramp?', { told: true });
    expect(r.rewrite).toEqual([]);
    expect(r.notes[0]).toBe('Does not answer Sam: "what are you working on these days?"');
  });
  it('sends back a familiar line to a stranger', () => {
    const s = brief([]);
    const r = fitCheck(
      { body: 'Hi Sam, great catching up last week.' },
      { brief: s, plan: plan('outreach', s), first: 'Sam' },
    );
    expect(r.rewrite[0]).toMatch(/^familiar_line/);
  });
  it('knows an answer when it sees one', () => {
    const item = (kind: 'time' | 'offer' | 'question', text: string) => ({
      owner: 'student' as const,
      kind,
      text,
      messageId: 'x',
      at: ago(1),
      age: 'fresh' as const,
    });
    expect(dealsWith('thursday at 4 works', item('time', 'are you free later this week?'))).toBe(true);
    expect(dealsWith('that would be great', item('offer', 'happy to intro you to our recruiter'))).toBe(true);
    const pay = { ...item('question', 'could you send $65 for the essay?'), kind: 'request' as const };
    expect(dealsWith('wait $65? thought it was less', pay)).toBe(true);
    expect(dealsWith('how was your weekend', pay)).toBe(false);
    expect(dealsWith('yep np, will get that to u', pay)).toBe(true);
    expect(dealsWith('Hope finals went well.', item('question', 'have you applied yet?'))).toBe(false);
  });
  it('notes a draft that runs far past their usual length, and one that repeats itself', () => {
    const r = buildRegister(
      Array.from({ length: 8 }, (_, i) =>
        sent(i, `sounds good see u then ${i}`, { move: 'reply', toThem: true }),
      ),
      {
        move: 'reply',
        firstName: 'Alex',
      },
    );
    const long = check(`working on a crm. ${'here is another line about it that goes on. '.repeat(12)}`, {
      register: r,
    });
    expect(long.notes[0]).toBe('Longer than you usually write to Sam');
    const said = 'i am helping students keep track of everyone they meet';
    const b2 = brief([msg(3, true, said), msg(2, false, 'cool')]);
    expect(
      fitCheck({ body: `${said}.` }, { brief: b2, plan: plan('nurture', b2), first: 'Sam' }).notes[0],
    ).toMatch(/Repeats/);
  });
});

describe('tidying to the register', () => {
  const casual = buildRegister(
    Array.from({ length: 8 }, (_, i) =>
      sent(i, `sounds good see u then ${i}`, { move: 'reply', toThem: true }),
    ),
    {
      move: 'reply',
      firstName: 'Alex',
    },
  );
  it('takes off the greeting and sign-off they never use with someone', () => {
    expect(
      tidyToRegister('Hey Sam,\n\nthursday works. see you then\n\nBest,\nAlex', casual, {
        channel: 'linkedin',
        firstName: 'Alex',
      }),
    ).toBe('thursday works. see you then');
    expect(tidyToRegister('thursday works\nAlex', casual, { channel: 'linkedin', firstName: 'Alex' })).toBe(
      'thursday works',
    );
  });
  it('leaves an email alone unless the habit is with this person', () => {
    const channel = { ...casual, basis: 'channel' as const };
    const body = 'Hi Sam,\n\nThursday works.\n\nBest,\nAlex';
    expect(tidyToRegister(body, channel, { channel: 'gmail', firstName: 'Alex' })).toBe(body);
  });
  it('finds their private words in a note that will be forwarded', () => {
    const theirs = ['honestly our recruiting budget got cut last month so dont tell anyone'];
    expect(quotesThem('Alex heard that your recruiting budget got cut last month.', theirs)).toBeTruthy();
    expect(quotesThem('Alex is a sophomore building a tool for students.', theirs)).toBeUndefined();
  });
});
