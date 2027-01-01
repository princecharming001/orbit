/** What the outreach card says and where it opens (plan 47 §0.3), apart from the page: the browser tests press through it. */
import { describe, expect, it } from 'vitest';
import type { BatchRow } from '../../../../db/schema';
import { nextOf, reachOf, stepOf } from './OutreachCard';
import { safeLine, sendLabel } from './SendStep';
import type { OutreachView } from './useOutreach';

const none = { email: 0, message: 0, request: 0 };
const cap = { email: 15, message: 10, request: 15 };

describe('the send button and its line', () => {
  it('counts what goes, by kind on LinkedIn', () => {
    expect(sendLabel({ ...none, email: 15 }, 'email')).toBe('Send 15');
    expect(sendLabel(none, 'email')).toBe('Send');
    expect(sendLabel({ ...none, message: 6, request: 8 }, 'linkedin')).toBe('Send 6 messages, 8 requests');
    expect(sendLabel({ ...none, message: 1, request: 1 }, 'linkedin')).toBe('Send 1 message, 1 request');
    expect(sendLabel({ ...none, request: 2 }, 'linkedin')).toBe('Send 2 requests');
  });

  it('says how many are safe, and what going past it risks', () => {
    expect(safeLine({ ...none, email: 15 }, cap, cap, 'email')).toEqual({
      note: '15 a day is safe for Gmail',
    });
    expect(safeLine({ ...none, email: 4 }, { ...cap, email: 9 }, cap, 'email').note).toBe(
      '9 more today is safe for Gmail',
    );
    expect(safeLine({ ...none, email: 22 }, cap, cap, 'email')).toEqual({
      tone: 'warn',
      note: '7 over the safe 15. Some may land in spam.',
    });
    // some went already today: "the safe 15" would be the wrong number
    expect(safeLine({ ...none, email: 10 }, { ...cap, email: 8 }, cap, 'email').note).toMatch(
      /^2 over what is safe today/,
    );
    expect(safeLine({ ...none, message: 10, request: 15 }, cap, cap, 'linkedin')).toEqual({});
    expect(safeLine({ ...none, message: 12, request: 16 }, cap, cap, 'linkedin')).toEqual({
      tone: 'warn',
      note: '3 over what is safe today. LinkedIn may limit your account.',
    });
  });
});

describe('the step an outreach opens on', () => {
  const view = (over: {
    say?: string;
    sample?: { approved: boolean };
    mode?: 'each' | 'mine';
    standing?: string;
  }): OutreachView => {
    const g = {
      id: 'g1',
      name: 'Partners',
      mode: over.mode ?? 'each',
      say: over.say ?? '',
      ...(over.mode === 'mine' ? { template: { subject: 's', body: 'Hi {first}' } } : {}),
      ...(over.sample
        ? { sample: { personId: 'p1', draftId: 'd1', ...(over.sample.approved ? { approvedAt: 'x' } : {}) } }
        : {}),
    };
    const batch = {
      id: 'b1',
      personIds: ['p1'],
      draftIds: [],
      outreach: { channel: 'email', purpose: 'coffee', query: '' },
      groups: [g],
      groupOf: { p1: 'g1' },
    } as unknown as BatchRow;
    return {
      batch,
      groups: [g],
      people: new Map([['p1', { id: 'p1' }]]),
      where: { p1: 'g1' },
      drafts: new Map(over.mode === 'mine' ? [['p1', { id: 'd1' }]] : []),
      standing: new Map([['p1', over.standing ?? 'to_write']]),
      kind: new Map(),
      faces: new Map(),
    } as unknown as OutreachView;
  };

  it('follows what is done', () => {
    expect(stepOf(null)).toBe('people');
    expect(stepOf(view({}))).toBe('groups');
    // told what to say, and not written yet: the press that writes is the student's
    expect(stepOf(view({ say: 'Ask for advice' }))).toBe('groups');
    expect(stepOf(view({ say: 'Ask for advice', sample: { approved: false } }))).toBe('samples');
    expect(stepOf(view({ say: 'Ask for advice', sample: { approved: true } }))).toBe('send');
    expect(stepOf(view({ mode: 'mine' }))).toBe('send');
    for (const s of ['sent', 'requested', 'replied'])
      expect(stepOf(view({ say: 'x', sample: { approved: true }, standing: s }))).toBe('replies');
  });

  it('opens the steps ahead by name as far as their own buttons would go', () => {
    expect([...reachOf(null)]).toEqual(['people']);
    expect([...reachOf(view({}))]).toEqual(['people', 'groups']);
    expect([...reachOf(view({ say: 'x' }))]).toEqual(['people', 'groups', 'samples']);
    expect([...reachOf(view({ say: 'x', sample: { approved: false } }))]).toEqual([
      'people',
      'groups',
      'samples',
    ]);
    expect([...reachOf(view({ say: 'x', sample: { approved: true } }))]).toEqual([
      'people',
      'groups',
      'samples',
      'send',
    ]);
    // nothing to sample when every word is the student's own
    expect([...reachOf(view({ mode: 'mine' }))]).toEqual(['people', 'groups', 'send']);
  });

  it('goes back to what has to be done first when more is sent, never past an unread sample', () => {
    const more = (approved: boolean) => {
      const v = view({ say: 'Ask for advice', sample: { approved }, standing: 'sent' });
      return {
        ...v,
        batch: { ...v.batch, personIds: ['p1', 'p2'], groupOf: { p1: 'g1', p2: 'g1' } },
        people: new Map(['p1', 'p2'].map((id) => [id, { id }])),
        where: { p1: 'g1', p2: 'g1' },
        standing: new Map([...v.standing, ['p2', 'to_write']]),
      } as unknown as OutreachView;
    };
    expect(stepOf(more(false))).toBe('replies');
    expect(nextOf(more(false))).toBe('samples');
    expect(nextOf(more(true))).toBe('send');
  });
});
