import type { OutboundMessage, User } from '@orbit/core';
import { newId, nextSendWindow, SEND_CAPS, WINDOW_END, WINDOW_START } from '@orbit/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { loadDemo } from './demo';
import {
  cancelScheduled,
  LINKEDIN_WAITS,
  planSchedule,
  planSpread,
  scheduledSends,
  scheduleSends,
} from './scheduledSends';
import { sendDueQueued } from './send';
import { nextSlotAfter } from './sendSpread';
import { draftLists } from './today';

// pacing is switched off in the live version (PACING_ENABLED in core, docs/pacing.md); these tests keep it working, with
// the switch on, for when it comes back
vi.mock('@orbit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@orbit/core')>()),
  PACING_ENABLED: true,
}));

let user: User;

beforeAll(async () => {
  user = await loadDemo({ reset: true });
}, 90_000);

const MIN = 60_000;

/** Weekday and minutes past midnight of an instant in a zone. */
function inZone(d: Date, tz: string): { weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { weekday: get('weekday'), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}
const windowStart = WINDOW_START.hour * 60 + WINDOW_START.minute;
const windowEnd = WINDOW_END.hour * 60 + WINDOW_END.minute;

describe('scheduled send timing (plan 29 §B2.1: one window)', () => {
  it('spreads sends over the recipient’s Tuesday to Thursday mornings, a day at a time, never closer than 25 minutes', () => {
    // a Friday afternoon in New York: everything waits for Tuesday
    const start = new Date('2026-10-09T19:30:00Z');
    const tz = 'America/New_York';
    const times = planSpread({ count: 9, start, perDay: 3, seed: 3, zones: tz });
    expect(times).toHaveLength(9);
    const perDay = new Map<string, number>();
    for (const t of times) {
      const z = inZone(t, tz);
      expect(['Tue', 'Wed', 'Thu']).toContain(z.weekday);
      expect(z.minutes).toBeGreaterThanOrEqual(windowStart);
      expect(z.minutes).toBeLessThanOrEqual(windowEnd);
      const k = t.toDateString();
      perDay.set(k, (perDay.get(k) ?? 0) + 1);
    }
    for (const n of perDay.values()) expect(n).toBeLessThanOrEqual(3);
    for (let i = 1; i < times.length; i++) {
      const gap = times[i]!.getTime() - times[i - 1]!.getTime();
      expect(gap).toBeGreaterThanOrEqual(25 * MIN);
    }
    // the first one is never right away
    expect(times[0]!.getTime() - start.getTime()).toBeGreaterThanOrEqual(10 * MIN);
    // and never before the shared window says
    expect(times[0]!.getTime()).toBeGreaterThanOrEqual(
      Date.parse(nextSendWindow(start, tz, 'gmail', () => 0).notBefore),
    );
  });

  it('plans each send in its own recipient’s zone', () => {
    const start = new Date('2026-10-12T12:00:00Z');
    const zones = ['Asia/Tokyo', 'Europe/London', 'America/Los_Angeles'];
    const times = planSpread({ count: 3, start, perDay: 5, seed: 11, zones });
    times.forEach((t, i) => {
      const z = inZone(t, zones[i]!);
      expect(['Tue', 'Wed', 'Thu']).toContain(z.weekday);
      expect(z.minutes).toBeGreaterThanOrEqual(windowStart);
      expect(z.minutes).toBeLessThanOrEqual(windowEnd);
    });
  });

  it('a missed send moves to the next slot inside the window, a gap after the last one', () => {
    const tz = 'America/Chicago';
    // Wednesday 9:00 Chicago, the last one went at 8:50
    const now = new Date('2026-10-14T14:00:00Z');
    const last = new Date('2026-10-14T13:50:00Z');
    const next = nextSlotAfter(last, now, 5, tz);
    expect(next.getTime() - last.getTime()).toBeGreaterThanOrEqual(25 * MIN);
    const z = inZone(next, tz);
    expect(z.weekday).toBe('Wed');
    expect(z.minutes).toBeLessThanOrEqual(windowEnd);
    // after the window closed, the next send day
    const late = new Date('2026-10-14T17:00:00Z');
    expect(inZone(nextSlotAfter(undefined, late, 5, tz), tz).weekday).toBe('Thu');
  });
});

describe('scheduled sends in the demo', () => {
  it('schedules the day’s email drafts in their windows, sends one at a time with a gap, spreads out what it missed, and can be cancelled', async () => {
    const [suggestions, outbound, briefs] = await Promise.all([
      db.suggestions.where('userId').equals(user.id).toArray(),
      db.outbound.where('userId').equals(user.id).toArray(),
      db.briefs.where('userId').equals(user.id).toArray(),
    ]);
    const latest = briefs.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))[0];
    const now = new Date();
    const ids = draftLists(suggestions, outbound, latest, now)
      .forToday.map((s) => s.outboundMessageId)
      .filter((x): x is string => !!x);
    const drafts = (await db.outbound.bulkGet(ids))
      .filter((d) => d && d.status === 'draft' && d.channel === 'gmail')
      .slice(0, 3);
    expect(drafts.length).toBeGreaterThan(1);
    const plan = await planSchedule(user, drafts as never, { perDay: 6, now });
    const results = await scheduleSends(user, plan, now);
    const scheduled = results.filter((r) => r.ok);
    expect(scheduled.length).toBeGreaterThan(1);
    const queue = await scheduledSends(user.id);
    expect(queue.map((o) => o.autopilot)).toEqual(queue.map(() => true));
    for (const o of queue) {
      const person = (await db.people.get(o.personId))!;
      const z = inZone(new Date(o.sendAt!), person.timezone ?? user.timezone);
      expect(['Tue', 'Wed', 'Thu']).toContain(z.weekday);
    }

    // Orbit was closed past every time: one goes, the rest move to later slots, never a burst
    const later = new Date(new Date(queue.at(-1)!.sendAt!).getTime() + 5 * MIN);
    const first = await sendDueQueued(user, later);
    expect(first.filter((r) => r.ok).length).toBeLessThanOrEqual(1);
    const after = await scheduledSends(user.id);
    for (const o of after) expect(new Date(o.sendAt!).getTime()).toBeGreaterThanOrEqual(later.getTime());
    const moved = after.map((o) => new Date(o.sendAt!).getTime());
    for (let i = 1; i < moved.length; i++) expect(moved[i]! - moved[i - 1]!).toBeGreaterThanOrEqual(25 * MIN);

    // a planned send can be taken back: a draft again, untouched
    const one = after[0]!;
    expect(await cancelScheduled(user.id, one.id)).toBe(true);
    const back = (await db.outbound.get(one.id))!;
    expect(back.status).toBe('draft');
    expect(back.autopilot).toBeUndefined();
  });

  it('refuses a LinkedIn draft with the one reason: LinkedIn always waits for a tap', async () => {
    const person = (await db.people
      .where('userId')
      .equals(user.id)
      .filter((p) => !!p.linkedinUrl)
      .first())!;
    const li: OutboundMessage = {
      id: newId('out'),
      userId: user.id,
      personId: person.id,
      channel: 'linkedin',
      kind: 'outreach',
      toLinkedinUrl: person.linkedinUrl,
      bodyDraft: `Hi ${person.firstName}, I would love to hear how you got into your work.`,
      status: 'draft',
      generatedBy: 'template',
      createdAt: new Date().toISOString(),
    };
    await db.outbound.add(li);
    const plan = await planSchedule(user, [li], { now: new Date() });
    const [r] = await scheduleSends(user, plan, new Date());
    expect(r).toEqual({ id: li.id, ok: false, error: LINKEDIN_WAITS });
    expect((await db.outbound.get(li.id))!.status).toBe('draft');
  });

  it("a send Orbit approved itself (an older build's trust ladder or autopilot) never goes: at its time it is a draft again", async () => {
    const recent = new Set(
      (
        await db.outbound
          .where('userId')
          .equals(user.id)
          .filter((o) => ['sent', 'queued', 'sending', 'handed_off'].includes(o.status))
          .toArray()
      ).map((o) => o.personId),
    );
    const draft = await db.outbound
      .where('userId')
      .equals(user.id)
      .filter((o) => o.channel === 'gmail' && o.status === 'draft' && !!o.toEmail && !recent.has(o.personId))
      .first();
    expect(draft).toBeTruthy();
    const now = new Date();
    const at = new Date(now.getTime() + 60 * MIN);
    const [r] = await scheduleSends(user, [{ id: draft!.id, personId: draft!.personId, at }], now);
    expect(r!.ok).toBe(true);
    // what an older build left behind: the same planned send, approved by Orbit itself
    await db.outbound.update(draft!.id, { autoSent: true });
    const out = await sendDueQueued(user, new Date(at.getTime() + MIN));
    expect(out.find((x) => x.id === draft!.id)).toBeUndefined();
    const row = (await db.outbound.get(draft!.id))!;
    expect(row.status).toBe('draft');
    expect(row.sentAt).toBeUndefined();
    expect(row.autopilot).toBeUndefined();
    expect(row.autoSent).toBeUndefined();
    expect(row.sendAt).toBeUndefined();
    // nothing on the record says Orbit sent anything
    const audit = await db.audit
      .where('userId')
      .equals(user.id)
      .filter((a) => a.objectId === draft!.id && /sent/.test(a.action))
      .toArray();
    expect(audit).toEqual([]);
  });

  it('the planner’s day is the student’s own email limit, never above the cap table', async () => {
    await db.settings.update(user.id, { dailySendCapGmail: 2 });
    const drafts = await db.outbound
      .where('userId')
      .equals(user.id)
      .filter((o) => o.channel === 'gmail' && o.status === 'draft')
      .limit(5)
      .toArray();
    expect(drafts.length).toBeGreaterThan(0);
    // the demo's drafts depend on the day it is seeded: copies make five whatever the date
    for (let i = drafts.length; i < 5; i++) {
      const copy = { ...drafts[i % drafts.length]!, id: `${drafts[0]!.id}_copy${i}` };
      await db.outbound.put(copy);
      drafts.push(copy);
    }
    const plan = await planSchedule(user, drafts, { perDay: 6, now: new Date() });
    const perDay = new Map<string, number>();
    for (const p of plan) perDay.set(p.at.toDateString(), (perDay.get(p.at.toDateString()) ?? 0) + 1);
    for (const n of perDay.values()) expect(n).toBeLessThanOrEqual(2);
    await db.settings.update(user.id, { dailySendCapGmail: SEND_CAPS.gmailPerDay });
  });
});
