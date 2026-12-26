import type {
  CalendarEvent,
  CoffeeChat,
  EmailMessage,
  MeetingNote,
  Person,
  PersonFact,
  Suggestion,
} from '@orbit/core';
import { describe, expect, it } from 'vitest';
import { afterText, callWhen, chatBrief, clockOf, rowWhen, timeWords, upcomingChats } from './chatsView';

const TZ = 'America/Detroit';
// Tuesday Oct 20 2026, 1 pm in Detroit
const NOW = new Date('2026-10-20T17:00:00Z');
const H = 3_600_000;

const person = (id: string, name: string): Person =>
  ({
    id,
    userId: 'u',
    displayName: name,
    firstName: name.split(' ')[0]!,
    lastName: name.split(' ')[1] ?? '',
    nameNormalized: name.toLowerCase(),
    emails: [],
    relationshipType: 'unknown',
    strength: 0.4,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: '',
    updatedAt: '',
  }) as Person;
const chat = (id: string, personId: string, stage: CoffeeChat['stage'], extra: Partial<CoffeeChat> = {}) =>
  ({
    id,
    userId: 'u',
    personId,
    stage,
    stageEnteredAt: '',
    source: 'manual',
    goalTags: [],
    bumpCount: 0,
    priority: 2,
    createdAt: '',
    updatedAt: '',
    ...extra,
  }) as CoffeeChat;
const event = (id: string, start: Date, mins: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  userId: 'u',
  externalEventId: id,
  startAt: start.toISOString(),
  endAt: new Date(start.getTime() + mins * 60_000).toISOString(),
  status: 'confirmed',
  attendees: [],
  attendeePersonIds: [],
  isCoffeeChat: true,
  ...extra,
});

const dana = person('p_dana', 'Dana Lee');
const jay = person('p_jay', 'Jay Park');
const sam = person('p_sam', 'Sam Diaz');
const lee = person('p_lee', 'Lee Wong');

describe('the chats view (plan 23 §4.4)', () => {
  const base = {
    people: [dana, jay, sam, lee],
    notes: [] as MeetingNote[],
    facts: [] as PersonFact[],
    suggestions: [] as Suggestion[],
  };

  it('groups by day in the student zone: an 11:30 pm chat stays on its day', () => {
    // 11:30 pm Detroit on Oct 20 is 03:30 UTC on Oct 21
    const late = event('e_late', new Date('2026-10-21T03:30:00Z'), 30, { attendeePersonIds: [dana.id] });
    const tomorrow = event('e_tom', new Date('2026-10-21T19:00:00Z'), 30, { attendeePersonIds: [jay.id] });
    const v = upcomingChats({ ...base, events: [tomorrow, late], chats: [] }, NOW, TZ);
    expect(v.days.map((d) => d.label)).toEqual(['Today', 'Tomorrow']);
    expect(v.days[0]!.rows[0]!.person.id).toBe(dana.id);
    expect(v.todayCount).toBe(1);
    expect(clockOf(late.startAt, TZ)).toBe('11:30 pm');
  });

  it('lists chats agreed to with no time yet, and hides cancelled events', () => {
    const cancelled = event('e_x', new Date(NOW.getTime() + 2 * H), 30, {
      attendeePersonIds: [sam.id],
      status: 'cancelled',
    });
    const v = upcomingChats(
      { ...base, events: [cancelled], chats: [chat('c_sam', sam.id, 'scheduling')] },
      NOW,
      TZ,
    );
    expect(v.days).toEqual([]);
    expect(v.noTime.map((r) => r.person.id)).toEqual([sam.id]);
  });

  it('says what came back, in each of its four forms', () => {
    const ended = (id: string, p: Person, hoursAgo: number) =>
      event(id, new Date(NOW.getTime() - hoursAgo * H - 30 * 60_000), 30, { attendeePersonIds: [p.id] });
    const eDana = ended('e1', dana, 0.5);
    const eJay = ended('e2', jay, 0.5);
    const eSam = ended('e3', sam, 3);
    const eLee = ended('e4', lee, 1);
    const note = {
      id: 'n1',
      userId: 'u',
      source: 'fathom',
      occurredAt: eDana.startAt,
      rawText: '',
      attendees: [],
      personIds: [dana.id],
      calendarEventId: eDana.id,
      matchStatus: 'auto',
      createdAt: NOW.toISOString(),
    } as MeetingNote;
    const fact = (id: string) =>
      ({
        id,
        userId: 'u',
        personId: dana.id,
        type: 'background',
        text: 'x',
        sourceTable: 'notes',
        sourceId: 'n1',
        confidence: 0.9,
        createdAt: '',
      }) as PersonFact;
    const thanks = { id: 's1', kind: 'thank_you', status: 'pending', personId: dana.id } as Suggestion;
    const input = {
      ...base,
      events: [eDana, eJay, eSam],
      chats: [],
      notes: [note],
      facts: [fact('f1'), fact('f2'), fact('f3')],
      suggestions: [thanks],
      notetaker: 'Fathom',
    };
    const v = upcomingChats(input, NOW, TZ);
    const by = (id: string) => v.justHappened.find((r) => r.person.id === id)!.after!;
    expect(afterText(by(dana.id))).toBe('Notes in · 3 facts · Thank-you ready');
    expect(afterText(by(jay.id))).toBe("Waiting for Fathom's notes");
    expect(afterText(by(sam.id))).toBe('Fathom has no recording of this chat');
    const none = upcomingChats({ ...base, events: [eLee], chats: [] }, NOW, TZ);
    expect(afterText(none.justHappened[0]!.after!)).toBe('No notetaker');
    for (const r of v.justHappened) expect(afterText(r.after!)).not.toMatch(/[–—]/);
  });

  it('F-7: a note added after the first one makes the facts go up, the way the About tab does, never back to 1', () => {
    const e = event('e_f7', new Date(NOW.getTime() - 3 * H), 30, { attendeePersonIds: [dana.id] });
    const note = (id: string, at: string) =>
      ({
        id,
        userId: 'u',
        source: 'fathom',
        occurredAt: e.startAt,
        rawText: '',
        attendees: [],
        personIds: [dana.id],
        calendarEventId: e.id,
        matchStatus: 'auto',
        createdAt: at,
      }) as MeetingNote;
    const fact = (id: string, over: Partial<PersonFact> = {}) =>
      ({
        id,
        userId: 'u',
        personId: dana.id,
        type: 'background',
        text: id,
        sourceTable: 'notes',
        sourceId: 'n_first',
        confidence: 0.9,
        createdAt: '',
        ...over,
      }) as PersonFact;
    const first = [1, 2, 3, 4, 5].map((n) => fact(`a${n}`));
    const textOf = (facts: PersonFact[], notes: MeetingNote[]) =>
      afterText(
        upcomingChats({ ...base, events: [e], chats: [], notes, facts, notetaker: 'Fathom' }, NOW, TZ)
          .justHappened[0]!.after!,
      );
    expect(textOf(first, [note('n_first', '2026-10-20T14:00:00Z')])).toBe('Notes in · 5 facts');
    // a second note on the same call, with one more fact: 6 (the newest note alone said 1)
    const both = [...first, fact('b1', { sourceId: 'n_second' })];
    const notes = [note('n_first', '2026-10-20T14:00:00Z'), note('n_second', '2026-10-20T16:00:00Z')];
    expect(textOf(both, notes)).toBe('Notes in · 6 facts');
    // what research wrote, and what the student deleted, are not facts here or on the About tab
    const noise = [
      ...both,
      fact('r1', { sourceTable: 'dossiers', sourceId: 'n_second' }),
      fact('d1', { sourceId: 'n_second', deletedAt: '2026-10-20T16:30:00Z' }),
    ];
    expect(textOf(noise, notes)).toBe('Notes in · 6 facts');
    // a fact of someone else's is not Dana's
    expect(textOf([...both, fact('o1', { personId: 'p_other' })], notes)).toBe('Notes in · 6 facts');
  });

  it('the disclosure has the goal and ask, the last thing they said, one fact', () => {
    const e = event('e5', new Date(NOW.getTime() + 2 * H), 30, {
      attendeePersonIds: [dana.id],
      conferenceUrl: 'https://meet.example/abc',
    });
    const v = upcomingChats(
      {
        ...base,
        events: [e],
        chats: [
          chat('c_dana', dana.id, 'scheduled', {
            prepQuestions: ['How do teams pick projects?'],
            scheduledEventId: 'e5',
          }),
        ],
        facts: [
          {
            id: 'f',
            userId: 'u',
            personId: dana.id,
            type: 'role_detail',
            text: 'leads the payments API team',
            sourceTable: 'notes',
            sourceId: 'x',
            confidence: 0.9,
            createdAt: '',
          } as PersonFact,
        ],
        messages: [
          {
            id: 'm',
            userId: 'u',
            threadId: 't',
            externalMessageId: 'x',
            direction: 'inbound',
            fromEmail: 'd@x',
            fromPersonId: dana.id,
            toEmails: [],
            ccEmails: [],
            sentAt: NOW.toISOString(),
            bodyText: 'Sure, next week works. Talk soon.',
            headers: {},
            isAutomated: false,
          },
        ],
      },
      NOW,
      TZ,
    );
    const r = v.days[0]!.rows[0]!;
    expect(r.joinUrl).toBe('https://meet.example/abc');
    expect(r.lines).toEqual({
      goal: 'Ask: How do teams pick projects?',
      lastSaid: 'Sure, next week works.',
      fact: 'leads the payments API team',
    });
    expect(v.next?.key).toBe('e5');
  });
});

describe('a chat agreed to with no time set reads the same card Drafts shows (audit PP-03)', () => {
  const card = (kind: Suggestion['kind'], extra: Partial<Suggestion> = {}) =>
    ({
      id: `s_${kind}`,
      userId: 'u',
      kind,
      personId: dana.id,
      chatId: 'c1',
      priorityScore: 50,
      reasonText: '',
      signals: {},
      payload: {},
      status: 'pending',
      createdAt: NOW.toISOString(),
      ...extra,
    }) as Suggestion;
  const input = (suggestions: Suggestion[]) => ({
    events: [],
    chats: [chat('c1', dana.id, 'scheduling')],
    people: [dana],
    notes: [] as MeetingNote[],
    facts: [] as PersonFact[],
    suggestions,
  });

  it('names the time they suggested and points at the existing card', () => {
    // Thursday Oct 22, 2 pm in Detroit
    const startIso = '2026-10-22T18:00:00.000Z';
    const v = upcomingChats(
      input([card('schedule_confirm', { payload: { time: { startIso, raw: 'Thursday at 2pm' } } })]),
      NOW,
      TZ,
    );
    expect(v.noTime).toHaveLength(1);
    expect(v.noTime[0]!.timeCard).toEqual({
      id: 's_schedule_confirm',
      kind: 'schedule_confirm',
      startIso,
      label: 'Thursday 2pm',
    });
  });

  it('times to propose point at that card; a time already past is not offered; no card, no timeCard', () => {
    expect(upcomingChats(input([card('schedule_propose')]), NOW, TZ).noTime[0]!.timeCard).toMatchObject({
      id: 's_schedule_propose',
      kind: 'schedule_propose',
    });
    const past = upcomingChats(
      input([
        card('schedule_confirm', { payload: { time: { startIso: '2026-10-19T18:00:00.000Z', raw: 'x' } } }),
      ]),
      NOW,
      TZ,
    );
    expect(past.noTime[0]!.timeCard).toBeUndefined();
    expect(upcomingChats(input([]), NOW, TZ).noTime[0]!.timeCard).toBeUndefined();
  });

  it('says a time the way a student would', () => {
    expect(timeWords('2026-10-22T18:00:00.000Z', TZ)).toBe('Thursday 2pm');
    expect(timeWords('2026-10-22T18:30:00.000Z', TZ)).toBe('Thursday 2:30pm');
    expect(timeWords('2026-10-22T16:00:00.000Z', TZ)).toBe('Thursday 12pm');
  });
});

describe('the open call', () => {
  const fact = (text: string, extra: Partial<PersonFact> = {}) =>
    ({
      id: text,
      userId: 'u',
      personId: dana.id,
      type: 'hook',
      text,
      sourceTable: 'notes',
      sourceId: 'n_old',
      confidence: 0.8,
      createdAt: '2026-10-01T00:00:00Z',
      ...extra,
    }) as PersonFact;
  const said = (bodyText: string, sentAt = '2026-10-19T12:00:00Z') =>
    ({ fromPersonId: dana.id, direction: 'inbound', isAutomated: false, bodyText, sentAt }) as EmailMessage;
  const none = { facts: [], messages: [] };

  it('says the question picked, then the surest facts, three lines at most and none twice', () => {
    const b = chatBrief({
      person: dana,
      chat: chat('c', dana.id, 'scheduled', { prepQuestions: ['How is the team split?'] }),
      facts: [
        fact('Runs marathons', { confidence: 0.6 }),
        fact('Leads payments', { confidence: 0.9 }),
        fact('leads payments', { id: 'x', confidence: 0.7 }),
        fact('Is moving to Seattle', { confidence: 0.5 }),
        fact('dana@x.test', { type: 'contact_info', confidence: 1 }),
      ],
      messages: [],
      ask: 'never used when one is picked',
    });
    expect(b).toEqual({
      kind: 'knew',
      lines: ['Ask: How is the team split?', 'Leads payments', 'Runs marathons'],
      lastSaid: undefined,
    });
  });

  it('with nothing known, a call ahead still opens on something to say; one behind suggests nothing', () => {
    const alum = { ...dana, isAlumni: true };
    expect(
      chatBrief({ ...none, person: alum, school: 'Cornell', ask: 'What drew you to Ramp?' }).lines,
    ).toEqual(['Also went to Cornell', 'Ask: What drew you to Ramp?']);
    expect(chatBrief({ ...none, person: dana, past: true, ask: 'What drew you to Ramp?' }).lines).toEqual([]);
  });

  it('who introduced them, a target company and the job before fill what the facts leave, the question last', () => {
    const at = { ...dana, currentOrganizationRaw: 'Figma' };
    const known = { introducedBy: 'Ines Rahman', target: true, before: 'Designer at Notion' };
    expect(chatBrief({ ...none, ...known, person: at, past: true }).lines).toEqual([
      'Ines Rahman introduced you',
      'Figma is on your target list',
      'Before this: Designer at Notion',
    ]);
    expect(chatBrief({ ...none, ...known, person: at, ask: 'Why Figma?' }).lines).toEqual([
      'Ines Rahman introduced you',
      'Figma is on your target list',
      'Ask: Why Figma?',
    ]);
  });

  it('after a call, what its notes brought; without notes, what was known going in', () => {
    const facts = [fact('Offered to refer you', { sourceId: 'n_call' }), fact('Leads payments')];
    const after = chatBrief({ person: dana, facts, messages: [], past: true, noteIds: new Set(['n_call']) });
    expect(after).toMatchObject({ kind: 'learned', lines: ['Offered to refer you'] });
    expect(chatBrief({ person: dana, facts, messages: [], past: true })).toMatchObject({ kind: 'knew' });
  });

  it('their latest message without the greeting, whole sentences, never a wall of text', () => {
    const b = chatBrief({
      ...none,
      person: dana,
      messages: [
        said('Old one.', '2026-10-01T00:00:00Z'),
        said(
          `Hi Alex,\n\nHappy to chat! Does Thursday work?\n\n${'More about the role and the team. '.repeat(20)}`,
        ),
      ],
    });
    expect(b.lastSaid).toMatch(/^Happy to chat! Does Thursday work\? More about/);
    expect(b.lastSaid!.length).toBeLessThanOrEqual(220);
    expect(b.lastSaid).toMatch(/\.$/);
  });

  it('leaves their name and sign-off out from under the message', () => {
    const last = (t: string) => chatBrief({ ...none, person: dana, messages: [said(t)] }).lastSaid;
    expect(last('Does Thursday work?\n\nBest,\nDana')).toBe('Does Thursday work?');
    expect(last('Same link.\n\nDana')).toBe('Same link.');
    expect(last('Thanks')).toBe('Thanks');
  });

  it('says when, near days by name and far ones by date', () => {
    const at = (iso: string, mins = 30) =>
      callWhen({ startAt: iso, endAt: new Date(Date.parse(iso) + mins * 60_000).toISOString() }, NOW, TZ);
    expect(at('2026-10-20T18:00:00Z')).toEqual({ title: 'Today, 2:00 pm', sub: 'October 20, 30 minutes' });
    expect(at('2026-10-21T18:00:00Z', 60)).toEqual({ title: 'Tomorrow, 2:00 pm', sub: 'October 21, 1 hour' });
    expect(at('2026-10-19T18:00:00Z').title).toBe('Yesterday, 2:00 pm');
    expect(at('2026-10-23T18:00:00Z').title).toBe('Friday, 2:00 pm');
    expect(at('2026-11-10T19:00:00Z')).toEqual({ title: 'November 10, 2:00 pm', sub: 'Tuesday, 30 minutes' });
    expect(at('2025-12-10T19:00:00Z').title).toBe('December 10, 2025, 2:00 pm');
    expect(at('2026-10-20T16:45:00Z')).toEqual({ title: 'Happening now', sub: 'Until 1:15 pm' });
    expect(rowWhen('2026-10-20T18:00:00Z', NOW, TZ)).toEqual({ clock: '2:00 pm' });
    expect(rowWhen('2026-10-22T14:00:00Z', NOW, TZ)).toEqual({ day: 'Thu 22', clock: '10:00 am' });
    expect(rowWhen('2026-10-02T14:00:00Z', NOW, TZ).day).toBe('Oct 2');
  });
});
