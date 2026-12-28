/**
 * What the extension keeps in Chrome's storage, and nothing else: the token, the student's own LinkedIn slug, where
 * an import stands, and (only until Chrome closes) a few minutes of answers. Content scripts are shut out of all of
 * it, so a page of LinkedIn can never read the token even if the script on it were taken over.
 */
import type { ExtensionStateResponse } from '@orbit/core/extension';
import type { LinkedInSelf } from '../shared/messages';
import type { Run } from './importer';

export interface Auth {
  token: string;
  userId: string;
}

interface Local {
  auth: Auth;
  /** the student's own LinkedIn, learned by an import */
  self: LinkedInSelf & { userId: string };
  run: Run;
  /** a student's whole list was read here, and no run was left unfinished since: the next only looks for what is new */
  fullDone: { userId: string; at: number };
}
interface Session {
  account: ExtensionStateResponse;
  accountAt: number;
  /** the tab the student left to sign in, and the one they sign in on */
  connect: { fromTab?: number; connectTab?: number; at: number };
  /** the tab an import reads through */
  runTab: number;
}

const area = <T extends object>(name: 'local' | 'session') => ({
  async get<K extends keyof T & string>(key: K): Promise<T[K] | undefined> {
    return (await chrome.storage[name].get(key))[key] as T[K] | undefined;
  },
  async set<K extends keyof T & string>(key: K, value: T[K]): Promise<void> {
    await chrome.storage[name].set({ [key]: value });
  },
  async drop(...keys: (keyof T & string)[]): Promise<void> {
    await chrome.storage[name].remove(keys);
  },
});

export const local = area<Local>('local');
export const session = area<Session>('session');

/** Run on every start of the background: the setting is kept by Chrome, and setting it again costs nothing. */
export async function lockStorage(): Promise<void> {
  const only = { accessLevel: 'TRUSTED_CONTEXTS' as const };
  await Promise.all([chrome.storage.local.setAccessLevel(only), chrome.storage.session.setAccessLevel(only)]);
}
