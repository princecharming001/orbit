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

const Ctx = createContext<Session>({ loading: true, setUserId: async () => {}, signOut: async () => {} });

/** The row as it was while nothing in it changed: a write that says the same again draws nothing. */
function useSameRow<T>(row: T | undefined): T | undefined {
  const last = useRef(row);
  if (last.current !== row && JSON.stringify(last.current) !== JSON.stringify(row)) last.current = row;
  return last.current;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [userId, setUid] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  useEffect(() => {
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
  }, []);
  const user = useSameRow(useLiveQuery(() => (userId ? db.users.get(userId) : undefined), [userId]));
  const settings = useSameRow(useLiveQuery(() => (userId ? db.settings.get(userId) : undefined), [userId]));
  const goals = useSameRow(useLiveQuery(() => (userId ? db.goals.get(userId) : undefined), [userId]));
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
