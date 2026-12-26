import { describe, expect, it } from 'vitest';
import { faqItems } from './landingCopy';

/** Every word the page's questions say about connecting and privacy, for one way Orbit runs. */
const allText = (google: boolean) => faqItems(google).flat().join('\n');

describe('the landing page tells one story for a browser-only Orbit', () => {
  const local = allText(false);

  it('does not talk about signing in to LinkedIn, or about Gmail and Calendar access', () => {
    expect(local).not.toMatch(/gmail|calendar/i);
    expect(local).not.toMatch(/you connect your linkedin/i);
    expect(local).not.toMatch(/10 LinkedIn messages a day/);
  });

  it('says the LinkedIn file is uploaded, kept in this browser, and that nothing is sent on its own', () => {
    const faq = Object.fromEntries(faqItems(false));
    expect(faq['What happens to my LinkedIn data?']).toBe(
      'You upload your connections file. It is saved in this browser and only used to find people worth meeting.',
    );
    expect(faq['Is it safe for my LinkedIn account?']).toMatch(/never signs in to your LinkedIn/);
    expect(faq['Does Orbit send messages for me?']).toMatch(/^Never on its own/);
  });
});

describe('with Google sign-in set up, the page still says what connects', () => {
  it('names Gmail and Calendar, and the LinkedIn pace', () => {
    const account = allText(true);
    expect(account).toMatch(/Gmail/);
    expect(account).toMatch(/Calendar/);
    expect(account).toMatch(/at most 10 LinkedIn messages a day/);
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
