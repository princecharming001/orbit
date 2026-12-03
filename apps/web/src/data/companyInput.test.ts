import { beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../db/schema';
import { COMPANY_NAME_MAX, companyNote, splitCompanyInput, unknownCompanies } from './companyInput';

beforeEach(async () => {
  await wipeDatabase();
});

describe('the target-company box', () => {
  it('splits a typed list and sets aside a name longer than a company has any need of', () => {
    const long = 'x'.repeat(200);
    expect(splitCompanyInput(`Evercore, Lazard, ${long}`)).toEqual({
      ok: ['Evercore', 'Lazard'],
      tooLong: [long],
    });
    // a legal suffix stays with its company; the limit counts characters, not code units
    expect(splitCompanyInput('Stripe, Inc.').ok).toEqual(['Stripe, Inc.']);
    expect(splitCompanyInput('😀'.repeat(COMPANY_NAME_MAX)).tooLong).toEqual([]);
    expect(splitCompanyInput('😀'.repeat(COMPANY_NAME_MAX + 1)).ok).toEqual([]);
  });

  it('knows the companies it has heard of and warns about the ones it has not', async () => {
    expect(await unknownCompanies(['Stripe', 'Goldman Sachs', 'Stripe, Inc.'])).toEqual([]);
    expect(await unknownCompanies(['asdfqwer', 'Stripe', '<img src=x onerror=alert(1)>'])).toEqual([
      'asdfqwer',
      '<img src=x onerror=alert(1)>',
    ]);
  });

  it('says one short thing about what it did not take as typed', () => {
    expect(companyNote({ duplicates: [], tooLong: [], unknown: [] })).toBe('');
    expect(companyNote({ duplicates: ['Stripe'], tooLong: [], unknown: [] })).toBe(
      'Stripe is already on your list.',
    );
    const note = companyNote({ duplicates: [], tooLong: ['y'.repeat(200)], unknown: ['asdfqwer'] });
    expect(note).toContain(`too long for a company name (${COMPANY_NAME_MAX} characters at most)`);
    expect(note).toContain('Orbit does not know asdfqwer. Check the spelling; it is added as typed.');
    // a pasted paragraph never fills the note
    expect(note.length).toBeLessThan(220);
    expect(note).not.toMatch(/[—!]/);
  });
});
