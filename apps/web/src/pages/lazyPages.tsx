import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { PageOffline } from '../components/ErrorBoundary';
import { holdOpen, idle } from '../lib/afterOpen';
import { soon } from '../lib/soon';
import { isOffline, useOnline, whenOnline } from '../state/useOnline';
import { Skeleton, SkeletonCards, SkeletonRows, Spinner } from '../ui';

/**
 * The app's pages, each loaded the first time it is shown, so opening Orbit downloads only the shell and the chat.
 * The app's routes and the chat's side panel share these. With no connection a page's code is not asked for: it
 * waits for the connection (PageLoading says so meanwhile) and the page opens by itself when it is back. The name
 * beside each is its file's: one that is kept on this device (keepFiles.ts) opens without a connection.
 */
const load = {
  Landing: whenOnline(() => import('./Landing').then((m) => ({ default: m.Landing })), 'Landing'),
  ApiPage: whenOnline(() => import('./Api').then((m) => ({ default: m.ApiPage })), 'Api'),
  LogInPage: whenOnline(() => import('./LogIn').then((m) => ({ default: m.LogInPage })), 'LogIn'),
  RemoveMePage: whenOnline(() => import('./RemoveMe').then((m) => ({ default: m.RemoveMePage })), 'RemoveMe'),
  EmailStopPage: whenOnline(
    () => import('./EmailStop').then((m) => ({ default: m.EmailStopPage })),
    'EmailStop',
  ),
  ConnectPage: whenOnline(() => import('./Connect').then((m) => ({ default: m.ConnectPage })), 'Connect'),
  ConnectSendPage: whenOnline(
    () => import('./ConnectSend').then((m) => ({ default: m.ConnectSendPage })),
    'ConnectSend',
  ),
  ExtensionPage: whenOnline(
    () => import('./Extension').then((m) => ({ default: m.ExtensionPage })),
    'Extension',
  ),
  Onboarding: whenOnline(() => import('./Onboarding').then((m) => ({ default: m.Onboarding })), 'Onboarding'),
  MapPage: whenOnline(() => import('./MapPage').then((m) => ({ default: m.MapPage })), 'MapPage'),
  SettingsPage: whenOnline(() => import('./Settings').then((m) => ({ default: m.SettingsPage })), 'Settings'),
  PersonPage: whenOnline(() => import('./Person').then((m) => ({ default: m.PersonPage })), 'Person'),
  People: whenOnline(() => import('./People').then((m) => ({ default: m.People })), 'People'),
  InboxPage: whenOnline(() => import('./Inbox').then((m) => ({ default: m.InboxPage })), 'Inbox'),
  ChatsPage: whenOnline(() => import('./Chats').then((m) => ({ default: m.ChatsPage })), 'Chats'),
  Discover: whenOnline(() => import('./Discover').then((m) => ({ default: m.Discover })), 'Discover'),
  CompanyPage: whenOnline(() => import('./Company').then((m) => ({ default: m.CompanyPage })), 'Company'),
  FriendsPage: whenOnline(() => import('./Friends').then((m) => ({ default: m.FriendsPage })), 'Friends'),
  NotesNew: whenOnline(() => import('./NotesNew').then((m) => ({ default: m.NotesNew })), 'NotesNew'),
  SendManyPage: whenOnline(() => import('./SendMany').then((m) => ({ default: m.SendManyPage })), 'SendMany'),
  RolesPage: whenOnline(() => import('./Roles').then((m) => ({ default: m.RolesPage })), 'Roles'),
  CommentsPage: whenOnline(() => import('./Comments').then((m) => ({ default: m.CommentsPage })), 'Comments'),
  AuthApp: whenOnline(() => import('./AuthApp').then((m) => ({ default: m.AuthApp })), 'AuthApp'),
  AuthDone: whenOnline(() => import('./AuthDone').then((m) => ({ default: m.AuthDone })), 'AuthDone'),
};
/** What shows in a page's place until its code is here: the outline of the page the address asks for. */
const PageComing = () => <PageLoading path={useLocation().pathname} />;
/** A public page's place while its code comes: the page's own background, not the outline of an app page. */
const PublicComing = () => <div className="min-h-screen bg-canvas-2" role="status" aria-label="Loading" />;
export const Landing = soon(load.Landing, PageComing);
/** Start the landing page's download without drawing it (main.tsx does, beside the page starting). */
export const loadLanding = load.Landing;
export const ApiPage = soon(load.ApiPage, PublicComing);
export const LogInPage = soon(load.LogInPage, PageComing);
export const RemoveMePage = soon(load.RemoveMePage, PageComing);
export const EmailStopPage = soon(load.EmailStopPage, PublicComing);
export const ConnectPage = soon(load.ConnectPage, PageComing);
export const ConnectSendPage = soon(load.ConnectSendPage, PageComing);
export const ExtensionPage = soon(load.ExtensionPage, PageComing);
export const Onboarding = soon(load.Onboarding, PageComing);
export const MapPage = soon(load.MapPage, PageComing);
export const SettingsPage = soon(load.SettingsPage, PageComing);
export const PersonPage = soon(load.PersonPage, PageComing);
export const People = soon(load.People, PageComing);
export const InboxPage = soon(load.InboxPage, PageComing);
export const ChatsPage = soon(load.ChatsPage, PageComing);
export const Discover = soon(load.Discover, PageComing);
export const CompanyPage = soon(load.CompanyPage, PageComing);
export const FriendsPage = soon(load.FriendsPage, PageComing);
export const SendManyPage = soon(load.SendManyPage, PageComing);
export const NotesNew = soon(load.NotesNew, PageComing);
export const RolesPage = soon(load.RolesPage, PageComing);
export const CommentsPage = soon(load.CommentsPage, PageComing);
export const AuthApp = soon(load.AuthApp, PageComing);
export const AuthDone = soon(load.AuthDone, PageComing);

/**
 * The signed-in app (components/AppShellRoot.tsx): the shell with the chat engine behind it, the chat at "/" and the
 * account sync. One download, started when someone starts the demo, opens setup or signs in (or at once on a
 * start-up that finds a student already signed in, main.tsx), never with the landing page.
 */
export const loadApp = whenOnline(() => import('../components/AppShellRoot'), 'AppShellRoot');
/** The app's code is downloaded after the landing page's: meanwhile the page's own background, never a blank screen. */
function AppLoading() {
  return (
    <div className="h-full bg-page flex items-center justify-center" data-testid="app-loading">
      <Spinner />
    </div>
  );
}
export const AppShellRoot = soon(() => loadApp().then((m) => ({ default: m.AppShellRoot })), AppLoading);
export const ChatWithPanel = soon(() => loadApp().then((m) => ({ default: m.ChatWithPanel })), PageComing);
export const AccountSync = soon(() => loadApp().then((m) => ({ default: m.AccountSync })));

let preloaded = false;
/**
 * Once the app is open and idle, the in-app pages download in the background (as Linear and Notion do), so moving
 * between pages never waits on the network. With no connection the next one waits for it. `busy` says an answer is
 * being worked out: each page's code runs on the same thread as the answer, so the pages wait until it is done.
 */
export function preloadPages(busy: () => boolean = () => false): void {
  if (preloaded) return;
  preloaded = true;
  loadOneByOne(
    [
      load.People,
      load.PersonPage,
      load.InboxPage,
      load.Discover,
      load.SettingsPage,
      load.ChatsPage,
      load.CompanyPage,
      load.FriendsPage,
      load.MapPage,
      load.NotesNew,
      load.RolesPage,
      load.CommentsPage,
    ],
    busy,
  );
}

const byAddress: Record<string, () => Promise<unknown>> = {
  people: load.People,
  person: load.PersonPage,
  companies: load.CompanyPage,
  inbox: load.InboxPage,
  chats: load.ChatsPage,
  map: load.MapPage,
  discover: load.Discover,
  friends: load.FriendsPage,
  roles: load.RolesPage,
  comments: load.CommentsPage,
  settings: load.SettingsPage,
};
const asked = new Set<string>();

/**
 * The page behind an address of the app ("/people/p1"), downloaded the moment its link is pointed at or pressed: by
 * the time the press lands the code is here, also in the first seconds after opening when the pages above are not.
 */
export function preloadPage(path: string): void {
  const [, first = '', id] = path.split(/[?#]/)[0]!.split('/');
  const name = first === 'people' && id ? 'person' : first;
  const page = byAddress[name];
  // offline it would only wait, and a failure is the page's own to tell when it is opened
  if (!page || asked.has(name) || isOffline()) return;
  asked.add(name);
  void page().catch(() => asked.delete(name));
}

/** `preloadPage` for every link in the app, by one pair of listeners. Returns a stop function. */
export function preloadPointedAt(): () => void {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const on = (e: Event) => {
    const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
    const href = link?.getAttribute('href');
    if (href?.startsWith(`${base}/`)) preloadPage(href.slice(base.length));
  };
  document.addEventListener('pointerover', on, { passive: true });
  document.addEventListener('pointerdown', on, { passive: true });
  return () => {
    document.removeEventListener('pointerover', on);
    document.removeEventListener('pointerdown', on);
  };
}

const BUSY_RECHECK_MS = 500;
/** Loads the pages in order, one at each idle moment, and none while `busy`. */
export function loadOneByOne(pages: (() => Promise<unknown>)[], busy: () => boolean): void {
  const queue = [...pages];
  const next = () => {
    if (busy()) return void setTimeout(() => idle(next, 2000, 200), BUSY_RECHECK_MS);
    const page = queue.shift();
    if (!page) return;
    page()
      .catch(() => undefined)
      .finally(() => idle(next, 2000, 200));
  };
  idle(next, 2000, 200);
}
/**
 * What shows while a page loads: the outline of that page (its header, then rows, cards or sections in grey), the way
 * Linear, Notion and LinkedIn do, so a click always changes the screen at once and never leaves it blank. It fades in
 * after a beat (`.loading-in`), so a page that is already downloaded shows no flash at all. `path` picks the outline;
 * without it, a generic one.
 */
export function PageLoading({ path = '' }: { path?: string }) {
  const online = useOnline();
  // the page the student asked for comes first: nothing else starts while its outline is up
  useEffect(() => holdOpen(), []);
  if (!online)
    return (
      <div className="loading-in">
        <PageOffline />
      </div>
    );
  const kind =
    /^\/people\/[^/]+/.test(path) || /^\/companies\//.test(path)
      ? 'profile'
      : /^\/(people|chats|inbox|friends)/.test(path)
        ? 'list'
        : /^\/settings/.test(path)
          ? 'settings'
          : 'cards';
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="loading-in"
      data-testid="page-loading"
    >
      {kind === 'profile' ? (
        <div className="flex items-center gap-4 mb-8">
          <Skeleton className="w-16 h-16 rounded-full shrink-0" />
          <div className="flex-1 space-y-2.5">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ) : (
        <div className="mb-8 space-y-2.5">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-3 w-72 max-w-full" />
        </div>
      )}
      {kind === 'list' ? (
        <SkeletonRows rows={8} divided />
      ) : kind === 'settings' ? (
        <div className="space-y-6">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-[var(--radius-card)] border border-line p-5 space-y-3">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-4/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          ))}
        </div>
      ) : (
        <SkeletonCards count={kind === 'profile' ? 2 : 3} />
      )}
    </div>
  );
}
