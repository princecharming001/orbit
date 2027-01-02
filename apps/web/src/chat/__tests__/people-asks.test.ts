/**
 * "PMs at Stripe", "alumni at Figma", "who is at Notion", "find me a PM at Figma": a kind of person with a company or a
 * place is a search over the people the student knows, whether or not the sentence says "I know" (CH-06).
 */
import { describe, expect, it } from 'vitest';
import { compileSearch, peopleAskShape } from '../agent/searchCompile';

const companyOf = (ask: string) =>
  compileSearch(ask)?.positions?.flatMap((p) => p.company?.names ?? []) ?? [];

describe('a kind of person at a company is a search over the people you know', () => {
  it.each([
    ['PMs at Stripe', 'Stripe'],
    ['pms at stripe', 'Stripe'],
    ['product managers at Ramp', 'Ramp'],
    ['engineers at Figma', 'Figma'],
    ['engineers at Stripe', 'Stripe'],
    ['designers at Figma', 'Figma'],
    ['recruiters at Ramp', 'Ramp'],
    ['consultants at Bain', 'Bain'],
    ['people at Stripe', 'Stripe'],
    ['everyone at Datadog', 'Datadog'],
    ['who is at Notion', 'Notion'],
    ['who works at Stripe', 'Stripe'],
    ['who at Ramp is an engineering manager', 'Ramp'],
    ['find me a PM at Figma', 'Figma'],
    ['search for an analyst at Evercore', 'Evercore'],
    ['alumni at Figma', 'Figma'],
  ])('%s', (ask, company) => {
    const spec = compileSearch(ask);
    expect(spec, ask).toBeDefined();
    expect(companyOf(ask)).toEqual([company]);
  });

  it('reads the kind of person, not just the company', () => {
    expect(compileSearch('PMs at Stripe')?.positions?.[0]?.role?.families).toEqual(['product']);
    expect(compileSearch('search for an analyst at Evercore')?.positions?.[0]?.role?.titles).toEqual([
      'analyst',
    ]);
    // "manager" is a level, not a job of its own: as a title it was dropped and the search listed every engineer
    expect(compileSearch('who at Ramp is an engineering manager')?.positions?.[0]?.role).toMatchObject({
      families: ['engineering'],
      seniority: ['manager'],
    });
  });

  it('alumni means the ones from your own school', () => {
    expect(compileSearch('alumni at Figma')?.relationship?.alumOfMySchool).toBe(true);
    expect(compileSearch('alumni')?.relationship?.alumOfMySchool).toBe(true);
    expect(compileSearch('find alumni')?.relationship?.alumOfMySchool).toBe(true);
    // a named school stays a school
    expect(compileSearch('Cornell alumni at Stripe')?.schools?.[0]?.names).toEqual(['Cornell']);
  });

  it.each([
    ['show me people in Austin', 'Austin'],
    ['people in austin', 'Austin'],
  ])('a place: %s', (ask, place) => {
    expect(compileSearch(ask)?.places?.[0]?.names).toEqual([place]);
  });

  it('a kind of person alone is a search too', () => {
    for (const ask of ['recruiters', 'consultants', 'bankers', 'show me designers'])
      expect(compileSearch(ask), ask).toBeDefined();
  });
});

describe('other asks stay with their own screens', () => {
  it.each([
    'who do I know at Stripe',
    'write to people at Stripe',
    'draft emails to engineers at Figma',
    'message the PMs at Stripe',
    'who can introduce me to Stripe',
    'routes to engineers at Figma',
    'show my pipeline',
    'people in scheduling',
    'who went quiet',
    'who is waiting on me',
    'find warm paths',
    'find investors',
    'who is Zara',
    'what is on today',
  ])('%s', (ask) => {
    expect(peopleAskShape(ask), ask).toBe(false);
    expect(compileSearch(ask), ask).toBeUndefined();
  });
});
