import type { CoffeeChat, Person, User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { ToastProvider } from '../ui';
import { ScheduleChatDialog } from './ScheduleChat';

/**
 * PP-27: "Add it to my Google Calendar and send <name> the invite" is the student's to tick. It emails someone else,
 * so it is not ticked for them, and the button says "Save the time" until they do.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
vi.mock('../state/session', () => ({ useSession: () => ({ user }) }));
vi.mock('../engine/calendarInvite', async (orig) => ({
  ...(await orig<typeof import('../engine/calendarInvite')>()),
  calendarInvitesAvailable: () => true,
}));

const at = '2026-10-06T12:00:00.000Z';
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex', school: 'Cornell University' });
  await db.people.put({
    id: 'p1',
    userId: user.id,
    displayName: 'Daniel Okafor',
    firstName: 'Daniel',
    lastName: 'Okafor',
    nameNormalized: 'daniel okafor',
    emails: ['daniel@example.com'],
    primaryEmail: 'daniel@example.com',
    relationshipType: 'unknown',
    strength: 0.3,
    tieScore: 30,
    tieBand: 'faint',
    tieExplanation: [],
    interactionCount: 1,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: at,
    updatedAt: at,
  } as unknown as Person);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

const chat = { id: 'c1', userId: 'u', personId: 'p1', stage: 'scheduled' } as unknown as CoffeeChat;
const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('the scheduling dialog', () => {
  it('does not tick the calendar invite for the student', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <ToastProvider>
            <ScheduleChatDialog chat={chat} firstName="Daniel" onClose={() => {}} />
          </ToastProvider>
        </MemoryRouter>,
      );
    });
    // the person's email is read from the database: the box appears once it has
    await vi.waitFor(() => expect(q('schedule-invite')).not.toBeNull());
    const box = q('schedule-invite')?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(q('schedule-invite')?.textContent).toContain('send Daniel the invite');
    expect(box?.checked).toBe(false);
    expect(q('schedule-save')?.textContent).toBe('Save the time');
    await act(async () => box!.click());
    expect(box?.checked).toBe(true);
    expect(q('schedule-save')?.textContent).toBe('Save and send invite');
  });
});
