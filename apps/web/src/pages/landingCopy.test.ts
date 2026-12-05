import { describe, expect, it } from 'vitest';
import { connectText, faqItems, privacyLine, promises } from './landingCopy';

/** Every word the page says about connecting and privacy, for one way Orbit runs. */
const allText = (google: boolean) =>
  [
    connectText(google),
    privacyLine(google),
    ...promises(google).flatMap((p) => [p.title, p.text]),
    ...faqItems(google).flat(),
  ].join('\n');

describe('the landing page tells one story for a browser-only Orbit', () => {
  const local = allText(false);

  it('does not talk about signing in to LinkedIn, or about Gmail and Calendar access', () => {
    expect(local).not.toMatch(/gmail/i);
    // the one mention of a calendar is the line that says Orbit does not sign in to it
    expect(local.match(/calendar/gi)).toHaveLength(1);
    expect(privacyLine(false)).toMatch(/does not sign in to your LinkedIn, email or calendar/);
    expect(local).not.toMatch(/sign in to linkedin/i);
    expect(local).not.toMatch(/you connect your linkedin/i);
    expect(local).not.toMatch(/10 LinkedIn messages a day/);
  });

  it('says the LinkedIn file is uploaded, kept in this browser, and that every message is sent by the student', () => {
    expect(connectText(false)).toBe(
      'Upload your LinkedIn connections file. Orbit learns who you know and how well.',
    );
    expect(privacyLine(false)).toContain('saved in this browser');
    expect(privacyLine(false)).toContain('you send each message yourself');
    const faq = Object.fromEntries(faqItems(false));
    expect(faq['What happens to my LinkedIn data?']).toBe(
      'You upload your connections file. It is saved in this browser and only used to find people worth meeting.',
    );
    expect(faq['Is it safe for my LinkedIn account?']).toMatch(/never signs in to your LinkedIn/);
    expect(promises(false).map((p) => p.title)).toEqual([
      'Nothing is sent without you',
      'No LinkedIn login',
      'Kept in your browser',
      'Yours to take or wipe',
    ]);
  });
});

describe('with Google sign-in set up, the page still says what connects', () => {
  const account = allText(true);

  it('names Gmail and Calendar, and the LinkedIn pace', () => {
    expect(account).toMatch(/Gmail/);
    expect(account).toMatch(/Calendar/);
    expect(connectText(true)).toMatch(/^Sign in to LinkedIn/);
    expect(promises(true)[1]!.title).toBe('LinkedIn-safe limits');
  });
});

describe('both stories use plain words', () => {
  it('have no em dash and no exclamation mark', () => {
    for (const g of [true, false]) expect(allText(g)).not.toMatch(/[—!]/);
  });

  it('answer the same questions in the same order', () => {
    expect(faqItems(false).map(([q]) => q)).toEqual(faqItems(true).map(([q]) => q));
    expect(faqItems(false)).toHaveLength(7);
  });
});
