/**
 * The "Not a networking chat" line on a person's page belongs to a card Orbit found that is still ahead of the
 * student, not to someone they have already talked to (audit PP-25).
 */
import 'fake-indexeddb/auto';
import type { ChatStage, CoffeeChat } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../../db/repo';
import { wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { DetectedMark } from './DetectedMark';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});
beforeEach(async () => {
  await wipeDatabase();
  const user = await createLocalUser({ fullName: 'Sam Rivera', email: 'sam@cornell.edu' });
  await setCurrentUserId(user.id);
});

const chat = (stage: ChatStage) =>
  ({ id: 'c1', personId: 'p1', stage, source: 'detected', threadId: 't1' }) as CoffeeChat;

const mark = async (stage: ChatStage) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <DetectedMark chat={chat(stage)} firstName="Lena" />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  for (let i = 0; i < 20; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  return document.querySelector('[data-testid="person-detected"]');
};

describe('"Not a networking chat" (PP-25)', () => {
  it('shows for a card Orbit found that is still ahead of the student', async () => {
    const el = await mark('replied');
    expect(el?.textContent).toContain('Found in your email');
    expect(el?.textContent).toContain('Not a networking chat');
  });

  it('is gone once they have talked: a chat that happened is a chat', async () => {
    expect(await mark('completed')).toBeNull();
  });
});
