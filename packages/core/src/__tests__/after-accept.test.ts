import { describe, expect, it } from 'vitest';
import {
  AFTER_ACCEPT_APPROVAL_DAYS,
  AFTER_ACCEPT_JITTER_MS,
  AFTER_ACCEPT_MIN_DELAY_MS,
  acceptedLine,
  afterAcceptApprovalHolds,
  afterAcceptApproved,
  afterAcceptAskLine,
  afterAcceptDelay,
  afterAcceptEarliest,
  afterAcceptEdited,
  afterAcceptHash,
  afterAcceptScheduledLine,
  afterAcceptSendAt,
  afterAcceptState,
  afterAcceptStepLine,
  afterAcceptTapLine,
  afterAcceptWaitLine,
  DRAFT_ACCEPTED,
  DRAFT_AFTER_ACCEPT,
  offPipeline,
} from '../linkedin/afterAccept';

/** A LinkedIn message kept for after a request: waiting until they accept, then a ready message. */
describe('offPipeline', () => {
  it('every card of theirs archived: off; one live card, or no card at all: not', () => {
    expect(offPipeline([{ stage: 'archived' }])).toBe(true);
    expect(offPipeline([{ stage: 'archived' }, { stage: 'archived' }])).toBe(true);
    // put back, or added again beside the old card
    expect(offPipeline([{ stage: 'archived' }, { stage: 'identified' }])).toBe(false);
    expect(offPipeline([{ stage: 'identified' }])).toBe(false);
    // a request sent to someone who never had a card
    expect(offPipeline([])).toBe(false);
  });
});

describe('afterAcceptState', () => {
  const draft = (error?: string, status = 'draft', channel = 'linkedin') =>
    ({ error, status, channel }) as Parameters<typeof afterAcceptState>[0];

  it('waits while they have not accepted', () => {
    expect(afterAcceptState(draft(DRAFT_AFTER_ACCEPT), {})).toBe('waiting');
    expect(afterAcceptState(draft(DRAFT_AFTER_ACCEPT))).toBe('waiting');
  });

  it('is ready once they are a connection, or the server says they accepted', () => {
    expect(afterAcceptState(draft(DRAFT_AFTER_ACCEPT), { linkedinConnectedOn: '2026-12-01' })).toBe(
      'accepted',
    );
    expect(afterAcceptState(draft(DRAFT_ACCEPTED), {})).toBe('accepted');
  });

  it('is nothing for any other draft: no mark, an error, sent, or another channel', () => {
    expect(afterAcceptState(draft(undefined), {})).toBeUndefined();
    expect(afterAcceptState(draft('unipile_422'), {})).toBeUndefined();
    expect(afterAcceptState(draft(DRAFT_AFTER_ACCEPT, 'sent'), {})).toBeUndefined();
    expect(afterAcceptState(draft(DRAFT_AFTER_ACCEPT, 'failed'), {})).toBeUndefined();
    expect(afterAcceptState(draft(DRAFT_AFTER_ACCEPT, 'draft', 'gmail'), {})).toBeUndefined();
  });

  it('says who accepted, plainly', () => {
    expect(acceptedLine('Jane')).toBe('Jane accepted your request');
    expect(acceptedLine(undefined)).toBe('They accepted your request');
    expect(acceptedLine('Jane')).not.toMatch(/[—!]/);
  });
});

/** The approved follow-up after an accept: a human pause of 5 to 15 minutes, bound to the exact words. */
describe('after the accept', () => {
  const accepted = new Date('2026-12-06T20:37:00Z');

  it('names the delays as constants: at least 5 minutes, up to 10 more, approval good for 30 days', () => {
    expect(AFTER_ACCEPT_MIN_DELAY_MS).toBe(5 * 60_000);
    expect(AFTER_ACCEPT_JITTER_MS).toBe(10 * 60_000);
    expect(AFTER_ACCEPT_APPROVAL_DAYS).toBe(30);
  });

  it('waits 5 to 15 minutes, never under 5, at every random draw', () => {
    expect(afterAcceptDelay(() => 0)).toBe(5 * 60_000);
    expect(afterAcceptDelay(() => 0.5)).toBe(10 * 60_000);
    expect(afterAcceptDelay(() => 1)).toBeLessThan(15 * 60_000);
    expect(afterAcceptDelay(() => -3)).toBe(5 * 60_000);
    for (let i = 0; i < 500; i++) {
      const d = afterAcceptDelay();
      expect(d).toBeGreaterThanOrEqual(AFTER_ACCEPT_MIN_DELAY_MS);
      expect(d).toBeLessThan(AFTER_ACCEPT_MIN_DELAY_MS + AFTER_ACCEPT_JITTER_MS);
    }
  });

  it('sends at the accept plus the delay, or the delay after a late notice, and not at all when noticed hours late', () => {
    const at = (noticedMin: number, r: number) =>
      afterAcceptSendAt(accepted, new Date(accepted.getTime() + noticedMin * 60_000), () => r);
    expect(at(1, 0)?.toISOString()).toBe('2026-12-06T20:42:00.000Z');
    expect(at(1, 0.5)?.toISOString()).toBe('2026-12-06T20:47:00.000Z');
    // noticed 30 minutes late: the delay runs from the notice, so it never goes the moment it is seen
    expect(at(30, 0)?.toISOString()).toBe('2026-12-06T21:12:00.000Z');
    expect(at(121, 0)).toBeUndefined();
    // a clock that says the accept is in the future counts from the notice
    expect(afterAcceptSendAt(new Date(accepted.getTime() + 60_000), accepted, () => 0)?.toISOString()).toBe(
      '2026-12-06T20:42:00.000Z',
    );
    expect(afterAcceptEarliest(accepted).toISOString()).toBe('2026-12-06T20:42:00.000Z');
  });

  it('holds an approval for 30 days and binds it to the exact words', () => {
    expect(afterAcceptApprovalHolds('2026-11-07T20:37:00Z', accepted)).toBe(true);
    expect(afterAcceptApprovalHolds('2026-11-06T20:36:00Z', accepted)).toBe(false);
    expect(afterAcceptApprovalHolds('not a date', accepted)).toBe(false);
    const body = 'Thanks for connecting, Bach. Could we talk for 15 minutes?';
    const approvedAt = '2026-12-01T10:00:00Z';
    const o = { bodyDraft: body, afterAccept: { hash: afterAcceptHash(body), approvedAt } };
    expect(afterAcceptHash(`  ${body}\n`)).toBe(afterAcceptHash(body));
    expect(afterAcceptApproved(o, accepted)).toBe(true);
    expect(afterAcceptEdited(o)).toBe(false);
    const edited = { ...o, bodyFinal: `${body} Thanks.` };
    expect(afterAcceptApproved(edited, accepted)).toBe(false);
    expect(afterAcceptEdited(edited)).toBe(true);
    expect(afterAcceptApproved({ bodyDraft: body }, accepted)).toBe(false);
    expect(afterAcceptApproved(o, new Date('2027-01-05T10:00:00Z'))).toBe(false);
  });

  it('says it plainly, with no dashes or exclamation marks', () => {
    const lines = [
      afterAcceptStepLine('Bach'),
      afterAcceptWaitLine('Bach', true),
      afterAcceptWaitLine('Bach', false, true),
      afterAcceptWaitLine('Bach', false),
      afterAcceptScheduledLine('Bach', new Date('2026-12-06T20:45:00Z'), 'America/New_York'),
      afterAcceptTapLine('Bach', new Date('2026-12-06T20:42:00Z'), 'America/New_York'),
      afterAcceptAskLine('Bach'),
    ];
    expect(lines[0]).toBe('Sends on its own about 5 minutes after Bach accepts. Edit or cancel any time.');
    expect(lines[4]).toBe('Sends about 3:45 pm, after Bach accepted');
    expect(lines[5]).toBe('Sends at 3:42 pm, 5 minutes after Bach accepted');
    expect(lines[6]).toBe('Bach accepted. Send it now?');
    for (const l of lines) expect(l).not.toMatch(/[—–!]/);
  });
});
