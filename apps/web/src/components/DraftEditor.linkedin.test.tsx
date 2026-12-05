import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { draftTypedMessage } from '../engine/brief';
import { refreshSyncStatus, serverIdOf } from '../engine/serverSync';
import { loadSources } from '../engine/sources';
import { SessionProvider, useSession } from '../state/session';
import { resetOnlineForTests } from '../state/useOnline';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider, useToast } from '../ui';
import { runApproval } from './approve';
import { DraftEditor, OFFLINE_SEND } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The founder's screen: a first message to a LinkedIn connection, written in Orbit by a student signed in to an Orbit
 * account with LinkedIn linked. Send has to send it, in the app, on that tap. LinkedIn opens only when the student
 * picks the paste route, which is offered second, beside the reason and the fix, when Orbit cannot send it itself.
 */

const PERSON_ID = 'p_9b1d4f6a-0c2e-4a7b-8d35-6e2f1a9c4b70';
const TEXT = 'hey kelly, hope things are good.';
let api: FakeOrbitApi;
let user: User;
let draftId: string;
let opened: ReturnType<typeof vi.fn>;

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

/** The editor as a page holds it: the draft read live, approval through the same helper every screen uses. */
function Harness({ id }: { id: string }) {
  const { user: me } = useSession();
  const toast = useToast();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor
      draft={draft}
      onApprove={(body, subject) => runApproval(me, draft, body, subject, toast, 'Kelly')}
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
      <MemoryRouter initialEntries={['/people/kelly']}>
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
const approvals = () => api.calls.filter((c) => c.route === '/drafts/approve');

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = (await signInToFakeApi()) as unknown as { api: FakeOrbitApi; user: User });
  const at = '2026-11-20T12:00:00.000Z';
  await db.people.put({
    id: PERSON_ID,
    userId: user.id,
    displayName: 'Kelly Gieryn',
    firstName: 'Kelly',
    lastName: 'Gieryn',
    nameNormalized: 'kelly gieryn',
    emails: [],
    linkedinSlug: 'kellygieryn',
    linkedinUrl: 'https://www.linkedin.com/in/kellygieryn',
    linkedinConnectedOn: '2025-03-02',
    tieScore: 40,
    relationshipType: 'unknown',
    strength: 0.4,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as Person);
  draftId = (await draftTypedMessage(user, PERSON_ID, 'linkedin', TEXT))!.id;
  opened = vi.fn(() => ({ opener: null }));
  vi.stubGlobal('open', opened);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  await leaveFakeApi();
});

describe('a LinkedIn message written in Orbit, on an Orbit account', () => {
  it('where it goes is the mark on Send: the blue LinkedIn square, or the Gmail logo, and no grey line for LinkedIn', async () => {
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    const ui = await mount();
    expect(ui.q('send-via')!.getAttribute('data-channel')).toBe('linkedin');
    expect(ui.q('draft-send')!.contains(ui.q('send-via'))).toBe(true);
    // the words stay for a screen reader only
    expect(ui.q('draft-where')!.className).toContain('sr-only');
    ui.unmount();
    await db.outbound.update(draftId, { channel: 'gmail', subject: 'Hello' });
    const mail = await mount();
    expect(mail.q('send-via')!.getAttribute('data-channel')).toBe('gmail');
    mail.unmount();
  });

  it('LinkedIn linked: Send sends it from Orbit on that one tap, and LinkedIn is never opened', async () => {
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    const ui = await mount();
    const send = ui.button(/^Send to Kelly$/);
    expect(send, 'the Send button').toBeTruthy();
    expect(ui.q('draft-linkedin-blocked')).toBeNull();
    expect(ui.q('draft-linkedin-paste')).toBeNull();

    await click(send);
    await until(() => !!ui.q('outbox-sent'), 'the sent state');
    expect(approvals()).toHaveLength(1);
    expect(approvals()[0]!.body).toMatchObject({
      draftId: serverIdOf(draftId),
      body: TEXT,
      confirm: true,
      write: { kind: 'reply', channel: 'linkedin' },
    });
    expect(opened).not.toHaveBeenCalled();
    expect(ui.host.textContent).not.toMatch(/Paste it into LinkedIn/);
    expect(ui.q('outbox-handed_off')).toBeNull();
    expect((await db.outbound.get(draftId))?.status).toBe('sent');
    ui.unmount();
  });

  it('a link made a minute ago counts: the button says Send without a reload', async () => {
    // what this browser last heard: not connected. Then LinkedIn is linked in Settings.
    await refreshSyncStatus();
    api.state.linkedin.status = 'active';
    const ui = await mount();
    await until(() => !!ui.button(/^Send to Kelly$/), 'Send after the fresh look');
    expect(ui.q('draft-linkedin-blocked')).toBeNull();
    ui.unmount();
  });

  it('not connected: the reason and Reconnect come first, pasting it second, and nothing opens until asked', async () => {
    await refreshSyncStatus();
    const ui = await mount();
    await until(() => !!ui.q('draft-linkedin-blocked'), 'the reason');
    expect(ui.q('draft-linkedin-blocked')!.textContent).toBe(
      'LinkedIn is not connected. Reconnect it to send from Orbit.',
    );
    // the fix is the main action, a link to Settings, Integrations
    const fix = ui.q('draft-linkedin-fix') as HTMLAnchorElement;
    expect(fix.textContent).toBe('Reconnect LinkedIn');
    expect(fix.getAttribute('href')).toBe('/settings/integrations');
    expect(fix.className).toMatch(/bg-accent/);
    // Send is not offered as if it would work, and pasting is the second button, not the main one
    expect(ui.button(/^Send to Kelly$/)).toBeUndefined();
    const paste = ui.q('draft-linkedin-paste')!;
    expect(paste.textContent).toBe('Copy & open LinkedIn');
    expect(paste.className).not.toMatch(/bg-accent/);
    expect(opened).not.toHaveBeenCalled();
    expect((await db.outbound.get(draftId))?.status).toBe('draft');
    for (const el of [ui.q('draft-linkedin-blocked')!, fix, paste])
      expect(el.textContent).not.toMatch(/[—–!]/);

    // the student picks the paste route: only now does LinkedIn open, and the message waits for "I sent it"
    await click(paste);
    await until(() => !!ui.q('outbox-handed_off'), 'the hand-off');
    expect(opened).toHaveBeenCalledTimes(1);
    expect(String(opened.mock.calls[0]![0])).toMatch(/linkedin\.com/);
    expect(approvals()).toHaveLength(0);
    ui.unmount();
  });

  it('a send LinkedIn refused: the error shows, the words stay, and pasting is offered beside Send', async () => {
    api.state.linkedin.status = 'active';
    api.state.linkedin.sendError = 'unipile_422';
    await refreshSyncStatus();
    const ui = await mount();
    await click(ui.button(/^Send to Kelly$/));
    await until(
      () => /Not sent: LinkedIn would not take this message/.test(ui.host.textContent ?? ''),
      'the error',
    );
    expect(ui.host.querySelector('textarea')!.value).toBe(TEXT);
    expect(ui.q('outbox-handed_off')).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    // Send is still the main action; the paste route is there as the other way
    expect(ui.button(/^Send to Kelly$/)).toBeTruthy();
    expect(ui.q('draft-linkedin-paste')!.textContent).toBe('Copy & open LinkedIn');
    expect((await db.outbound.get(draftId))?.status).toBe('failed');
    ui.unmount();
  });

  it('the link dropped since the page loaded: Send says so with Reconnect, instead of opening LinkedIn', async () => {
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    const ui = await mount();
    const send = ui.button(/^Send to Kelly$/);
    // parked on the server while this page was open
    api.state.linkedin.status = 'parked';
    api.state.linkedin.sendError = 'linkedin_not_connected';
    await click(send);
    await until(() => !!ui.q('draft-linkedin-blocked'), 'the reason');
    expect(ui.q('draft-linkedin-blocked')!.textContent).toBe(
      'LinkedIn is paused because you were away. Reconnect it to send from Orbit.',
    );
    expect(ui.q('draft-linkedin-fix')!.textContent).toBe('Reconnect LinkedIn');
    expect(ui.q('draft-linkedin-paste')).toBeTruthy();
    // said once: the same sentence is not repeated as an error under it
    expect(ui.host.textContent!.match(/LinkedIn is paused/g)).toHaveLength(1);
    expect(opened).not.toHaveBeenCalled();
    expect(ui.q('outbox-handed_off')).toBeNull();
    ui.unmount();
  });

  it('no connection: Send waits and says why, the draft is kept, and nothing is asked of the server', async () => {
    const browser = (online: boolean) => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    };
    try {
      api.state.linkedin.status = 'active';
      await refreshSyncStatus();
      const ui = await mount();
      const send = ui.button(/^Send to Kelly$/) as HTMLButtonElement;
      expect(send.disabled).toBe(false);
      expect(ui.q('draft-offline')).toBeNull();
      await act(async () => browser(false));
      await settle();
      expect(send.disabled).toBe(true);
      expect(send.title).toBe(OFFLINE_SEND);
      expect(ui.q('draft-offline')!.textContent).toBe(
        "You're offline. Your draft is kept, and you can send it when you're back.",
      );
      expect(OFFLINE_SEND).not.toMatch(/[—–!]/);
      // a tap on it does nothing: no raw failure after the fact
      await act(async () => send.click());
      await settle();
      expect(approvals()).toHaveLength(0);
      expect((await db.outbound.get(draftId))?.status).not.toBe('failed');
      // the connection is back: Send is Send again, and it goes
      await act(async () => browser(true));
      await settle();
      expect(ui.q('draft-offline')).toBeNull();
      expect(send.disabled).toBe(false);
      await click(send);
      await until(() => !!ui.q('outbox-sent'), 'the sent state');
      expect(approvals()).toHaveLength(1);
      ui.unmount();
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      resetOnlineForTests();
    }
  });
});

describe('a message waiting for "I sent it": one main button, one other, the rest under More', () => {
  /** Not connected: the student picks the paste route, and the message waits for "I sent it". */
  const handOff = async () => {
    await refreshSyncStatus();
    const ui = await mount();
    await until(() => !!ui.q('draft-linkedin-paste'), 'the paste route');
    await click(ui.q('draft-linkedin-paste'));
    await until(() => !!ui.q('outbox-handed_off'), 'the hand-off');
    return ui;
  };
  /** The buttons in view on the card, by what a screen reader hears. */
  const inView = (card: HTMLElement) =>
    [...card.querySelectorAll('button')]
      .filter((b) => !b.closest('[role="menu"]'))
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);

  it('LinkedIn cannot send it: I sent it leads, Copy sits on the message, and one line says what is left', async () => {
    const writeText = vi.fn(async (_t: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const ui = await handOff();
    const card = ui.q('outbox-handed_off')!;
    const sent = ui.q('handoff-sent')!;
    expect(sent.textContent).toBe('I sent it');
    expect(sent.getAttribute('aria-label')).toBe('I sent it to Kelly');
    expect(sent.className).toMatch(/bg-accent/);
    // the one main button on the card
    expect(card.querySelectorAll('.bg-accent')).toHaveLength(1);
    expect(ui.q('handoff-send')).toBeNull();
    expect(inView(card)).toEqual(['Copy the message', 'I sent it to Kelly', 'More for the message to Kelly']);
    // one quiet line, a sentence that reads, in place of the instructions and the status
    expect(ui.q('handoff-line')!.textContent).toBe('Opened on LinkedIn just now. Mark it sent once it is.');
    expect(card.textContent).not.toMatch(/It waits for|press I sent it|again|Not sent, edit it/);
    expect(card.textContent).not.toMatch(/[—–!]/);
    // Copy is a mark on the message
    writeText.mockClear();
    await click(ui.q('handoff-copy'));
    expect(writeText).toHaveBeenCalledWith(TEXT);
    // More holds opening it again and taking it back to edit
    await click(ui.q('handoff-more'));
    expect([...card.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual([
      'Open LinkedIn',
      'Edit',
    ]);
    opened.mockClear();
    await click(ui.q('handoff-open'));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(String(opened.mock.calls[0]![0])).toMatch(/linkedin\.com/);
    expect(approvals()).toHaveLength(0);
    ui.unmount();
  });

  it('LinkedIn connected since: Send is the one main button, I sent it the other, and no line is needed', async () => {
    const ui = await handOff();
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    await until(() => !!ui.q('handoff-send'), 'Send');
    const card = ui.q('outbox-handed_off')!;
    expect(ui.q('handoff-send')!.textContent).toBe('Send');
    expect(ui.q('handoff-send')!.className).toMatch(/bg-accent/);
    expect(ui.q('handoff-sent')!.className).not.toMatch(/bg-accent/);
    expect(card.querySelectorAll('.bg-accent')).toHaveLength(1);
    expect(inView(card)).toEqual([
      'Copy the message',
      'Send',
      'I sent it to Kelly',
      'More for the message to Kelly',
    ]);
    expect(ui.q('handoff-line')).toBeNull();
    // Send sends it from Orbit, on that tap
    await click(ui.q('handoff-send'));
    await until(() => !!ui.q('outbox-sent'), 'the sent state');
    expect(approvals()).toHaveLength(1);
    ui.unmount();
  });

  it('Edit, under More, makes it a draft again', async () => {
    const ui = await handOff();
    await click(ui.q('handoff-more'));
    await click(ui.q('handoff-edit'));
    await until(() => !ui.q('outbox-handed_off'), 'the draft again');
    expect((await db.outbound.get(draftId))?.status).toBe('draft');
    expect(ui.host.querySelector('textarea')!.value).toBe(TEXT);
    ui.unmount();
  });

  it('a draft with more ways to send than one: the main button, one other, and the rest under More', async () => {
    // an email to Kelly that opens the mail app, with her number on file and Texts offered: Copy text is the other
    // way, and Messages waits under More
    api.state.sources.offered = ['imessage'];
    await loadSources(user.id);
    await db.outbound.update(draftId, { channel: 'gmail', subject: 'Hello', toEmail: 'kelly@figma.com' });
    await db.people.update(PERSON_ID, { primaryEmail: 'kelly@figma.com', phones: ['+14155550100'] });
    const ui = await mount();
    await until(() => !!ui.q('draft-more'), 'More');
    expect(ui.q('draft-copy')!.textContent).toBe('Copy text');
    expect(ui.q('draft-copy')!.className).not.toMatch(/bg-accent/);
    expect(ui.q('draft-messages')).toBeNull();
    await click(ui.q('draft-more'));
    expect([...ui.host.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual([
      'Open in Messages',
    ]);
    expect(ui.q('draft-messages')).not.toBeNull();
    // one main button in the row, never a row of them
    const row = ui.q('draft-copy')!.parentElement!;
    expect(row.querySelectorAll('.bg-accent')).toHaveLength(1);
    ui.unmount();
  });
});
