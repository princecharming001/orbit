import { describe, expect, it } from 'vitest';
import { addDaysKey, nextSendWindow, zonedParts } from '../compose/window';
import { SEND_CAPS } from '../safety/rules';

/** Plan 29 §B2.1: one cap table, read by the browser's outbox and the server's send job. */
describe('the cap table', () => {
  it('holds the numbers the plan names', () => {
    expect(SEND_CAPS).toEqual({
      gmailPerDay: 15,
      linkedinPerDay: 10,
      gmailSalesFirstTouchesPerDay: 30,
      linkedinInvitesPerDay: 15,
      linkedinInvitesPerWeek: 60,
    });
    // nothing in the table is for sends on Orbit's own: there are none
    expect(Object.keys(SEND_CAPS).some((k) => /auto/i.test(k))).toBe(false);
  });
});

/** The window the browser planner now schedules with (plan 29 §B2.1), and the day arithmetic it exports. */
describe('the shared send window', () => {
  it('counts calendar days by key, across a month end', () => {
    expect(addDaysKey('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDaysKey('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('lands on a Tuesday to Thursday morning in the recipient’s zone, with bounded jitter', () => {
    // Friday 15:30 in Tokyo
    const now = new Date('2026-10-09T06:30:00Z');
    const w = nextSendWindow(now, 'Asia/Tokyo', 'gmail', () => 0.999);
    const p = zonedParts(new Date(w.notBefore), 'Asia/Tokyo');
    expect(p.weekday).toBe(2);
    expect(p.hour).toBe(8);
    expect(p.minute).toBe(20);
    // inside the window, the send is now plus jitter, never past the window's end
    const inside = new Date('2026-10-13T01:20:00Z');
    const w2 = nextSendWindow(inside, 'Asia/Tokyo', 'gmail', () => 0.999);
    expect(zonedParts(new Date(w2.notBefore), 'Asia/Tokyo')).toMatchObject({ hour: 10, minute: 30 });
  });
});
