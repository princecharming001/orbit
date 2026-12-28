/**
 * LinkedIn's tabs as the background sees them. Chrome shows the extension an address only for the sites it may
 * read, which is LinkedIn alone: every other tab is just "not LinkedIn".
 */
import { LINKEDIN, LINKEDIN_CONNECTIONS, onLinkedIn } from '../shared/config';
import type { ToContent } from '../shared/messages';
import { session } from './store';

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Asks the script on a LinkedIn page something. undefined: nobody there, or no answer in time. */
export async function askTab<T>(tabId: number, m: ToContent, timeout = 5000): Promise<T | undefined> {
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, m, { frameId: 0 }) as Promise<T>,
      pause(timeout).then(() => undefined),
    ]);
  } catch {
    return undefined;
  }
}

export async function linkedInTabs(): Promise<chrome.tabs.Tab[]> {
  const tabs = await chrome.tabs.query({ url: `${LINKEDIN}/*` });
  return tabs.filter((t) => t.id !== undefined && !t.discarded);
}

let reaching: Promise<void> | undefined;
/**
 * Gives the button to LinkedIn tabs that have none: open since before the extension was installed or updated, or
 * while it was switched off, which Chrome tells no one about. So every start of the background asks each tab whether
 * the script is there, and puts it in where nothing answers. The script itself never runs twice in one page.
 */
export function reachTabs(): Promise<void> {
  reaching ??= (async () => {
    const tabs = await linkedInTabs();
    await Promise.all(
      tabs.map(async ({ id }) => {
        if (await askTab<true>(id!, { type: 'bg:ping' }, 3000)) return;
        await chrome.scripting
          .executeScript({ target: { tabId: id! }, files: ['content.js'] })
          .catch(() => undefined);
      }),
    );
  })().finally(() => {
    reaching = undefined;
  });
  return reaching;
}

export async function activeTab(windowId: number): Promise<chrome.tabs.Tab | undefined> {
  try {
    return (await chrome.tabs.query({ active: true, windowId }))[0];
  } catch {
    return undefined;
  }
}

export async function goTo(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
}

/** The tab an import reads through: the one it has been using, else the one in front, else any that answers. */
export async function readerTab(): Promise<number | undefined> {
  const last = await session.get('runTab');
  const rank = (t: chrome.tabs.Tab) => (t.id === last ? 0 : t.active ? 1 : 2);
  // a page on its way from one address to the next has no script for a moment
  for (let i = 0; i < 4; i++) {
    const tabs = (await linkedInTabs()).sort((a, b) => rank(a) - rank(b));
    for (const t of tabs) {
      if (await askTab<true>(t.id!, { type: 'bg:ping' }, 1500)) {
        if (t.id !== last) {
          await session.set('runTab', t.id!);
          // Chrome may otherwise put a tab nobody looks at to sleep in the middle of the import
          await chrome.tabs.update(t.id!, { autoDiscardable: false }).catch(() => undefined);
        }
        return t.id;
      }
    }
    if (!tabs.length) return undefined;
    await pause(700);
  }
  return undefined;
}

/** The import is over or paused: its tab is like any other again. */
export async function letGo(): Promise<void> {
  const id = await session.get('runTab');
  if (id === undefined) return;
  await session.drop('runTab');
  await chrome.tabs.update(id, { autoDiscardable: true }).catch(() => undefined);
}

/** For an import the student just asked for: a LinkedIn tab, opened in front of them when there is none. */
export async function ensureLinkedIn(windowId: number | undefined, show: boolean): Promise<void> {
  const tabs = await linkedInTabs();
  const here =
    tabs.find((t) => t.windowId === windowId && t.active) ?? tabs.find((t) => t.windowId === windowId);
  const tab = here ?? tabs[0];
  if (tab) {
    if (show && !tab.active) await goTo(tab);
    if (await askTab<true>(tab.id!, { type: 'bg:ping' }, 1500)) return;
    if (await readerTab()) return;
  }
  const made = await chrome.tabs.create({
    url: LINKEDIN_CONNECTIONS,
    active: true,
    ...(windowId === undefined || windowId < 0 ? {} : { windowId }),
  });
  for (let i = 0; i < 40; i++) {
    if (await askTab<true>(made.id!, { type: 'bg:ping' }, 1000)) return;
    await pause(500);
  }
}

/** LinkedIn's message box to someone, with the words in it when LinkedIn takes them from the address. */
export function composeUrl(
  to: { linkedinUrl?: string; memberId?: string },
  text?: string,
): string | undefined {
  let who = to.memberId && /^[\w-]{3,}$/.test(to.memberId) ? to.memberId : undefined;
  if (!who && to.linkedinUrl) {
    try {
      const u = new URL(to.linkedinUrl);
      const m = u.pathname.match(/^\/in\/([^/]+)/);
      if (/(^|\.)linkedin\.com$/.test(u.hostname) && m) who = decodeURIComponent(m[1]!);
    } catch {
      return undefined;
    }
  }
  if (!who) return undefined;
  const q = new URLSearchParams({ recipient: who });
  if (text) q.set('body', text.slice(0, 2000));
  return `${LINKEDIN}/messaging/compose/?${q}`;
}

/** Takes the student there in the tab beside the sidebar, or in a new one when that tab is not LinkedIn's. */
export async function openCompose(url: string, windowId: number): Promise<void> {
  const tab = await activeTab(windowId);
  if (tab?.id !== undefined && onLinkedIn(tab.url)) await chrome.tabs.update(tab.id, { url });
  else await chrome.tabs.create({ url, active: true, ...(windowId < 0 ? {} : { windowId }) });
}
