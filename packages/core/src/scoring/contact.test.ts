import { describe, expect, it } from 'vitest';
import {
  type ContactState,
  contactAnswer,
  contactFactOf,
  contactLine,
  contactOfStages,
  contactViewOf,
  shareContact,
} from './contact';
import type { TieHistory, TieMessage } from './tieScore';

const NOW = new Date('2026-12-23T12:00:00Z');
const msg = (
  at: string,
  direction: 'in' | 'out',
  threadId = 't1',
  over: Partial<TieMessage> = {},
): TieMessage => ({
  at: `${at}T12:00:00.000Z`,
  direction,
  channel: 'email',
  threadId,
  threadParticipants: 2,
  automated: false,
  ...over,
});
const h = (
  messages: TieMessage[] = [],
  meetings: TieHistory['meetings'] = [],
): Pick<TieHistory, 'messages' | 'meetings'> => ({ messages, meetings });

const CASES: [string, ReturnType<typeof h>, ContactState, string?][] = [
  ['nothing at all', h(), 'none'],
  [
    'both wrote in one thread',
    h([msg('2026-10-03', 'out'), msg('2026-10-04', 'in')]),
    'talked',
    '2026-10-04',
  ],
  [
    'they wrote first and the student answered',
    h([msg('2026-10-03', 'in'), msg('2026-10-04', 'out')]),
    'talked',
  ],
  ['no reply', h([msg('2026-10-03', 'out')]), 'reached_out', '2026-10-03'],
  [
    'three mails, no reply',
    h([msg('2026-10-03', 'out'), msg('2026-10-09', 'out')]),
    'reached_out',
    '2026-10-09',
  ],
  ['only they wrote', h([msg('2026-10-03', 'in')]), 'they_wrote', '2026-10-03'],
  [
    'an old pitch, then the student wrote this year in a new thread',
    h([msg('2023-02-01', 'in', 'a'), msg('2026-10-03', 'out', 'b')]),
    'reached_out',
    '2026-10-03',
  ],
  [
    'they wrote back in a new thread',
    h([msg('2026-10-03', 'out', 'a'), msg('2026-10-20', 'in', 'b')]),
    'talked',
    '2026-10-20',
  ],
  [
    'an automatic reply',
    h([msg('2026-10-03', 'out'), msg('2026-10-03', 'in', 't1', { automated: true })]),
    'reached_out',
  ],
  [
    'a thread of six both wrote in',
    h([
      msg('2026-10-03', 'out', 'g', { threadParticipants: 6 }),
      msg('2026-10-04', 'in', 'g', { threadParticipants: 6 }),
    ]),
    'group',
    '2026-10-04',
  ],
  [
    'a thread of six only they wrote in',
    h([msg('2026-10-04', 'in', 'g', { threadParticipants: 6 })]),
    'none',
  ],
  [
    'a list of forty',
    h([
      msg('2026-10-03', 'out', 'g', { threadParticipants: 40 }),
      msg('2026-10-04', 'in', 'g', { threadParticipants: 40 }),
    ]),
    'none',
  ],
  ['a call', h([], [{ at: '2026-09-14T17:00:00.000Z', attendees: 2 }]), 'talked', '2026-09-14'],
  [
    'a call the student declined',
    h([], [{ at: '2026-09-14T17:00:00.000Z', attendees: 2, declined: true }]),
    'none',
  ],
  ['a meeting of six', h([], [{ at: '2026-09-14T17:00:00.000Z', attendees: 6 }]), 'group', '2026-09-14'],
  ['an all-hands', h([], [{ at: '2026-09-14T17:00:00.000Z', attendees: 60 }]), 'none'],
  ['a call next week', h([], [{ at: '2026-12-30T17:00:00.000Z', attendees: 2 }]), 'none'],
  [
    'mailed directly and in a group meeting',
    h([msg('2026-10-03', 'out')], [{ at: '2026-11-14T17:00:00.000Z', attendees: 6 }]),
    'reached_out',
  ],
  [
    'a text, which Orbit no longer reads',
    h([msg('2026-10-03', 'in', 't', { channel: 'text' as never })]),
    'none',
  ],
];

describe('contactFactOf', () => {
  it.each(CASES)('%s', (_name, hist, state, on) => {
    const f = contactFactOf(hist, NOW);
    expect(f.state).toBe(state);
    if (on) expect(f.lastAt?.slice(0, 10)).toBe(on);
    if (state === 'none') expect(f.lastAt).toBeUndefined();
  });

  it('reads a connection request as reaching out, until they write', () => {
    const requestedAt = '2026-11-01T12:00:00.000Z';
    expect(contactFactOf(h(), NOW, { requestedAt })).toEqual({
      state: 'reached_out',
      lastAt: requestedAt,
      via: 'request',
    });
    expect(contactFactOf(h([msg('2026-10-03', 'out')]), NOW, { requestedAt }).via).toBe('request');
    expect(contactFactOf(h([msg('2026-09-03', 'in')]), NOW, { requestedAt }).state).toBe('reached_out');
    expect(contactFactOf(h([msg('2026-11-03', 'in')]), NOW, { requestedAt }).state).toBe('talked');
  });

  it('counts family as talked to, with a date only when there is one', () => {
    expect(contactFactOf(h(), NOW, { close: true })).toEqual({ state: 'talked', via: 'close' });
  });
});

describe('contactOfStages', () => {
  it('takes the furthest card and nothing from an archived one', () => {
    expect(contactOfStages([])).toBe('none');
    expect(contactOfStages(['identified', 'archived', 'warming'])).toBe('none');
    expect(contactOfStages(['outreach_sent', 'identified'])).toBe('reached_out');
    expect(contactOfStages(['no_response', 'completed'])).toBe('talked');
  });
});

describe('contactViewOf', () => {
  it('lets a card raise the fact, and drops back when the card does', () => {
    const p = { contact: { state: 'none' as const } };
    expect(contactViewOf(p, ['outreach_sent'])).toEqual({ state: 'reached_out', via: 'chat' });
    expect(contactViewOf(p, ['identified'])).toEqual({ state: 'none' });
  });

  it('holds "we have talked" until taken back and "we have not" until newer contact', () => {
    const at = '2026-10-10T00:00:00.000Z';
    expect(contactViewOf({ contactMark: { verdict: 'talked', by: 'student', at } }).state).toBe('talked');
    const not = { verdict: 'not' as const, by: 'student' as const, at };
    const older = { state: 'talked' as const, lastAt: '2026-10-01T00:00:00.000Z' };
    const newer = { state: 'talked' as const, lastAt: '2026-10-20T00:00:00.000Z' };
    expect(contactViewOf({ contact: older, contactMark: not }).state).toBe('none');
    expect(contactViewOf({ contact: newer, contactMark: not }).state).toBe('talked');
  });

  it('knows only that there was contact before the state is worked out', () => {
    expect(contactViewOf({ lastInteractionAt: '2026-10-01T00:00:00.000Z' })).toEqual({
      lastAt: '2026-10-01T00:00:00.000Z',
      touched: true,
    });
    expect(
      contactViewOf({
        lastInteractionAt: '2026-10-01T00:00:00.000Z',
        linkedinConnectedOn: '2026-10-01',
        interactionCount: 1,
      }),
    ).toEqual({});
  });

  it('an Orbit account’s last date is a message, also on the day they connected', () => {
    // the server keeps no count here (0), and its date is never the connection alone
    expect(
      contactViewOf({
        lastInteractionAt: '2026-01-25T06:36:36.314+00:00',
        linkedinConnectedOn: '2026-01-25T06:29:58+00:00',
        interactionCount: 0,
      }),
    ).toEqual({ lastAt: '2026-01-25T06:36:36.314+00:00', touched: true });
    expect(
      contactAnswer(
        contactViewOf({
          lastInteractionAt: '2026-01-25T06:36:36.314+00:00',
          linkedinConnectedOn: '2026-01-25T06:29:58+00:00',
        }),
        'not_talked',
        true,
      ),
    ).toBe('no');
  });
});

describe('contactAnswer', () => {
  const states: ContactState[] = ['none', 'they_wrote', 'reached_out', 'group', 'talked'];
  const yes = (f: Parameters<typeof contactAnswer>[1], withGroup = false) =>
    states.filter((state) => contactAnswer({ state }, f, true, withGroup) === 'yes');
  it('passes who each filter means', () => {
    // no message either way: someone written to, or who wrote, is not someone the student has not talked to
    expect(yes('not_talked')).toEqual(['none']);
    expect(yes('not_contacted')).toEqual(['none', 'they_wrote']);
    expect(yes('talked')).toEqual(['talked']);
    expect(yes('contacted')).toEqual(['reached_out', 'talked']);
    expect(yes('no_reply')).toEqual(['reached_out']);
    expect(yes('not_talked', true)).toContain('group');
    expect(yes('talked', true)).toEqual(['talked']);
  });
  it('never lists someone with contact Orbit has not worked out yet as not contacted', () => {
    expect(contactAnswer({ touched: true, lastAt: 'x' }, 'not_talked', true)).toBe('no');
    expect(contactAnswer({ touched: true, lastAt: 'x' }, 'talked', true)).toBe('unknown');
    expect(contactAnswer(undefined, 'not_talked', false)).toBe('likely');
    expect(contactAnswer({ state: 'none' }, 'not_talked', false)).toBe('likely');
    expect(contactAnswer(undefined, 'talked', false)).toBe('unknown');
  });
});

describe('contactLine', () => {
  it('dates what it says and never says never', () => {
    expect(contactLine({ state: 'reached_out', lastAt: '2026-10-03T12:00:00Z' }, NOW)).toBe(
      'You wrote Oct 3. No reply seen',
    );
    expect(contactLine({ state: 'talked', lastAt: '2025-09-14T12:00:00Z' }, NOW)).toBe(
      'In touch Sep 14, 2025',
    );
    for (const state of ['none', 'they_wrote', 'reached_out', 'group', 'talked'] as const)
      expect(contactLine({ state }, NOW)).not.toMatch(/never/i);
  });
});

describe('shareContact', () => {
  it('gives two records of one person the further state', () => {
    const v = new Map([
      ['a', { state: 'none' as const }],
      ['b', { state: 'talked' as const, lastAt: '2026-10-01T00:00:00Z' }],
      ['c', { state: 'none' as const }],
    ]);
    shareContact(v as never, [['a', 'b']]);
    expect(v.get('a')!.state).toBe('talked');
    expect(v.get('c')!.state).toBe('none');
  });
});
