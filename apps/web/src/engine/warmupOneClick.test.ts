import type { WarmUpRun } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import type { StartRefusal } from './warmupAuto';
import { COULD_NOT_START, refusalNotice, startedNotice } from './warmupOneClick';

/**
 * Every answer a one-click warm-up start can get, in the words the student sees: a plain sentence with the next step,
 * never a server message, a code, an em dash or an exclamation mark.
 */

const ALL: StartRefusal[] = [
  'off',
  'not_connected',
  'sign_in',
  'unconfigured',
  'no_profile',
  'unknown_person',
  'blocked',
  'busy',
  'running',
  'paused',
  'gone',
  'signed_out',
  'error',
];
const out = (reason: StartRefusal, extra: { inTouch?: boolean } = {}) =>
  refusalNotice({ ok: false, reason, message: 'no such warm-up', ...extra }, 'Sean');

describe('the refusals, in plain words', () => {
  it('LinkedIn not connected or signed out: Connect LinkedIn, with Connect', () => {
    for (const r of ['not_connected', 'sign_in'] as const)
      expect(out(r)).toEqual({
        text: 'Connect LinkedIn and Orbit runs this for you.',
        tone: 'neutral',
        action: 'connect',
      });
  });

  it('blocked, hidden, gone or already in touch: says so, with nothing to retry', () => {
    expect(out('blocked')).toEqual({
      text: 'Sean is hidden or marked do not contact, so Orbit will not warm up to them.',
      tone: 'neutral',
    });
    expect(out('blocked', { inTouch: true }).text).toBe(
      'You are already in touch with Sean, so there is nothing to warm up.',
    );
    expect(out('gone').text).toBe('Sean is no longer in your list.');
    expect(out('no_profile').text).toBe(
      'Orbit has no LinkedIn profile for Sean, so there is nothing to warm up on.',
    );
  });

  it('busy, a network or server failure, a person the server has not received: Could not start it, with Retry', () => {
    for (const r of ['busy', 'error', 'unknown_person', 'running'] as const)
      expect(out(r)).toEqual({ text: COULD_NOT_START, tone: 'bad', action: 'retry' });
    expect(COULD_NOT_START).toBe('Could not start it. Try again.');
  });

  it('off: "Run warm-ups for me" is off in Settings, with Turn on; paused says so', () => {
    expect(out('off')).toEqual({
      text: 'Run warm-ups for me is off in Settings.',
      tone: 'neutral',
      action: 'turn_on',
    });
    expect(out('paused').text).toBe('Warm-ups are paused for now.');
  });

  it('no refusal shows the server message, a code, or a dash or exclamation mark', () => {
    for (const r of ALL) {
      const n = out(r);
      expect(n.text, r).not.toContain('no such warm-up');
      expect(n.text, r).not.toMatch(/[_{}<>]|[–—!]/);
      expect(n.text, r).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe('the toast when it starts', () => {
  const run = (
    over: Partial<WarmUpRun>,
    sendAt: string,
    kind: 'connect' | 'message' = 'connect',
  ): WarmUpRun => ({
    id: 'r1',
    userId: 'u1',
    personId: 'p1',
    status: 'running',
    comment: null,
    steps: [
      {
        id: 's1',
        seq: 1,
        kind: 'view_profile',
        dueAt: '2026-11-18T15:05:00.000Z',
        status: 'pending',
        attempts: 0,
      },
      { id: 's2', seq: 2, kind, dueAt: sendAt, status: 'pending', attempts: 0 },
    ],
    startedAt: '2026-11-18T15:00:00.000Z',
    readyAt: sendAt,
    ...over,
  });
  const now = new Date('2026-11-18T15:00:00.000Z');
  const TZ = 'America/New_York';
  it('says when the request goes, with See plan', () => {
    expect(startedNotice(run({ activity: 'active' }, '2026-11-19T15:05:00.000Z'), 'Sean', now, TZ)).toEqual({
      text: 'Warm-up started. The request goes tomorrow.',
      tone: 'good',
      action: 'see_plan',
    });
    // a limit moved it: the day, plainly
    expect(startedNotice(run({ activity: 'active' }, '2026-11-20T15:05:00.000Z'), 'Sean', now, TZ).text).toBe(
      'Warm-up started. The request goes on Friday.',
    );
  });
  it('someone not active on LinkedIn: no warm-up stages, and it says why the request goes today', () => {
    expect(startedNotice(run({ activity: 'quiet' }, '2026-11-18T16:20:00.000Z'), 'Sean', now, TZ).text).toBe(
      'Not active on LinkedIn lately, so the request goes today.',
    );
    expect(
      startedNotice(run({ activity: 'unknown' }, '2026-11-18T16:20:00.000Z'), 'Sean', now, TZ).text,
    ).toBe('Could not read their posts, so the request goes today.');
    // pressed late in the day: the next morning
    expect(startedNotice(run({ activity: 'quiet' }, '2026-11-19T14:20:00.000Z'), 'Sean', now, TZ).text).toBe(
      'Not active on LinkedIn lately, so the request goes tomorrow.',
    );
  });
  it('someone already a connection: the message is ready on the last day', () => {
    expect(
      startedNotice(run({ activity: 'active' }, '2026-11-19T15:05:00.000Z', 'message'), 'Sean', now, TZ).text,
    ).toBe('Warm-up started. Your message is ready tomorrow.');
  });
  it('never a dash or an exclamation mark', () => {
    for (const a of ['active', 'quiet', 'unknown'] as const)
      expect(
        startedNotice(run({ activity: a }, '2026-11-19T15:05:00.000Z'), 'Sean', now, TZ).text,
      ).not.toMatch(/[–—!]/);
  });
});
