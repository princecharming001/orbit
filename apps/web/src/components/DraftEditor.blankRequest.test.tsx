import type { CoffeeChat, Person, User } from '@orbit/core';
import { DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { noteLimitKnown, rememberNoteLimit } from '../engine/blankRequest';
import { draftTypedMessage } from '../engine/brief';
import { pullNow, refreshSyncStatus, serverIdOf } from '../engine/serverSync';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider, useToast } from '../ui';
import { runApproval } from './approve';
import { DraftEditor } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The owner's screen: a free LinkedIn student out of notes. A connection note to Jane Rhee, 200 of 200 characters,
 * came back "Not sent". The card now says why in plain words and offers one thing: "Send a request without a note",
 * which sends the request on that tap, keeps the note as the message for after Jane accepts, and puts her in
 * Warming up. "Copy note & open LinkedIn" stays the second way. An Orbit account, with the fake Orbit API: nothing
 * reaches LinkedIn.
 */

const PERSON = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
const CHAT = '8d4f2a3b-5c6e-4f70-9b1c-2d3e4f5a6b7c';
const NOTE =
  'Hi Jane, I saw your talk on growth at Ramp and the part about the first 100 users stuck with me. I am a junior at State studying CS and would love to connect and learn how you got started.';
let api: FakeOrbitApi;
let user: User;
let draftId: string;

const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** As Drafts' Not sent tab holds it: "Try again" on a failed send, the draft read live. */
function Harness({ id }: { id: string }) {
  const { user: me } = useSession();
  const toast = useToast();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor
      draft={draft}
      approveLabel={draft.status === 'failed' ? 'Try again' : undefined}
      onApprove={(body, subject) => runApproval(me, draft, body, subject, toast, 'Jane')}
    />
  );
}

async function mount() {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/inbox']}>
        <SessionProvider>
          <ToastProvider>
            <Harness id={draftId} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => !!host.querySelector('textarea'), 'the editor');
  await settle();
  return {
    host,
    text: () => host.textContent ?? '',
    q: (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`),
    button: (label: RegExp) =>
      [...host.querySelectorAll<HTMLElement>('button, a')].find((b) => label.test(b.textContent ?? '')),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}
const click = async (el: HTMLElement | undefined | null) => {
  if (!el) throw new Error('nothing to click');
  await act(async () => el.click());
  await settle();
};
const connects = () => api.calls.filter((c) => c.route === '/source/connect');

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = (await signInToFakeApi()) as unknown as { api: FakeOrbitApi; user: User });
  const at = '2026-11-20T12:00:00.000Z';
  const jane = {
    id: PERSON,
    userId: user.id,
    displayName: 'Jane Rhee',
    firstName: 'Jane',
    lastName: 'Rhee',
    nameNormalized: 'jane rhee',
    emails: [],
    linkedinSlug: 'jane-rhee',
    linkedinUrl: 'https://www.linkedin.com/in/jane-rhee',
    linkedinMemberId: 'ACoAAJane',
    relationshipType: 'unknown',
    strength: 0.2,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person;
  const chat = {
    id: CHAT,
    userId: user.id,
    personId: PERSON,
    stage: 'identified',
    stageEnteredAt: at,
    bumpCount: 0,
    createdAt: at,
    updatedAt: at,
  } as unknown as CoffeeChat;
  await db.people.put(jane);
  await db.chats.put(chat);
  // the server has them too (the fake looks the person up there)
  api.state.pages.push({ changes: { people: [{ ...jane }], chats: [{ ...chat }] } });
  api.state.linkedin.status = 'active';
  await refreshSyncStatus();
  draftId = (await draftTypedMessage(user, PERSON, 'linkedin', NOTE))!.id;
  vi.stubGlobal(
    'open',
    vi.fn(() => ({ opener: null })),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('a free LinkedIn account out of notes', () => {
  it('the card says the note was refused, offers the request with no note first, and the note waits for Jane', async () => {
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const ui = await mount();
    await click(ui.button(/^Send request to Jane$/));
    await until(() => /Not sent: LinkedIn did not take the note/.test(ui.text()), 'the reason');
    expect(ui.text()).toContain('Free accounts can add a note to only a few requests a month.');
    expect(ui.text()).not.toContain('would not take this message');
    // one main action, the paste way second, and no "Try again" that would only fail again
    expect(ui.q('draft-request-without-note')!.textContent).toBe('Send a request without a note');
    expect(ui.q('draft-linkedin-paste')!.textContent).toBe('Copy note & open LinkedIn');
    expect(ui.button(/^Try again$/)).toBeUndefined();
    expect(await noteLimitKnown(user.id)).toBe(true);

    await click(ui.q('draft-request-without-note'));
    await until(() => !!ui.q('draft-request-line'), 'the request line');
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'Request sent. This message waits until Jane accepts.',
    );
    // Jane's name opens her page
    expect(ui.q('draft-request-line')!.querySelector('a')!.getAttribute('href')).toBe(`/people/${PERSON}`);
    // one request, the note kept with it: nothing sends on its own, and the card has no Send while it waits
    expect(connects()).toHaveLength(1);
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: NOTE } });
    expect(api.state.linkedin.connects).toEqual([PERSON]);
    expect(ui.button(/^Send|^Try again$|without a note/)).toBeUndefined();
    expect(ui.text()).not.toContain('Not sent');
    expect(await db.outbound.get(draftId)).toMatchObject({ status: 'draft', error: DRAFT_AFTER_ACCEPT });
    // the card moved to Warming up, with the request on it
    await until(() => !!ui.text(), 'settled');
    const chat = await db.chats.get(CHAT);
    expect(chat?.stage).toBe('warming');
    expect(chat?.connectionRequestedAt).toBeTruthy();
    ui.unmount();
  });

  it('notes known to be used up: the request with no note comes first before anything fails, the note second', async () => {
    await rememberNoteLimit(user.id);
    const ui = await mount();
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'Your notes look used up this month. Send the request without one, and this waits until Jane accepts.',
    );
    expect(ui.q('draft-request-without-note')!.textContent).toBe('Send a request without a note');
    expect(ui.q('draft-send-with-note')!.textContent).toBe('Send with the note');
    expect(api.calls.some((c) => c.route === '/drafts/approve' || c.route === '/source/connect')).toBe(false);
    ui.unmount();
  });

  it('chosen before anything fails: "Send without a note" on the note line sends the request and keeps the note', async () => {
    const ui = await mount();
    expect(ui.button(/^Send request to Jane$/)).toBeTruthy();
    await click(ui.q('draft-send-without-note'));
    await until(() => !!ui.q('draft-request-line'), 'the request line');
    expect(connects()).toHaveLength(1);
    expect(api.calls.some((c) => c.route === '/drafts/approve')).toBe(false);
    ui.unmount();
  });

  it('a request already out: the card says so and keeps the note, and no second request goes', async () => {
    await db.chats.update(CHAT, { connectionRequestedAt: '2026-11-25T12:00:00.000Z', stage: 'warming' });
    api.state.linkedin.connects = [PERSON];
    const ui = await mount();
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'You already have a request out to Jane. LinkedIn takes no second one, so this waits until they accept.',
    );
    await click(ui.button(/^Save for when Jane accepts$/));
    await until(() => /Request sent\. This message waits/.test(ui.text()), 'the waiting line');
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: NOTE } });
    expect(api.state.linkedin.connects).toEqual([PERSON]);
    expect(api.calls.some((c) => c.route === '/drafts/approve')).toBe(false);
    ui.unmount();
  });

  it('Jane accepted: the note is a ready message, with no note limit, sent only on the tap', async () => {
    await db.people.update(PERSON, { linkedinConnectedOn: '2026-12-03' });
    await db.outbound.update(draftId, { error: DRAFT_ACCEPTED });
    const ui = await mount();
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'Jane accepted your request. Your message is ready.',
    );
    expect(ui.q('draft-char-count')).toBeNull();
    expect(ui.button(/^Send to Jane$/)).toBeTruthy();
    expect(ui.text()).not.toContain('Not sent');
    expect(api.calls.some((c) => c.route === '/drafts/approve')).toBe(false);
    ui.unmount();
  });

  it('the server hears Jane accepted: the next sync turns the waiting note into a ready message on the same row', async () => {
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const ui = await mount();
    await click(ui.button(/^Send request to Jane$/));
    await until(() => !!ui.q('draft-request-without-note'), 'the request button');
    await click(ui.q('draft-request-without-note'));
    await until(() => !!ui.q('draft-request-line'), 'the waiting line');
    // the webhook's new relation on the server (sending/requests.ts readyAfterAccept), as the next pull carries it
    const kept = [...api.state.drafts.values()].find((d) => d.personId === PERSON)!;
    expect(kept.error).toBe(DRAFT_AFTER_ACCEPT);
    expect(serverIdOf(kept.id)).toBe(kept.id);
    const jane = (await db.people.get(PERSON))!;
    api.state.pages.push({
      changes: {
        drafts: [{ ...kept, error: DRAFT_ACCEPTED }],
        people: [{ ...jane, linkedinConnectedOn: '2026-12-04T15:00:00.000Z' }],
      },
    });
    await act(async () => {
      await pullNow(user.id);
    });
    await until(() => /accepted your request/.test(ui.text()), 'the accepted line');
    expect(await db.outbound.where('personId').equals(PERSON).count()).toBe(1);
    expect(await db.outbound.get(draftId)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'Jane accepted your request. Your message is ready.',
    );
    expect(ui.button(/^Send to Jane$/)).toBeTruthy();
    // nothing went on its own
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(1);
    expect(api.state.linkedin.connects).toEqual([PERSON]);
    ui.unmount();
  });
});
