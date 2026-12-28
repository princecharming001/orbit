/**
 * A person's Messages tab when Orbit kept an email without its text (Orbit accounts): the bubble says it is loading
 * while the thread is read again (POST /messages/fill, once a thread a session, threads gathered into one call), then
 * shows the words; when the read failed it shows the subject and a link to the thread in Gmail. Mail outside
 * networking threads is never asked for. A LinkedIn message or a text without words says it is not available. No
 * bubble is ever empty.
 */
import type { EmailMessage, EmailThread, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { resetMessageFillForTests } from '../engine/messageFill';
import { ToastProvider } from '../ui';

const api = vi.hoisted(() => ({ callApi: vi.fn(), pullNow: vi.fn() }));
vi.mock('../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../integrations/orbitApi')>()),
  isServerUser: () => true,
  callApi: api.callApi,
}));
vi.mock('../engine/serverSync', async (orig) => ({
  ...(await orig<typeof import('../engine/serverSync')>()),
  pullNow: api.pullNow,
}));
vi.mock('../engine/checkReplies', async (orig) => ({
  ...(await orig<typeof import('../engine/checkReplies')>()),
  replySources: async () => ({ gmail: true, linkedin: false, demo: false }),
  checkReplies: vi.fn(),
  checkingReplies: () => false,
  watchReplyCheck: () => () => {},
}));
vi.mock('../state/session', () => ({ useSession: () => ({ user: { id: 'u1' }, userId: 'u1' }) }));

import { Conversation } from './Conversation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NETWORKING = '6f1c2b8e-3d4a-4e5f-9a0b-1c2d3e4f5a60';
const PERSONAL = '7a2d3c9f-4e5b-4f60-8b1c-2d3e4f5a6b71';
const AT = '2026-11-20T15:00:00.000Z';

const person = {
  id: 'p_maya',
  userId: 'u1',
  displayName: 'Maya Chen',
  firstName: 'Maya',
  lastName: 'Chen',
  nameNormalized: 'maya chen',
  primaryEmail: 'maya@example.com',
  emails: ['maya@example.com'],
  relationshipType: 'unknown',
  strength: 0.3,
  interactionCount: 1,
  sources: ['gmail'],
  isHuman: true,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
} as unknown as Person;

function thread(id: string, ext: string, isNetworking: boolean, o: Partial<EmailThread> = {}): EmailThread {
  return {
    id,
    userId: 'u1',
    externalThreadId: ext,
    subject: 'Coffee next week',
    messageCount: 1,
    participantEmails: ['maya@example.com'],
    participantPersonIds: ['p_maya'],
    isNetworking,
    ...o,
  };
}

function message(id: string, threadId: string, o: Partial<EmailMessage> = {}): EmailMessage {
  return {
    id,
    userId: 'u1',
    threadId,
    externalMessageId: `gm-${id}`,
    direction: 'inbound',
    fromEmail: 'maya@example.com',
    toEmails: ['sam@example.com'],
    ccEmails: [],
    fromPersonId: 'p_maya',
    sentAt: AT,
    subject: 'Coffee next week',
    bodyText: '',
    headers: {},
    isAutomated: false,
    ...o,
  };
}

/** A message as the server's pull and /messages/fill shape it. */
const served = (m: EmailMessage) => ({
  id: m.id,
  userId: 'u1',
  threadId: m.threadId,
  provider: 'gmail',
  externalId: m.externalMessageId,
  externalMessageId: m.externalMessageId,
  direction: m.direction,
  fromAddr: m.fromEmail,
  fromEmail: m.fromEmail,
  toEmails: m.toEmails,
  ccEmails: m.ccEmails,
  fromPersonId: m.fromPersonId,
  sentAt: m.sentAt,
  subject: m.subject,
  bodyText: m.bodyText,
  headers: {},
  isAutomated: false,
  updatedAt: new Date().toISOString(),
});

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await wipeDatabase();
  resetMessageFillForTests();
  api.pullNow.mockResolvedValue({ ok: true, changed: 0, pages: 1, tables: [] });
  await db.people.put(person);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const bubbles = () => all('conversation-message').map((li) => li.textContent ?? '');
const settle = async (n = 8) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};
async function until(fn: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function show() {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ToastProvider>
          <Conversation person={person} />
        </ToastProvider>
      </MemoryRouter>,
    ),
  );
  await until(() => all('conversation-message').length > 0, 'the messages');
}

it('opens on the newest messages, and brings earlier ones when asked', async () => {
  await db.threads.put(thread(NETWORKING, 'gx-net', true));
  await db.messages.bulkPut(
    Array.from({ length: 60 }, (_, n) =>
      message(`m${n}`, NETWORKING, {
        bodyText: `line ${n}.`,
        sentAt: new Date(Date.parse(AT) + n * 60_000).toISOString(),
      }),
    ),
  );
  await show();
  expect(bubbles()).toHaveLength(12);
  expect(bubbles()[0]).toContain('line 48.');
  expect(bubbles().at(-1)).toContain('line 59.');
  await act(async () => all('conversation-earlier')[0]!.click());
  expect(bubbles()).toHaveLength(52);
  await act(async () => all('conversation-earlier')[0]!.click());
  expect(bubbles()).toHaveLength(60);
  expect(all('conversation-earlier')).toHaveLength(0);
});

describe('an email Orbit kept without its text', () => {
  it('says it is loading, asks for the thread once, then shows the words', async () => {
    await db.threads.put(thread(NETWORKING, 'gx-net', true));
    const first = message('m1', NETWORKING);
    const second = message('m2', NETWORKING, { sentAt: '2026-11-20T15:05:00.000Z' });
    await db.messages.bulkPut([first, second]);
    let answer: (v: unknown) => void = () => {};
    api.callApi.mockImplementation(() => new Promise((r) => (answer = r)));

    await show();
    expect(all('conversation-email-loading').map((e) => e.textContent)).toEqual([
      'Loading this email…',
      'Loading this email…',
    ]);
    await until(() => api.callApi.mock.calls.length > 0, 'the fill call');
    // both messages are on one thread: one call, one id
    expect(api.callApi).toHaveBeenCalledTimes(1);
    expect(api.callApi).toHaveBeenCalledWith('/messages/fill', { threadIds: [NETWORKING] });

    await act(async () =>
      answer({
        ok: true,
        value: {
          filled: 2,
          messages: [
            served({ ...first, bodyText: 'Hi Sam, Thursday works.' }),
            served({ ...second, bodyText: 'See you then.' }),
          ],
        },
      }),
    );
    await until(() => all('conversation-email-loading').length === 0, 'the words');
    expect(bubbles().join(' ')).toContain('Hi Sam, Thursday works.');
    expect(bubbles().join(' ')).toContain('See you then.');
    // and the rest of the browser's copy follows with a pull
    await until(() => api.pullNow.mock.calls.length > 0, 'the pull');
    expect(api.pullNow).toHaveBeenCalledWith('u1');
    // every bubble has words
    expect(bubbles().every((b) => b.trim().length > 0)).toBe(true);

    // shown again in the same session: not asked again
    act(() => root.unmount());
    root = createRoot(host);
    await show();
    await settle();
    expect(api.callApi).toHaveBeenCalledTimes(1);
  });

  it('when the read fails, shows the subject and a link to the thread in Gmail', async () => {
    await db.threads.put(thread(NETWORKING, 'gx-net', true));
    await db.messages.put(message('m1', NETWORKING));
    api.callApi.mockResolvedValue({
      ok: false,
      reason: 'error',
      message: 'Orbit could not do that.',
      status: 409,
      code: 'needs_reauth',
    });
    await show();
    await until(() => all('conversation-email-instead').length === 1, 'the subject');
    expect(all('conversation-email-instead')[0]!.textContent).toContain('Coffee next week');
    const link = all('conversation-open-gmail')[0] as HTMLAnchorElement;
    expect(link.textContent).toBe('Open in Gmail');
    expect(link.getAttribute('href')).toBe('https://mail.google.com/mail/u/0/#all/gx-net');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(all('conversation-email-why')[0]!.textContent).toBe(
      'Sign in with Google again to see this email in Orbit.',
    );
    expect(all('conversation-email-loading')).toHaveLength(0);
  });

  it('when Gmail has no text for it either, shows the subject with the link', async () => {
    await db.threads.put(thread(NETWORKING, 'gx-net', true));
    await db.messages.put(message('m1', NETWORKING));
    api.callApi.mockResolvedValue({ ok: true, value: { filled: 0, messages: [] } });
    await show();
    await until(() => all('conversation-email-instead').length === 1, 'the subject');
    expect(all('conversation-open-gmail')).toHaveLength(1);
    expect(all('conversation-email-why')).toHaveLength(0);
    expect(api.pullNow).not.toHaveBeenCalled();
  });

  it('never asks for mail outside networking threads: its subject and the Gmail link at once', async () => {
    await db.threads.put(thread(PERSONAL, 'gx-personal', false));
    await db.messages.put(message('m1', PERSONAL));
    await show();
    await settle();
    expect(api.callApi).not.toHaveBeenCalled();
    expect(all('conversation-email-loading')).toHaveLength(0);
    expect(all('conversation-email-instead')[0]!.textContent).toContain('Coffee next week');
    expect(all('conversation-open-gmail')[0]!.getAttribute('href')).toBe(
      'https://mail.google.com/mail/u/0/#all/gx-personal',
    );
  });

  it('a LinkedIn message without words says it is not available', async () => {
    const li = thread('th_li', 'linkedin:chat-1', true, { channel: 'linkedin' });
    await db.threads.put(li);
    await db.messages.put(
      message('m_li', 'th_li', {
        channel: 'linkedin',
        externalMessageId: 'linkedin:msg-1',
        subject: undefined,
      }),
    );
    await show();
    await settle();
    expect(all('conversation-unavailable').map((e) => e.textContent)).toEqual(['Message not available']);
    expect(all('conversation-open-gmail')).toHaveLength(0);
    expect(api.callApi).not.toHaveBeenCalled();
    expect(bubbles().every((b) => b.trim().length > 0)).toBe(true);
  });
});
