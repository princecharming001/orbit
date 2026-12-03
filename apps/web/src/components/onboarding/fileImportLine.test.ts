import { describe, expect, it } from 'vitest';
import { fileImportLine } from './fileImportLine';

describe('fileImportLine', () => {
  it('says "1 person" and "1 row", never "1 people" or "1 rows"', () => {
    expect(fileImportLine({ imported: 1, updated: 0, skipped: 3 })).toBe('1 person added, 3 rows skipped.');
    expect(fileImportLine({ imported: 1, updated: 0, skipped: 1 })).toBe('1 person added, 1 row skipped.');
  });

  it('counts the rest in the plural and leaves out what is zero', () => {
    expect(fileImportLine({ imported: 2, updated: 0, skipped: 0 })).toBe('2 people added.');
    expect(fileImportLine({ imported: 0, updated: 4, skipped: 0 })).toBe('0 people added, 4 updated.');
    expect(fileImportLine({ imported: 40, updated: 2, skipped: 5 })).toBe(
      '40 people added, 2 updated, 5 rows skipped.',
    );
  });

  it('has no dash or exclamation mark', () => {
    expect(fileImportLine({ imported: 3, updated: 1, skipped: 2 })).not.toMatch(/[—–!]/);
  });
});
