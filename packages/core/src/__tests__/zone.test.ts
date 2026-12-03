/**
 * Time zones in a message are said in plain words (audit PL-19): never "UTC" or "(EDT)", "Eastern" when the other person
 * may be somewhere else, nothing when they share the student's zone or the student's own zone has no plain name.
 */
import { describe, expect, it } from 'vitest';
import { type DraftContext, generateDraft } from '../drafts/templates';
import { fmtWindows } from '../drafts/time';
import { sameZone, zoneFromPlace, zoneNote, zoneWords } from '../drafts/zone';
import { defaultStyleCard } from '../style/card';

const OCT = new Date('2026-10-08T14:00:00Z');
const JAN = new Date('2027-01-12T15:00:00Z');

describe('zoneWords', () => {
  it('says North American zones the way a student would, summer and winter alike', () => {
    expect(zoneWords('America/New_York', OCT)).toBe('Eastern');
    expect(zoneWords('America/New_York', JAN)).toBe('Eastern');
    expect(zoneWords('America/Detroit', OCT)).toBe('Eastern');
    expect(zoneWords('America/Chicago', OCT)).toBe('Central');
    expect(zoneWords('America/Denver', JAN)).toBe('Mountain');
    expect(zoneWords('America/Phoenix', JAN)).toBe('Mountain');
    expect(zoneWords('America/Los_Angeles', OCT)).toBe('Pacific');
    expect(zoneWords('America/Anchorage', OCT)).toBe('Alaska');
    expect(zoneWords('Pacific/Honolulu', OCT)).toBe('Hawaii');
  });
  it('says nothing for UTC, GMT or a zone that is not one', () => {
    for (const z of ['UTC', 'GMT', 'Etc/UTC', 'Etc/GMT+5', 'Not/AZone', '', undefined])
      expect(zoneWords(z, OCT), String(z)).toBeUndefined();
  });
  it('names a zone outside North America by its city, never an abbreviation or a bare offset', () => {
    expect(zoneWords('Europe/Paris', OCT)).toBe('Paris time');
    expect(zoneWords('Asia/Kolkata', OCT)).toBe('Kolkata time');
    expect(zoneWords('Asia/Tokyo', OCT)).toBe('Tokyo time');
    for (const z of ['Europe/Paris', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney'])
      expect(zoneWords(z, OCT), z).not.toMatch(/UTC|GMT|[+-]\d/);
  });
});

describe('zoneNote and sameZone', () => {
  it('says the student zone when the other person may be elsewhere, and none when they share it', () => {
    expect(zoneNote('America/New_York', OCT)).toBe('Eastern');
    expect(zoneNote('America/New_York', OCT, 'America/Detroit')).toBeUndefined();
    expect(zoneNote('America/New_York', OCT, 'America/New_York')).toBeUndefined();
    expect(zoneNote('America/New_York', OCT, 'America/Los_Angeles')).toBe('Eastern');
    expect(zoneNote('UTC', OCT)).toBeUndefined();
    expect(zoneNote(undefined, OCT, 'America/Chicago')).toBeUndefined();
  });
  it('two zones are the same only when both are known and read the same on the wall', () => {
    expect(sameZone('America/New_York', 'America/Toronto', OCT)).toBe(true);
    expect(sameZone('America/New_York', 'America/Chicago', OCT)).toBe(false);
    expect(sameZone('America/New_York', undefined, OCT)).toBe(false);
    expect(sameZone('Nowhere', 'Nowhere', OCT)).toBe(false);
  });
});

describe('zoneFromPlace', () => {
  it('reads the zone off a place a person lists', () => {
    expect(zoneFromPlace('Ithaca, NY')).toBe('America/New_York');
    expect(zoneFromPlace('Ithaca, New York')).toBe('America/New_York');
    expect(zoneFromPlace('Ann Arbor, MI')).toBe('America/New_York');
    expect(zoneFromPlace('Austin, Texas, United States')).toBe('America/Chicago');
    expect(zoneFromPlace('Boulder, CO')).toBe('America/Denver');
    expect(zoneFromPlace('Tempe, AZ')).toBe('America/Phoenix');
    expect(zoneFromPlace('Palo Alto, California')).toBe('America/Los_Angeles');
    expect(zoneFromPlace('Greater Boston')).toBe('America/New_York');
    expect(zoneFromPlace('San Francisco Bay Area')).toBe('America/Los_Angeles');
    expect(zoneFromPlace('Seattle, WA')).toBe('America/Los_Angeles');
    expect(zoneFromPlace('London, United Kingdom')).toBe('Europe/London');
  });
  it('says nothing for a place it cannot place', () => {
    expect(zoneFromPlace('')).toBeUndefined();
    expect(zoneFromPlace(undefined)).toBeUndefined();
    expect(zoneFromPlace('Somewhere nice')).toBeUndefined();
  });
});

describe('fmtWindows', () => {
  const ws = [{ startIso: '2026-10-08T14:00:00Z' }, { startIso: '2026-11-03T15:00:00Z' }];
  it('says Eastern once across the clock change, and drops it for UTC or a shared zone', () => {
    expect(fmtWindows(ws, 'America/New_York')).toBe(
      'Thursday, Oct 8 at 10am or Tuesday, Nov 3 at 10am (Eastern)',
    );
    expect(fmtWindows(ws, 'UTC')).not.toMatch(/UTC|\(/);
    expect(fmtWindows(ws, 'America/New_York', 'America/New_York')).not.toMatch(/\(/);
    expect(fmtWindows(ws, 'America/New_York', 'America/Los_Angeles')).toMatch(/\(Eastern\)$/);
  });
});

describe('a message', () => {
  const ctx = (tz: string, contactTz?: string): DraftContext => ({
    user: {
      firstName: 'Alex',
      lastName: 'Rivera',
      fullName: 'Alex Rivera',
      school: 'Cornell University',
      gradYear: 2028,
      majors: ['Computer Science'],
      cycleLabel: 'Summer 2027 internship',
      targetFunctions: ['swe'],
      timezone: tz,
    },
    styleCard: defaultStyleCard('warm', 'Alex'),
    person: {
      firstName: 'Priya',
      lastName: 'Patel',
      fullName: 'Priya Patel',
      title: 'Product Manager',
      org: 'Figma',
      relationshipType: 'cold',
      strength: 0.2,
      ...(contactTz ? { timezone: contactTz } : {}),
    },
    facts: [],
    kind: 'schedule',
    channel: 'gmail',
    now: new Date('2026-10-06T14:00:00Z'),
    seed: 'priya',
    proposedWindows: [{ startIso: '2026-10-08T18:00:00Z' }, { startIso: '2026-10-09T15:00:00Z' }],
  });

  it('never says UTC: a student whose zone is UTC gets times with no zone beside them', () => {
    const body = generateDraft(ctx('UTC')).body;
    expect(body).toMatch(/Thursday, Oct 8 at 6pm or Friday, Oct 9 at 3pm/);
    expect(body).not.toMatch(/UTC|GMT/);
  });
  it('says Eastern to someone whose zone is not known, and nothing to someone who shares it', () => {
    expect(generateDraft(ctx('America/New_York')).body).toMatch(/\(Eastern\)/);
    expect(generateDraft(ctx('America/New_York', 'America/Los_Angeles')).body).toMatch(/\(Eastern\)/);
    const shared = generateDraft(ctx('America/New_York', 'America/New_York')).body;
    expect(shared).toMatch(/Thursday, Oct 8 at 2pm or Friday, Oct 9 at 11am/);
    expect(shared).not.toMatch(/\(|Eastern|EDT|UTC/);
  });
});
