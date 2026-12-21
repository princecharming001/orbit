import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { companiesWritten, companyNamed } from './companies';

beforeEach(async () => {
  await db.people.clear();
  await db.searchCache.clear();
});

describe('the company an ask points at', () => {
  it.each([
    ['PM @ Stripe', 'Stripe'],
    ['PM @stripe', 'Stripe'],
    ['Someone on the Stripe payments team', 'Stripe'],
    ['an intro to a PM at Figma please', 'Figma'],
    ['analyst at goldman sachs in new york', 'Goldman Sachs'],
    // an everyday word is a company only after "at"
    ['a designer at Loom', 'Loom'],
    ['someone who can weave on a loom', undefined],
    ['anyone at the top of their field', undefined],
    ['a founder', undefined],
    ['', undefined],
  ])('%s: %s', (ask, want) => {
    expect(companyNamed(ask)).toBe(want);
  });

  it('offers what the words after "@" or "at" could be the start of', async () => {
    expect(await companiesWritten('PM @ str')).toContain('Stripe');
    expect(await companiesWritten('PM at goldm')).toEqual(['Goldman Sachs']);
    expect(await companiesWritten('PM @ ')).toEqual([]);
    expect(await companiesWritten('PM')).toEqual([]);
    expect((await companiesWritten('PM @ s')).length).toBeLessThanOrEqual(3);
  });

  it('puts the company it names first, once', async () => {
    expect(await companiesWritten('PM @ Stripe')).toEqual(['Stripe']);
  });

  it('knows a company from the student’s own network, whatever its name', async () => {
    await db.people.put({ id: 'p', userId: 'u', currentOrganizationRaw: 'Zorbly Labs' } as never);
    expect(await companiesWritten('engineer @ zorb')).toEqual(['Zorbly Labs']);
  });
});
