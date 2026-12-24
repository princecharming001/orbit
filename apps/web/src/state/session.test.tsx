import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCurrentUserId } from '../db/currentUser';
import { db, wipeDatabase } from '../db/schema';
import { readOpening, resetOpeningForTests, SessionProvider, useSession } from './session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const user = (id: string, fullName: string) => ({ id, fullName, email: `${id}@x.edu` }) as unknown as User;

describe('who is signed in, on the first draw', () => {
  let root: Root | undefined;
  let session: ReturnType<typeof useSession>;
  const drawn: string[] = [];
  function Probe() {
    session = useSession();
    drawn.push(session.loading ? 'loading' : (session.user?.fullName ?? `no row for ${session.userId}`));
    return null;
  }
  const settle = async () => {
    for (let i = 0; i < 10; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  };
  const mount = () => {
    root = createRoot(document.createElement('div'));
    act(() =>
      root!.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      ),
    );
  };

  beforeEach(async () => {
    await wipeDatabase();
    drawn.length = 0;
    await db.users.bulkPut([user('u1', 'Ana'), user('u2', 'Ben')]);
    await setCurrentUserId('u1');
  });
  afterEach(() => {
    act(() => root?.unmount());
    resetOpeningForTests();
  });

  it('is known from the start when it was read before drawing, and follows changes after', async () => {
    expect(await readOpening()).toBe('u1');
    mount();
    expect(drawn).not.toContain('loading');
    expect(drawn[0]).toBe('Ana');
    await settle();
    await act(async () => void (await db.users.update('u1', { fullName: 'Ana B' })));
    await settle();
    expect(session.user?.fullName).toBe('Ana B');
    // someone else signs in: never the first student's row under the second one's name
    await act(async () => session.setUserId('u2'));
    await settle();
    expect(session.user?.fullName).toBe('Ben');
  });

  it('still reads it by itself when nothing was read before', async () => {
    mount();
    expect(drawn[0]).toBe('loading');
    await settle();
    expect(session.user?.fullName).toBe('Ana');
  });
});
