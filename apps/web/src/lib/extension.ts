/**
 * Orbit's Chrome extension, from this page: is it here, whose is it, and the two things the app asks of it (take a
 * sign-in code, start an import). Chrome gives a page `chrome.runtime` only when an extension names the page in its
 * manifest, so in Safari, in Firefox, on a phone and without the extension there is nothing to call and every answer
 * here is "not here". Nothing in this file throws.
 */
import { EXTENSION_IDS, type ExtensionPageMessage, type ExtensionPageReply } from '@orbit/core/extension';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAccount } from '../state/useAccount';

/** The extension's page in the Chrome Web Store. Empty until the listing exists: nothing then offers to install it. */
export const EXTENSION_STORE_URL = '';

type Hello = Extract<ExtensionPageReply, { ok: true }>;
interface Runtime {
  sendMessage?: (id: string, message: unknown, answer: (reply: unknown) => void) => void;
  lastError?: unknown;
}

const HELLO_MS = 1500;
/** trading the code for a token goes over the network */
const CONNECT_MS = 20_000;
const IMPORT_MS = 5000;
/** how often an import under way is asked about */
const IMPORTING_EVERY_MS = 4000;

const runtime = (): Runtime | undefined =>
  (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime ?? undefined;

function isReply(r: unknown): r is ExtensionPageReply {
  return !!r && typeof r === 'object' && typeof (r as { ok?: unknown }).ok === 'boolean';
}

function send(
  id: string,
  message: ExtensionPageMessage,
  ms: number,
): Promise<ExtensionPageReply | undefined> {
  const rt = runtime();
  if (typeof rt?.sendMessage !== 'function') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    const done = (r: unknown) => {
      clearTimeout(timer);
      // read, so Chrome does not log "no such extension" as an error of the page
      void rt.lastError;
      resolve(isReply(r) ? r : undefined);
    };
    try {
      rt.sendMessage!(id, message, done);
    } catch {
      done(undefined);
    }
  });
}

/** What this page knows of the extension. `checking` until it was asked once. */
export type ExtensionHere =
  | { state: 'checking' }
  | { state: 'absent' }
  | { state: 'here'; id: string; version: string; signedIn: boolean; userId?: string; importing: boolean };

let here: ExtensionHere = { state: 'checking' };
/** its sign-in was ended here (Remove); it may not know until it next asks Orbit for something */
let ended = false;
let asking: Promise<ExtensionHere> | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function set(next: ExtensionHere): ExtensionHere {
  if (JSON.stringify(next) !== JSON.stringify(here)) {
    here = next;
    for (const l of listeners) l();
  }
  watchImport();
  return here;
}

const from = (id: string, r: Hello): ExtensionHere => ({
  state: 'here',
  id,
  version: r.version,
  signedIn: r.signedIn && !ended,
  ...(r.userId ? { userId: r.userId } : {}),
  importing: r.importing === true,
});

/** While an import runs and a page shows it, ask again now and then, so the page knows when it is over. */
function watchImport(): void {
  const wanted = listeners.size > 0 && here.state === 'here' && here.importing;
  if (wanted && !timer) timer = setInterval(() => void lookForExtension(), IMPORTING_EVERY_MS);
  else if (!wanted && timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

/** Ask the extension who it is. Asked together, it is asked once. */
export function lookForExtension(): Promise<ExtensionHere> {
  asking ??= (async () => {
    const answers = await Promise.all(
      EXTENSION_IDS.map(async (id) => ({ id, r: await send(id, { type: 'orbit:hello' }, HELLO_MS) })),
    );
    const found = answers.find((a): a is { id: string; r: Hello } => a.r?.ok === true);
    return set(found ? from(found.id, found.r) : { state: 'absent' });
  })().finally(() => {
    asking = undefined;
  });
  return asking;
}

async function tell(message: ExtensionPageMessage, ms: number): Promise<ExtensionPageReply | undefined> {
  const at = here.state === 'here' ? here : await lookForExtension();
  if (at.state !== 'here') return undefined;
  const r = await send(at.id, message, ms);
  if (r?.ok && message.type === 'orbit:connect') ended = false;
  if (r?.ok) set(from(at.id, r));
  return r;
}

/** Hand the extension the one-time code it signs in with. Undefined: it did not answer. */
export const connectExtension = (code: string) => tell({ type: 'orbit:connect', code }, CONNECT_MS);

/** The student pressed Import: the extension opens LinkedIn and starts there. True when it is on its way. */
export async function importWithExtension(): Promise<boolean> {
  const r = await tell({ type: 'orbit:import' }, IMPORT_MS);
  return r?.ok === true && r.importing === true;
}

/** Removing it ended its sign-in on the server: the extension is told, and it is nobody's here until connected again. */
export function extensionSignedOut(): void {
  if (here.state === 'here') void send(here.id, { type: 'orbit:signout' }, HELLO_MS);
  // an older extension does not know that message, and learns when it next asks Orbit for something
  ended = true;
  if (here.state === 'here') set({ ...here, signedIn: false, importing: false });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  watchImport();
  return () => {
    listeners.delete(fn);
    watchImport();
  };
}
const snapshot = () => here;

/** Is the extension installed, and whose is it? Asked when a page that shows it opens, and on coming back to the tab. */
export function useExtension(): ExtensionHere & { look: () => Promise<ExtensionHere> } {
  const now = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'visible') void lookForExtension();
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  const look = useCallback(() => lookForExtension(), []);
  return { ...now, look };
}

/** The extension is installed and signed in as the student using this page. */
export function useMyExtension(): { mine: boolean; importing: boolean } {
  const ext = useExtension();
  const { user } = useAccount();
  const mine = ext.state === 'here' && ext.signedIn && !!user && ext.userId === user.id;
  return { mine, importing: mine && ext.importing };
}

/** A browser the Chrome Web Store installs into: Chrome and its kin, on a computer. */
export function canInstallExtension(): boolean {
  const n = navigator as Navigator & {
    userAgentData?: { mobile?: boolean; brands?: { brand: string }[] };
  };
  if (n.userAgentData)
    return !n.userAgentData.mobile && !!n.userAgentData.brands?.some((b) => b.brand === 'Chromium');
  return false;
}

/** Test hook: forget what was found. */
export function resetExtensionForTests(): void {
  here = { state: 'checking' };
  ended = false;
  asking = undefined;
  if (timer) clearInterval(timer);
  timer = undefined;
  listeners.clear();
}
