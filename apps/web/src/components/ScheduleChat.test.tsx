/**
 * The "When is your chat with ..." dialog: the Google Calendar invite emails the other person, so it is the student's
 * own tick and "Save the time" alone sends nothing (audit PP-27).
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
import { SessionProvider } from '../state/session';
import { ToastProvider } from '../ui';
import { ScheduleChatDialog } from './ScheduleChat';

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

async function open() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const chat = { id: 'c1', personId: 'p1', stage: 'scheduled' } as CoffeeChat;
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ScheduleChatDialog chat={chat} firstName="Daniel" onClose={() => undefined} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await settle(30);
}

describe('the invite to the other person (PP-27)', () => {
  it('is not ticked, and Save the time sends no invite', async () => {
    await open();
    const box = q('schedule-invite')!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    expect(q('schedule-save')!.textContent).toBe('Save the time');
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
