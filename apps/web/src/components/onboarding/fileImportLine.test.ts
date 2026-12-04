import { describe, expect, it } from 'vitest';
import {
  fileImportLine,
  hiddenNames,
  importProgressLine,
  LINKEDIN_EXPORT_STEPS,
  readyImportLine,
} from './fileImportLine';

describe('LINKEDIN_EXPORT_STEPS', () => {
  it('are the three steps, in plain words', () => {
    expect(LINKEDIN_EXPORT_STEPS).toHaveLength(3);
    expect(LINKEDIN_EXPORT_STEPS[0]).toMatch(/Settings, Data privacy, Get a copy of your data/);
    expect(LINKEDIN_EXPORT_STEPS[1]).toMatch(/Connections/);
    expect(LINKEDIN_EXPORT_STEPS[2]).toMatch(/ZIP/);
    expect(LINKEDIN_EXPORT_STEPS.join(' ')).not.toMatch(/[—–!]/);
  });
});

describe('fileImportLine', () => {
  it('says how many were added and how many rows had no name', () => {
    expect(fileImportLine({ imported: 8, updated: 0, skipped: 1 })).toBe('8 added, 1 skipped (no name).');
    expect(fileImportLine({ imported: 1, updated: 0, skipped: 3 })).toBe('1 added, 3 skipped (no name).');
  });

  it('names the people already in Orbit and leaves out what is zero', () => {
    expect(fileImportLine({ imported: 2, updated: 0, skipped: 0 })).toBe('2 added.');
    expect(fileImportLine({ imported: 0, updated: 4, skipped: 0 })).toBe('0 added, 4 already in Orbit.');
    expect(fileImportLine({ imported: 40, updated: 2, skipped: 5 })).toBe(
      '40 added, 2 already in Orbit, 5 skipped (no name).',
    );
  });

  it('has no dash or exclamation mark', () => {
    expect(fileImportLine({ imported: 3, updated: 1, skipped: 2, hidden: 4 })).not.toMatch(/[—–!]/);
  });

  it('says how many added people are hidden because they have no usable name, so it adds up to People (V-19)', () => {
    expect(fileImportLine({ imported: 499, updated: 0, skipped: 0, hidden: 99 })).toBe(
      '499 added, 99 hidden because they have no usable name.',
    );
    expect(fileImportLine({ imported: 8, updated: 0, skipped: 1, hidden: 1 })).toBe(
      '8 added, 1 skipped (no name), 1 hidden because it has no usable name.',
    );
    // none hidden, or an older record with no count: the line is as it was
    expect(fileImportLine({ imported: 8, updated: 0, skipped: 0, hidden: 0 })).toBe('8 added.');
    expect(fileImportLine({ imported: 8, updated: 0, skipped: 0 })).toBe('8 added.');
    expect(hiddenNames(99)).toBe('99 hidden because they have no usable name');
  });
});

describe('readyImportLine', () => {
  it('says the same on the last screen, with the hidden count the import kept', () => {
    expect(readyImportLine(499, 0, 99)).toBe('499 added, 99 hidden because they have no usable name.');
    expect(readyImportLine(8, 1)).toBe('8 added, 1 skipped (no name).');
  });
});

describe('importProgressLine', () => {
  it('says how far it got and to keep the tab open', () => {
    expect(importProgressLine(312, 499, 'adding')).toBe('Adding 312 of 499. Keep this tab open.');
    expect(importProgressLine(0, 499)).toBe('Adding 0 of 499. Keep this tab open.');
  });

  it('says it is almost done once everyone is in', () => {
    expect(importProgressLine(499, 499, 'finishing')).toBe('Almost done. Keep this tab open.');
    expect(importProgressLine(499, 499)).toBe('Almost done. Keep this tab open.');
  });

  it('has no dash or exclamation mark', () => {
    expect(importProgressLine(1, 2)).not.toMatch(/[—–!]/);
  });
});
