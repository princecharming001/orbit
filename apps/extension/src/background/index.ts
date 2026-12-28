/**
 * The extension's background: the one part that holds the token and talks to Orbit. It opens the sidebar, tells it
 * what is on the tab beside it, signs the student in and out, and runs the import.
 *
 * Privacy, as built here: LinkedIn's page is asked which profile is on it only while the sidebar is open in that
 * window, and a profile goes to Orbit only when the sidebar asks about it. With the sidebar closed nothing about
 * the student's browsing is read, kept or sent.
 *
 * Chrome stops this script whenever it has been idle for half a minute and starts it again on the next event, so
 * nothing that matters lives only in memory, and every listener is registered before anything is awaited.
 */
import {
  CONNECT_PATH,
  type ExtensionAskRequest,
  type ExtensionAskResponse,
  type ExtensionPageMessage,
  type ExtensionPageReply,
  type ExtensionProfile,
  type ExtensionStateResponse,
} from '@orbit/core/extension';
import type { PanelState, Result } from '../shared/bridge';
import { APP_BASE, isOrbitOrigin, MIN_GAP_MS, onLinkedIn } from '../shared/config';
import {
  type ContentMessage,
  type ContentState,
  PANEL_PORT,
  type PageResult,
  type PageView,
  type PanelCall,
  type PanelPortDown,
  type PanelPortUp,
  type PanelReply,
  type SelfResult,
} from '../shared/messages';
import { Api } from './api';
import { Importer, importState } from './importer';
import { Lookups } from './lookups';
import { type Auth, local, lockStorage, session } from './store';
import {
  activeTab,
  askTab,
  composeUrl,
  ensureLinkedIn,
  goTo,
  letGo,
  linkedInTabs,
  openCompose,
  reachTabs,
  readerTab,
} from './tabs';

const ALARM = 'import';
/** a sign-in left for longer than this no longer brings the student back to the tab they came from */
const CONNECT_MS = 30 * 60 * 1000;
/** how long what Orbit said about the student and their network is taken as true while the sidebar is open */
const ACCOUNT_MS = 5 * 60 * 1000;

// ---- what is known ------------------------------------------------------------------------------------------------

let auth: Auth | undefined;
let account: ExtensionStateResponse | undefined;
let selfSlug: string | undefined;
let loaded = false;

interface Panel {
  port: chrome.runtime.Port;
  /** false until the tab beside it has been looked at: a sidebar that reconnects keeps what it shows till then */
  known: boolean;
  /** it was open before the background slept */
  again: boolean;
  tabId?: number;
  onLinkedIn: boolean;
  profile?: ExtensionProfile;
  own?: boolean;
  /** goes up with every question to the page; an answer to an older one is dropped */
  asked: number;
}
/** the open sidebars, by window */
const panels = new Map<number, Panel>();

const api = new Api(
  () => auth?.token,
  (token) => {
    if (auth?.token === token) void leave();
  },
);
const lookups = new Lookups(api, () => auth?.userId);

const importer = new Importer({
  now: () => Date.now(),
  random: () => Math.random(),
  newId: () => crypto.randomUUID(),
  wait: restFor,
  load: () => local.get('run'),
  save: (run) => (run ? local.set('run', run) : local.drop('run')),
  async readSelf(): Promise<SelfResult> {
    const tab = await readerTab();
    if (tab === undefined) return { ok: false, error: 'no_tab' };
    return (
      (await askTab<SelfResult>(tab, { type: 'bg:read-self' }, 40_000)) ?? { ok: false, error: 'network' }
    );
  },
  async readPage(start, count): Promise<PageResult> {
    const tab = await readerTab();
    if (tab === undefined) return { ok: false, error: 'no_tab' };
    const got = await askTab<PageResult>(tab, { type: 'bg:read-page', start, count }, 40_000);
    return got ?? { ok: false, error: 'network' };
  },
  post: (req) => api.connections(req),
  async settings() {
    const got = await api.state();
    if (!got.ok) return got;
    await setAccount(got.value);
    return { ok: true, value: { reader: got.value.reader, imported: got.value.network.imported } };
  },
  fullDone: async (userId) => (await local.get('fullDone'))?.userId === userId,
  setFullDone: (userId, at) => local.set('fullDone', { userId, at }),
  dropFullDone: () => local.drop('fullDone'),
  online: () => navigator.onLine,
  async selfKnown(userId, self) {
    await local.set('self', { ...self, userId });
    if (self.slug !== selfSlug) {
      selfSlug = self.slug;
      await tellPages();
    }
  },
  changed(run) {
    if (run?.phase === 'running') void chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    else void chrome.alarms.clear(ALARM);
    tellPanels();
    if (run?.phase !== 'running') void letGo();
    if (run?.phase === 'done') {
      // more people to go through: what was said about anyone before this may be out of date
      void lookups.drop();
      void refreshAccount(true);
    }
  },
  minGapMs: MIN_GAP_MS,
});

/** A wait that keeps the background awake: Chrome counts a call to one of its own functions as being busy. */
function restFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const awake = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
    const over = () => {
      clearInterval(awake);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(over, ms);
    signal.addEventListener('abort', over, { once: true });
  });
}

const ready: Promise<void> = (async () => {
  await lockStorage().catch(() => undefined);
  const [a, self, acc] = await Promise.all([local.get('auth'), local.get('self'), session.get('account')]);
  auth = a;
  if (a && self?.userId === a.userId) selfSlug = self.slug;
  if (a && acc?.user.id === a.userId) account = acc;
  await importer.load();
  loaded = true;
  tellPanels();
  await importer.wake();
})();
void reachTabs();

// ---- telling the sidebar and LinkedIn's pages ---------------------------------------------------------------------

function stateFor(p: Panel | undefined): PanelState {
  const at = importState(importer.current, auth?.userId);
  return {
    ready: loaded && !!p?.known,
    signedIn: !!auth,
    ...(auth ? { userId: auth.userId } : {}),
    ...(auth && account ? { account } : {}),
    import:
      preparing && !preparing.off && !importer.running
        ? { phase: 'running', read: at.phase === 'paused' ? at.read : 0 }
        : at,
    onLinkedIn: !!p?.onLinkedIn,
    ...(p?.profile ? { profile: p.profile } : {}),
    ...(p?.own ? { ownProfile: true } : {}),
  };
}

function tellPanels() {
  for (const p of panels.values()) {
    if (!p.known) continue;
    try {
      p.port.postMessage({ state: stateFor(p) } satisfies PanelPortDown);
    } catch {
      // closing; its disconnect is on the way
    }
  }
}

const contentState = (): ContentState => ({ signedIn: !!auth, ...(auth && selfSlug ? { selfSlug } : {}) });

async function tellPages() {
  for (const t of await linkedInTabs()) void askTab(t.id!, { type: 'bg:state', ...contentState() });
}

/** Asks the tab beside a sidebar what is on it. Only ever called for a window whose sidebar is open. */
async function follow(windowId: number) {
  const p = panels.get(windowId);
  if (!p) return;
  const asked = ++p.asked;
  const tab = await activeTab(windowId);
  const linkedin = onLinkedIn(tab?.url);
  const view =
    linkedin && tab?.id !== undefined ? await askTab<PageView>(tab.id, { type: 'bg:view' }) : undefined;
  if (panels.get(windowId) !== p || asked !== p.asked) return;
  // the next person's card is still drawing: the last one stays until it is there, and the page will say when
  if (view?.kind === 'loading' && (tab?.id === p.tabId || (p.again && !p.known))) return;
  p.known = true;
  p.tabId = tab?.id;
  p.onLinkedIn = linkedin;
  const own = view?.kind === 'profile' && (view.own || (!!selfSlug && view.profile.slug === selfSlug));
  p.profile = view?.kind === 'profile' ? view.profile : undefined;
  p.own = own;
  tellPanels();
}

// ---- who is signed in ---------------------------------------------------------------------------------------------

async function setAccount(a: ExtensionStateResponse | undefined) {
  if (a && a.user.id !== auth?.userId) return;
  account = a;
  if (a) await Promise.all([session.set('account', a), session.set('accountAt', Date.now())]);
  else await session.drop('account');
  tellPanels();
}

let polls = 0;
let polling: ReturnType<typeof setTimeout> | undefined;
/** `follow`: ask again now and then while the server is still saving what an import brought it */
async function refreshAccount(followUp = false) {
  if (!auth) return;
  const got = await api.state();
  if (got.ok) {
    await setAccount(got.value);
    // taken out in Orbit's settings: what this Chrome remembers of it is no place to go on from
    if (got.value.network.imported === false && got.value.user.id === auth?.userId && !preparing)
      await importer.removed(got.value.user.id);
  }
  if (!followUp) return;
  clearTimeout(polling);
  if (got.ok && got.value.network.waiting > 0 && panels.size && polls < 40) {
    polls++;
    polling = setTimeout(() => void refreshAccount(true), 8000);
  } else polls = 0;
}

/** Signed out, on this side: by the student, or because the server no longer knows the token. */
async function leave() {
  auth = undefined;
  account = undefined;
  selfSlug = undefined;
  if (preparing) preparing.off = true;
  await Promise.all([
    local.drop('auth', 'self'),
    session.drop('account', 'accountAt', 'connect'),
    lookups.drop(),
  ]);
  tellPanels();
  await tellPages();
  await importer.stop();
}

async function signOut() {
  const token = auth?.token;
  await leave();
  await importer.forget();
  // told in its own time: the student is signed out here whether or not the server can be reached
  if (token) void api.signOut(token);
}

async function signIn(windowId: number) {
  const from = await activeTab(windowId);
  const before = await session.get('connect');
  if (before?.connectTab !== undefined) {
    const open = await chrome.tabs.get(before.connectTab).catch(() => undefined);
    if (open && open.id !== from?.id) {
      if (onLinkedIn(from?.url))
        await session.set('connect', { ...before, fromTab: from?.id, at: Date.now() });
      return goTo(open);
    }
  }
  const made = await chrome.tabs.create({
    url: APP_BASE + CONNECT_PATH,
    active: true,
    ...(windowId < 0 ? {} : { windowId }),
    ...(from ? { index: from.index + 1 } : {}),
  });
  await session.set('connect', {
    ...(from?.id !== undefined && onLinkedIn(from.url) ? { fromTab: from.id } : {}),
    connectTab: made.id,
    at: Date.now(),
  });
}

/** Back to the LinkedIn tab the student was on when they pressed Sign in. Nowhere, if they came another way. */
async function goBack() {
  const c = await session.get('connect');
  await session.drop('connect');
  if (c?.fromTab === undefined || Date.now() - c.at > CONNECT_MS) return;
  const tab = await chrome.tabs.get(c.fromTab).catch(() => undefined);
  if (tab && onLinkedIn(tab.url)) await goTo(tab);
}

const version = () => chrome.runtime.getManifest().version;
const hello = (): ExtensionPageReply => ({
  ok: true,
  version: version(),
  signedIn: !!auth,
  ...(auth ? { userId: auth.userId } : {}),
  importing: !!auth && (importer.running || (!!preparing && !preparing.off)),
});
const connecting = new Map<string, Promise<ExtensionPageReply>>();

async function connect(code: unknown): Promise<ExtensionPageReply> {
  if (typeof code !== 'string' || !/^\S{6,400}$/.test(code)) return { ok: false, error: 'bad_code' };
  // a page that sends the same code twice gets one answer: a code works once
  const flying = connecting.get(code);
  if (flying) return flying;
  const p = (async (): Promise<ExtensionPageReply> => {
    const got = await api.exchange(code, version());
    if (!got.ok) {
      if (got.error === 'offline') return { ok: false, error: 'offline' };
      const refused = got.status !== undefined && got.status >= 400 && got.status < 500 && got.status !== 429;
      return { ok: false, error: refused ? 'bad_code' : 'failed' };
    }
    if (typeof got.value?.token !== 'string' || typeof got.value.userId !== 'string') {
      return { ok: false, error: 'failed' };
    }
    const old = auth;
    const next: Auth = { token: got.value.token, userId: got.value.userId };
    if (old && old.userId !== next.userId) {
      await leave();
      await importer.forget();
    }
    if (old && old.token !== next.token) void api.signOut(old.token);
    auth = next;
    await local.set('auth', next);
    tellPanels();
    void tellPages();
    void refreshAccount();
    return hello();
  })();
  connecting.set(code, p);
  void p.finally(() => setTimeout(() => connecting.delete(code), 5000));
  return p;
}

// ---- the import ---------------------------------------------------------------------------------------------------

/** how long Orbit's page is left without an answer to "import" */
const KNOWN_MS = 4000;
/** Between the press and the first request: LinkedIn may have to be opened first. Shown as running already. */
let preparing: { off: boolean; asked: Promise<unknown> } | undefined;

/** `known` is called as soon as it is certain whether one starts, before LinkedIn is opened for it. */
async function startImport(windowId: number | undefined, show: boolean, known: () => void = () => undefined) {
  if (!auth || importer.running) return known();
  if (preparing) {
    await preparing.asked;
    return known();
  }
  const { userId } = auth;
  const mine = { off: false, asked: Promise.resolve<unknown>(undefined) };
  const asked = importer.check(userId, () => !mine.off && auth?.userId === userId);
  mine.asked = asked.catch(() => undefined);
  preparing = mine;
  tellPanels();
  try {
    const terms = await asked;
    if (!terms) mine.off = true;
    known();
    if (mine.off) return;
    await ensureLinkedIn(windowId, show);
    if (!mine.off && auth?.userId === userId) await importer.start(userId, terms);
  } finally {
    preparing = undefined;
    tellPanels();
  }
}

async function stopImport() {
  if (preparing) preparing.off = true;
  await importer.stop();
}

// ---- Orbit's web app → here ---------------------------------------------------------------------------------------

chrome.runtime.onMessageExternal.addListener((m: ExtensionPageMessage, sender, reply) => {
  const origin = sender.origin ?? (sender.url ? new URL(sender.url).origin : undefined);
  if (!isOrbitOrigin(origin)) return undefined;
  const windowId = sender.tab?.windowId;
  // the press on Orbit's page may still count as one here; without it Chrome says no, and the button on LinkedIn opens it
  if (m?.type === 'orbit:import' && windowId !== undefined) {
    void chrome.sidePanel.open({ windowId }).catch(() => undefined);
  }
  void (async () => {
    await ready;
    switch (m?.type) {
      case 'orbit:hello':
        return reply(hello());
      case 'orbit:connect': {
        const got = await connect(m.code);
        reply(got);
        if (got.ok) await goBack();
        return;
      }
      case 'orbit:import':
        // said once it is known, since Orbit may have imports switched off or no longer know this Chrome; a slow
        // Orbit is not waited for, because the page waits no longer than five seconds itself
        setTimeout(() => reply(hello()), KNOWN_MS);
        return startImport(windowId, true, () => reply(hello()));
      case 'orbit:signout':
        await signOut();
        return reply(hello());
      default:
        return reply({ ok: false, error: 'failed' } satisfies ExtensionPageReply);
    }
  })().catch(() => reply({ ok: false, error: 'failed' } satisfies ExtensionPageReply));
  return true;
});

// ---- LinkedIn's page and the sidebar → here -----------------------------------------------------------------------

function press(tab: chrome.tabs.Tab) {
  // Chrome opens the sidebar only while the press is fresh: nothing may be awaited before this
  const { close } = chrome.sidePanel as { close?: (o: { windowId: number }) => Promise<void> };
  if (panels.has(tab.windowId) && close) {
    void close.call(chrome.sidePanel, { windowId: tab.windowId }).catch(() => undefined);
  } else {
    void chrome.sidePanel.open({ tabId: tab.id! }).catch(() => undefined);
  }
}

async function ask(req: ExtensionAskRequest): Promise<Result<ExtensionAskResponse>> {
  const got = await api.ask(req);
  if (got.ok || got.error === 'already_asked') await lookups.drop();
  if (got.ok) return got;
  return { ok: false, error: got.error, ...(got.message ? { message: got.message } : {}) };
}

async function fromPanel({ op, args, windowId }: PanelCall): Promise<unknown> {
  await ready;
  switch (op) {
    case 'state':
      return stateFor(panels.get(windowId));
    case 'signIn':
      return signIn(windowId);
    case 'signOut':
      return signOut();
    case 'lookup':
      return lookups.get(args[0] as ExtensionProfile, (args[1] ?? {}) as { fresh?: boolean; deep?: boolean });
    case 'ask':
      return ask(args[0] as ExtensionAskRequest);
    case 'openMessage': {
      const url = composeUrl(
        (args[0] ?? {}) as { linkedinUrl?: string; memberId?: string },
        args[1] as string,
      );
      if (!url) throw new Error('nobody to write to');
      return openCompose(url, windowId);
    }
    case 'startImport':
      return startImport(windowId, false);
    case 'stopImport':
      return stopImport();
    case 'openOrbit': {
      const path = String(args[0] ?? '/');
      const url = new URL(APP_BASE + (path.startsWith('/') ? path : `/${path}`));
      if (url.origin !== new URL(APP_BASE).origin) throw new Error('not a page of Orbit');
      await chrome.tabs.create({ url: url.href, active: true, ...(windowId < 0 ? {} : { windowId }) });
      return undefined;
    }
  }
}

chrome.runtime.onMessage.addListener((m: ContentMessage | PanelCall, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  if (m.type === 'panel:call') {
    // only the extension's own page may ask for these: a page of LinkedIn never can
    if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return undefined;
    fromPanel(m).then(
      (value) => reply({ ok: true, value } satisfies PanelReply),
      () => reply({ ok: false } satisfies PanelReply),
    );
    return true;
  }
  const { tab } = sender;
  if (tab?.id === undefined || sender.frameId !== 0) return undefined;
  switch (m.type) {
    case 'content:press':
      press(tab);
      return undefined;
    case 'content:hello':
      void ready.then(() => reply(contentState()));
      return true;
    case 'content:page':
      if (tab.active && panels.has(tab.windowId)) void follow(tab.windowId);
      return undefined;
    default:
      return undefined;
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT || !port.sender?.url?.startsWith(chrome.runtime.getURL('')))
    return port.disconnect();
  let mine: number | undefined;
  port.onMessage.addListener((m: PanelPortUp) => {
    mine = m.windowId;
    panels.set(m.windowId, { port, known: false, again: m.again, onLinkedIn: false, asked: 0 });
    void ready.then(async () => {
      await follow(m.windowId);
      // Chrome's sleep brings the sidebar back here every half minute: that alone is no reason to ask Orbit again
      const at = (await session.get('accountAt')) ?? 0;
      if (!account || account.network.waiting > 0 || Date.now() - at > ACCOUNT_MS) await refreshAccount(true);
    });
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (mine !== undefined && panels.get(mine)?.port === port) panels.delete(mine);
  });
});

// ---- Chrome → here ------------------------------------------------------------------------------------------------

chrome.tabs.onActivated.addListener(({ windowId }) => void follow(windowId));
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (tab.active && (change.url || change.status === 'complete')) void follow(tab.windowId);
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) void ready.then(() => importer.wake());
});
chrome.runtime.onStartup.addListener(() => void ready);
// with this set, Chrome opens and closes the sidebar itself when the toolbar icon is pressed
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

chrome.runtime.onInstalled.addListener(() => void reachTabs());
