/**
 * Pacing off (PACING_ENABLED in core, docs/pacing.md): nothing leaves Orbit at a time Orbit chose. Schedule send is
 * the student's own time, for emails only; the outbox sends it then, checked again. A send Orbit timed itself (an
 * older build's plan) waits for the student instead, and a picked time missed by more than half a day waits too.
 */
import type { OutboundMessage, User } from '@orbit/core';
import { newId, PACING_ENABLED } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { loadDemo } from './demo';
import { emailSendError, NOT_SENT_LATER_TEXT } from './linkedinSendWords';
import { waitsForYou } from './queue';
import {
  cancelScheduled,
  LINKEDIN_NOW_ONLY,
  scheduleAt,
  scheduledSends,
  scheduleSends,
} from './scheduledSends';
import { approveAndSend, MISSED_PICKED_MS, pickedTimeProblem, sendDueQueued } from './send';

let user: User;

beforeAll(async () => {
  user = await loadDemo({ reset: true });
}, 90_000);

const MIN = 60_000;

/** Email drafts to people nobody wrote to lately, so no cooldown holds them. */
async function freshEmailDrafts(n: number): Promise<OutboundMessage[]> {
  const recent = new Set(
    (
      await db.outbound
        .where('userId')
        .equals(user.id)
        .filter((o) => ['sent', 'queued', 'sending', 'handed_off', 'approved'].includes(o.status))
        .toArray()
    ).map((o) => o.personId),
  );
  const seen = new Set<string>();
  const drafts = await db.outbound
    .where('userId')
    .equals(user.id)
    .filter((o) => {
      if (o.channel !== 'gmail' || o.status !== 'draft' || !o.toEmail || recent.has(o.personId)) return false;
      if (seen.has(o.personId)) return false;
      seen.add(o.personId);
      return true;
    })
    .toArray();
  return drafts.slice(0, n);
}

describe('Schedule send with pacing off', () => {
  it('is the switch the live version ships with', () => {
    expect(PACING_ENABLED).toBe(false);
  });

  it('refuses a time Orbit would pick, a LinkedIn message, a time too soon or too far ahead', () => {
    const now = new Date('2026-12-05T15:00:00Z');
    const email = { channel: 'gmail' as const };
    const soon = new Date(now.getTime() + MIN);
    const tomorrow = new Date(now.getTime() + 18 * 60 * MIN);
    expect(pickedTimeProblem(email, tomorrow, false, now)).toBe(
      'Orbit does not pick send times. Send it now, or pick a time.',
    );
    expect(pickedTimeProblem({ channel: 'linkedin' }, tomorrow, true, now)).toBe(
      'Only emails can be scheduled. A LinkedIn message goes when you press Send.',
    );
    expect(pickedTimeProblem(email, soon, true, now)).toBe('Pick a time later than now.');
    expect(pickedTimeProblem(email, new Date(now.getTime() + 61 * 86_400_000), true, now)).toBe(
      'Pick a time in the next 60 days.',
    );
    expect(pickedTimeProblem(email, tomorrow, true, now)).toBeUndefined();
  });

  it('a send at a time Orbit planned is refused: the draft stays a draft', async () => {
    const [d] = await freshEmailDrafts(1);
    expect(d).toBeTruthy();
    const now = new Date();
    const r = await approveAndSend(user, d!.id, d!.bodyDraft, d!.subject, now, {
      scheduleAt: new Date(now.getTime() + 60 * MIN),
    });
    expect(r.ok).toBe(false);
    expect((await db.outbound.get(d!.id))!.status).toBe('draft');
    // the chat's old planner gets the same answer
    const [s] = await scheduleSends(
      user,
      [{ id: d!.id, personId: d!.personId, at: new Date(now.getTime() + 60 * MIN) }],
      now,
    );
    expect(s!.ok).toBe(false);
    expect((await db.outbound.get(d!.id))!.status).toBe('draft');
  });

  it('every email at the one time picked, together; LinkedIn stays a draft; it goes at that time, checked again', async () => {
    const emails = await freshEmailDrafts(2);
    expect(emails.length).toBe(2);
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
    const now = new Date();
    const at = new Date(now.getTime() + 3 * 60 * MIN);
    const out = await scheduleAt(user, [...emails, li], at, now);
    expect(out.find((o) => o.id === li.id)).toEqual({ id: li.id, ok: false, error: LINKEDIN_NOW_ONLY });
    expect((await db.outbound.get(li.id))!.status).toBe('draft');
    for (const e of emails) {
      const row = (await db.outbound.get(e.id))!;
      expect(row.status).toBe('queued');
      expect(row.sendAt).toBe(at.toISOString());
      expect(row.pickedTime).toBe(true);
      expect(waitsForYou(row, now.getTime())).toBe(false);
    }
    // nothing goes before its time
    expect((await sendDueQueued(user, new Date(at.getTime() - MIN))).length).toBe(0);
    // at its time, both go (no gap Orbit adds, no spreading)
    const sent = await sendDueQueued(user, new Date(at.getTime() + MIN));
    expect(
      sent
        .filter((r) => r.ok)
        .map((r) => r.id)
        .sort(),
    ).toEqual(emails.map((e) => e.id).sort());
  });

  it("a send Orbit timed itself (an older build's plan) never goes: it waits for the student's Send now or Cancel", async () => {
    const [d] = await freshEmailDrafts(1);
    const now = new Date();
    const at = new Date(now.getTime() + 30 * MIN);
    // what the older build left: queued for Orbit's own time, with no mark that the student picked it
    await db.outbound.update(d!.id, {
      status: 'queued',
      autopilot: true,
      sendAt: at.toISOString(),
      queuedAt: now.toISOString(),
      approvedAt: now.toISOString(),
    });
    const later = new Date(at.getTime() + 10 * MIN);
    expect((await sendDueQueued(user, later)).find((r) => r.id === d!.id)).toBeUndefined();
    const row = (await db.outbound.get(d!.id))!;
    expect(row.status).toBe('queued');
    expect(waitsForYou(row, later.getTime())).toBe(true);
    // it is listed under Scheduled, and Cancel makes it a draft again
    expect((await scheduledSends(user.id)).some((o) => o.id === d!.id)).toBe(true);
    expect(await cancelScheduled(user.id, d!.id)).toBe(true);
    expect((await db.outbound.get(d!.id))!.status).toBe('draft');
  });

  it('a picked time missed by more than half a day waits for the student instead of going late', async () => {
    const [d] = await freshEmailDrafts(1);
    const now = new Date();
    const at = new Date(now.getTime() + 10 * MIN);
    const [r] = await scheduleAt(user, [d!], at, now);
    expect(r!.ok).toBe(true);
    const muchLater = new Date(at.getTime() + MISSED_PICKED_MS + 60 * MIN);
    expect((await sendDueQueued(user, muchLater)).find((x) => x.id === d!.id)).toBeUndefined();
    expect((await db.outbound.get(d!.id))!.status).toBe('queued');
    expect(await cancelScheduled(user.id, d!.id)).toBe(true);
    expect((await db.outbound.get(d!.id))!.pickedTime).toBeUndefined();
  });

  it("says plainly when the server put back a send at Orbit's own time", () => {
    expect(emailSendError('not_sent_later')).toBe(NOT_SENT_LATER_TEXT);
    expect(NOT_SENT_LATER_TEXT).not.toMatch(/[—–!]/);
  });
});
