import { describe, expect, it } from 'vitest';
import { acceptedLine, afterAcceptState, DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT } from '../linkedin/afterAccept';

/** A LinkedIn message kept for after a request: waiting until they accept, then a ready message. */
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
