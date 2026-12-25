import { COMPANY_BANK, companyDomain, type Person } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { COMMON_COMPANIES, SENTENCE_COMPANIES, suggestCompanies, topCompanies } from './companies';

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

describe('a field that names a company', () => {
  beforeEach(async () => {
    await db.people.clear();
    await db.searchCache.clear();
    const at: [string, number][] = [
      ['UC Berkeley', 9],
      ['Berkeley', 4],
      ['University of California, Berkeley', 2],
      ['UCSC', 6],
      ['Washington High School', 5],
      ['Stealth Startup', 5],
      ['Amazon', 3],
      ['Allen Institute', 2],
      ['Berkeley Lab', 1],
    ];
    await db.people.bulkPut(
      at.flatMap(([org, n]) =>
        Array.from(
          { length: n },
          (_, i) => ({ id: `${org}-${i}`, userId: 'u', currentOrganizationRaw: org }) as unknown as Person,
        ),
      ),
    );
  });

  it('opens on companies: no schools, and nowhere called Stealth', async () => {
    expect((await topCompanies()).map((s) => s.value)).toEqual(['Amazon', 'Allen Institute', 'Berkeley Lab']);
  });

  it('has a school once, with everyone there, under any way of typing it', async () => {
    for (const q of ['berk', 'uc berk', 'university of california, b']) {
      const rows = await suggestCompanies(q, [], 8, true);
      expect(rows.filter((s) => /berkeley$/i.test(s.value)).map((s) => [s.value, s.sub])).toEqual([
        ['UC Berkeley', '15 people you know there'],
      ]);
    }
    // the lab named after it is its own employer
    expect((await suggestCompanies('berk', [], 8, true)).map((s) => s.value)).toContain('Berkeley Lab');
  });

  it('keeps each spelling for a search filter, which matches on it', async () => {
    const rows = (await suggestCompanies('berk')).map((s) => s.value);
    expect(rows).toEqual(expect.arrayContaining(['UC Berkeley', 'Berkeley']));
  });
});
