import { describe, expect, it } from 'vitest';
import { followUpWords, joinNoteAndFollowUp } from '../linkedin/afterAccept';

const ROBOTIC = /happy to work around|pick your brain|hope this finds you|tell me about your work|[—–!]/i;

describe('followUpWords', () => {
  it('is the whole first message when no note went, built from every fact it has', () => {
    const text = followUpWords({
      first: 'Matthew',
      company: 'Stripe',
      title: 'Product Manager',
      sharedSchool: 'University of California, Berkeley',
      me: { year: 'sophomore', school: 'UC Berkeley', aim: 'product management' },
    });
    expect(text).toBe(
      "Hey Matthew, saw you went from Berkeley to product manager at Stripe. I'm a sophomore at Berkeley now, trying to get into product management. Would love to hear how you made the jump. Any chance you'd have 15 min in the next couple weeks? No worries if not.",
    );
    expect(text).not.toMatch(ROBOTIC);
  });

  it('names their role and company when there is no shared school', () => {
    const text = followUpWords({
      first: 'Matthew',
      company: 'Stripe',
      title: 'Software Engineer',
      me: { year: 'junior', school: 'Cornell University' },
    });
    expect(text).toMatch(
      /^Hey Matthew, saw you're a software engineer at Stripe\. I'm a junior at Cornell\./,
    );
    expect(text).toContain('what the work is actually like');
  });

  it('leads with the post a warm-up engaged with', () => {
    const text = followUpWords({
      first: 'Jane',
      company: 'Ramp',
      hook: 'their post about onboarding analysts',
    });
    expect(text).toMatch(/^Hey Jane, I read your post about onboarding analysts\./);
    expect(text).toContain('a couple of questions about it');
  });

  it('degrades to a short honest message with only a name', () => {
    const text = followUpWords({ first: 'Jane' });
    expect(text).toBe(
      "Hey Jane, thanks for connecting. Would love to hear what you wish you'd known when you were starting out. Any chance you'd have 15 min in the next couple weeks? No worries if not.",
    );
  });

  it('is empty with no first name', () => {
    expect(followUpWords({ company: 'Stripe' })).toBe('');
  });

  it('after a note, thanks them and asks the specific question without repeating the note', () => {
    const text = followUpWords({
      first: 'Matthew',
      company: 'Stripe',
      title: 'Product Manager',
      sharedSchool: 'Berkeley',
      note: 'Hi Matthew, fellow Berkeley student here, going for product roles.',
      me: { aim: 'break into product' },
    });
    expect(text).toBe(
      "Hey Matthew, thanks for accepting. Would love to hear how you made the jump from Berkeley to product manager at Stripe, and what you'd tell someone trying to get into product. Any chance you'd have 15 min in the next couple weeks?",
    );
  });

  it('after a note, names the hook only when the note did not', () => {
    const named = followUpWords({
      first: 'Jane',
      hook: 'onboarding',
      note: 'Hi Jane, loved your post on onboarding.',
    });
    expect(named).not.toContain('I read your post');
    const unnamed = followUpWords({
      first: 'Jane',
      hook: 'onboarding',
      note: 'Hi Jane, Cornell junior here.',
    });
    expect(unnamed).toContain('I read your post about onboarding.');
  });

  it('skips a title that is not a plain role', () => {
    const text = followUpWords({ first: 'Sam', company: 'Acme', title: 'Founder & CEO' });
    expect(text).toMatch(/^Hey Sam, saw you're at Acme\./);
  });
});

describe('joinNoteAndFollowUp', () => {
  it('keeps one greeting and one ask when the note already asks', () => {
    const note = 'Hi Jane, Cornell junior going for product. Would love 15 min to hear how you got to Ramp?';
    const follow = followUpWords({ first: 'Jane', company: 'Ramp', note });
    const kept = joinNoteAndFollowUp(note, follow);
    expect(kept).toBe(
      'Hi Jane, thanks for connecting. Cornell junior going for product. Would love 15 min to hear how you got to Ramp?',
    );
  });

  it('drops the follow-up greeting when it opens on a tie', () => {
    const kept = joinNoteAndFollowUp(
      'Hi Jane, Cornell junior here.',
      "Hey Jane, saw you're at Ramp. Would love to hear how you ended up there.",
    );
    expect(kept).toBe(
      "Hi Jane, Cornell junior here.\n\nSaw you're at Ramp. Would love to hear how you ended up there.",
    );
  });

  it('keeps the student’s own words after the note', () => {
    const kept = joinNoteAndFollowUp(
      'Hi Jane, quick note from a Cornell junior. 15 min?',
      'Thanks for connecting, Jane. I also run the fintech club.',
    );
    expect(kept).toBe(
      'Hi Jane, thanks for connecting. Quick note from a Cornell junior. 15 min?\n\nI also run the fintech club.',
    );
  });

  it('returns either side alone when the other is empty', () => {
    expect(joinNoteAndFollowUp('', 'Hey Jane, thanks for connecting.')).toBe(
      'Hey Jane, thanks for connecting.',
    );
    expect(joinNoteAndFollowUp('Hi Jane.', '')).toBe('Hi Jane.');
  });
});
