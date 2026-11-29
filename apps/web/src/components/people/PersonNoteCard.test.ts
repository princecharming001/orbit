import { describe, expect, it } from 'vitest';
import { callHeading, unreadPart, withCallHeading } from './PersonNoteCard';

describe("a person's one running note", () => {
  it('a call adds its day as a heading at the end, once', () => {
    const heading = callHeading('2026-11-21T22:00:00Z', 'America/Los_Angeles');
    expect(heading).toBe('Nov 21 call');
    const once = withCallHeading('Met at the career fair.', heading);
    expect(once).toBe('Met at the career fair.\n\nNov 21 call\n');
    // the same call's "Add a note" again adds nothing
    expect(withCallHeading(`${once}She offered a referral.`, heading)).toBe(`${once}She offered a referral.`);
    // an empty note starts with the heading
    expect(withCallHeading('', heading)).toBe('Nov 21 call\n');
  });

  it("the call's day is the student's own day, not UTC's", () => {
    // 1 am UTC on the 22nd is still the 21st in California
    expect(callHeading('2026-11-22T01:00:00Z', 'America/Los_Angeles')).toBe('Nov 21 call');
  });

  it('Orbit reads only what was added since it last read the note; an edit earlier on reads it all again', () => {
    expect(unreadPart('A.\n\nNov 21 call\nOffered a referral.', 'A.')).toBe(
      'Nov 21 call\nOffered a referral.',
    );
    expect(unreadPart('A.', 'A.')).toBe('');
    expect(unreadPart('B changed.', 'A.')).toBe('B changed.');
    expect(unreadPart('Fresh note', '')).toBe('Fresh note');
  });
});
