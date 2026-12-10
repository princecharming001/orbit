import type { CoffeeChat, Person, User } from '@orbit/core';
import { afterAcceptHash, DRAFT_ACCEPTED, DRAFT_AFTER_ACCEPT } from '@orbit/core';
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
 * The owner's screen: a free LinkedIn student out of notes. A connection note to Jane Rhee that LinkedIn refuses for
 * its monthly limit is remembered, and the same press sends the request again with no note, keeping the follow-up from
 * the card's second box for after Jane accepts (the connect composer's rule). Known to be used up, the note box is
 * greyed with one line and Send request goes bare. An Orbit account, with the fake Orbit API: nothing reaches
 * LinkedIn.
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
function Harness({ id, compact, card }: { id: string; compact?: boolean; card?: boolean }) {
  const { user: me } = useSession();
  const toast = useToast();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor
      draft={draft}
      compact={compact}
      thread={card}
      card={card ? {} : undefined}
      onCancel={card ? () => undefined : undefined}
      approveLabel={draft.status === 'failed' ? 'Try again' : undefined}
      onApprove={(body, subject) => runApproval(me, draft, body, subject, toast, 'Jane')}
    />
  );
}

/** `compact`: as the chat's LinkedIn card holds it, with the note and the follow-up as two steps */
async function mount(compact = false, card = false) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/inbox']}>
        <SessionProvider>
          <ToastProvider>
            <Harness id={draftId} compact={compact} card={card} />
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
  it('LinkedIn refuses the note: remembered, and the same press sends the request again with no note, the follow-up kept for Jane', async () => {
    // the owner's rule (the connect composer): a note refused for the monthly limit is not a dead end on the card
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const ui = await mount();
    // the card has the two boxes of every connection request: the note, and the follow-up for when Jane accepts
    const follow = (ui.q('draft-follow-up') as HTMLTextAreaElement).value;
    expect(follow).toMatch(/^Hey Jane, thanks for accepting\./);
    await click(ui.button(/^Send request to Jane$/));
    await until(() => !!ui.q('draft-request-line'), 'the request line');
    expect(await noteLimitKnown(user.id)).toBe(true);
    // one line says what happened
    await until(
      () =>
        !!document.body.textContent?.includes(
          'You are out of connection notes on LinkedIn, so the request to Jane went without one. Your follow up goes about 5 minutes after Jane accepts.',
        ),
      'the line',
    );
    // the same tap approved the kept words to go on their own a few minutes after Jane accepts (core afterAccept)
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'Request sent. This sends on its own about 5 minutes after Jane accepts.',
    );
    // Jane's name opens her page
    expect(ui.q('draft-request-line')!.querySelector('a')!.getAttribute('href')).toBe(`/people/${PERSON}`);
    // one try with the note, one request with none: the follow-up alone is kept (the note never went)
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(1);
    expect(connects()).toHaveLength(1);
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: follow } });
    expect(api.state.linkedin.connects).toEqual([PERSON]);
    expect(ui.button(/^Send|^Try again$|without a note/)).toBeUndefined();
    expect(ui.text()).not.toContain('Not sent');
    expect(await db.outbound.get(draftId)).toMatchObject({ status: 'draft', error: DRAFT_AFTER_ACCEPT });
    expect((await db.outbound.get(draftId))?.afterAccept?.hash).toBe(afterAcceptHash(follow));
    // the card moved to Warming up, with the request on it
    await until(() => !!ui.text(), 'settled');
    const chat = await db.chats.get(CHAT);
    expect(chat?.stage).toBe('warming');
    expect(chat?.connectionRequestedAt).toBeTruthy();
    ui.unmount();
  });

  it('notes known to be used up: there is no note box, the follow-up stays, and Send request goes bare', async () => {
    await rememberNoteLimit(user.id);
    const ui = await mount();
    expect(ui.q('draft-note')).toBeNull();
    expect(ui.q('connect-out-of-notes')).toBeNull();
    expect((ui.q('draft-follow-up') as HTMLTextAreaElement).disabled).toBe(false);
    expect(ui.q('draft-request-line')).toBeNull();
    // one main button, no pasting of a note that cannot go
    expect(ui.q('draft-request-without-note')!.textContent).toBe('Send request');
    expect(ui.q('draft-linkedin-paste')).toBeNull();
    expect(api.calls.some((c) => c.route === '/drafts/approve' || c.route === '/source/connect')).toBe(false);
    const follow = (ui.q('draft-follow-up') as HTMLTextAreaElement).value;
    await click(ui.q('draft-request-without-note'));
    await until(() => !!ui.q('draft-request-line'), 'the request line');
    expect(connects()).toHaveLength(1);
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: follow } });
    expect(api.calls.some((c) => c.route === '/drafts/approve')).toBe(false);
    ui.unmount();
  });

  it('notes used up some time ago: the quiet "Try a note anyway" opens the note box again, and nothing is sent', async () => {
    await rememberNoteLimit(user.id);
    const ui = await mount();
    expect(ui.q('draft-send-with-note')!.textContent).toBe('Try a note anyway');
    await click(ui.q('draft-send-with-note'));
    await until(() => !(ui.q('draft-note') as HTMLTextAreaElement).disabled, 'the note open again');
    expect(await noteLimitKnown(user.id)).toBe(false);
    expect(ui.button(/^Send request to Jane$/)).toBeTruthy();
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
      'You already have a request out to Jane. LinkedIn takes no second one, so this goes about 5 minutes after they accept.',
    );
    await click(ui.button(/^Save for when Jane accepts$/));
    await until(() => /Request sent\. This sends on its own/.test(ui.text()), 'the waiting line');
    // the note never went, so it is kept, with the follow-up from the card's second box after it (one message)
    const kept = String((connects()[0]!.body.keep as { body: string }).body);
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON });
    // one greeting with the thank-you in it, never the note's greeting and the follow-up's back to back
    expect(
      kept.startsWith(`Hi Jane, thanks for connecting. ${NOTE.slice('Hi Jane, '.length).replace(/^i/, 'I')}`),
    ).toBe(true);
    expect(kept.match(/\b(?:hi|hey) jane\b/gi)).toHaveLength(1);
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
    // the note is refused, and the same press sends the request with no note, the follow-up kept
    await click(ui.button(/^Send request to Jane$/));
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

const typeInto = (box: HTMLTextAreaElement, text: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');

/**
 * The owner's rule: the press that sends the request approves the follow-up's exact words, which go on their own
 * about 5 minutes after Jane accepts (core linkedin/afterAccept.ts). Words changed since wait for a new press.
 */
describe('the follow-up after the request', () => {
  it('step 2 of the note card keeps the follow-up, with no line explaining it', async () => {
    const ui = await mount(true);
    expect(ui.q('draft-follow-up-line')).toBeNull();
    // the follow-up kept from the start greets Jane by name, never "them": the press approves these exact words
    await settle();
    const kept = (await db.kv.get(`afteraccept:${PERSON}`))?.value as { text: string } | undefined;
    expect(kept?.text).toMatch(/^Hey Jane, thanks for accepting\./);
    ui.unmount();
  });

  it('the press that sends the note approves the follow-up as it was typed, nothing more goes now', async () => {
    const ui = await mount(true);
    const follow = ui.q('draft-follow-up') as HTMLTextAreaElement;
    const words = 'Thanks for connecting, Jane. Could I ask you three quick questions about Ramp?';
    await typeInto(follow, words);
    await settle();
    await click(ui.button(/^Send request to Jane$/));
    await until(() => approvals().some((c) => c.body.afterAccept === true), 'the follow-up approval');
    const kept = approvals().find((c) => c.body.afterAccept === true)!;
    expect(kept.body).toMatchObject({
      body: words,
      confirm: true,
      afterAccept: true,
      write: { kind: 'bump', channel: 'linkedin' },
    });
    await settle();
    const rows = await db.outbound.where('personId').equals(PERSON).toArray();
    const waiting = rows.find((o) => o.error === DRAFT_AFTER_ACCEPT)!;
    expect(waiting).toMatchObject({ status: 'draft', channel: 'linkedin' });
    expect(waiting.afterAccept?.hash).toBe(afterAcceptHash(words));
    // nothing kept for later in this browser any more: the server has it
    expect(await db.kv.get(`afteraccept:${PERSON}`)).toBeUndefined();
    // only the note went: one send, and the follow-up waits
    expect(approvals().filter((c) => c.body.afterAccept !== true)).toHaveLength(1);
    ui.unmount();
  });

  it('words changed while it waits: it asks again, and "Send it on its own" approves the new words', async () => {
    await db.chats.update(CHAT, { connectionRequestedAt: '2026-11-25T12:00:00.000Z', stage: 'warming' });
    api.state.linkedin.connects = [PERSON];
    const ui = await mount();
    await click(ui.button(/^Save for when Jane accepts$/));
    await until(() => /This sends on its own/.test(ui.text()), 'the waiting line');
    const box = ui.host.querySelector<HTMLTextAreaElement>('textarea')!;
    const edited = `${NOTE} Thanks.`;
    await typeInto(box, edited);
    await until(() => !!ui.q('draft-after-accept-reapprove'), 'the ask again');
    expect(ui.q('draft-request-line')!.textContent).toBe(
      'You changed this, so it waits for your tap once Jane accepts. Send it on its own',
    );
    await click(ui.q('draft-after-accept-reapprove'));
    await until(() => approvals().some((c) => c.body.afterAccept === true), 'the new approval');
    expect(approvals().find((c) => c.body.afterAccept === true)!.body).toMatchObject({
      body: edited,
      confirm: true,
      afterAccept: true,
    });
    await until(
      () => /This sends on its own/.test(ui.q('draft-request-line')?.textContent ?? ''),
      'approved again',
    );
    expect((await db.outbound.get(draftId))?.afterAccept?.hash).toBe(afterAcceptHash(edited));
    ui.unmount();
  });
});

describe('the person page card', () => {
  it('words changed while it waits: one choice, On its own or I send it, and On its own approves the new words', async () => {
    await db.chats.update(CHAT, { connectionRequestedAt: '2026-11-25T12:00:00.000Z', stage: 'warming' });
    api.state.linkedin.connects = [PERSON];
    const ui = await mount(false, true);
    // the head says who and how, with the close mark; no To line in the message, no Close under it
    expect(ui.q('draft-head')!.contains(ui.q('draft-to'))).toBe(true);
    expect(ui.q('draft-head')!.contains(ui.q('draft-cancel'))).toBe(true);
    expect(ui.q('draft-cancel')!.getAttribute('aria-label')).toBe('Close');
    expect(ui.q('draft-sheet')!.contains(ui.q('draft-to'))).toBe(false);
    await click(ui.button(/^Save for when Jane accepts$/));
    await until(
      () => /This sends on its own/.test(ui.text()) || !!ui.q('draft-after-accept-reapprove'),
      'waiting',
    );
    const box = ui.host.querySelector<HTMLTextAreaElement>('textarea')!;
    const edited = `${NOTE} Thanks.`;
    await typeInto(box, edited);
    await until(
      () => ui.q('draft-after-accept-tap')?.getAttribute('aria-pressed') === 'true',
      'the choice, waiting for a tap',
    );
    // a choice, not a sentence
    expect(ui.text()).not.toMatch(/waits for your tap|Send it on its own/);
    expect(ui.q('draft-after-accept-reapprove')!.getAttribute('aria-pressed')).toBe('false');
    await click(ui.q('draft-after-accept-reapprove'));
    await until(() => approvals().some((c) => c.body.afterAccept === true), 'the new approval');
    expect(approvals().find((c) => c.body.afterAccept === true)!.body).toMatchObject({
      body: edited,
      afterAccept: true,
    });
    await until(
      () => ui.q('draft-after-accept-reapprove')?.getAttribute('aria-pressed') === 'true',
      'approved again',
    );
    // approved: the other side is off until the words change again
    expect((ui.q('draft-after-accept-tap') as HTMLButtonElement).disabled).toBe(true);
    ui.unmount();
  });
});

describe('a tap within 5 minutes of the accept (an account)', () => {
  it('waits until 5 minutes after Jane accepted, says when, and Cancel makes it a ready message again', async () => {
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const ui = await mount();
    await click(ui.button(/^Send request to Jane$/));
    await until(() => !!ui.q('draft-request-line'), 'the waiting line');
    api.state.linkedin.sendError = undefined;
    const kept = [...api.state.drafts.values()].find((d) => d.personId === PERSON)!;
    // Jane accepted two minutes ago, and the message was not approved to go on its own: it waits for a tap
    const accepted = new Date(Date.now() - 2 * 60_000);
    const jane = (await db.people.get(PERSON))!;
    Object.assign(kept, {
      error: DRAFT_ACCEPTED,
      acceptedAt: accepted.toISOString(),
      afterAccept: undefined,
    });
    api.state.pages.push({
      changes: {
        drafts: [{ ...kept }],
        people: [{ ...jane, linkedinConnectedOn: accepted.toISOString() }],
      },
    });
    await act(async () => {
      await pullNow(user.id);
    });
    await until(() => !!ui.button(/^Send to Jane$/), 'Send');
    await click(ui.button(/^Send to Jane$/));
    const due = new Date(accepted.getTime() + 5 * 60_000);
    const when = due
      .toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: user.timezone || undefined,
      })
      .replace(/\s/g, ' ')
      .toLowerCase();
    await until(() => document.body.textContent!.includes('5 minutes after Jane accepted'), 'the toast');
    expect(document.body.textContent).toContain(`Sends at ${when}, 5 minutes after Jane accepted.`);
    expect(api.state.drafts.get(kept.id)).toMatchObject({ status: 'approved', sendAt: due.toISOString() });
    // Cancel on the toast: a ready message again, on the server and here
    const cancel = [...document.querySelectorAll<HTMLElement>('[data-testid="toasts"] button')].find(
      (b) => b.textContent === 'Cancel',
    );
    await click(cancel);
    await until(() => api.calls.some((c) => c.route === '/drafts/cancel'), 'the cancel');
    expect(api.state.drafts.get(kept.id)).toMatchObject({ status: 'draft', error: DRAFT_ACCEPTED });
    await settle();
    expect((await db.outbound.get(draftId))?.status).toBe('draft');
    ui.unmount();
  });
});
