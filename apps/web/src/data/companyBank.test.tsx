import { COMPANY_BANK, companyDomain } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { COMMON_COMPANIES, SENTENCE_COMPANIES, suggestCompanies } from './companies';

const values = async (q: string) => (await suggestCompanies(q)).map((s) => s.value);

describe('company bank', () => {
  beforeEach(async () => {
    await db.people.clear();
    await db.searchCache.clear();
  });

  it('reaches past banking and tech', async () => {
    expect(await values('neuralink')).toContain('Neuralink');
    expect(await values('clearview')).toContain('Clearview AI');
    for (const [q, want] of [
      ['cleveland clinic', 'Cleveland Clinic'],
      ['doctors without', 'Doctors Without Borders'],
      ['boston dynamics', 'Boston Dynamics'],
      ['gucci', 'Gucci'],
      ['politico', 'Politico'],
      ['coursera', 'Coursera'],
    ] as const)
      expect(await values(q)).toContain(want);
  });

  it('shows the sector beside a suggestion', async () => {
    const [first] = await suggestCompanies('neuralink');
    expect(first?.value).toBe('Neuralink');
    expect(first?.sub).toBeTruthy();
  });

  it('has each company once and no stray punctuation in the labels', () => {
    const keys = COMPANY_BANK.map((c) => c.name.toLowerCase().replace(/[^a-z0-9]+/g, ''));
    expect(new Set(keys).size).toBe(keys.length);
    for (const c of COMPANY_BANK) {
      expect(c.name).not.toMatch(/[—–!|]/);
      expect(c.sector).not.toMatch(/[—–!]/);
      if (c.domain) expect(c.domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
    expect(COMPANY_BANK.length).toBeGreaterThan(1200);
  });

  it('knows the logo address of the bank companies that give one', () => {
    expect(companyDomain('Neuralink')).toBe('neuralink.com');
    expect(companyDomain('Clearview AI')).toBe('clearview.ai');
  });

  it('keeps everyday words out of what a question can name', () => {
    expect(SENTENCE_COMPANIES).not.toContain('King');
    expect(COMMON_COMPANIES).toContain('King');
  });

  it('adds startups the app already loaded, after the bank', async () => {
    await db.searchCache.put({
      key: 'companyFacts',
      userId: '',
      at: new Date().toISOString(),
      value: { facts: [{ name: 'Zorblax Robotics', ycBatch: 'W24' }], fetchedAt: Date.now() },
    });
    const got = await suggestCompanies('zorblax');
    expect(got[0]?.value).toBe('Zorblax Robotics');
    expect(got[0]?.sub).toContain('W24');
  });
});
