/** Profile opens with what it said last time: it never waits for the server's record when an earlier one is kept. */
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

vi.mock('../../integrations/orbitApi', async (orig) => ({
  ...(await orig<typeof import('../../integrations/orbitApi')>()),
  isServerUser: () => true,
  // the server never answers
  callApi: () => new Promise(() => undefined),
}));
const user = { id: 'u', fullName: 'Ann Lee', createdAt: '2026-01-01T00:00:00Z' };
vi.mock('../../state/session', () => ({ useSession: () => ({ user }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { db } from '../../db/schema';
import { ProfilePage } from './ProfilePage';

it('shows the page from the kept record while the server is still working', async () => {
  await db.users.put(user as never);
  await db.kv.put({
    key: 'profile-history:u',
    value: { at: Date.now() - 86_400_000, history: { self: [], people: [], touches: [] } },
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ProfilePage onEdit={() => undefined} />
      </MemoryRouter>,
    ),
  );
  for (let i = 0; i < 100 && !host.querySelector('[data-testid="profile-page"]'); i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  expect(host.querySelector('[data-testid="profile-page"]')).toBeTruthy();
  act(() => root.unmount());
});
