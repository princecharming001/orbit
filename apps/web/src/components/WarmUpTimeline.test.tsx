import { buildWarmUpPlan, planFromRun, type WarmUpPlan, type WarmUpRun } from '@orbit/core';
import { describe, expect, it } from 'vitest';
import {
  byHandLine,
  clockAbout,
  clockAt,
  stepWhen,
  warmUpPlanRows,
  warmUpStatusLine,
} from './WarmUpTimeline';

/**
 * The words of a warm-up: the one status line every surface shows (the pipeline card, the person's page, the plan,
 * Coming up) and the rows of the timeline, each with its state and its time in the student's time zone.
 */

const TZ = 'America/New_York';
const BANNED = /[–—!]/;
const person = { firstName: 'Priya', displayName: 'Priya Rao' };
// Monday 16 November 2026, 10:30 in New York
const MON = new Date('2026-11-16T15:30:00Z');
const TUE = new Date('2026-11-17T15:30:00Z');

type Step = WarmUpRun['steps'][number];
const step = (seq: number, kind: Step['kind'], dueAt: string, over: Partial<Step> = {}): Step => ({
  id: `s${seq}`,
  seq,
  kind,
  dueAt,
  status: 'pending',
  attempts: 0,
  ...over,
});

function run(over: Partial<WarmUpRun> = {}): WarmUpRun {
  return {
    id: 'run-1',
    userId: 'u1',
    personId: 'p1',
    status: 'running',
    post: {
      url: 'https://www.linkedin.com/feed/update/urn:li:activity:1/',
      excerpt: 'New analysts should ship something real',
      topic: 'first weeks',
    },
    comment: null,
    note: 'Hi Priya, I am a sophomore at State studying analytics.',
    followUp: 'Thanks for connecting, Priya. Your post on first weeks stayed with me.',
    activity: 'active',
    steps: [
      step(1, 'view_profile', '2026-11-16T15:12:00Z', {
        status: 'done',
        attempts: 1,
        ranAt: '2026-11-16T15:12:00Z',
      }),
      step(2, 'react_post', '2026-11-16T19:40:00Z'),
      step(3, 'connect', '2026-11-17T15:02:00Z'),
    ],
    startedAt: '2026-11-16T15:10:00Z',
    readyAt: '2026-11-17T15:02:00Z',
    ...over,
  };
}

const chatOf = (warmUp: WarmUpPlan, over: { connectionRequestedAt?: string } = {}) => ({
  stage: 'warming' as const,
  warmUp,
  ...over,
});

/** The run after its request went, Tuesday 10:14. */
const sentRun = () =>
  run({
    status: 'done',
    finishedAt: '2026-11-17T15:14:00Z',
    steps: [
      step(1, 'view_profile', '2026-11-16T15:12:00Z', {
        status: 'done',
        attempts: 1,
        ranAt: '2026-11-16T15:12:00Z',
      }),
      step(2, 'react_post', '2026-11-16T19:40:00Z', {
        status: 'done',
        attempts: 1,
        ranAt: '2026-11-16T19:41:00Z',
      }),
      step(3, 'connect', '2026-11-17T15:02:00Z', {
        status: 'done',
        attempts: 1,
        ranAt: '2026-11-17T15:14:00Z',
      }),
    ],
  });

describe('times, in the student’s time zone', () => {
  it('says a time that ran to the minute and a planned time to the quarter hour', () => {
    expect(clockAt(new Date('2026-11-16T15:12:00Z'), TZ)).toBe('10:12 am');
    expect(clockAbout(new Date('2026-11-17T15:02:00Z'), TZ)).toBe('10 am');
    expect(clockAbout(new Date('2026-11-16T19:40:00Z'), TZ)).toBe('2:45 pm');
    // every step carries its date and its time
    expect(stepWhen('2026-11-16T15:12:00Z', MON, TZ, { ran: true })).toBe('Today, Nov 16 · 10:12 am');
    expect(stepWhen('2026-11-17T15:02:00Z', MON, TZ)).toBe('Tomorrow, Nov 17 · 10 am');
    expect(stepWhen('2026-11-16T19:40:00Z', MON, TZ)).toBe('Today, Nov 16 · 2:45 pm');
    expect(stepWhen('2026-11-18T15:00:00Z', MON, TZ)).toBe('Wed, Nov 18 · 10 am');
    // a step the student does by hand has a day, not an hour
    expect(stepWhen('2026-11-18T15:00:00Z', MON, TZ, { time: false })).toBe('Wed, Nov 18');
    // the same instant reads differently for a student in London
    expect(clockAt(new Date('2026-11-16T15:12:00Z'), 'Europe/London')).toBe('3:12 pm');
  });
});

describe('the one line', () => {
  it('a warm-up Orbit runs for someone active: the day, and when the request goes', () => {
    const chat = chatOf(planFromRun(run(), 'priya-rao'));
    expect(warmUpStatusLine({ chat, person, now: MON, tz: TZ })).toBe(
      'Day 1 of 2 · request goes tomorrow about 10 am',
    );
    expect(warmUpStatusLine({ chat, person, now: new Date('2026-11-17T14:30:00Z'), tz: TZ })).toBe(
      'Day 2 of 2 · request goes today about 10 am',
    );
  });

  it('someone not active on LinkedIn: no warm-up stages, the request goes the same day', () => {
    const quiet = run({
      activity: 'quiet',
      post: undefined,
      steps: [
        step(1, 'view_profile', '2026-11-16T15:12:00Z', {
          status: 'done',
          attempts: 1,
          ranAt: '2026-11-16T15:12:00Z',
        }),
        step(2, 'connect', '2026-11-16T16:20:00Z'),
      ],
      readyAt: '2026-11-16T16:20:00Z',
    });
    expect(
      warmUpStatusLine({ chat: chatOf(planFromRun(quiet, 'priya-rao')), person, now: MON, tz: TZ }),
    ).toBe('Not active on LinkedIn lately · request goes today');
    const unknown = { ...quiet, activity: 'unknown' as const };
    expect(
      warmUpStatusLine({ chat: chatOf(planFromRun(unknown, 'priya-rao')), person, now: MON, tz: TZ }),
    ).toBe('Could not read their posts · request goes today');
  });

  it('a limit that moved the request past day 2 says the new day plainly', () => {
    const moved = run({
      steps: [
        step(1, 'view_profile', '2026-11-16T15:12:00Z', {
          status: 'done',
          attempts: 1,
          ranAt: '2026-11-16T15:12:00Z',
        }),
        step(2, 'react_post', '2026-11-16T19:40:00Z', {
          status: 'done',
          attempts: 1,
          ranAt: '2026-11-16T19:41:00Z',
        }),
        step(3, 'connect', '2026-11-18T16:40:00Z'),
      ],
      readyAt: '2026-11-18T16:40:00Z',
    });
    expect(
      warmUpStatusLine({ chat: chatOf(planFromRun(moved, 'priya-rao')), person, now: TUE, tz: TZ }),
    ).toBe('Request goes tomorrow about 11:45 am');
  });

  it('after the request: waiting, then accepted with the time the follow-up goes, then sent', () => {
    const chat = chatOf(planFromRun(sentRun(), 'priya-rao'), {
      connectionRequestedAt: '2026-11-17T15:14:00Z',
    });
    expect(warmUpStatusLine({ chat, person, now: TUE, tz: TZ })).toBe(
      'Request sent · waiting for Priya to accept',
    );
    const accepted = { ...person, linkedinConnectedOn: '2026-11-17' };
    expect(
      warmUpStatusLine({
        chat,
        person: accepted,
        now: TUE,
        tz: TZ,
        followUp: { id: 'o1', text: 'Thanks', sendAt: '2026-11-17T20:45:00Z' },
      }),
    ).toBe('Priya accepted · follow-up goes about 3:45 pm');
    expect(
      warmUpStatusLine({
        chat,
        person: accepted,
        now: TUE,
        tz: TZ,
        followUp: { id: 'o1', text: 'Thanks', sendAt: '2026-11-17T20:45:00Z', sent: true },
      }),
    ).toBe('Priya accepted · follow-up sent');
    expect(warmUpStatusLine({ chat, person: accepted, now: TUE, tz: TZ })).toBe('Priya accepted');
  });

  it('someone already a connection: the run ends with the message in Drafts', () => {
    const msg = run({
      status: 'done',
      note: null,
      followUp: null,
      steps: [
        step(1, 'view_profile', '2026-11-16T15:12:00Z', {
          status: 'done',
          attempts: 1,
          ranAt: '2026-11-16T15:12:00Z',
        }),
        step(2, 'message', '2026-11-17T15:02:00Z', {
          status: 'done',
          note: 'message_ready',
          ranAt: '2026-11-17T15:02:00Z',
        }),
      ],
    });
    expect(warmUpStatusLine({ chat: chatOf(planFromRun(msg, 'priya-rao')), person, now: TUE, tz: TZ })).toBe(
      'Your message is ready in Drafts',
    );
  });

  it('a by-hand plan: whose turn it is, and when the request is', () => {
    const start = new Date('2026-11-16T15:00:00Z');
    const plan = buildWarmUpPlan('priya-rao', start, TZ, { needsRequest: true });
    expect(byHandLine(plan, MON, TZ)).toBe('Your turn · day 1 of 2');
    // today's two steps done: nothing to do until tomorrow
    const dayOneDone: WarmUpPlan = {
      ...plan,
      actions: plan.actions.map((a, i) => (i < 2 ? { ...a, doneAt: MON.toISOString() } : a)),
    };
    expect(byHandLine(dayOneDone, MON, TZ)).toBe('Day 1 of 2 · request tomorrow');
    // the next day the comment step is due first
    expect(byHandLine(dayOneDone, TUE, TZ)).toBe('Your turn · day 2 of 2');
    const allButSend: WarmUpPlan = {
      ...plan,
      actions: plan.actions.map((a, i) => (i < 3 ? { ...a, doneAt: MON.toISOString() } : a)),
    };
    expect(byHandLine(allButSend, TUE, TZ)).toBe('Your turn · send the request');
    expect(warmUpStatusLine({ chat: chatOf(plan), person, now: MON, tz: TZ })).toBe('Your turn · day 1 of 2');
    // someone they can already message: the last step is the message
    const direct = buildWarmUpPlan('priya-rao', start, TZ, { needsRequest: false });
    const directReady: WarmUpPlan = {
      ...direct,
      actions: direct.actions.map((a, i) => (i < 3 ? { ...a, doneAt: MON.toISOString() } : a)),
    };
    expect(byHandLine(directReady, TUE, TZ)).toBe('Your turn · send the message');
  });

  it('never an em dash or an exclamation mark', () => {
    const lines = [
      warmUpStatusLine({ chat: chatOf(planFromRun(run(), 'priya-rao')), person, now: MON, tz: TZ }),
      warmUpStatusLine({ chat: chatOf(planFromRun(sentRun(), 'priya-rao')), person, now: TUE, tz: TZ }),
      byHandLine(buildWarmUpPlan('priya-rao', MON, TZ), MON, TZ),
    ];
    for (const l of lines) expect(l).not.toMatch(BANNED);
  });
});

describe('the timeline’s rows', () => {
  it('mid-run: what ran with its time, what is next, the request tomorrow, and the follow-up after the accept', () => {
    const rows = warmUpPlanRows({ chat: chatOf(planFromRun(run(), 'priya-rao')), person, now: MON, tz: TZ });
    expect(rows.map((r) => [r.kind, r.status, r.text, r.when])).toEqual([
      ['view_profile', 'done', 'Viewed profile', 'Today, Nov 16 · 10:12 am'],
      ['react_post', 'now', 'Like a post', 'Today, Nov 16 · 2:45 pm'],
      ['connect', 'later', 'Connection request', 'Tomorrow, Nov 17 · 10 am'],
      ['follow_up', 'later', 'Follow-up', 'A few minutes after Priya accepts'],
    ]);
    expect(rows.every((r) => r.who === 'orbit')).toBe(true);
    // the post the like goes on, as a link
    expect(rows[1]!.post).toEqual({
      excerpt: 'New analysts should ship something real',
      url: 'https://www.linkedin.com/feed/update/urn:li:activity:1/',
    });
    // nothing here is the student's to do
    expect(rows.some((r) => r.url || r.actionId)).toBe(false);
  });

  it('after the request went: when it was sent, and the follow-up that waits', () => {
    const chat = chatOf(planFromRun(sentRun(), 'priya-rao'), {
      connectionRequestedAt: '2026-11-17T15:14:00Z',
    });
    const kept = { id: 'o1', text: 'Thanks for connecting, Priya.' };
    const rows = warmUpPlanRows({ chat, person, now: TUE, tz: TZ, followUp: kept });
    expect(rows.map((r) => [r.kind, r.status, r.text, r.when])).toEqual([
      ['view_profile', 'done', 'Viewed profile', 'Yesterday, Nov 16 · 10:12 am'],
      ['react_post', 'done', 'Liked a post', 'Yesterday, Nov 16 · 2:41 pm'],
      ['connect', 'done', 'Request sent', 'Today, Nov 17 · 10:14 am'],
      ['follow_up', 'later', 'Follow-up', 'A few minutes after Priya accepts'],
    ]);
    // accepted: the time it goes; sent: when it went
    const accepted = { ...person, linkedinConnectedOn: '2026-11-17' };
    expect(
      warmUpPlanRows({
        chat,
        person: accepted,
        now: TUE,
        tz: TZ,
        followUp: { ...kept, sendAt: '2026-11-17T20:45:00Z' },
      }).at(-1),
    ).toMatchObject({ status: 'now', when: 'Today, Nov 17 · 3:45 pm' });
    expect(
      warmUpPlanRows({
        chat,
        person: accepted,
        now: TUE,
        tz: TZ,
        followUp: { ...kept, sendAt: '2026-11-17T20:45:00Z', sent: true },
      }).at(-1),
    ).toMatchObject({ status: 'done', text: 'Follow-up sent', when: 'Today, Nov 17 · 3:45 pm' });
    // no follow-up kept: no row for one
    expect(warmUpPlanRows({ chat, person, now: TUE, tz: TZ }).map((r) => r.kind)).not.toContain('follow_up');
  });

  it('a step left out says why, in plain words', () => {
    const noPost = run({
      post: undefined,
      steps: [
        step(1, 'view_profile', '2026-11-16T15:12:00Z', {
          status: 'done',
          attempts: 1,
          ranAt: '2026-11-16T15:12:00Z',
        }),
        step(2, 'react_post', '2026-11-16T19:40:00Z', {
          status: 'skipped',
          note: 'no_post',
          ranAt: '2026-11-16T19:40:00Z',
        }),
        step(3, 'connect', '2026-11-17T15:02:00Z'),
      ],
    });
    const rows = warmUpPlanRows({ chat: chatOf(planFromRun(noPost, 'priya-rao')), person, now: MON, tz: TZ });
    expect(rows[1]).toMatchObject({ kind: 'react_post', status: 'skipped' });
    expect(rows[1]!.note).toBeTruthy();
    expect(rows[1]!.note).not.toMatch(BANNED);
    expect(rows[2]).toMatchObject({ kind: 'connect', status: 'now' });
  });

  it('a by-hand plan: the steps are the student’s, each with its link, and the request is the last', () => {
    const plan = buildWarmUpPlan('priya-rao', new Date('2026-11-16T15:00:00Z'), TZ, { needsRequest: true });
    const rows = warmUpPlanRows({ chat: chatOf(plan), person, now: MON, tz: TZ });
    expect(rows.map((r) => [r.kind, r.status, r.text, r.when])).toEqual([
      ['view_profile', 'now', 'Look at their profile', 'Today, Nov 16'],
      ['react_post', 'later', 'React to one recent post', 'Today, Nov 16'],
      ['comment_post', 'later', 'Comment on a post, if one is worth it', 'Tomorrow, Nov 17'],
      ['connect', 'later', 'Send the connection request', 'Tomorrow, Nov 17'],
      ['follow_up', 'later', 'Follow-up', 'A few minutes after Priya accepts'],
    ]);
    expect(rows.slice(0, 4).every((r) => r.who === 'you' && !!r.url && !!r.actionId)).toBe(true);
    expect(rows[0]!.url).toContain('linkedin.com/in/priya-rao');
    // someone they can already message: the plan ends with the message, and there is no follow-up row
    const direct = buildWarmUpPlan('priya-rao', new Date('2026-11-16T15:00:00Z'), TZ, {
      needsRequest: false,
    });
    const kinds = warmUpPlanRows({ chat: chatOf(direct), person, now: MON, tz: TZ }).map((r) => r.kind);
    expect(kinds).toEqual(['view_profile', 'react_post', 'comment_post', 'message']);
  });
});
