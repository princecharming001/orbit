import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { importLinkedInExport } from './linkedin';
import { repairHeadlineCompanies } from './people';

const user: User = {
  id: 'u1',
  email: 'sam@umich.edu',
  fullName: 'Sam Okafor',
  firstName: 'Sam',
  lastName: 'Okafor',
  school: 'University of Michigan',
  majors: [],
  timezone: 'America/Detroit',
  onboardingStep: 4,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const HDR = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\n';

beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
});

describe('company names in the LinkedIn file', () => {
  it('keeps a quoted company that has a comma in it whole, through the import and the startup repair', async () => {
    await importLinkedInExport(
      user,
      `${HDR}Elena,Garcia,https://www.linkedin.com/in/elena-gl,,"Smith, Jones & Co",Associate,19 Nov 2025\n`,
    );
    const company = async () => (await db.people.toArray())[0]!.currentOrganizationRaw;
    expect(await company()).toBe('Smith, Jones & Co');
    // the repair that mends misread search headlines ("... at scale") must not cut a company the file spelled out
    expect(await repairHeadlineCompanies(user.id)).toBe(0);
    expect(await company()).toBe('Smith, Jones & Co');
    expect((await db.organizations.toArray()).map((o) => o.name)).toEqual(['Smith, Jones & Co']);
  });
});

describe('what the import says it did', () => {
  const csv =
    `${HDR}` +
    'Priya,Raman,https://www.linkedin.com/in/priya-raman-a1,,Stripe,Software Engineer,12 Mar 2026\n' +
    'Marcus,Lee,https://www.linkedin.com/in/marcus-lee-b2,,Goldman Sachs,Analyst,02 Feb 2026\n' +
    'Marcus,Lee,https://www.linkedin.com/in/marcus-lee-b2,,Goldman Sachs,Analyst,02 Feb 2026\n' +
    ',,,,Ramp,Intern,01 Jan 2026\n' +
    'Aisha,Khan,https://www.linkedin.com/in/aishak,,Ramp,Product Manager,28 Oct 2026\n';

  it('counts people, not rows: a person listed twice is added once, and a row with no name is skipped', async () => {
    const r = await importLinkedInExport(user, csv);
    expect(r).toMatchObject({ imported: 3, updated: 0, skipped: 1 });
    expect(await db.people.count()).toBe(3);
  });

  it('a file with employers is not marked as missing them', async () => {
    expect((await importLinkedInExport(user, csv)).noEmployers).toBe(false);
  });

  // LinkedIn's export since 20 December 2026: name, profile link and date, no Company or Position column
  it('reads the export without Company and Position, and says nobody in it has an employer', async () => {
    const thin =
      'Notes:\n"When exporting your connection data, some details may be missing."\n\n' +
      'First Name,Last Name,URL,Connected On\n' +
      'Priya,Raman,https://www.linkedin.com/in/priya-raman-a1,12 Mar 2026\n' +
      'Aisha,Khan,https://www.linkedin.com/in/aishak,28 Oct 2026\n';
    const r = await importLinkedInExport(user, thin);
    expect(r).toMatchObject({ imported: 2, updated: 0, skipped: 0, noEmployers: true });
    const priya = (await db.people.toArray()).find((p) => p.displayName === 'Priya Raman')!;
    expect(priya.linkedinSlug).toBe('priya-raman-a1');
  });

  it('keeps the employer an older file gave when the newer file has none', async () => {
    await importLinkedInExport(user, csv);
    const thin =
      'First Name,Last Name,URL,Connected On\n' +
      'Priya,Raman,https://www.linkedin.com/in/priya-raman-a1,12 Mar 2026\n';
    const r = await importLinkedInExport(user, thin);
    expect(r).toMatchObject({ imported: 0, updated: 1, noEmployers: true });
    const jobs = await db.affiliations.toArray();
    const priya = (await db.people.toArray()).find((p) => p.displayName === 'Priya Raman')!;
    expect(jobs.filter((a) => a.personId === priya.id && a.isCurrent).map((a) => a.nameRaw)).toEqual([
      'Stripe',
    ]);
  });

  it('records as many connections as there are people, so setup and People agree', async () => {
    await importLinkedInExport(user, csv);
    const row = await db.integrations.where('userId').equals(user.id).first();
    expect((row!.syncState as { rows: number }).rows).toBe(await db.people.count());
  });

  it('says a second run found everyone already there', async () => {
    await importLinkedInExport(user, csv);
    const again = await importLinkedInExport(user, csv);
    expect(again).toMatchObject({ imported: 0, updated: 3, skipped: 1 });
    expect(await db.people.count()).toBe(3);
  });
});

describe('a big file', () => {
  const big = (n: number) =>
    HDR +
    Array.from(
      { length: n },
      (_, i) =>
        `First${i},Last${i},https://www.linkedin.com/in/p${i},,Company ${i % 40} Inc,Analyst,${String((i % 27) + 1).padStart(2, '0')} Jan 2025`,
    ).join('\n');

  it('reports how far it got after each batch, then that it is finishing', async () => {
    const seen: [number, number, string | undefined][] = [];
    const r = await importLinkedInExport(user, big(120), (d, t, phase) => seen.push([d, t, phase]));
    expect(r.imported).toBe(120);
    expect(seen).toEqual([
      [50, 120, 'adding'],
      [100, 120, 'adding'],
      [120, 120, 'adding'],
      [120, 120, 'finishing'],
    ]);
  });

  it('files each company once, however many people work there', async () => {
    await importLinkedInExport(user, big(120));
    expect(await db.organizations.count()).toBe(40);
    const rows = await db.people.toArray();
    expect(rows.every((p) => !!p.currentOrganizationId)).toBe(true);
    expect(await db.touchpoints.count()).toBe(120);
    expect(await db.affiliations.count()).toBe(120);
  });
});
