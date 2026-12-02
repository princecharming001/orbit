import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPerson, addTie, api, fakeNet, signedInUser } from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

type View = {
  personId: string;
  displayName: string;
  firstName: string;
  reason: string;
  know: number;
  band: string;
  kind: string;
  youKnow: boolean;
  yourTie: number;
  org?: string;
  linkedinUrl?: string;
};

describe('POST /paths/close-to: the people the target knows best', () => {
  it('ranks everyone tied to the target, known to the student or not, with one reason each, past the routes', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { userId, token } = await signedInUser(t);
    const naomi = await addPerson(t, userId, { name: 'Naomi Rajput', title: 'Product Manager', org: 'Ramp' });
    // a colleague the student has never met: worked beside her for two years
    const priya = await addPerson(t, userId, {
      name: 'Priya Shah',
      org: 'Ramp',
      linkedinUrl: 'https://www.linkedin.com/in/priya-shah',
    });
    // someone the student emails, who emails her too
    const dan = await addPerson(t, userId, { name: 'Daniel Cho', score: 55 });
    // the route's connector: already on the card above, never listed again
    const harris = await addPerson(t, userId, { name: 'Harris Stolzenberg', score: 73 });
    // only the same big employer: says too little
    const gil = await addPerson(t, userId, { name: 'Gil Moss' });
    // the student said they do not really know each other
    const bo = await addPerson(t, userId, { name: 'Bo Lind', score: 30 });
    // asked not to be contacted
    const dnc = await addPerson(t, userId, { name: 'Dee Nolan', doNotContact: true });
    await addTie(t, userId, priya, naomi, 'co_tenure', 0.85, 0.8, {
      orgName: 'Ramp',
      fromYear: 2021,
      toYear: 2023,
      overlapMonths: 24,
    });
    await addTie(t, userId, dan, naomi, 'email_exchange', 0.8, 0.95);
    await addTie(t, userId, harris, naomi, 'email_exchange', 0.9, 0.95);
    await addTie(t, userId, gil, naomi, 'same_current_company', 0.35, 0.35, { orgName: 'Google' });
    await addTie(t, userId, bo, naomi, 'linkedin_mutual', 0.3, 0.95);
    await addTie(t, userId, dnc, naomi, 'email_exchange', 0.8, 0.95);
    const [lo, hi] = bo < naomi ? [bo, naomi] : [naomi, bo];
    await t.db.sql`insert into orbit.blocked_pairs (user_id, a_person_id, b_person_id)
                   values (${userId}::uuid, ${lo}::uuid, ${hi}::uuid)`;

    const r = await call<{ people: View[] }>('/paths/close-to', token, {
      targetPersonId: naomi,
      exclude: [harris, naomi],
    });
    expect(r.status).toBe(200);
    expect(r.body.people.map((p) => p.displayName)).toEqual(['Daniel Cho', 'Priya Shah']);
    const [first, second] = r.body.people;
    expect(first).toMatchObject({
      personId: dan,
      firstName: 'Daniel',
      reason: 'Emails with Naomi',
      youKnow: true,
      yourTie: 55,
      kind: 'email_exchange',
    });
    expect(second).toMatchObject({
      personId: priya,
      reason: 'Worked with Naomi at Ramp, 2021 to 2023',
      youKnow: false,
      yourTie: 0,
      org: 'Ramp',
      linkedinUrl: 'https://www.linkedin.com/in/priya-shah',
    });
    expect(first!.know).toBeGreaterThan(second!.know);
    for (const p of r.body.people) expect(p.reason).not.toMatch(/[–—!]/);

    // without the routes' people left out, the connector is listed first: they email her most
    const all = await call<{ people: View[] }>('/paths/close-to', token, { targetPersonId: naomi });
    expect(all.body.people[0]!.personId).toBe(harris);
  });

  it('answers an empty list for someone with no ties, 404 for someone not the student’s, and 400 without an id', async () => {
    const call = api(t, fakeNet(), { env: {} });
    const { userId, token } = await signedInUser(t);
    const alone = await addPerson(t, userId, { name: 'Ana Silva' });
    expect(
      (await call<{ people: View[] }>('/paths/close-to', token, { targetPersonId: alone })).body,
    ).toEqual({
      people: [],
    });
    const other = await signedInUser(t);
    const theirs = await addPerson(t, other.userId, { name: 'Omar Hale' });
    expect((await call('/paths/close-to', token, { targetPersonId: theirs })).status).toBe(404);
    expect((await call('/paths/close-to', token, {})).status).toBe(400);
    expect((await call('/paths/close-to', token, { targetPersonId: alone, exclude: 'x' })).status).toBe(400);
  });
});
