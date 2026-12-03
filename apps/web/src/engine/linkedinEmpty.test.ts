import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { dropEmptyLinkedInImports, importLinkedInExport, isEmptyLinkedInImport } from './linkedin';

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
const linkedinRows = () =>
  db.integrations
    .where('userId')
    .equals(user.id)
    .filter((i) => i.provider === 'linkedin_csv')
    .toArray();

beforeEach(async () => {
  await wipeDatabase();
  await db.users.put(user);
});

describe('a file with nobody in it is not a LinkedIn connection', () => {
  it('records nothing for a file that is not the export, so LinkedIn never reads as connected', async () => {
    const r = await importLinkedInExport(user, 'hello,world\n');
    expect(r).toMatchObject({ imported: 0, updated: 0, recommended: 0 });
    expect(await linkedinRows()).toEqual([]);
  });

  it('removes the empty record an older version left behind, and keeps a real one', async () => {
    await db.integrations.put({
      id: 'int_stuck',
      userId: user.id,
      provider: 'linkedin_csv',
      status: 'active',
      scopes: [],
      syncState: { rows: 0 },
      connectedAt: '2026-01-01T00:00:00.000Z',
    });
    await importLinkedInExport(user, 'hello,world\n');
    expect(await linkedinRows()).toEqual([]);

    const real = await importLinkedInExport(
      user,
      `${HDR}Daniel,Okafor,https://www.linkedin.com/in/daniel-okafor,,Stripe,Engineer,12 Mar 2025\n`,
    );
    expect(real.imported).toBe(1);
    const [row] = await linkedinRows();
    expect((row!.syncState as { rows: number }).rows).toBe(1);
    // a wrong file afterwards changes nothing about the real import
    await importLinkedInExport(user, 'hello,world\n');
    expect((await linkedinRows()).length).toBe(1);
    expect(isEmptyLinkedInImport((await linkedinRows())[0]!)).toBe(false);
  });

  it('reads stored state from before the fix as not connected: active with nobody is dropped', async () => {
    await db.integrations.bulkPut([
      {
        id: 'int_stuck',
        userId: user.id,
        provider: 'linkedin_csv',
        status: 'active',
        scopes: [],
        syncState: { rows: 0 },
        connectedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'int_stuck2',
        userId: user.id,
        provider: 'linkedin_csv',
        status: 'active',
        scopes: [],
        syncState: {},
        connectedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'int_live',
        userId: user.id,
        provider: 'linkedin_live',
        status: 'active',
        scopes: [],
        syncState: { rows: 0 },
        connectedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(await dropEmptyLinkedInImports(user.id)).toBe(2);
    expect((await db.integrations.toArray()).map((i) => i.id)).toEqual(['int_live']);
    // nothing left to drop the second time
    expect(await dropEmptyLinkedInImports(user.id)).toBe(0);
  });
});
