import type { User } from '@orbit/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addChat, addPeople } from '../test/outreachWorld';
import { loadDemo } from './demo';
import { connectLinkedInLive } from './linkedinLive';
import { startOutreach } from './outreachBatch';
import { sourceOutreach } from './outreachFind';
import { addToPipeline } from './pipelineAdd';
import { refreshSyncStatus } from './serverSync';

describe('in the demo', () => {
  let user: User;
  beforeAll(async () => {
    user = await loadDemo({ reset: true });
    expect(await connectLinkedInLive(user)).toMatchObject({ ok: true });
  }, 90_000);

  it('finds people for LinkedIn, made-up new ones among them, and starts with them', async () => {
    const r = await sourceOutreach(user, {
      channel: 'linkedin',
      purpose: 'investors',
      query: 'seed investors in fintech',
      count: 5,
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.people.length).toBeGreaterThan(5);
    expect(r.people.length).toBeLessThanOrEqual(40);
    expect(r.people.filter((p) => p.picked)).toHaveLength(5);
    expect(r.people.filter((p) => p.picked).every((p) => p.state !== 'left_out')).toBe(true);
    for (const p of r.people.filter((x) => x.state === 'left_out')) expect(p.reason, p.name).toBeTruthy();
    const fresh = r.people.filter((p) => p.state === 'needs_request' && !p.personId).slice(0, 2);
    expect(fresh).toHaveLength(2);
    const s = await startOutreach(
      user,
      { channel: 'linkedin', purpose: 'investors', title: 'T', query: 'q' },
      fresh,
    );
    if (!s.ok) throw new Error(s.error);
    expect((await db.people.bulkGet(s.batch.personIds)).map((p) => p?.displayName)).toEqual(
      fresh.map((p) => p.name),
    );
  }, 30_000);

  it('reads the lists the student keeps, each person once', async () => {
    const some = (await db.people.where('userId').equals(user.id).toArray()).filter((p) => p.isHuman);
    for (const p of some.slice(0, 6)) await addToPipeline(user, p.id);
    const r = await sourceOutreach(user, {
      channel: 'email',
      purpose: 'coffee',
      query: '',
      list: 'to_contact',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.people.length).toBeGreaterThan(0);
    expect(new Set(r.people.map((p) => p.personId)).size).toBe(r.people.length);
    // an email outreach says only what email needs
    expect(r.people.some((p) => p.state === 'connection' || p.state === 'needs_request')).toBe(false);
  }, 30_000);
});

describe('with an account', () => {
  let api: FakeOrbitApi;
  let user: User;
  beforeEach(async () => {
    await wipeDatabase();
    ({ api, user } = await signInToFakeApi());
  });
  afterEach(leaveFakeApi);
  const searches = () => api.calls.filter((c) => c.route === '/source/search').length;

  it('asks for the connection before it spends a search', async () => {
    api.state.status.google.scopes = [];
    api.state.linkedin.status = 'parked';
    await refreshSyncStatus();
    const ask = { purpose: 'coffee', query: 'analysts at banks' } as const;
    expect(await sourceOutreach(user, { ...ask, channel: 'email' })).toMatchObject({
      ok: false,
      blocked: 'gmail',
    });
    expect(await sourceOutreach(user, { ...ask, channel: 'linkedin' })).toMatchObject({
      ok: false,
      blocked: 'linkedin',
      fix: { to: '/settings/integrations' },
    });
    expect(searches()).toBe(0);
  });

  it('says where each person found stands', async () => {
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    const base = { title: 'Partner', org: 'Seed Fund', tier: 5, source: 'apollo', rank: 0.5, fit: 0.8 };
    const more = { reach: 0.3, responsiveness: 0.5, reasons: [] };
    const li = 'https://www.linkedin.com/in/';
    api.state.sourced = [
      {
        id: 'a',
        name: 'Ana Ruiz',
        email: 'ana@seed.vc',
        emailConfidence: 'verified',
        linkedinUrl: `${li}ana`,
      },
      { id: 'b', name: 'Bo Li', email: 'bo@seed.vc', emailConfidence: 'guess' },
      { id: 'c', name: 'Cy Oh', linkedinUrl: `${li}cy`, degree: 1 },
      { id: 'd', name: 'Di Wu', linkedinUrl: `${li}di`, emailStatus: 'not found' },
    ].map((x) => ({ ...base, ...more, ...x })) as unknown as typeof api.state.sourced;
    const ask = { purpose: 'investors', query: 'seed investors' } as const;
    const at = async (channel: 'email' | 'linkedin') => {
      const r = await sourceOutreach(user, { ...ask, channel });
      if (!r.ok) throw new Error(r.error);
      return Object.fromEntries(r.people.map((p) => [p.name, [p.state, p.picked]]));
    };
    expect(await at('email')).toEqual({
      'Ana Ruiz': ['has_address', true],
      'Bo Li': ['guess', false],
      'Cy Oh': ['to_look_up', true],
      'Di Wu': ['left_out', false],
    });
    expect(await at('linkedin')).toEqual({
      'Ana Ruiz': ['needs_request', true],
      'Bo Li': ['left_out', false],
      'Cy Oh': ['connection', true],
      'Di Wu': ['needs_request', true],
    });
    expect(api.calls.filter((c) => c.route === '/source/search')[0]!.body).toMatchObject({
      purpose: 'fundraising',
    });
  });

  it('"investors I haven’t talked to": who never answered is listed with the reason and only picked by hand', async () => {
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    await refreshSyncStatus();
    const [ana, bo, cy] = await addPeople(['Ana One', 'Bo Two', 'Cy Three'], { userId: user.id });
    const job = { currentTitle: 'Investor', headline: 'Investor at Accel', currentOrganizationRaw: 'Accel' };
    const at = '2026-10-03T12:00:00.000Z';
    await db.people.update(ana!.id, { ...job, contact: { state: 'none' } });
    await db.people.update(bo!.id, { ...job, contact: { state: 'reached_out', lastAt: at, via: 'email' } });
    await db.people.update(cy!.id, { ...job, contact: { state: 'talked', lastAt: at, via: 'email' } });
    const r = await sourceOutreach(user, {
      channel: 'email',
      purpose: 'investors',
      query: 'investors i havent talked to',
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.people.map((p) => [p.name, p.picked, p.reason])).toEqual([
      ['Ana One', true, undefined],
      ['Bo Two', false, 'You wrote, no reply yet'],
    ]);
  });

  it('leaves out someone already talking or asked not to be contacted, with the reason', async () => {
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    await refreshSyncStatus();
    const [ana, bo] = await addPeople(['Ana One', 'Bo Two'], { userId: user.id });
    await addChat(ana!.id, { userId: user.id, lastInboundAt: new Date().toISOString() });
    await addChat(bo!.id, { userId: user.id });
    await db.people.update(bo!.id, { doNotContact: true });
    await db.chats.update(`c_${ana!.id}`, { stage: 'replied' });
    const pasted = [
      { email: 'ana-one@acme.com', name: 'Ana' },
      { email: 'bo-two@acme.com', name: 'Bo' },
    ];
    const r = await sourceOutreach(user, { channel: 'email', purpose: 'coffee', query: '', pasted });
    if (!r.ok) throw new Error(r.error);
    expect(r.people.map((p) => [p.state, p.reason, p.picked])).toEqual([
      ['left_out', 'Already talking', false],
      ['left_out', 'Bo asked not to be contacted', false],
    ]);
  });
});
