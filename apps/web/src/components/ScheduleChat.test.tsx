/**
 * The "When is your chat with ..." dialog: the Google Calendar invite emails the other person, so it is the student's
 * own tick and "Save time" alone sends nothing (audit PP-27). Changing a time says it in the app's words, names Cancel,
 * and mentions Google Calendar only when it is connected (audit PL-33).
 */
import 'fake-indexeddb/auto';
import type { CoffeeChat, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({
  invite: vi.fn(async () => ({ ok: true as const })),
  schedule: vi.fn(async () => undefined),
}));
vi.mock('../engine/calendarInvite', async (orig) => ({
  ...(await orig<typeof import('../engine/calendarInvite')>()),
  calendarInvitesAvailable: () => true,
  sendCalendarInvite: calls.invite,
}));
vi.mock('../engine/move', async (orig) => ({
  ...(await orig<typeof import('../engine/move')>()),
  scheduleChatAt: calls.schedule,
}));

import { setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { recordGoogleConnection } from '../engine/integrations';
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { ScheduleChatDialog, whenWords } from './ScheduleChat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const at = '2026-10-06T10:00:00.000Z';
const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(async () => {
  await wipeDatabase();
  const user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await setCurrentUserId(user.id);
  await db.people.add({
    id: 'p1',
    userId: user.id,
    displayName: 'Daniel Okafor',
    firstName: 'Daniel',
    lastName: 'Okafor',
    nameNormalized: 'daniel okafor',
    emails: ['daniel@stripe.com'],
    primaryEmail: 'daniel@stripe.com',
    tags: [],
    relationshipType: 'unknown',
    sources: ['manual'],
    isHuman: true,
    strength: 0.3,
    interactionCount: 1,
    createdAt: at,
    updatedAt: at,
  } as Person);
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.clearAllMocks();
});

async function open(over: Partial<CoffeeChat> = {}, current?: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const chat = { id: 'c1', personId: 'p1', stage: 'scheduled', ...over } as CoffeeChat;
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ScheduleChatDialog chat={chat} firstName="Daniel" onClose={() => undefined} current={current} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(30);
}

describe('the invite to the other person (PP-27)', () => {
  it('is not ticked, and Save time sends no invite', async () => {
    await open();
    const box = q('schedule-invite')!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    expect(q('schedule-save')!.textContent).toBe('Save time');
    await act(async () => q('schedule-save')!.click());
    await settle();
    expect(calls.schedule).toHaveBeenCalledTimes(1);
    expect(calls.invite).not.toHaveBeenCalled();
  });

  it('ticking it is the student saying so: the button says it sends, and the invite goes', async () => {
    await open();
    const box = q('schedule-invite')!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => box.click());
    expect(q('schedule-save')!.textContent).toBe('Save and send invite');
    await act(async () => q('schedule-save')!.click());
    await settle();
    expect(calls.invite).toHaveBeenCalledTimes(1);
    expect(calls.schedule).not.toHaveBeenCalled();
  });
});

describe('changing the time (PL-33)', () => {
  const soon = () => new Date(Date.now() + 3 * 86_400_000).toISOString();
  /** a meeting that came from the student's calendar, which Orbit does not move there */
  const fromCalendar = async () => {
    const user = (await db.users.toArray())[0]!;
    await db.events.add({
      id: 'ev1',
      userId: user.id,
      externalEventId: 'google:abc',
      title: 'Coffee chat',
      startAt: soon(),
      endAt: soon(),
    } as never);
    return user;
  };

  it('says the time in words beside the field, and the buttons are Cancel and Save time', async () => {
    await open({}, soon());
    const words = q('schedule-when-words')!.textContent!;
    expect(words).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} (AM|PM)$/);
    const buttons = [...q('schedule-save')!.parentElement!.querySelectorAll('button')].map((b) =>
      b.textContent?.trim(),
    );
    expect(buttons).toEqual(['Save time', 'Cancel']);
    expect(document.querySelector('[data-testid="schedule-chat"]')!.textContent).not.toMatch(/[—–!]/);
  });

  it('a first time keeps its own words: Not set yet', async () => {
    await open();
    const buttons = [...q('schedule-save')!.parentElement!.querySelectorAll('button')].map((b) =>
      b.textContent?.trim(),
    );
    expect(buttons).toEqual(['Save time', 'Not set yet']);
  });

  it('says it is on Google Calendar only when Google Calendar is connected', async () => {
    const user = await fromCalendar();
    await open({ scheduledEventId: 'ev1' }, soon());
    expect(q('schedule-on-calendar')).toBeNull();
    act(() => root?.unmount());
    host?.remove();
    await recordGoogleConnection(user.id, { email: 'sam@cornell.edu', scopes: [] });
    await open({ scheduledEventId: 'ev1' }, soon());
    expect(q('schedule-on-calendar')!.textContent).toContain('Google Calendar');
  });
});

describe('whenWords', () => {
  const now = new Date(2026, 11, 3, 10, 0);
  it('says today, tomorrow, then the day and date', () => {
    expect(whenWords(new Date(2026, 11, 3, 14, 0), now)).toBe('Today at 2:00 PM');
    expect(whenWords(new Date(2026, 11, 4, 9, 30), now)).toBe('Tomorrow at 9:30 AM');
    expect(whenWords(new Date(2026, 11, 9, 12, 0), now)).toBe('Wed, Dec 9 at 12:00 PM');
    expect(whenWords(new Date('nope'), now)).toBeUndefined();
  });
});
