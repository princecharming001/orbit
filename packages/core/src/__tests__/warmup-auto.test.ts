import { describe, expect, it } from 'vitest';
import { generateCandidates, type RuleInput } from '../suggestions/rules';
import type { CoffeeChat, Person, UserSettings } from '../types';
import {
  activityMarkFresh,
  linkedinActivityMark,
  linkedinActivityOf,
  warmUpPressLabel,
  warmUpWorthIt,
  warmUpWorthOffering,
} from '../warmup/activity';
import {
  type AutoActionLog,
  afterGap,
  approvedCommentError,
  autoDayLabel,
  autoPlanLines,
  autoRunLine,
  autoWarmUpSchedule,
  inWorkingHours,
  nextWorkingDaySlot,
  planFromRun,
  postExcerpt,
  retrySlot,
  tidyWarmUpComment,
  WARMUP_ACTIVITY,
  WARMUP_AUTO_CAPS,
  type WarmUpRun,
  type WarmUpStopReason,
  warmUpCapVerdict,
  warmUpCommentProblems,
  warmUpCommentState,
  warmUpPostCandidates,
  warmUpStopWords,
  whenWorking,
} from '../warmup/auto';
import { buildWarmUpPlan, replanWarmUp, wallClock, wallKey, warmUpProgress } from '../warmup/rules';

const NY = 'America/New_York';
const TOKYO = 'Asia/Tokyo';
const at = (iso: string) => new Date(iso);
/** the local hour of an instant in a zone */
const hourIn = (iso: string, tz: string) => new Date(wallClock(Date.parse(iso), tz)).getUTCHours();
/** a deterministic stream of "random" numbers */
const seeded = (seed = 7) => {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
};

describe('WARMUP_AUTO_CAPS', () => {
  it('holds every limit in one place, at the agreed values', () => {
    expect(WARMUP_AUTO_CAPS.perDay).toEqual({
      view_profile: 15,
      react_post: 10,
      comment_post: 4,
      connect: 10,
    });
    // the connection requests a warm-up sends: 10 a day and 60 a week, under SEND_CAPS (15 a day, 60 a week)
    expect(WARMUP_AUTO_CAPS.connectsPerWeek).toBe(60);
    expect(WARMUP_AUTO_CAPS.minGapSeconds).toBe(90);
    // the view and the like share day 1
    expect(WARMUP_AUTO_CAPS.perPersonPerDay).toBe(2);
    expect(WARMUP_AUTO_CAPS.maxAttempts).toBe(2);
    expect(WARMUP_AUTO_CAPS.workStartHour).toBe(9);
    expect(WARMUP_AUTO_CAPS.workEndHour).toBe(17);
    // far under what LinkedIn tolerates per account per day (about 100 of each), whatever is changed later
    for (const n of Object.values(WARMUP_AUTO_CAPS.perDay)) expect(n).toBeLessThanOrEqual(25);
    expect(WARMUP_AUTO_CAPS.commentMaxChars).toBeLessThanOrEqual(1250);
    expect(WARMUP_AUTO_CAPS.previewsPerDay).toBe(25);
  });
});

describe('days and hours', () => {
  it('reads daytime hours in the student’s time zone, on any day of the week', () => {
    // Monday 14 Dec 2026, 13:30 UTC is 8:30 in New York and 22:30 in Tokyo
    expect(inWorkingHours(at('2026-12-14T13:30:00Z'), NY)).toBe(false);
    expect(inWorkingHours(at('2026-12-14T14:00:00Z'), NY)).toBe(true);
    expect(inWorkingHours(at('2026-12-14T21:59:00Z'), NY)).toBe(true);
    expect(inWorkingHours(at('2026-12-14T22:00:00Z'), NY)).toBe(false);
    expect(inWorkingHours(at('2026-12-14T01:00:00Z'), TOKYO)).toBe(true);
    // Saturday noon in New York, and Christmas Day: a warm-up counts calendar days
    expect(inWorkingHours(at('2026-12-12T17:00:00Z'), NY)).toBe(true);
    expect(inWorkingHours(at('2026-12-25T17:00:00Z'), NY)).toBe(true);
  });

  it('moves a night time to a random minute of the next daytime window', () => {
    const rnd = seeded();
    // Friday 23:00 New York → Saturday
    const sat = whenWorking(at('2026-12-12T04:00:00Z'), NY, rnd);
    expect(wallKey(sat, NY)).toBe('2026-12-12');
    expect(inWorkingHours(sat, NY)).toBe(true);
    // Monday 7:00 New York → later the same day
    const same = whenWorking(at('2026-12-14T12:00:00Z'), NY, rnd);
    expect(wallKey(same, NY)).toBe('2026-12-14');
    expect(inWorkingHours(same, NY)).toBe(true);
    // inside the window: left alone
    const inside = at('2026-12-14T15:00:00Z');
    expect(whenWorking(inside, NY, rnd)).toBe(inside);
  });

  it('retries later the same day, or the next day when the day is nearly over', () => {
    const rnd = seeded(3);
    const morning = at('2026-12-14T15:00:00Z'); // 10:00 New York
    const again = retrySlot(morning, NY, rnd);
    const minutes = (again.getTime() - morning.getTime()) / 60_000;
    expect(minutes).toBeGreaterThanOrEqual(WARMUP_AUTO_CAPS.retryAfterMinutes.min);
    expect(minutes).toBeLessThanOrEqual(WARMUP_AUTO_CAPS.retryAfterMinutes.max);
    expect(wallKey(again, NY)).toBe('2026-12-14');
    const late = at('2026-12-14T21:40:00Z'); // 16:40 New York
    const next = retrySlot(late, NY, rnd);
    expect(wallKey(next, NY)).toBe('2026-12-15');
    expect(inWorkingHours(next, NY)).toBe(true);
  });

  it('spaces actions at least the gap apart, with a random extra', () => {
    const now = at('2026-12-14T15:00:00Z');
    expect(afterGap(undefined, now)).toBe(now);
    for (let i = 0; i < 50; i++) {
      const t = afterGap(new Date(now.getTime() - 10_000), now, Math.random);
      const wait = (t.getTime() - (now.getTime() - 10_000)) / 1000;
      expect(wait).toBeGreaterThanOrEqual(WARMUP_AUTO_CAPS.minGapSeconds);
      expect(wait).toBeLessThan(WARMUP_AUTO_CAPS.minGapSeconds + WARMUP_AUTO_CAPS.gapJitterSeconds);
    }
    // long ago: now
    expect(afterGap(new Date(now.getTime() - 3_600_000), now).getTime()).toBe(now.getTime());
  });
});

describe('the schedule of a run', () => {
  const start = at('2026-12-14T15:00:00Z'); // Monday 10:00 New York
  const plan = (over: Partial<Parameters<typeof autoWarmUpSchedule>[0]> = {}) =>
    autoWarmUpSchedule({ now: start, tz: NY, hasPost: true, random: seeded(11), ...over });

  it('views the profile and likes a post on day 1, and sends the connection request on day 2', () => {
    const s = plan();
    expect(s.steps.map((x) => x.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(s.steps.map((x) => x.id)).toEqual(['w1', 'w2', 'w3']);
    expect(s.steps.map((x) => wallKey(new Date(x.dueAt), NY))).toEqual([
      '2026-12-14',
      '2026-12-14',
      '2026-12-15',
    ]);
    const soon = (Date.parse(s.steps[0]!.dueAt) - start.getTime()) / 60_000;
    expect(soon).toBeGreaterThanOrEqual(1);
    expect(soon).toBeLessThanOrEqual(10);
    // the like follows the view by half an hour or more
    expect(Date.parse(s.steps[1]!.dueAt) - Date.parse(s.steps[0]!.dueAt)).toBeGreaterThanOrEqual(30 * 60_000);
    expect(s.readyAt).toBe(s.steps[2]!.dueAt);
  });

  it('has no comment step: Orbit posts no comment', () => {
    for (let i = 0; i < 20; i++)
      expect(plan({ random: seeded(i + 1) }).steps.some((x) => x.kind === 'comment_post')).toBe(false);
  });

  it('puts the request on the same day as the by-hand plan: the day after the first step', () => {
    for (const iso of ['2026-09-14T15:00:00Z', '2026-12-11T15:00:00Z', '2026-12-24T16:00:00Z']) {
      const manual = buildWarmUpPlan('priya', at(iso), NY);
      const auto = plan({ now: at(iso) });
      expect(wallKey(new Date(auto.readyAt), NY), iso).toBe(wallKey(new Date(manual.readyAt), NY));
    }
  });

  it('counts calendar days: started on Friday, the request goes on Saturday; Christmas is a day like any other', () => {
    const fri = plan({ now: at('2026-12-11T15:00:00Z') });
    expect(fri.steps.map((x) => wallKey(new Date(x.dueAt), NY))).toEqual([
      '2026-12-11',
      '2026-12-11',
      '2026-12-12',
    ]);
    const eve = plan({ now: at('2026-12-24T16:00:00Z') });
    expect(wallKey(new Date(eve.readyAt), NY)).toBe('2026-12-25');
  });

  it('keeps every step inside daytime hours, in order, within two days, in any zone and from any start', () => {
    const rnd = seeded(5);
    for (const tz of [NY, TOKYO, 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney'])
      for (let h = 0; h < 24 * 9; h += 7) {
        const now = new Date(Date.parse('2026-12-10T00:00:00Z') + h * 3_600_000);
        for (const hasPost of [true, false]) {
          const s = autoWarmUpSchedule({ now, tz, hasPost, random: rnd });
          let prev = now.getTime();
          for (const step of s.steps) {
            const due = new Date(step.dueAt);
            expect(inWorkingHours(due, tz), `${tz} ${now.toISOString()} ${step.kind}`).toBe(true);
            expect(due.getTime()).toBeGreaterThan(prev);
            prev = due.getTime();
          }
          const days = s.steps.map((x) => wallKey(new Date(x.dueAt), tz));
          const day1 = days[0]!;
          const day2 = new Date(Date.parse(`${day1}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
          // the request is always the day after the view, and nothing is later
          expect(days[days.length - 1], `${tz} ${now.toISOString()}`).toBe(day2);
          for (const d of days) expect([day1, day2]).toContain(d);
        }
      }
  });

  it('starts the next morning when started at night, weekend or not', () => {
    const night = plan({ now: at('2026-12-15T03:00:00Z') }); // Monday 22:00 New York
    expect(wallKey(new Date(night.steps[0]!.dueAt), NY)).toBe('2026-12-15');
    expect(wallKey(new Date(night.readyAt), NY)).toBe('2026-12-16');
    const saturday = plan({ now: at('2026-12-12T16:00:00Z') });
    expect(saturday.steps.map((x) => wallKey(new Date(x.dueAt), NY))).toEqual([
      '2026-12-12',
      '2026-12-12',
      '2026-12-13',
    ]);
    // before 9:00: later the same day
    const early = plan({ now: at('2026-12-14T11:00:00Z') });
    expect(wallKey(new Date(early.steps[0]!.dueAt), NY)).toBe('2026-12-14');
    expect(hourIn(early.steps[0]!.dueAt, NY)).toBeGreaterThanOrEqual(9);
  });

  it('likes the next morning, before the request, when the view came too late in the day', () => {
    const s = plan({ now: at('2026-12-14T21:45:00Z') }); // 16:45 New York
    expect(s.steps.map((x) => wallKey(new Date(x.dueAt), NY))).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-15',
    ]);
    expect(hourIn(s.steps[1]!.dueAt, NY)).toBeLessThan(12);
    expect(Date.parse(s.steps[2]!.dueAt) - Date.parse(s.steps[1]!.dueAt)).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it('skips the like when there is no recent post and carries on to the request', () => {
    const s = plan({ hasPost: false });
    expect(s.steps.map((x) => x.kind)).toEqual(['view_profile', 'connect']);
    expect(s.steps.map((x) => x.id)).toEqual(['w1', 'w2']);
    expect(wallKey(new Date(s.readyAt), NY)).toBe('2026-12-15');
  });

  it('ends with the message, which sends nothing, for someone who needs no request', () => {
    const s = plan({ needsRequest: false });
    expect(s.steps.map((x) => x.kind)).toEqual(['view_profile', 'react_post', 'message']);
    expect(wallKey(new Date(s.readyAt), NY)).toBe('2026-12-15');
  });

  it('picks a different minute each time', () => {
    const minutes = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const s = autoWarmUpSchedule({ now: start, tz: NY, hasPost: true });
      const due = new Date(s.steps[2]!.dueAt);
      minutes.add(due.getUTCMinutes() + 60 * due.getUTCHours());
    }
    expect(minutes.size).toBeGreaterThan(10);
  });

  it('gives a slot the next day when a cap is reached, a Saturday too', () => {
    const t = nextWorkingDaySlot(at('2026-12-18T15:00:00Z'), NY, seeded()); // a Friday
    expect(wallKey(t, NY)).toBe('2026-12-19');
    expect(inWorkingHours(t, NY)).toBe(true);
  });
});

describe('the daily caps', () => {
  const now = at('2026-12-14T16:00:00Z');
  const log = (
    kind: AutoActionLog['kind'],
    minutesAgo: number,
    personId: string,
    stepId?: string,
  ): AutoActionLog => ({
    kind,
    at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
    personId,
    stepId,
  });

  it('allows the first action of the day', () => {
    expect(warmUpCapVerdict({ kind: 'view_profile', personId: 'p1', now, today: [] })).toEqual({
      allowed: true,
    });
  });

  it('refuses an action inside the gap and says when the gap has passed', () => {
    const v = warmUpCapVerdict({
      kind: 'react_post',
      personId: 'p2',
      now,
      today: [{ kind: 'view_profile', at: new Date(now.getTime() - 30_000).toISOString(), personId: 'p1' }],
    });
    expect(v).toEqual({
      allowed: false,
      reason: 'gap',
      retryAt: new Date(now.getTime() + 60_000).toISOString(),
    });
    // the last action of yesterday counts for the gap too
    expect(
      warmUpCapVerdict({
        kind: 'view_profile',
        personId: 'p2',
        now,
        today: [],
        lastAt: new Date(now.getTime() - 89_000).toISOString(),
      }).allowed,
    ).toBe(false);
  });

  it('holds each kind at its own daily count', () => {
    for (const kind of ['view_profile', 'react_post', 'comment_post', 'connect'] as const) {
      const cap = WARMUP_AUTO_CAPS.perDay[kind];
      const today = Array.from({ length: cap }, (_, i) => log(kind, 10 + i * 3, `other-${i}`));
      expect(warmUpCapVerdict({ kind, personId: 'p-new', now, today })).toEqual({
        allowed: false,
        reason: 'day_cap',
      });
      expect(warmUpCapVerdict({ kind, personId: 'p-new', now, today: today.slice(1) })).toEqual({
        allowed: true,
      });
    }
    // a full day of views leaves room for a like
    const views = Array.from({ length: 15 }, (_, i) => log('view_profile', 10 + i * 3, `other-${i}`));
    expect(warmUpCapVerdict({ kind: 'react_post', personId: 'p-new', now, today: views }).allowed).toBe(true);
  });

  it('allows the view and the like on one person in a day, no third action, and a second try of the same step', () => {
    const today = [log('view_profile', 120, 'p1', 'step-1')];
    expect(
      warmUpCapVerdict({ kind: 'react_post', personId: 'p1', stepId: 'step-2', now, today }).allowed,
    ).toBe(true);
    expect(
      warmUpCapVerdict({
        kind: 'connect',
        personId: 'p1',
        stepId: 'step-3',
        now,
        today: [...today, log('react_post', 60, 'p1', 'step-2')],
      }),
    ).toEqual({ allowed: false, reason: 'person_day' });
    expect(
      warmUpCapVerdict({ kind: 'view_profile', personId: 'p1', stepId: 'step-1', now, today }).allowed,
    ).toBe(true);
    expect(
      warmUpCapVerdict({ kind: 'react_post', personId: 'p2', stepId: 'step-9', now, today }).allowed,
    ).toBe(true);
  });

  it('holds connection requests to the week as well as the day, and never counts a message step', () => {
    expect(
      warmUpCapVerdict({ kind: 'connect', personId: 'p1', now, today: [], weekConnects: 59 }).allowed,
    ).toBe(true);
    expect(warmUpCapVerdict({ kind: 'connect', personId: 'p1', now, today: [], weekConnects: 60 })).toEqual({
      allowed: false,
      reason: 'week_cap',
    });
    const full = Array.from({ length: 10 }, (_, i) => log('connect', 10 + i * 3, `other-${i}`));
    expect(warmUpCapVerdict({ kind: 'message', personId: 'p1', now, today: full }).allowed).toBe(true);
  });
});

describe('the post and the comment', () => {
  const now = at('2026-12-14T16:00:00Z');
  const long = (s: string) => `${s} and here is the rest of a post that says enough to be worth a comment.`;

  it('offers the person’s own recent posts, newest first, and never a repost or an old or empty one', () => {
    const picked = warmUpPostCandidates(
      [
        { id: 'old', text: long('An old one'), at: '2026-09-01T10:00:00Z' },
        { id: 'repost', text: long('Someone else said'), at: '2026-12-13T10:00:00Z', isRepost: true },
        { id: 'short', text: 'Hiring.', at: '2026-12-12T10:00:00Z' },
        { id: 'b', text: long('Second newest'), at: '2026-12-01T10:00:00Z' },
        { id: 'a', text: long('Newest'), at: '2026-12-10T10:00:00Z' },
        { id: 'a', text: long('Newest again'), at: '2026-12-10T10:00:00Z' },
        { id: 'undated', text: long('No date on this one') },
      ],
      now,
    );
    expect(picked.map((p) => p.id)).toEqual(['a', 'b', 'undated']);
    expect(warmUpPostCandidates([], now)).toEqual([]);
    expect(
      warmUpPostCandidates(
        Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, text: long(`Post ${i}`) })),
        now,
      ),
    ).toHaveLength(WARMUP_AUTO_CAPS.postCandidates);
  });

  it('cuts an excerpt at a word', () => {
    expect(postExcerpt('Short post.')).toBe('Short post.');
    const e = postExcerpt(
      'New analysts should ship something real in their first week, not sit in onboarding decks for a month.',
      50,
    );
    expect(e.endsWith('…')).toBe(true);
    expect(e.length).toBeLessThanOrEqual(51);
    expect(e).not.toMatch(/\s…$/);
  });

  it('tidies a drafted comment: no dashes, no exclamation marks, no quotes around it', () => {
    expect(tidyWarmUpComment('"Shipping in week one — did that hold once the team grew?!"')).toBe(
      'Shipping in week one, did that hold once the team grew?.',
    );
    expect(tidyWarmUpComment('  Two\n\nlines   here ')).toBe('Two lines here');
    expect(tidyWarmUpComment('A point – and another!')).not.toMatch(/[—–!]/);
  });

  it('names what is wrong with a drafted comment', () => {
    expect(warmUpCommentProblems('Did the week-one rule hold once the team passed twenty people?')).toEqual(
      [],
    );
    expect(warmUpCommentProblems('')).toEqual(['empty']);
    expect(warmUpCommentProblems('Great post, love this')).toContain('flattery');
    expect(warmUpCommentProblems('So inspiring to read')).toContain('flattery');
    expect(warmUpCommentProblems('More here https://example.com')).toContain('link');
    expect(warmUpCommentProblems('Agree #hiring')).toContain('hashtag');
    expect(warmUpCommentProblems('Hi {{0}} what about this')).toContain('mention');
    expect(warmUpCommentProblems('x'.repeat(601))).toContain('too_long');
  });

  it('accepts what the student approved unless it is empty, too long or carries a tag marker', () => {
    expect(approvedCommentError('Fair point. Does it hold for interns?')).toBeUndefined();
    // the student may write what they like: praise and an exclamation mark are their choice
    expect(approvedCommentError('Loved this!')).toBeUndefined();
    expect(approvedCommentError('   ')).toBe('Write the comment, or leave it out.');
    expect(approvedCommentError('x'.repeat(601))).toMatch(/under 600 characters/);
    expect(approvedCommentError('Hi {{0}}')).toMatch(/double braces/);
  });
});

describe('the run as the browser shows it', () => {
  const run = (over: Partial<WarmUpRun> = {}): WarmUpRun => ({
    id: 'r1',
    userId: 'u',
    personId: 'p1',
    status: 'running',
    post: {
      url: 'https://www.linkedin.com/posts/priya_activity-1',
      excerpt: 'New analysts should ship in week one',
      topic: 'new analysts shipping in week one',
    },
    comment: 'Did that hold once the team grew?',
    steps: [
      {
        id: 's1',
        seq: 1,
        kind: 'view_profile',
        dueAt: '2026-12-14T15:05:00Z',
        status: 'done',
        attempts: 1,
        ranAt: '2026-12-14T15:06:00Z',
      },
      { id: 's2', seq: 2, kind: 'react_post', dueAt: '2026-12-16T16:00:00Z', status: 'pending', attempts: 0 },
      {
        id: 's3',
        seq: 3,
        kind: 'comment_post',
        dueAt: '2026-12-17T18:00:00Z',
        status: 'pending',
        attempts: 0,
      },
    ],
    startedAt: '2026-12-14T15:00:00Z',
    readyAt: '2026-12-17T18:00:00Z',
    ...over,
  });

  it('mirrors a running run: Orbit’s labels, the step that ran marked done, nothing ready yet', () => {
    const plan = planFromRun(run(), 'priya');
    expect(plan.auto).toMatchObject({
      runId: 'r1',
      status: 'running',
      comment: 'Did that hold once the team grew?',
    });
    expect(plan.actions.map((a) => a.id)).toEqual(['w1', 'w2', 'w3']);
    expect(plan.actions[0]).toMatchObject({
      doneAt: '2026-12-14T15:06:00Z',
      label: 'Orbit views their profile',
    });
    expect(plan.actions[1]!.url).toBe('https://www.linkedin.com/posts/priya_activity-1');
    expect(plan.actions[0]!.url).toBe('https://www.linkedin.com/in/priya/');
    // long after the planned date and still running (a step waited for a cap): not ready, not overdue
    const prog = warmUpProgress(plan, at('2026-12-30T00:00:00Z'), NY);
    expect(prog).toMatchObject({ ready: false, overdue: false, done: 1, total: 3 });
    expect(replanWarmUp(plan, at('2026-12-30T00:00:00Z'), NY)).toBeUndefined();
  });

  it('is ready the moment the last step has run, and the post’s topic is the note for the first message', () => {
    const done = run({
      status: 'done',
      finishedAt: '2026-12-17T18:02:00Z',
      steps: run().steps.map((s) => ({ ...s, status: 'done' as const, ranAt: s.dueAt, attempts: 1 })),
    });
    const plan = planFromRun(done, 'priya');
    const prog = warmUpProgress(plan, at('2026-12-17T18:03:00Z'), NY);
    expect(prog).toMatchObject({ ready: true, skippedAll: false, done: 3 });
    expect(plan.actions[1]!.note).toBe('new analysts shipping in week one');
    expect(plan.actions[2]!.note).toBe('new analysts shipping in week one');
    expect(plan.actions[0]!.note).toBeUndefined();
  });

  it('shows why a step was skipped', () => {
    const r = run({
      status: 'done',
      finishedAt: '2026-12-17T18:02:00Z',
      steps: [
        { ...run().steps[0]! },
        {
          ...run().steps[1]!,
          status: 'skipped',
          note: 'post_gone',
          ranAt: '2026-12-16T16:01:00Z',
          attempts: 1,
        },
        { ...run().steps[2]!, status: 'skipped', note: 'post_gone' },
      ],
    });
    const plan = planFromRun(r, 'priya');
    expect(plan.actions[1]).toMatchObject({
      skippedAt: '2026-12-16T16:01:00Z',
      autoNote: 'The post is gone, so Orbit skipped this step.',
    });
    expect(plan.actions[2]!.skippedAt).toBe('2026-12-17T18:02:00Z');
    expect(warmUpProgress(plan, at('2026-12-17T19:00:00Z'), NY)).toMatchObject({
      ready: true,
      done: 1,
      skipped: 2,
    });
  });

  /** a run stopped after its first step, as the server leaves it: the steps never reached are closed as "stopped" */
  const stoppedRun = (reason: string) =>
    run({
      status: 'stopped',
      stopReason: reason,
      finishedAt: '2026-12-14T16:00:00Z',
      steps: run().steps.map((s) =>
        s.status === 'pending' ? { ...s, status: 'skipped' as const, note: 'stopped' } : s,
      ),
    });

  it('hands the steps Orbit never reached back to the student when Orbit stops a run', () => {
    const plan = planFromRun(stoppedRun('linkedin_sign_in'), 'priya');
    expect(plan.auto).toMatchObject({ status: 'stopped', stopReason: 'linkedin_sign_in' });
    expect(plan.actions[0]!.label).toBe('Orbit views their profile');
    expect(plan.actions[0]!.doneAt).toBeTruthy();
    // open again, under the words of a step the student does
    expect(plan.actions[1]).toMatchObject({
      label: 'React to one recent post that you genuinely find useful',
    });
    expect(plan.actions[1]!.skippedAt).toBeUndefined();
    expect(plan.actions[1]!.autoNote).toBeUndefined();
    expect(plan.actions[2]!.skippedAt).toBeUndefined();
    // the planned date stands, so the first message is not called ready the moment the run stops
    expect(plan.readyAt).toBe('2026-12-17T18:00:00Z');
    // the manual rules apply again
    const prog = warmUpProgress(plan, at('2026-12-15T15:00:00Z'), NY);
    expect(prog.nextAction?.id).toBe('w2');
    expect(prog.ready).toBe(false);
    // a step that was skipped for its own reason before the stop stays skipped
    const gone = stoppedRun('setting_off');
    gone.steps[1] = { ...gone.steps[1]!, note: 'post_gone' };
    expect(planFromRun(gone, 'priya').actions[1]!.skippedAt).toBeTruthy();
  });

  it('leaves nothing to do when the student stopped it', () => {
    const plan = planFromRun(stoppedRun('cancelled'), 'priya');
    expect(plan.actions.map((a) => [!!a.doneAt, !!a.skippedAt])).toEqual([
      [true, false],
      [false, true],
      [false, true],
    ]);
    expect(plan.actions[1]!.autoNote).toBe('Not run: the warm-up stopped first.');
  });

  const settings = { warmUpEnabled: true, warmUpDays: 4 } as UserSettings;
  const priya = {
    id: 'p1',
    userId: 'u',
    displayName: 'Priya Rao',
    firstName: 'Priya',
    isHuman: true,
    strength: 0.1,
  } as Person;
  const input = (now: Date, chat: CoffeeChat): RuleInput =>
    ({
      userId: 'u',
      now,
      settings,
      timezone: NY,
      people: new Map([[priya.id, priya]]),
      chats: [chat],
      lastInboundByChat: new Map(),
      events: [],
      actionItems: [],
      factsByPerson: new Map(),
      targetCompanies: [],
      recommendations: [],
      dismissCounts: new Map(),
    }) as unknown as RuleInput;
  const chatWith = (r: WarmUpRun): CoffeeChat =>
    ({
      id: 'c1',
      userId: 'u',
      personId: 'p1',
      stage: 'warming',
      stageEnteredAt: r.startedAt,
      source: 'manual',
      goalTags: [],
      bumpCount: 0,
      priority: 2,
      createdAt: r.startedAt,
      updatedAt: r.startedAt,
      warmUp: planFromRun(r, 'priya'),
    }) as CoffeeChat;

  it('asks nothing of the student while Orbit runs it: no step card on any day', () => {
    for (const day of ['2026-12-14T16:00:00Z', '2026-12-16T20:00:00Z', '2026-12-22T16:00:00Z']) {
      const cands = generateCandidates(input(at(day), chatWith(run())));
      expect(cands.filter((c) => c.kind === 'warm_up_engage')).toEqual([]);
      expect(cands.filter((c) => c.kind === 'new_outreach')).toEqual([]);
    }
  });

  it('offers the first message once, in Orbit’s words, when the run is done', () => {
    const done = run({
      status: 'done',
      finishedAt: '2026-12-17T18:02:00Z',
      steps: run().steps.map((s) => ({ ...s, status: 'done' as const, ranAt: s.dueAt, attempts: 1 })),
    });
    const cands = generateCandidates(input(at('2026-12-17T18:05:00Z'), chatWith(done)));
    const first = cands.filter((c) => c.kind === 'new_outreach');
    expect(first).toHaveLength(1);
    // a run from before Orbit sent requests: the request is the student's to send
    expect(first[0]!.reasonText).toBe('Orbit finished the warm-up. Send Priya the connection request.');
    expect(first[0]!.signals).toMatchObject({ warmUpDone: 3, warmUpByOrbit: true });
  });

  it('says so plainly when nothing could run, and never that the student skipped it', () => {
    const none = run({
      status: 'done',
      finishedAt: '2026-12-17T18:02:00Z',
      steps: run().steps.map((s) => ({ ...s, status: 'skipped' as const, note: 'failed', attempts: 2 })),
    });
    const cands = generateCandidates(input(at('2026-12-17T18:05:00Z'), chatWith(none)));
    expect(cands.find((c) => c.kind === 'new_outreach')?.reasonText).toBe(
      'Orbit could not run the warm-up. Send Priya the connection request without it?',
    );
  });

  it('gives the student the step cards back when a run stopped', () => {
    const cands = generateCandidates(input(at('2026-12-16T16:00:00Z'), chatWith(stoppedRun('setting_off'))));
    expect(cands.find((c) => c.kind === 'warm_up_engage')?.signals.actionId).toBe('w2');
  });
});

describe('the plan in plain words', () => {
  const now = at('2026-12-14T15:00:00Z'); // a Monday, New York
  it('names the days as a person would', () => {
    expect(autoDayLabel('2026-12-14T20:00:00Z', now, NY)).toBe('Today');
    expect(autoDayLabel('2026-12-15T15:00:00Z', now, NY)).toBe('Tomorrow');
    expect(autoDayLabel('2026-12-16T15:00:00Z', now, NY)).toBe('Wednesday');
    expect(autoDayLabel('2026-12-28T15:00:00Z', now, NY)).toBe('Mon, Dec 28');
    // 02:00 UTC on the 15th is still the 14th in New York
    expect(autoDayLabel('2026-12-15T02:00:00Z', now, NY)).toBe('Today');
  });

  it('says the whole plan in three short lines', () => {
    const lines = autoPlanLines({
      firstName: 'Priya',
      steps: [
        { kind: 'view_profile', dueAt: '2026-12-14T15:05:00Z' },
        { kind: 'react_post', dueAt: '2026-12-16T16:00:00Z' },
        { kind: 'comment_post', dueAt: '2026-12-17T18:00:00Z' },
      ],
      postExcerpt: 'New analysts should ship in week one',
      now,
      tz: NY,
    });
    expect(lines.map((l) => `${l.day}: ${l.text}`)).toEqual([
      "Today: view Priya's profile.",
      'Wednesday: like their post: "New analysts should ship in week one"',
      'Thursday: comment on that post.',
    ]);
    for (const l of lines) expect(`${l.day}${l.text}`).not.toMatch(/[—!]/);
    expect(
      autoPlanLines({
        firstName: 'James',
        steps: [{ kind: 'view_profile', dueAt: now.toISOString() }],
        now,
        tz: NY,
      })[0]!.text,
    ).toBe("view James' profile.");
  });
});

describe('the comment waits for the OK', () => {
  const steps: WarmUpRun['steps'] = [
    { id: 's1', seq: 1, kind: 'view_profile', dueAt: '2026-12-14T15:05:00Z', status: 'pending', attempts: 0 },
    { id: 's2', seq: 2, kind: 'react_post', dueAt: '2026-12-16T16:00:00Z', status: 'pending', attempts: 0 },
    { id: 's3', seq: 3, kind: 'comment_post', dueAt: '2026-12-17T18:00:00Z', status: 'pending', attempts: 0 },
  ];
  const run = (over: Partial<WarmUpRun> = {}): WarmUpRun => ({
    id: 'r1',
    userId: 'u',
    personId: 'p1',
    status: 'running',
    post: { url: 'https://www.linkedin.com/posts/priya_activity-1', excerpt: 'Week one' },
    comment: null,
    commentDraft: 'Did that hold once the team grew?',
    steps,
    startedAt: '2026-12-14T15:00:00Z',
    readyAt: '2026-12-17T18:00:00Z',
    ...over,
  });

  it('a started run with a drafted comment and no decision: the draft waits, with the step’s day', () => {
    const plan = planFromRun(run(), 'priya');
    expect(plan.auto).toMatchObject({ comment: null, commentDraft: 'Did that hold once the team grew?' });
    expect(warmUpCommentState(plan)).toEqual({
      state: 'waiting',
      draft: 'Did that hold once the team grew?',
      dueAt: '2026-12-17T18:00:00Z',
    });
  });

  it('approved words are the comment; left out, skipped, over or stopped: nothing to decide', () => {
    const approved = planFromRun(
      run({ comment: 'Mine', commentDraft: undefined, commentApprovedAt: '2026-12-15T10:00:00Z' }),
      'priya',
    );
    expect(warmUpCommentState(approved)).toEqual({
      state: 'approved',
      text: 'Mine',
      dueAt: '2026-12-17T18:00:00Z',
      posted: false,
    });
    const leftOut = run({
      commentApprovedAt: '2026-12-15T10:00:00Z',
      steps: steps.map((s) =>
        s.kind === 'comment_post' ? { ...s, status: 'skipped' as const, note: 'left_out' } : s,
      ),
    });
    expect(warmUpCommentState(planFromRun(leftOut, 'priya'))).toEqual({ state: 'none' });
    expect(planFromRun(leftOut, 'priya').actions[2]!.autoNote).toBe('You left the comment out.');
    const late = run({
      steps: steps.map((s) =>
        s.kind === 'comment_post' ? { ...s, status: 'skipped' as const, note: 'not_approved' } : s,
      ),
    });
    expect(warmUpCommentState(planFromRun(late, 'priya'))).toEqual({ state: 'none' });
    expect(planFromRun(late, 'priya').actions[2]!.autoNote).toBe(
      'No comment was posted: it waited for your OK.',
    );
    expect(warmUpCommentState(planFromRun(run({ status: 'stopped' }), 'priya'))).toEqual({ state: 'none' });
    expect(warmUpCommentState(planFromRun(run({ commentDraft: undefined }), 'priya'))).toEqual({
      state: 'none',
    });
    // a manual plan has no comment of Orbit's to decide on
    expect(warmUpCommentState(buildWarmUpPlan('priya', at('2026-12-14T15:00:00Z'), NY))).toEqual({
      state: 'none',
    });
  });
});

describe('why a run stopped, in words', () => {
  const ALL: Record<WarmUpStopReason, true> = {
    cancelled: true,
    replied: true,
    messaged: true,
    connected: true,
    connect_sent: true,
    do_not_contact: true,
    hidden: true,
    merged: true,
    person_gone: true,
    linkedin_disconnected: true,
    linkedin_parked: true,
    linkedin_sign_in: true,
    linkedin_changed: true,
    setting_off: true,
    by_hand: true,
    linkedin_restricted: true,
    cold_pitch: true,
  };
  it('has its own plain sentence for every reason, never the fallback', () => {
    const fallback = warmUpStopWords('something else', 'Priya');
    for (const r of Object.keys(ALL)) {
      const w = warmUpStopWords(r, 'Priya');
      expect(w, r).not.toBe(fallback);
      expect(w, r).not.toMatch(/[–—!]/);
      expect(w.endsWith('.'), r).toBe(true);
    }
    expect(warmUpStopWords('connect_sent', 'Priya')).toBe(
      'You sent Priya a connection request, so Orbit stopped the warm-up.',
    );
  });
});

describe('a run that ends with the connection request', () => {
  const time = (d: Date) =>
    d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: NY }).toLowerCase();
  const steps: WarmUpRun['steps'] = [
    { id: 's1', seq: 1, kind: 'view_profile', dueAt: '2026-12-14T15:05:00Z', status: 'pending', attempts: 0 },
    { id: 's2', seq: 2, kind: 'react_post', dueAt: '2026-12-14T17:00:00Z', status: 'pending', attempts: 0 },
    { id: 's3', seq: 3, kind: 'connect', dueAt: '2026-12-15T15:15:00Z', status: 'pending', attempts: 0 },
  ];
  const run = (over: Partial<WarmUpRun> = {}): WarmUpRun => ({
    id: 'r1',
    userId: 'u',
    personId: 'p1',
    status: 'running',
    post: { url: 'https://www.linkedin.com/posts/priya_activity-1', excerpt: 'Week one', topic: 'week one' },
    comment: null,
    note: 'Hi Priya, I am a sophomore at Penn.',
    followUp: 'Thanks for connecting, Priya.',
    steps,
    startedAt: '2026-12-14T15:00:00Z',
    readyAt: '2026-12-15T15:15:00Z',
    ...over,
  });
  const ran = (n: number, last: Partial<WarmUpRun['steps'][number]> = {}) =>
    steps.map((s, i) =>
      i < n
        ? { ...s, status: 'done' as const, ranAt: s.dueAt, attempts: 1, ...(i === n - 1 ? last : {}) }
        : s,
    );

  it('carries the note and the follow-up, and the request as its last step', () => {
    const plan = planFromRun(run(), 'priya');
    expect(plan.actions.map((a) => a.kind)).toEqual(['view_profile', 'react_post', 'connect']);
    expect(plan.actions[2]).toMatchObject({
      label: 'Orbit sends the connection request',
      url: 'https://www.linkedin.com/in/priya/',
    });
    expect(plan.auto).toMatchObject({
      note: 'Hi Priya, I am a sophomore at Penn.',
      followUp: 'Thanks for connecting, Priya.',
    });
    expect(plan.readyAt).toBe('2026-12-15T15:15:00Z');
  });

  it('says where it stands in one short line', () => {
    const line = (r: WarmUpRun, now: string) => autoRunLine(planFromRun(r, 'priya'), at(now), NY, time);
    expect(line(run(), '2026-12-14T15:01:00Z')).toBe('Day 1 of 2 · request goes tomorrow about 10:15 am');
    expect(line(run({ steps: ran(1) }), '2026-12-14T15:30:00Z')).toBe(
      'Day 1 of 2 · request goes tomorrow about 10:15 am',
    );
    expect(line(run({ steps: ran(2) }), '2026-12-14T18:00:00Z')).toBe(
      'Day 1 of 2 · request goes tomorrow about 10:15 am',
    );
    expect(line(run({ steps: ran(2) }), '2026-12-15T14:30:00Z')).toBe(
      'Day 2 of 2 · request goes today about 10:15 am',
    );
    // a full day moved it: the card says the new day plainly, the only way a warm-up runs past day 2
    const moved = ran(2).map((s) =>
      s.kind === 'connect' ? { ...s, dueAt: '2026-12-16T16:40:00Z', note: 'moved_limit' } : s,
    );
    expect(line(run({ steps: moved }), '2026-12-15T21:00:00Z')).toBe('Request goes tomorrow about 11:40 am');
    expect(line(run({ steps: moved }), '2026-12-16T15:00:00Z')).toBe('Request goes today about 11:40 am');
    expect(planFromRun(run({ steps: moved }), 'priya').actions[2]!.autoNote).toBe(
      'Moved to stay under the daily limit.',
    );
    const sent = run({ status: 'done', finishedAt: '2026-12-15T15:16:00Z', steps: ran(3) });
    expect(autoRunLine(planFromRun(sent, 'priya'), at('2026-12-15T16:00:00Z'), NY, time, 'Priya')).toBe(
      'Request sent · waiting for Priya to accept',
    );
    expect(line(sent, '2026-12-15T16:00:00Z')).toBe('Request sent · waiting for them to accept');
    // someone not active on LinkedIn: the view and the request the same day, and the card says why
    const quiet = [steps[0]!, { ...steps[2]!, seq: 2, dueAt: '2026-12-14T16:10:00Z' }];
    expect(line(run({ steps: quiet, activity: 'quiet', post: undefined }), '2026-12-14T15:01:00Z')).toBe(
      'Not active on LinkedIn lately · request goes today',
    );
    expect(line(run({ steps: quiet, activity: 'unknown', post: undefined }), '2026-12-14T15:01:00Z')).toBe(
      'Could not read their posts · request goes today',
    );
    expect(planFromRun(run({ activity: 'active' }), 'priya').auto!.activity).toBe('active');
    // started in the evening: it begins tomorrow
    const evening = steps.map((s, i) => ({
      ...s,
      dueAt: i < 2 ? '2026-12-15T15:05:00Z' : '2026-12-16T15:15:00Z',
    }));
    expect(line(run({ steps: evening }), '2026-12-15T02:00:00Z')).toBe('Starts tomorrow');
    for (const now of ['2026-12-14T15:01:00Z', '2026-12-14T18:00:00Z'])
      expect(line(run({ steps: ran(2) }), now)).not.toMatch(/[—!]/);
  });

  const settings = { warmUpEnabled: true } as UserSettings;
  const priya = {
    id: 'p1',
    userId: 'u',
    displayName: 'Priya Rao',
    firstName: 'Priya',
    isHuman: true,
    strength: 0.1,
  } as Person;
  const cands = (r: WarmUpRun, now: string, extra: Partial<CoffeeChat> = {}) =>
    generateCandidates({
      userId: 'u',
      now: at(now),
      settings,
      timezone: NY,
      people: new Map([[priya.id, priya]]),
      chats: [
        {
          id: 'c1',
          userId: 'u',
          personId: 'p1',
          stage: 'warming',
          stageEnteredAt: r.startedAt,
          source: 'manual',
          goalTags: [],
          bumpCount: 0,
          priority: 2,
          createdAt: r.startedAt,
          updatedAt: r.startedAt,
          warmUp: planFromRun(r, 'priya'),
          ...extra,
        } as CoffeeChat,
      ],
      lastInboundByChat: new Map(),
      events: [],
      actionItems: [],
      factsByPerson: new Map(),
      targetCompanies: [],
      recommendations: [],
      dismissCounts: new Map(),
    } as unknown as RuleInput).filter((c) => c.kind === 'warm_up_engage' || c.kind === 'new_outreach');

  it('asks nothing of the student, on either day, and nothing after the request went', () => {
    expect(cands(run(), '2026-12-14T16:00:00Z')).toEqual([]);
    expect(cands(run({ steps: ran(2) }), '2026-12-15T15:00:00Z')).toEqual([]);
    const done = run({ status: 'done', finishedAt: '2026-12-15T15:16:00Z', steps: ran(3) });
    const plan = planFromRun(done, 'priya');
    expect(warmUpProgress(plan, at('2026-12-15T16:00:00Z'), NY)).toMatchObject({ ready: false, sent: true });
    expect(cands(done, '2026-12-15T16:00:00Z')).toEqual([]);
    // the request went with no note: said on the step, and still nothing to do
    const blank = run({
      status: 'done',
      finishedAt: '2026-12-15T15:16:00Z',
      steps: ran(3, { note: 'sent_no_note' }),
    });
    expect(planFromRun(blank, 'priya').actions[2]).toMatchObject({
      doneAt: '2026-12-15T15:15:00Z',
      autoNote: 'LinkedIn took no note, so the request went without one.',
    });
    expect(cands(blank, '2026-12-15T16:00:00Z')).toEqual([]);
  });

  it('hands the request back to the student when LinkedIn would not take it', () => {
    const refused = run({
      status: 'done',
      finishedAt: '2026-12-15T15:16:00Z',
      steps: steps.map((s, i) =>
        i < 2
          ? { ...s, status: 'done' as const, ranAt: s.dueAt, attempts: 1 }
          : { ...s, status: 'skipped' as const, note: 'request_refused', ranAt: '2026-12-15T15:16:00Z' },
      ),
    });
    const plan = planFromRun(refused, 'priya');
    expect(plan.actions[2]).toMatchObject({ kind: 'connect', label: 'Send the connection request' });
    expect(plan.actions[2]!.doneAt).toBeUndefined();
    expect(plan.actions[2]!.skippedAt).toBeUndefined();
    const out = cands(refused, '2026-12-15T16:00:00Z');
    expect(out).toHaveLength(1);
    expect(out[0]!.reasonText).toBe('Orbit finished the warm-up. Send Priya the connection request.');
    // a restriction stops the run: the steps left are theirs, and the request is offered by hand
    const restricted = run({
      status: 'stopped',
      stopReason: 'linkedin_restricted',
      finishedAt: '2026-12-15T15:16:00Z',
      steps: steps.map((s, i) =>
        i < 2
          ? { ...s, status: 'done' as const, ranAt: s.dueAt, attempts: 1 }
          : { ...s, status: 'skipped' as const, note: 'stopped' },
      ),
    });
    const back = cands(restricted, '2026-12-15T16:00:00Z');
    expect(back).toHaveLength(1);
    expect(back[0]!.kind).toBe('new_outreach');
    expect(warmUpStopWords('linkedin_restricted', 'Priya')).toBe(
      'LinkedIn would not take the request and may be limiting your account, so Orbit stopped. Nothing else goes.',
    );
  });

  it('ends with the student’s own message for someone who needs no request', () => {
    const msg = steps.map((s) => (s.kind === 'connect' ? { ...s, kind: 'message' as const } : s));
    expect(cands(run({ steps: msg }), '2026-12-14T16:00:00Z')).toEqual([]);
    const done = run({
      status: 'done',
      finishedAt: '2026-12-15T15:16:00Z',
      steps: msg.map((s) => ({
        ...s,
        status: 'done' as const,
        ranAt: s.dueAt,
        attempts: 1,
        ...(s.kind === 'message' ? { note: 'message_ready' } : {}),
      })),
    });
    const plan = planFromRun(done, 'priya');
    // the server sent nothing: the message is still theirs to send
    expect(plan.actions[2]!.doneAt).toBeUndefined();
    const out = cands(done, '2026-12-15T16:00:00Z');
    expect(out).toHaveLength(1);
    expect(out[0]!.reasonText).toBe('Orbit finished the warm-up. Send Priya your message.');
    expect(out[0]!.signals.warmUpSend).toBe('message');
  });

  it('never lets a by-hand replan move a run Orbit is running', () => {
    expect(replanWarmUp(planFromRun(run(), 'priya'), at('2026-12-20T15:00:00Z'), NY)).toBeUndefined();
  });
});

describe('is a warm-up worth it (who is active on LinkedIn)', () => {
  const now = at('2026-12-14T15:00:00Z');
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const post = (days: number, over: { isRepost?: boolean; ownWords?: boolean } = {}) => ({
    at: ago(days),
    ...over,
  });

  it('keeps the thresholds in one place', () => {
    expect(WARMUP_ACTIVITY).toMatchObject({
      minPosts: 2,
      windowDays: 30,
      newestWithinDays: 21,
      reuseDays: 14,
      requestAfterViewMinutes: { min: 30, max: 90 },
    });
  });

  it('is worth it with two posts of their own in 30 days, the newest within 21', () => {
    expect(warmUpWorthIt([post(3), post(20)], now)).toBe(true);
    expect(warmUpWorthIt([post(21), post(29)], now)).toBe(true);
    // one post is not frequent
    expect(warmUpWorthIt([post(1)], now)).toBe(false);
    // two, but the newest is older than 21 days
    expect(warmUpWorthIt([post(22), post(28)], now)).toBe(false);
    // the second is outside the 30 days
    expect(warmUpWorthIt([post(2), post(31)], now)).toBe(false);
    // old posts only, or none
    expect(warmUpWorthIt([post(60), post(90), post(120)], now)).toBe(false);
    expect(warmUpWorthIt([], now)).toBe(false);
  });

  it('does not count a bare repost, and counts a repost with their own words', () => {
    expect(warmUpWorthIt([post(2, { isRepost: true }), post(5, { isRepost: true }), post(9)], now)).toBe(
      false,
    );
    expect(warmUpWorthIt([post(2, { isRepost: true, ownWords: true }), post(9)], now)).toBe(true);
    // a post with no date cannot be called recent
    expect(warmUpWorthIt([{ at: undefined }, { at: null }, post(4)], now)).toBe(false);
  });

  it('keeps the verdict with what it counted, and forgets it after 14 days', () => {
    const mark = linkedinActivityMark([post(3), post(20), post(50)], now);
    expect(mark).toEqual({ verdict: 'active', at: now.toISOString(), posts: 2, newestAt: ago(3) });
    expect(linkedinActivityMark([], now)).toEqual({ verdict: 'quiet', at: now.toISOString(), posts: 0 });
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000);
    expect(activityMarkFresh(mark, later(13))).toBe(true);
    expect(activityMarkFresh(mark, later(14))).toBe(false);
    expect(linkedinActivityOf({ linkedinActivity: mark }, later(1))).toBe('active');
    expect(linkedinActivityOf({ linkedinActivity: mark }, later(15))).toBe('unknown');
    expect(linkedinActivityOf({}, now)).toBe('unknown');
    expect(linkedinActivityOf(undefined, now)).toBe('unknown');
    expect(linkedinActivityOf({ linkedinActivity: { verdict: 'nonsense', at: 'x' } as never }, now)).toBe(
      'unknown',
    );
  });

  it('offers a warm-up only for someone known to be active, and calls the press Connect for someone quiet', () => {
    const active = { linkedinActivity: linkedinActivityMark([post(3), post(20)], now) };
    const quiet = { linkedinActivity: linkedinActivityMark([post(40)], now) };
    expect(warmUpWorthOffering(active, now)).toBe(true);
    expect(warmUpWorthOffering(quiet, now)).toBe(false);
    // not known: not offered, and the press is still called Warm up (Orbit decides when it runs)
    expect(warmUpWorthOffering({}, now)).toBe(false);
    expect(warmUpPressLabel(active, now)).toBe('Warm up');
    expect(warmUpPressLabel({}, now)).toBe('Warm up');
    expect(warmUpPressLabel(quiet, now)).toBe('Connect');
  });
});

describe('the schedule for someone not active', () => {
  const start = at('2026-12-14T15:00:00Z'); // Monday 10:00 New York
  const plan = (over: Partial<Parameters<typeof autoWarmUpSchedule>[0]> = {}) =>
    autoWarmUpSchedule({ now: start, tz: NY, hasPost: false, active: false, random: seeded(11), ...over });

  it('is one profile view, then the request the same day, 30 to 90 minutes after the view', () => {
    for (let seed = 1; seed < 40; seed++) {
      const s = plan({ random: seeded(seed) });
      expect(s.steps.map((x) => x.kind)).toEqual(['view_profile', 'connect']);
      expect(s.steps.map((x) => x.id)).toEqual(['w1', 'w2']);
      const gap = (Date.parse(s.steps[1]!.dueAt) - Date.parse(s.steps[0]!.dueAt)) / 60_000;
      expect(gap).toBeGreaterThanOrEqual(30);
      expect(gap).toBeLessThanOrEqual(90);
      expect(s.steps.map((x) => wallKey(new Date(x.dueAt), NY))).toEqual(['2026-12-14', '2026-12-14']);
      expect(s.readyAt).toBe(s.steps[1]!.dueAt);
    }
  });

  it('has no like even when there is a post, and ends with the message for someone who needs no request', () => {
    expect(plan({ hasPost: true }).steps.map((x) => x.kind)).toEqual(['view_profile', 'connect']);
    expect(plan({ needsRequest: false }).steps.map((x) => x.kind)).toEqual(['view_profile', 'message']);
  });

  it('sends the request the next morning when the press comes late in the day or at night', () => {
    // 16:20 in New York: the view today, no room for the request before 17:00
    const late = plan({ now: at('2026-12-14T21:20:00Z') });
    expect(wallKey(new Date(late.steps[0]!.dueAt), NY)).toBe('2026-12-14');
    expect(wallKey(new Date(late.steps[1]!.dueAt), NY)).toBe('2026-12-15');
    expect(hourIn(late.steps[1]!.dueAt, NY)).toBeLessThan(12);
    // 22:00: both tomorrow, in daytime hours, the request after the view
    const night = plan({ now: at('2026-12-15T03:00:00Z') });
    expect(night.steps.map((x) => wallKey(new Date(x.dueAt), NY))).toEqual(['2026-12-15', '2026-12-15']);
    for (const st of [...late.steps, ...night.steps])
      expect(inWorkingHours(new Date(st.dueAt), NY)).toBe(true);
    expect(Date.parse(night.steps[1]!.dueAt)).toBeGreaterThan(Date.parse(night.steps[0]!.dueAt));
  });
});
