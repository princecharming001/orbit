import type { Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { type LateNotice, onLateNotice } from './lateNotice';
import { linkedInSendActive } from './linkedinLive';
import { approveAndSend } from './send';
import { refreshSyncStatus, resetServerSyncForTests, writeFromServer } from './serverSync';

/**
 * An account's LinkedIn message is sent from Orbit, never copied into LinkedIn by hand: the tap on Send goes to
 * /drafts/approve with `confirm: true`, the server sends it through the LinkedIn the student connected, and what
 * stopped it (a note too long for a connection request) comes back in words.
 */

const DRAFT_ID = '4b2e8a10-6c3d-4f7e-9a21-5d8c0e1f2a33';
let api: FakeOrbitApi;
let user: User;
const BODY =
  'hey Soham, hope the STASIS launch went well. would love to hear how you think about product there. down for 15 min sometime in the next couple weeks?\n\nAnish';

beforeEach(async () => {
  await wipeDatabase();
  const signedIn = await signInToFakeApi();
  api = signedIn.api;
  user = signedIn.user as unknown as User;
  const at = '2026-11-08T12:00:00.000Z';
  await db.people.put({
    id: 'p_soham',
    userId: user.id,
    displayName: 'Soham Chakraborty',
    firstName: 'Soham',
    lastName: 'Chakraborty',
    nameNormalized: 'soham chakraborty',
    emails: [],
    linkedinSlug: 'sohamc',
    linkedinUrl: 'https://www.linkedin.com/in/sohamc',
    linkedinConnectedOn: '2025-01-10',
    tieScore: 50,
    relationshipType: 'unknown',
    strength: 0.5,
    interactionCount: 5,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  const draft = {
    id: DRAFT_ID,
    personId: 'p_soham',
    chatId: null,
    goalId: null,
    channel: 'linkedin' as const,
    kind: 'bump' as const,
    subject: null,
    body: BODY,
    status: 'draft' as const,
    sendAt: null,
    sentAt: null,
    validator: { ok: true, issues: [], words: 30, grade: 6 },
    generatedBy: 'llm' as const,
    hooks: [],
    needsInput: [],
    createdAt: at,
    updatedAt: at,
  };
  api.state.drafts.set(DRAFT_ID, { ...draft });
  await writeFromServer('drafts', [{ ...draft }], user.id);
});
afterEach(async () => {
  await leaveFakeApi();
});

describe('an account sends LinkedIn from Orbit', () => {
  it('Send goes to the server with the tap as confirmation, and nothing opens LinkedIn', async () => {
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    const person = (await db.people.get('p_soham'))!;
    expect(await linkedInSendActive(user, person, DRAFT_ID)).toBe(true);
    const r = await approveAndSend(user, DRAFT_ID, BODY, undefined);
    expect(r).toMatchObject({ ok: true, status: 'sent' });
    const call = api.calls.find((c) => c.route === '/drafts/approve')!;
    expect(call.body).toMatchObject({ draftId: DRAFT_ID, confirm: true });
    expect((await db.outbound.get(DRAFT_ID))?.status).toBe('sent');
    expect((await db.outbound.get(DRAFT_ID))?.handoffVia).toBeUndefined();
  });

  it('what stopped the send comes back in words', async () => {
    api.state.linkedin.status = 'active';
    api.state.linkedin.sendError = 'linkedin_note_too_long';
    await refreshSyncStatus();
    const r = await approveAndSend(user, DRAFT_ID, BODY, undefined);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/connection request.*300 characters/);
  });

  it('without LinkedIn connected on the server, Orbit does not offer to send it itself', async () => {
    await refreshSyncStatus();
    const person = (await db.people.get('p_soham'))!;
    expect(await linkedInSendActive(user, person, DRAFT_ID)).toBe(false);
  });
});

/**
 * The page's Send (`background`): the owner's rule that a send through Orbit looks instant. The answer comes back the
 * moment the row is claimed, while the call to the server (and LinkedIn behind it) is still out; how it really ended
 * is told later through lateNotice when it was refused.
 */
describe('the page sends LinkedIn behind', () => {
  /** every /drafts/approve waits until `release`, as a slow LinkedIn does */
  const holdApprove = async () => {
    const held: (() => void)[] = [];
    const real = api.fetch;
    const { setOrbitApiFetchForTests } = await import('../integrations/orbitApi');
    setOrbitApiFetchForTests(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/drafts/approve')) return real(input, init);
      return new Promise<Response>((resolve) => held.push(() => resolve(real(input, init))));
    }) as typeof fetch);
    return {
      waiting: () => held.length,
      release: async () => {
        // the call goes out after the row is claimed and the outbox is pushed: wait for it to be held first
        for (let i = 0; i < 200 && !held.length; i++) await new Promise((r) => setTimeout(r, 5));
        while (held.length) held.shift()!();
        for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
      },
    };
  };
  const notices: LateNotice[] = [];
  let stop: () => void = () => undefined;
  beforeEach(async () => {
    notices.length = 0;
    stop = onLateNotice((n) => notices.push(n));
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
  });
  afterEach(() => stop());

  it('a message answers as sent while LinkedIn has not answered, and is recorded sent once it has', async () => {
    const gate = await holdApprove();
    const r = await approveAndSend(user, DRAFT_ID, BODY, undefined, new Date(), { background: true });
    expect(r).toMatchObject({ ok: true, status: 'sent' });
    expect((await db.outbound.get(DRAFT_ID))?.status).toBe('sending');
    await gate.release();
    expect((await db.outbound.get(DRAFT_ID))?.status).toBe('sent');
    expect(notices).toEqual([]);
  });

  it('a connection request answers "Request sent" at once too, not after LinkedIn', async () => {
    await db.people.update('p_soham', { linkedinConnectedOn: undefined });
    const gate = await holdApprove();
    const r = await approveAndSend(
      user,
      DRAFT_ID,
      'Hi Soham, a student at school. Could I ask two questions?',
      undefined,
      new Date(),
      {
        background: true,
      },
    );
    expect(r).toMatchObject({ ok: true, status: 'sent', request: true });
    expect((await db.outbound.get(DRAFT_ID))?.status).toBe('sending');
    await gate.release();
    expect(notices).toEqual([]);
  });

  it('a refusal that comes back later is told, and the draft can be sent again', async () => {
    api.state.linkedin.sendError = 'linkedin_note_too_long';
    const gate = await holdApprove();
    const r = await approveAndSend(user, DRAFT_ID, BODY, undefined, new Date(), { background: true });
    expect(r).toMatchObject({ ok: true, status: 'sent' });
    await gate.release();
    for (let i = 0; i < 100 && !notices.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ tone: 'bad' });
    expect(notices[0]!.text).toMatch(/^Your message to Soham did not go\./);
    expect((await db.outbound.get(DRAFT_ID))?.status).not.toBe('sent');
  });

  it('pressed before Orbit knows whether LinkedIn is linked: answers at once, and is put back when it is not', async () => {
    const P3 = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6e';
    await db.people.put({ ...(await db.people.get('p_soham'))!, id: P3 });
    await db.outbound.update(DRAFT_ID, { personId: P3 });
    api.state.linkedin.status = 'none' as never;
    resetServerSyncForTests();
    const r = await approveAndSend(user, DRAFT_ID, BODY, undefined, new Date(), { background: true });
    expect(r).toMatchObject({ ok: true, status: 'sent' });
    for (let i = 0; i < 100 && !notices.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ tone: 'bad' });
    expect((await db.outbound.get(DRAFT_ID))?.status).toBe('draft');
    // nothing was ever sent
    expect(api.calls.some((c) => c.route === '/drafts/approve')).toBe(false);
  });

  it("LinkedIn's note limit behind the page: the request goes again with no note, and that is said", async () => {
    // someone the server holds (a uuid), not a connection yet: the message goes as a connection note
    const P2 = '9d8c7b6a-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
    const D2 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const soham = (await db.people.get('p_soham'))!;
    await db.people.put({ ...soham, id: P2, linkedinConnectedOn: undefined });
    api.state.pages.push({ changes: { people: [{ ...soham, id: P2, linkedinConnectedOn: undefined }] } });
    const draft = { ...api.state.drafts.get(DRAFT_ID)!, id: D2, personId: P2, kind: 'outreach' as const };
    api.state.drafts.set(D2, { ...draft });
    await writeFromServer('drafts', [{ ...draft }], user.id);
    api.state.linkedin.sendError = 'linkedin_note_limit';
    // the first approve is refused for the note limit; the request with no note then goes
    const real = api.fetch;
    const { setOrbitApiFetchForTests } = await import('../integrations/orbitApi');
    setOrbitApiFetchForTests(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      real(input, init).then((res) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/drafts/approve')) api.state.linkedin.sendError = undefined;
        return res;
      })) as typeof fetch);
    const r = await approveAndSend(
      user,
      D2,
      'Hi Soham, a student at school. Could I ask two questions?',
      undefined,
      new Date(),
      { background: true },
    );
    expect(r).toMatchObject({ ok: true, status: 'sent', request: true });
    for (let i = 0; i < 100 && !notices.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(notices).toHaveLength(1);
    // said in words: out of notes, so the request went without one
    expect(notices[0]!.text).toMatch(
      /^Request sent to Soham without the note, since LinkedIn limits those each month/,
    );
    expect(notices[0]!.tone).toBe('good');
    expect(api.calls.some((c) => c.route === '/source/connect')).toBe(true);
  });

  it("asked to (the conversation), LinkedIn's note limit sends nothing else; the draft keeps why, for the student", async () => {
    // someone the server holds (a uuid), not a connection yet: the message goes as a connection note
    const P2 = '8c7b6a5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e';
    const D2 = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
    const soham = (await db.people.get('p_soham'))!;
    await db.people.put({ ...soham, id: P2, linkedinConnectedOn: undefined });
    api.state.pages.push({ changes: { people: [{ ...soham, id: P2, linkedinConnectedOn: undefined }] } });
    const draft = { ...api.state.drafts.get(DRAFT_ID)!, id: D2, personId: P2, kind: 'outreach' as const };
    api.state.drafts.set(D2, { ...draft });
    await writeFromServer('drafts', [{ ...draft }], user.id);
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const r = await approveAndSend(
      user,
      D2,
      'Hi Soham, a student at school. Could I ask two questions?',
      undefined,
      new Date(),
      { background: true, askOnNoteLimit: true },
    );
    expect(r).toMatchObject({ ok: true, status: 'sent', request: true });
    for (let i = 0; i < 100 && !notices.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ tone: 'bad' });
    expect(notices[0]!.text).toMatch(/^Your request to Soham did not go\. LinkedIn did not take the note\./);
    // the draft says why (its card offers the request with no note); no request went without the student
    for (let i = 0; i < 100 && (await db.outbound.get(D2))?.status === 'sending'; i++)
      await new Promise((r) => setTimeout(r, 10));
    const row = await db.outbound.get(D2);
    expect(row?.status).not.toBe('sent');
    expect(row?.error).toMatch(/^LinkedIn did not take the note\./);
    expect(api.calls.some((c) => c.route === '/source/connect')).toBe(false);
  });
});
