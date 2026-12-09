import { describe, expect, it } from 'vitest';
import { headlineParts } from './headlineParts';

describe('a headline read into its parts', () => {
  it('pulls the role, the degree and school, and the tagline out of a bulleted headline', () => {
    const h =
      'Bringing AI Agents & AI Infra to Life @ Google • Software Engineer III - AI/ML Infra • M.S. in Artificial Intelligence • The University of Texas at Austin';
    expect(headlineParts(h, 'Google', 'Bringing AI Agents & AI Infra to Life')).toEqual({
      role: 'Software Engineer III, AI/ML Infra',
      study: 'M.S. in Artificial Intelligence, The University of Texas at Austin',
    });
  });

  it('keeps the tagline when the card does not already show it', () => {
    const h = 'Building the payments rails for creators | Product Manager at Stripe';
    expect(headlineParts(h, 'Stripe', 'Product Manager')).toMatchObject({
      tagline: 'Building the payments rails for creators',
    });
  });

  it('says nothing for what the card shows, or for no headline', () => {
    expect(headlineParts('Product Manager @ Stripe', 'Stripe', 'Product Manager')).toEqual({});
    expect(headlineParts(undefined)).toEqual({});
    expect(headlineParts('  ')).toEqual({});
  });

  it('a plain sentence with no separators is kept as it was written', () => {
    expect(headlineParts('Helping first-gen students find their first job', 'Stripe', 'Recruiter')).toEqual({
      plain: 'Helping first-gen students find their first job',
    });
  });
});

describe('the title a card shows', () => {
  it('uses the role in the headline when the imported title is only its first phrase', async () => {
    const { displayTitle } = await import('./headlineParts');
    const person = {
      currentTitle: 'Bringing AI Agents & AI Infra to Life',
      currentOrganizationRaw: 'Google',
      headline:
        'Bringing AI Agents & AI Infra to Life @ Google • Software Engineer III - AI/ML Infra • M.S. in Artificial Intelligence',
    };
    expect(displayTitle(person)).toBe('Software Engineer III, AI/ML Infra');
    expect(displayTitle({ ...person, currentTitle: 'Staff Engineer' })).toBe('Staff Engineer');
    expect(displayTitle({ currentTitle: undefined, headline: undefined })).toBeUndefined();
  });
});
