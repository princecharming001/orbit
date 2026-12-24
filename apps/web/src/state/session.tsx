import type { RecruitingGoals, User, UserSettings } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getCurrentUserId, setCurrentUserId } from '../db/currentUser';
import { db } from '../db/schema';

interface Session {
  loading: boolean;
  userId?: string;
  user?: User;
  settings?: UserSettings;
  goals?: RecruitingGoals;
  setUserId: (id: string) => Promise<void>;
  signOut: () => Promise<void>;
}

/**
 * Who opens this browser and their own rows, read once before the first render (main.tsx), so the first thing drawn is
 * the app itself and not a spinner while the same four rows are read again. Nothing here is asked of a server.
 */
type Opening = { userId?: string; user?: User; settings?: UserSettings; goals?: RecruitingGoals };
let opening: Opening | undefined;

export async function readOpening(): Promise<string | undefined> {
  const userId = await getCurrentUserId();
  const [user, settings, goals] = userId
    ? await Promise.all([db.users.get(userId), db.settings.get(userId), db.goals.get(userId)])
    : [];
  opening = { userId, user, settings, goals };
  return userId;
}

/** Test hook: forget what `readOpening` read. */
export function resetOpeningForTests(): void {
  opening = undefined;
}

const Ctx = createContext<Session>({ loading: true, setUserId: async () => {}, signOut: async () => {} });

/** The row as it was while nothing in it changed: a write that says the same again draws nothing. */
function useSameRow<T>(row: T | undefined): T | undefined {
  const last = useRef(row);
  if (last.current !== row && JSON.stringify(last.current) !== JSON.stringify(row)) last.current = row;
  return last.current;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [first] = useState(() => opening);
  const [userId, setUid] = useState<string | undefined>(first?.userId);
  const [loading, setLoading] = useState(!first);
  useEffect(() => {
    if (first) return;
    // an answer that arrives after this provider is gone (a page left, a test finished) changes nothing
    let gone = false;
    getCurrentUserId().then((id) => {
      if (gone) return;
      setUid(id);
      setLoading(false);
    });
    return () => {
      gone = true;
    };
  }, [first]);
  // until the live reads answer, what was read before the first render stands, for that student only
  const own = first?.userId === userId ? first : undefined;
  const user = useSameRow(
    useLiveQuery(() => (userId ? db.users.get(userId) : undefined), [userId], own?.user),
  );
  const settings = useSameRow(
    useLiveQuery(() => (userId ? db.settings.get(userId) : undefined), [userId], own?.settings),
  );
  const goals = useSameRow(
    useLiveQuery(() => (userId ? db.goals.get(userId) : undefined), [userId], own?.goals),
  );
  const setUserId = useCallback(async (id: string) => {
    await setCurrentUserId(id);
    setUid(id);
  }, []);
  const signOut = useCallback(async () => {
    await db.kv.delete('currentUserId');
    setUid(undefined);
  }, []);
  const value = useMemo<Session>(
    () => ({
      loading,
      userId,
      user: user ?? undefined,
      settings: settings ?? undefined,
      goals: goals ?? undefined,
      setUserId,
      signOut,
    }),
    [loading, userId, user, settings, goals, setUserId, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  return useContext(Ctx);
}

export function useUser(): User {
  const s = useSession();
  if (!s.user) throw new Error('No user');
  return s.user;
}
