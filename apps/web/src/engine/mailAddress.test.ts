/**
 * The address a message goes to is the address the student sees (audit F-18). Orbit keeps a plain form of every address
 * (Gmail ignores dots and +tags, so elena.petrova@gmail.com is stored as elenapetrova@gmail.com) only to recognise the
 * same mailbox twice. The To line, the mail link and the send itself use the address as it was written.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { GMAIL_SEND_SCOPE } from '../integrations/google';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { addressNote } from './addressNote';
import { draftTypedMessage } from './brief';
import { mailAddress } from './mailAddress';
import { approveAndSend } from './send';
import { refreshSyncStatus } from './serverSync';

describe('mailAddress', () => {
  it('is the address as written, for a Gmail address with dots or a +tag', () => {
    expect(
      mailAddress({
        primaryEmail: 'elenapetrova@gmail.com',
        primaryEmailAsWritten: 'elena.petrova@gmail.com',
      }),
    ).toBe('elena.petrova@gmail.com');
    expect(
      mailAddress({ primaryEmail: 'sam@gmail.com', primaryEmailAsWritten: 'sam+recruiting@gmail.com' }),
    ).toBe('sam+recruiting@gmail.com');
  });

  it('is the stored address when nothing else was written', () => {
    expect(mailAddress({ primaryEmail: 'maya@stripe.com' })).toBe('maya@stripe.com');
    expect(mailAddress({ primaryEmail: 'maya@stripe.com', primaryEmailAsWritten: '  ' })).toBe(
      'maya@stripe.com',
    );
  });

  it('never brings back an old spelling of an address that has changed since', () => {
    expect(
      mailAddress({ primaryEmail: 'ivy@stripe.com', primaryEmailAsWritten: 'elena.petrova@gmail.com' }),
    ).toBe('ivy@stripe.com');
  });

  it('is nothing for nobody, or for someone with no address', () => {
    expect(mailAddress(undefined)).toBeUndefined();
    expect(mailAddress({ primaryEmail: undefined, primaryEmailAsWritten: 'a@b.co' })).toBeUndefined();
  });
});

describe('the note beside an address knows the same mailbox written two ways', () => {
  it('a dotted Gmail address the student sees is the one Orbit found', () => {
    const person = { primaryEmail: 'elenapetrova@gmail.com', emailConfidence: 'guess' as const };
    expect(addressNote(person, 'elena.petrova@gmail.com')).toBeDefined();
    expect(addressNote(person, 'someone.else@gmail.com')).toBeUndefined();
  });
});

const PERSON_ID = 'p_0d6e2f4a-7b1c-4a58-9c33-2e8f5b6a1d90';
const TEXT = 'Hi Elena, thank you for the time on Tuesday. I sent the notes over this morning.';
let api: FakeOrbitApi;
let user: User;
let draft: OutboundMessage;

describe('a message to a Gmail address with a dot', () => {
  beforeEach(async () => {
    await wipeDatabase();
    const signedIn = await signInToFakeApi();
    api = signedIn.api;
    user = signedIn.user as unknown as User;
    const at = '2026-11-20T12:00:00.000Z';
    await db.people.put({
      id: PERSON_ID,
      userId: user.id,
      displayName: 'Elena Petrova',
      firstName: 'Elena',
      lastName: 'Petrova',
      nameNormalized: 'elena petrova',
      emails: ['elenapetrova@gmail.com'],
      primaryEmail: 'elenapetrova@gmail.com',
      primaryEmailAsWritten: 'elena.petrova@gmail.com',
      tieScore: 60,
      relationshipType: 'unknown',
      strength: 0.6,
      interactionCount: 1,
      sources: ['manual'],
      isHuman: true,
      tags: [],
      createdAt: at,
      updatedAt: at,
    } as Person);
    api.state.status.google.scopes = [GMAIL_SEND_SCOPE];
    await refreshSyncStatus();
    draft = (await draftTypedMessage(user, PERSON_ID, 'gmail', TEXT))!;
  });
  afterEach(async () => {
    await leaveFakeApi();
  });

  const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');

  it('is written to the address as written', () => {
    expect(draft.toEmail).toBe('elena.petrova@gmail.com');
  });

  it('is sent to that address, not to the plain form', async () => {
    const r = await approveAndSend(user, draft.id, TEXT, draft.subject);
    expect(r).toMatchObject({ ok: true, status: 'scheduled' });
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]!.body).toMatchObject({
      write: { channel: 'gmail', to: 'elena.petrova@gmail.com' },
    });
  });

  it('a draft that reached this browser without an address is filled in with the one as written', async () => {
    await db.outbound.update(draft.id, { toEmail: undefined });
    const r = await approveAndSend(user, draft.id, TEXT, draft.subject);
    expect(r).toMatchObject({ ok: true, status: 'scheduled' });
    expect(approvals()[0]!.body).toMatchObject({ write: { to: 'elena.petrova@gmail.com' } });
  });

  it('the person is still found by the plain form, which is all the plain form is for', async () => {
    expect((await db.people.where('primaryEmail').equals('elenapetrova@gmail.com').first())?.id).toBe(
      PERSON_ID,
    );
  });
});
