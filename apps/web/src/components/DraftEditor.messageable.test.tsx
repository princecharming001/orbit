import type { CoffeeChat, EmailMessage, EmailThread, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResultCard } from '../chat/ui/cards/ResultCard';
import type { ToolBlock } from '../chat/ui/threadStore';
import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { rememberNoteLimit } from '../engine/blankRequest';
import { draftTypedMessage } from '../engine/brief';
import { refreshSyncStatus, serverIdOf } from '../engine/serverSync';
import { SessionProvider, useSession } from '../state/session';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import type { FakeOrbitApi } from '../test/fakeOrbitApi';
import { ToastProvider, useToast } from '../ui';
import { runApproval } from './approve';
import { DraftEditor } from './DraftEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The owner's screen: Robert is 2nd degree, and the student has written back and forth with him on LinkedIn. A new
 * LinkedIn message to him used to come as two steps ("Connection note, sends now" and "Follow up, when Robert
 * accepts") with "Send with the note" and "Send a request without a note". It is one normal message now, with the
 * normal Send, no note limit and no request, exactly as for a 1st degree connection (core linkedin/reach.ts).
 * Someone with no conversation keeps the connection note. An Orbit account with the fake Orbit API: nothing reaches
 * LinkedIn.
 */

const PERSON = '7c3e1f2a-4b5d-4e6f-8a9b-0c1d2e3f4a5c';
const CHAT = '8d4f2a3b-5c6e-4f70-9b1c-2d3e4f5a6b7d';
const THREAD = 'thr_robert';
const LONG =
  'Hi Robert, thanks again for the note last month. I saw the associate role open on your team and wanted to ask how the group is set up, what the first year looks like, and whether it makes sense for me to apply now or wait for the spring. I am a junior at State studying finance, and I spent last summer at a small fund working on models for two deals. Happy to send my resume if that helps.';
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

/** The draft read live, as Drafts holds it, or as the chat's draft card holds it (`compact`). */
function Harness({ id, compact }: { id: string; compact?: boolean }) {
  const { user: me } = useSession();
  const toast = useToast();
  const draft = useLiveQuery(() => db.outbound.get(id), [id]);
  if (!me || !draft) return null;
  return (
    <DraftEditor
      draft={draft}
      compact={compact}
      onApprove={(body, subject) => runApproval(me, draft, body, subject, toast, 'Robert')}
    />
  );
}

/** The chat's draft card for it (draft_message's result): the header, and the editor under it. */
function ChatCard({ id }: { id: string }) {
  const block: ToolBlock = {
    type: 'tool',
    toolUseId: 't1',
    toolName: 'draft_message',
    status: 'done',
    envelope: { kind: 'draft', data: { id, body: LONG, kindLabel: 'First message' }, summary: 'Draft' },
  };
  return (
    <ResultCard
      block={block}
      actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
    />
  );
}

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
            {card ? <ChatCard id={draftId} /> : <Harness id={draftId} compact={compact} />}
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
    unmount: async () => {
      // let what the editor started reading finish before the next test empties the store
      await settle();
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

/** The LinkedIn conversation the student already has with Robert: their message, and his answer. */
async function conversation() {
  await db.threads.put({
    id: THREAD,
    userId: user.id,
    externalThreadId: 'linkedin:chat-robert',
    channel: 'linkedin',
    messageCount: 2,
    participantEmails: [],
    participantPersonIds: [PERSON],
    isNetworking: true,
    lastMessageAt: '2026-10-03T15:00:00.000Z',
  } as EmailThread);
  const msg = (i: number, direction: 'inbound' | 'outbound', bodyText: string, sentAt: string) =>
    ({
      id: `${THREAD}_${i}`,
      userId: user.id,
      threadId: THREAD,
      externalMessageId: `linkedin:${THREAD}_${i}`,
      channel: 'linkedin',
      direction,
      fromEmail: '',
      toEmails: [],
      ccEmails: [],
      sentAt,
      bodyText,
      headers: {},
      isAutomated: false,
    }) as EmailMessage;
  await db.messages.bulkPut([
    msg(
      0,
      'outbound',
      'Hi Robert, I am a junior at State and read your post on credit.',
      '2026-10-02T15:00:00.000Z',
    ),
    msg(1, 'inbound', 'Happy to talk. Send me a note next week.', '2026-10-03T15:00:00.000Z'),
  ]);
}

beforeEach(async () => {
  await wipeDatabase();
  ({ api, user } = (await signInToFakeApi()) as unknown as { api: FakeOrbitApi; user: User });
  const at = '2026-11-20T12:00:00.000Z';
  // 2nd degree: no connection date
  const robert = {
    id: PERSON,
    userId: user.id,
    displayName: 'Robert Bell',
    firstName: 'Robert',
    lastName: 'Bell',
    nameNormalized: 'robert bell',
    emails: [],
    linkedinSlug: 'robert-bell',
    linkedinUrl: 'https://www.linkedin.com/in/robert-bell',
    linkedinMemberId: 'ACoAARobert',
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
  await db.people.put(robert);
  await db.chats.put(chat);
  api.state.pages.push({ changes: { people: [{ ...robert }], chats: [{ ...chat }] } });
  api.state.linkedin.status = 'active';
  await refreshSyncStatus();
  draftId = (await draftTypedMessage(user, PERSON, 'linkedin', LONG))!.id;
  // "Draft a LinkedIn message to Robert about the role": a first message, the kind that used to become a note
  await db.outbound.update(draftId, { kind: 'outreach' });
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

const NOTE_PARTS = [
  'draft-after-accept',
  'draft-char-count',
  'draft-send-without-note',
  'draft-send-with-note',
  'draft-request-without-note',
  'draft-request-line',
];

describe('a 2nd degree person the student already writes with on LinkedIn', () => {
  it('gets one normal message with the normal Send: no note, no follow-up step, no note limit, no request', async () => {
    await conversation();
    const ui = await mount();
    await until(() => !!ui.button(/^Send to Robert$/), 'the normal Send');
    for (const id of NOTE_PARTS) expect(ui.q(id), id).toBeNull();
    expect(ui.text()).not.toMatch(/Connection note|Follow up|accepts|connection request|without a note/);
    expect(ui.button(/^Send request to Robert$/)).toBeUndefined();
    // longer than a note can be, and nothing says to trim it
    expect(LONG.length).toBeGreaterThan(300);
    expect(ui.text()).not.toMatch(/characters|trim/i);

    await click(ui.button(/^Send to Robert$/));
    await until(() => api.calls.some((c) => c.route === '/drafts/approve'), 'the send');
    expect(api.calls.filter((c) => c.route === '/drafts/approve')).toHaveLength(1);
    expect(connects()).toHaveLength(0);
    expect(api.state.linkedin.connects ?? []).toEqual([]);
    await until(() => api.state.drafts.get(serverIdOf(draftId)!)?.status === 'sent', 'sent');
    await ui.unmount();
    expect((await db.outbound.get(draftId))?.status).toBe('sent');
  });

  it("stays one message when this month's notes are known to be used up: a message needs no note", async () => {
    await conversation();
    await rememberNoteLimit(user.id);
    const ui = await mount();
    await until(() => !!ui.button(/^Send to Robert$/), 'the normal Send');
    for (const id of NOTE_PARTS) expect(ui.q(id), id).toBeNull();
    await ui.unmount();
  });

  it("in the chat's draft card it is one message too: no numbered steps, no note buttons", async () => {
    await conversation();
    const ui = await mount(true);
    await until(() => !!ui.button(/^Send to Robert$/), 'the normal Send');
    for (const id of NOTE_PARTS) expect(ui.q(id), id).toBeNull();
    expect(ui.text()).not.toMatch(/Connection note|Follow up|accepts|without a note|with the note/);
    await ui.unmount();
  });

  it('the chat card for it reads "To Robert Bell", one box and the normal Send (the owner\'s screenshot)', async () => {
    await conversation();
    const ui = await mount(false, true);
    await until(() => !!ui.button(/^Send to Robert$/), 'the normal Send');
    await until(() => ui.text().includes('To Robert Bell'), 'the header');
    expect(ui.text()).not.toContain('Two messages to');
    expect(ui.q('draft-to')!.getAttribute('href')).toBe(`/people/${PERSON}`);
    expect(ui.host.querySelectorAll('textarea')).toHaveLength(1);
    for (const id of NOTE_PARTS) expect(ui.q(id), id).toBeNull();
    expect(ui.text()).not.toMatch(/Connection note|Follow up|accepts|without a note|with the note|[\u2014!]/);
    await ui.unmount();
  });

  it('the chat card for a stranger still says two messages: the note, then the follow-up', async () => {
    const ui = await mount(false, true);
    await until(() => !!ui.q('draft-after-accept'), 'the two steps');
    await until(() => ui.text().includes('Two messages to Robert Bell'), 'the header');
    expect(ui.host.querySelectorAll('textarea')).toHaveLength(2);
    await ui.unmount();
  });

  it('with no conversation on file the same draft is still a connection note', async () => {
    const ui = await mount();
    await until(() => !!ui.button(/^Send request to Robert$/), 'the request button');
    expect(ui.q('draft-char-count')!.textContent).toContain('Too long for LinkedIn');
    expect(ui.button(/^Send to Robert$/)).toBeUndefined();
    await ui.unmount();
  });

  it("and the chat's card keeps its two steps for them: the note now, the follow-up when they accept", async () => {
    const ui = await mount(true);
    await until(() => !!ui.q('draft-after-accept'), 'the two steps');
    expect(ui.q('draft-after-accept')!.textContent).toMatch(/Connection note/);
    expect(ui.q('draft-after-accept')!.textContent).toMatch(/Robert accepts/);
    await ui.unmount();
  });
});
