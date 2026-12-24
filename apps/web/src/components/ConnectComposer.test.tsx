import type { CoffeeChat, Person, User } from '@orbit/core';
import { DRAFT_AFTER_ACCEPT, LINKEDIN_NOTE_TARGET } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { followUpFor } from '../engine/afterAccept';
import { noteLimitKnown, rememberNoteLimit } from '../engine/blankRequest';
import {
  connectOrWrite,
  connectState,
  connectWords,
  sendConnectRequest,
  sentWords,
} from '../engine/connectRequest';
import { refreshSyncStatus } from '../engine/serverSync';
import { SessionProvider } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider } from '../ui';
import { ConnectButton, ConnectComposer, KeptFollowUpBox } from './ConnectComposer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The connection request composer (the owner's rule: every connection request opens it). Jane Rhee is in People on an
 * Orbit account whose LinkedIn is active; the fake Orbit API stands in for the server and LinkedIn, so nothing goes.
 */

const PERSON = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
const CHAT = '8d4f2a3b-5c6e-4f70-9b1c-2d3e4f5a6b7c';
let api: FakeOrbitApi;
let user: User;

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
const approves = () => api.calls.filter((c) => c.route === '/drafts/approve');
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
    currentTitle: 'Product Manager',
    currentOrganizationRaw: 'Ramp',
    headline: 'Product at Ramp',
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
  api.state.pages.push({ changes: { people: [{ ...jane }], chats: [{ ...chat }] } });
  api.state.linkedin.status = 'active';
  await refreshSyncStatus();
});
afterEach(async () => {
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('the words', () => {
  it('fills both boxes at once from the template: a note of at most 200 characters, and the follow-up', async () => {
    const w = await connectWords(user, { personId: PERSON });
    expect(w.note.length).toBeGreaterThan(20);
    expect(w.note.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(w.note).toContain('Jane');
    expect(w.note).not.toMatch(/\[|—|!/);
    expect(w.followUp).toContain('Jane');
    expect(w.followUp).toContain('Ramp');
    // nothing was sent or written to work it out
    expect(api.calls.some((c) => c.route.startsWith('/drafts/') || c.route === '/source/connect')).toBe(
      false,
    );
  });

  it('a search row not saved yet gets the same kind of words, and nothing is saved for it', async () => {
    const w = await connectWords(user, {
      recommendationId: 'rec_x',
      name: 'Lena Fischer',
      title: 'Principal',
      company: 'Cherry Ventures',
    });
    expect(w.note).toContain('Lena');
    expect(w.followUp).toContain('Lena');
    expect(await db.people.count()).toBe(1);
  });
});

describe('Connect or Write', () => {
  it('is decided in one place, on the one LinkedIn rule', () => {
    const li = { linkedinUrl: 'https://www.linkedin.com/in/x' };
    expect(connectOrWrite(li)).toBe('connect');
    expect(connectOrWrite({ ...li, linkedinConnectedOn: '2025-01-01' })).toBe('write');
    expect(connectOrWrite({ ...li, connected: true })).toBe('write');
    // a 2nd degree person who wrote to the student, or whom the student already writes to, is Write, never Connect
    expect(connectOrWrite(li, { threads: [{ chatId: 'c1', inbound: 1, outbound: 0 }] })).toBe('write');
    expect(connectOrWrite(li, { threads: [{ chatId: 'c1', inbound: 0, outbound: 2 }] })).toBe('write');
    // one short unanswered message is a connection note LinkedIn shows as a chat: still Connect
    expect(
      connectOrWrite(li, { threads: [{ chatId: 'c1', inbound: 0, outbound: 1, longestOutbound: 120 }] }),
    ).toBe('connect');
    expect(connectOrWrite(li, { chats: [{ connectionRequestedAt: '2026-11-01' }] as never })).toBe(
      'requested',
    );
    expect(connectOrWrite(li, { requestIn: true })).toBe('accept');
    expect(connectOrWrite({})).toBe('none');
  });
});

describe('sending', () => {
  it('one press sends the note as the request and approves the follow-up for after they accept', async () => {
    const w = await connectWords(user, { personId: PERSON });
    const r = await sendConnectRequest(user, { personId: PERSON }, w);
    expect(r).toMatchObject({ ok: true, sent: true, noteWent: true, requested: true });
    // the note went with the request, on this press
    expect(approves()[0]!.body).toMatchObject({ body: w.note, confirm: true });
    expect(approves()[0]!.body).not.toHaveProperty('afterAccept');
    // and the same press approved the follow-up's exact words, to go once they accept
    const kept = approves().find((c) => c.body.afterAccept === true);
    expect(kept?.body).toMatchObject({ body: w.followUp, confirm: true });
    expect(connects()).toHaveLength(0);
  });

  it('edited words are the words that go', async () => {
    const r = await sendConnectRequest(
      user,
      { personId: PERSON },
      {
        note: 'Hi Jane, fellow Rampster to be. Would love to connect.',
        followUp: 'Thanks Jane. Coffee soon?',
      },
    );
    expect(r.ok).toBe(true);
    expect(approves()[0]!.body.body).toBe('Hi Jane, fellow Rampster to be. Would love to connect.');
    expect(approves().find((c) => c.body.afterAccept)?.body.body).toBe('Thanks Jane. Coffee soon?');
  });

  it('a cleared follow-up sends none', async () => {
    const r = await sendConnectRequest(
      user,
      { personId: PERSON },
      { note: 'Hi Jane, would love to connect.', followUp: '  ' },
    );
    expect(r).toMatchObject({ ok: true, noteWent: true });
    expect(approves()).toHaveLength(1);
    expect(approves().some((c) => c.body.afterAccept)).toBe(false);
  });

  it('an empty note sends the request with no note, the follow-up kept for after they accept', async () => {
    const r = await sendConnectRequest(
      user,
      { personId: PERSON },
      { note: '', followUp: 'Thanks for connecting.' },
    );
    expect(r).toMatchObject({ ok: true, noteWent: false, sent: true });
    expect(approves()).toHaveLength(0);
    expect(connects()).toHaveLength(1);
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: 'Thanks for connecting.' } });
  });

  it('both empty: one bare request, nothing kept', async () => {
    const r = await sendConnectRequest(user, { personId: PERSON }, { note: '', followUp: '' });
    expect(r).toMatchObject({ ok: true, noteWent: false });
    expect(connects()).toHaveLength(1);
    expect(connects()[0]!.body).toEqual({ personId: PERSON, background: true });
    expect(api.state.linkedin.connects).toEqual([PERSON]);
  });

  it('out of notes: the note is greyed (state) and the request goes bare with the follow-up', async () => {
    await rememberNoteLimit(user.id);
    expect((await connectState(user, { personId: PERSON })).outOfNotes).toBe(true);
    const r = await sendConnectRequest(
      user,
      { personId: PERSON },
      { note: 'Hi Jane, a note.', followUp: 'After you accept.' },
    );
    expect(r).toMatchObject({ ok: true, noteWent: false });
    expect(approves()).toHaveLength(0);
    expect(connects()).toHaveLength(1);
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: 'After you accept.' } });
  });

  it('notes used up: a note they wrote is said not to have gone; with only a follow-up, notes are not mentioned', async () => {
    await rememberNoteLimit(user.id);
    const only = await sendConnectRequest(
      user,
      { personId: PERSON },
      { note: '', followUp: 'After you accept.' },
    );
    expect(only).toMatchObject({
      ok: true,
      text: 'Request sent to Jane. Your message goes out soon after they accept.',
    });
    expect(sentWords('Jane', true, true)).toBe(
      'Request sent to Jane without the note, since LinkedIn limits those each month. Your message goes out soon after they accept.',
    );
  });

  it('LinkedIn refuses the note for its limit: remembered, and the request goes once more with no note, the follow-up kept', async () => {
    api.state.linkedin.sendError = 'linkedin_note_limit';
    const r = await sendConnectRequest(
      user,
      { personId: PERSON },
      { note: 'Hi Jane, a note.', followUp: 'After you accept.' },
    );
    expect(r).toMatchObject({ ok: true, noteWent: false, fellBack: true });
    if (r.ok)
      expect(r.text).toMatch(
        /^Request sent to Jane without the note, since LinkedIn limits those each month\./,
      );
    expect(await noteLimitKnown(user.id)).toBe(true);
    // one try with the note, one request with none: never more
    expect(approves().filter((c) => !c.body.afterAccept)).toHaveLength(1);
    expect(connects()).toHaveLength(1);
    // the note Jane was never shown leads the kept message, with the follow-up after it: one message, waiting for Jane
    const kept = 'Hi Jane, a note.\n\nAfter you accept.';
    expect(connects()[0]!.body).toMatchObject({ personId: PERSON, keep: { body: kept } });
    const waiting = (await db.outbound.toArray()).filter((o) => o.error === DRAFT_AFTER_ACCEPT);
    expect(waiting.map((o) => o.bodyFinal ?? o.bodyDraft)).toEqual([kept]);
  });

  it('do not contact: nothing goes, and the reason is said', async () => {
    await db.people.update(PERSON, { doNotContact: true });
    const s = await connectState(user, { personId: PERSON });
    expect(s.block?.text).toBe('They asked not to be contacted, so Orbit sends nothing.');
    const r = await sendConnectRequest(user, { personId: PERSON }, { note: 'Hi', followUp: '' });
    expect(r.ok).toBe(false);
    expect(approves()).toHaveLength(0);
    expect(connects()).toHaveLength(0);
  });

  it('a request already out: said, and nothing more goes', async () => {
    await db.chats.update(CHAT, { connectionRequestedAt: '2026-11-21T12:00:00.000Z' });
    expect((await connectState(user, { personId: PERSON })).block?.text).toBe(
      'Your request to Jane is still waiting.',
    );
    const r = await sendConnectRequest(user, { personId: PERSON }, { note: 'Hi', followUp: '' });
    expect(r.ok).toBe(false);
    expect(connects()).toHaveLength(0);
  });

  it('LinkedIn not connected: the one useful thing is to reconnect it', async () => {
    api.state.linkedin.status = 'not_connected';
    await refreshSyncStatus();
    const s = await connectState(user, { personId: PERSON });
    expect(s.block?.fix?.label).toBe('Reconnect LinkedIn');
  });
});

async function mount(onSent: (r: unknown) => void = () => {}, onClose = () => {}) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ConnectComposer
              who={{ personId: PERSON }}
              first="Jane"
              inline
              onClose={onClose}
              onSent={onSent}
            />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  // out of notes there is no note box: the follow-up filled in is what shows the words are ready
  await until(
    () => !!((q('connect-note') ?? q('connect-follow-up')) as HTMLTextAreaElement | null)?.value,
    'the words filled in',
  );
  await until(() => !(q('connect-send') as HTMLButtonElement).disabled, 'Send request on');
  return {
    q,
    note: () => q('connect-note') as HTMLTextAreaElement,
    follow: () => q('connect-follow-up') as HTMLTextAreaElement,
    unmount: () => act(() => root.unmount()),
  };
}

/** Types into a React-controlled box, as a person would. */
async function type(el: HTMLTextAreaElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the composer', () => {
  it('opens with both boxes filled in and one button; one click sends both as they read', async () => {
    const sent: unknown[] = [];
    const ui = await mount((r) => sent.push(r));
    expect(ui.note().value.length).toBeLessThanOrEqual(LINKEDIN_NOTE_TARGET);
    expect(ui.follow().value).toContain('Jane');
    expect(ui.q('connect-note-count')!.textContent).toBe(`${ui.note().value.length}/200`);
    expect(
      document.querySelectorAll('[data-testid="connect-composer"] button[data-testid="connect-send"]'),
    ).toHaveLength(1);
    const note = ui.note().value;
    const follow = ui.follow().value;
    await act(async () => ui.q('connect-send')!.click());
    await until(() => sent.length === 1, 'sent');
    expect(approves()[0]!.body.body).toBe(note);
    expect(approves().find((c) => c.body.afterAccept)?.body.body).toBe(follow);
    ui.unmount();
  });

  it('the words the student typed are the words that go', async () => {
    const sent: unknown[] = [];
    const ui = await mount((r) => sent.push(r));
    await type(ui.note(), 'Hi Jane, my own words.');
    await type(ui.follow(), '');
    await act(async () => ui.q('connect-send')!.click());
    await until(() => sent.length === 1, 'sent');
    expect(approves()).toHaveLength(1);
    expect(approves()[0]!.body.body).toBe('Hi Jane, my own words.');
    ui.unmount();
  });

  it('out of notes: no note box at all, the follow-up stays, and Send request goes bare', async () => {
    await rememberNoteLimit(user.id);
    const sent: unknown[] = [];
    const ui = await mount((r) => sent.push(r));
    await until(() => !!ui.q('connect-send') && !ui.q('connect-note'), 'the note box gone');
    expect(ui.q('connect-out-of-notes')).toBeNull();
    expect(ui.q('connect-note-count')).toBeNull();
    expect(ui.follow().disabled).toBe(false);
    await act(async () => ui.q('connect-send')!.click());
    await until(() => sent.length === 1, 'sent');
    expect(approves()).toHaveLength(0);
    expect(connects()[0]!.body).toMatchObject({
      personId: PERSON,
      keep: { body: ui.follow().value || expect.any(String) },
    });
    ui.unmount();
  });

  it('Escape and the x close it, and nothing is sent', async () => {
    let closed = 0;
    const ui = await mount(undefined, () => closed++);
    await act(async () => {
      ui.note().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(closed).toBe(1);
    await act(async () => ui.q('connect-close')!.click());
    expect(closed).toBe(2);
    await settle();
    expect(approves()).toHaveLength(0);
    expect(connects()).toHaveLength(0);
    ui.unmount();
  });
});

/** Renders one piece inside the app's session, as the pages do. */
async function render(node: React.ReactNode) {
  await setCurrentUserId(user.id);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>{node}</ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
  return {
    q: (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    unmount: () => act(() => root.unmount()),
  };
}

describe('the entry points', () => {
  it('Connect on a person (the Person page header) opens the composer beside it, filled in; Escape sends nothing', async () => {
    const ui = await render(<ConnectButton personId={PERSON} first="Jane" />);
    await until(() => !!ui.q('connect-open'), 'the Connect button');
    expect(ui.q('connect-composer')).toBeNull();
    await act(async () => ui.q('connect-open')!.click());
    await until(() => !!(ui.q('connect-note') as HTMLTextAreaElement | null)?.value, 'the note filled in');
    expect(ui.q('connect-composer')!.getAttribute('data-mode')).toBe('popover');
    expect((ui.q('connect-follow-up') as HTMLTextAreaElement).value).toContain('Jane');
    await act(async () => {
      ui.q('connect-note')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(ui.q('connect-composer')).toBeNull();
    await settle();
    expect(approves()).toHaveLength(0);
    expect(connects()).toHaveLength(0);
    ui.unmount();
  });

  it('Connect on a person sends from the composer and toasts what happened', async () => {
    const ui = await render(<ConnectButton personId={PERSON} first="Jane" />);
    await until(() => !!ui.q('connect-open'), 'the Connect button');
    await act(async () => ui.q('connect-open')!.click());
    await until(() => !(ui.q('connect-send') as HTMLButtonElement | null)?.disabled, 'Send request on');
    await until(() => !!(ui.q('connect-note') as HTMLTextAreaElement | null)?.value, 'the note filled in');
    await act(async () => ui.q('connect-send')!.click());
    // said and closed at once; the request itself goes behind
    await until(() => !!ui.q('toasts')?.textContent?.includes('Request sent to Jane.'), 'the toast');
    expect(ui.q('connect-composer')).toBeNull();
    // the button reads as sent at once, and stays so once it went
    expect(ui.q('connect-open')).toBeNull();
    expect(ui.q('connect-open-sent')?.textContent).toBe('Request sent');
    await until(() => approves().length === 2, 'the request and its follow-up');
    expect(ui.q('connect-open-sent')?.textContent).toBe('Request sent');
    ui.unmount();
  });

  it('someone already connected gets no Connect: Write is theirs (connectOrWrite)', async () => {
    await db.people.update(PERSON, { linkedinConnectedOn: '2026-11-01' });
    const ui = await render(<ConnectButton personId={PERSON} first="Jane" />);
    expect(ui.q('connect-open')).toBeNull();
    ui.unmount();
  });

  it('the follow-up box beside a note written elsewhere (a chat list, Send to many) is filled in and kept with that note', async () => {
    const ui = await render(
      <KeptFollowUpBox draftId="d_note" personId={PERSON} first="Jane" company="Ramp" testId="kept" />,
    );
    await until(() => !!(ui.q('kept') as HTMLTextAreaElement | null)?.value, 'the follow-up filled in');
    const box = ui.q('kept') as HTMLTextAreaElement;
    expect(box.value).toContain('Jane');
    expect(box.value).toContain('Ramp');
    for (let i = 0; i < 50 && !(await followUpFor(PERSON)); i++) await settle(1);
    expect(await followUpFor(PERSON)).toMatchObject({ text: box.value, noteDraftId: 'd_note' });
    await type(box, 'Thanks Jane.');
    for (let i = 0; i < 50 && (await followUpFor(PERSON))?.text !== 'Thanks Jane.'; i++) await settle(1);
    expect(await followUpFor(PERSON)).toMatchObject({ text: 'Thanks Jane.', noteDraftId: 'd_note' });
    ui.unmount();
  });
});
