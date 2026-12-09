import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import type { LinkedInProfile } from '../../integrations/enrichmentProxy';
import { loadDemo } from '../demo';
import { uniqueAffiliations } from '../roleDates';
import { applyLinkedInProfile } from './profile';

const profile: LinkedInProfile = {
  firstName: 'Sam',
  lastName: 'Reyes',
  experience: [
    { title: 'President', company: 'Blackskies Investments', current: true, start: '2026-01' },
    { title: 'President', company: 'Blackskies Investments', current: true, start: '2026-01' },
    {
      title: 'Technology Strategy and Innovation',
      company: 'BMW Group',
      current: false,
      start: '2026-06',
      end: '2026-08',
    },
  ],
  education: [{ school: 'UC Berkeley', degree: 'BS', start: '2024', end: '2028' }],
  throttled: [],
};

describe('a LinkedIn history is saved once', () => {
  let userId = '';
  let personId = '';
  beforeAll(async () => {
    const user = await loadDemo();
    userId = user.id;
    personId = (await db.people.where('userId').equals(userId).first())!.id;
  });

  it('two reads of the same profile at once leave each role and school once', async () => {
    await Promise.all([
      applyLinkedInProfile({ id: userId }, personId, profile, { merge: false }),
      applyLinkedInProfile({ id: userId }, personId, profile, { merge: false }),
    ]);
    const rows = (await db.affiliations.where('personId').equals(personId).toArray()).filter(
      (a) => a.source === 'linkedin_profile',
    );
    expect(rows.filter((a) => a.nameRaw === 'Blackskies Investments')).toHaveLength(1);
    expect(rows.filter((a) => a.nameRaw === 'BMW Group')).toHaveLength(1);
    expect(rows.filter((a) => a.kind === 'education')).toHaveLength(1);
  });

  it('the pages drop a repeat that is already stored', () => {
    const a = {
      id: 'a',
      userId,
      personId,
      kind: 'employment' as const,
      nameRaw: 'BMW Group',
      title: 'Intern',
      source: 'linkedin_profile' as const,
      isCurrent: false,
    };
    expect(
      uniqueAffiliations([
        a,
        { ...a, id: 'b', nameRaw: 'bmw  group' },
        { ...a, id: 'c', title: 'Analyst' },
      ]).map((x) => x.id),
    ).toEqual(['a', 'c']);
  });
});
