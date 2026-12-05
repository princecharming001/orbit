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
        text: 'Connect LinkedIn to let Orbit run warm-ups.',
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

  it('off (Orbit running warm-ups is switched off, docs/pacing.md): the steps are the student own, nothing to turn on; paused says so', () => {
    expect(out('off')).toEqual({
      text: 'Warm-up steps are yours to do, one a day in Drafts.',
      tone: 'neutral',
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
  const run = (dueAt: string): WarmUpRun => ({
    id: 'r1',
    userId: 'u1',
    personId: 'p1',
    status: 'running',
    comment: null,
    steps: [{ id: 's1', seq: 1, kind: 'view_profile', dueAt, status: 'pending', attempts: 0 }],
    startedAt: '2026-11-18T15:00:00.000Z',
    readyAt: '2026-11-20T15:00:00.000Z',
  });
  const now = new Date('2026-11-18T15:00:00.000Z');
  it('says what Orbit does today, or on the first step’s day, with See plan', () => {
    expect(startedNotice(run('2026-11-18T15:05:00.000Z'), 'Sean', now, 'America/New_York')).toEqual({
      text: "Warm-up started. Orbit views Sean's profile today.",
      tone: 'good',
      action: 'see_plan',
    });
    expect(startedNotice(run('2026-11-19T15:05:00.000Z'), 'Jess', now, 'America/New_York').text).toBe(
      "Warm-up started. Orbit views Jess' profile tomorrow.",
    );
    expect(startedNotice(run('2026-11-20T15:05:00.000Z'), 'Sean', now, 'America/New_York').text).toBe(
      "Warm-up started. Orbit views Sean's profile on Friday.",
    );
  });
});
