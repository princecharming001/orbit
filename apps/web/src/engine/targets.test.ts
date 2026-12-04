import { beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from './account';
import { addTargetCompanies } from './targets';

describe('addTargetCompanies', () => {
  let userId: string;
  beforeEach(async () => {
    await wipeDatabase();
    userId = (
      await createLocalUser({
        fullName: 'Sam Okafor',
        email: 'sam@cornell.edu',
        school: 'Cornell University',
      })
    ).id;
  });

  it('adds each company in a list once and says which were already there', async () => {
    expect(await addTargetCompanies(userId, 'Evercore, Lazard')).toEqual({
      added: ['Evercore', 'Lazard'],
      duplicates: [],
      rejected: [],
    });
    const again = await addTargetCompanies(userId, 'lazard, Stripe');
    expect(again.added).toEqual(['Stripe']);
    expect(again.duplicates).toEqual(['lazard']);
  });

  it('never makes a company out of a link or an email address (V-7), and still adds the real names beside them', async () => {
    const r = await addTargetCompanies(
      userId,
      'https://www.linkedin.com/in/sam-okafor-123\nsam@example.com\nstripe.com/jobs\nFigma',
    );
    expect(r.added).toEqual(['Figma']);
    expect(r.rejected).toEqual([
      'https://www.linkedin.com/in/sam-okafor-123',
      'sam@example.com',
      'stripe.com/jobs',
    ]);
    expect((await db.targetCompanies.toArray()).map((t) => t.nameRaw)).toEqual(['Figma']);
  });

  it('keeps a company whose name ends like a site, and LinkedIn itself', async () => {
    const r = await addTargetCompanies(userId, 'Booking.com, LinkedIn');
    expect(r.added).toEqual(['Booking.com', 'LinkedIn']);
    expect(r.rejected).toEqual([]);
  });
});
