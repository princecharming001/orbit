import { lazy } from 'react';
import { PageOffline } from '../components/ErrorBoundary';
import { useOnline, whenOnline } from '../state/useOnline';
import { Skeleton, SkeletonCards, SkeletonRows } from '../ui';

/**
 * The app's pages, each loaded the first time it is shown, so opening Orbit downloads only the shell and the chat.
 * The app's routes and the chat's side panel share these. With no connection a page's code is not asked for: it
 * waits for the connection (PageLoading says so meanwhile) and the page opens by itself when it is back.
 */
const load = {
  Landing: whenOnline(() => import('./Landing').then((m) => ({ default: m.Landing }))),
  LogInPage: whenOnline(() => import('./LogIn').then((m) => ({ default: m.LogInPage }))),
  RemoveMePage: whenOnline(() => import('./RemoveMe').then((m) => ({ default: m.RemoveMePage }))),
  Onboarding: whenOnline(() => import('./Onboarding').then((m) => ({ default: m.Onboarding }))),
  MapPage: whenOnline(() => import('./MapPage').then((m) => ({ default: m.MapPage }))),
  SettingsPage: whenOnline(() => import('./Settings').then((m) => ({ default: m.SettingsPage }))),
  PersonPage: whenOnline(() => import('./Person').then((m) => ({ default: m.PersonPage }))),
  People: whenOnline(() => import('./People').then((m) => ({ default: m.People }))),
  InboxPage: whenOnline(() => import('./Inbox').then((m) => ({ default: m.InboxPage }))),
  ChatsPage: whenOnline(() => import('./Chats').then((m) => ({ default: m.ChatsPage }))),
  Discover: whenOnline(() => import('./Discover').then((m) => ({ default: m.Discover }))),
  CompanyPage: whenOnline(() => import('./Company').then((m) => ({ default: m.CompanyPage }))),
  FriendsPage: whenOnline(() => import('./Friends').then((m) => ({ default: m.FriendsPage }))),
  NotesNew: whenOnline(() => import('./NotesNew').then((m) => ({ default: m.NotesNew }))),
  SendManyPage: whenOnline(() => import('./SendMany').then((m) => ({ default: m.SendManyPage }))),
  RolesPage: whenOnline(() => import('./Roles').then((m) => ({ default: m.RolesPage }))),
  CommentsPage: whenOnline(() => import('./Comments').then((m) => ({ default: m.CommentsPage }))),
  AuthApp: whenOnline(() => import('./AuthApp').then((m) => ({ default: m.AuthApp }))),
  AuthDone: whenOnline(() => import('./AuthDone').then((m) => ({ default: m.AuthDone }))),
};
export const Landing = lazy(load.Landing);
/** Start the landing page's download without drawing it (main.tsx does, beside the page starting). */
export const loadLanding = load.Landing;
export const LogInPage = lazy(load.LogInPage);
export const RemoveMePage = lazy(load.RemoveMePage);
export const Onboarding = lazy(load.Onboarding);
export const MapPage = lazy(load.MapPage);
export const SettingsPage = lazy(load.SettingsPage);
export const PersonPage = lazy(load.PersonPage);
export const People = lazy(load.People);
export const InboxPage = lazy(load.InboxPage);
export const ChatsPage = lazy(load.ChatsPage);
export const Discover = lazy(load.Discover);
export const CompanyPage = lazy(load.CompanyPage);
export const FriendsPage = lazy(load.FriendsPage);
export const SendManyPage = lazy(load.SendManyPage);
export const NotesNew = lazy(load.NotesNew);
export const RolesPage = lazy(load.RolesPage);
export const CommentsPage = lazy(load.CommentsPage);
export const AuthApp = lazy(load.AuthApp);
export const AuthDone = lazy(load.AuthDone);

/**
 * The signed-in app (components/AppShellRoot.tsx): the shell with the chat engine behind it, the chat at "/" and the
 * account sync. One download, started when someone starts the demo, opens setup or signs in (or at once on a
 * start-up that finds a student already signed in, main.tsx), never with the landing page.
 */
export const loadApp = whenOnline(() => import('../components/AppShellRoot'));
export const AppShellRoot = lazy(() => loadApp().then((m) => ({ default: m.AppShellRoot })));
export const ChatWithPanel = lazy(() => loadApp().then((m) => ({ default: m.ChatWithPanel })));
export const AccountSync = lazy(() => loadApp().then((m) => ({ default: m.AccountSync })));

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
const BUSY_RECHECK_MS = 500;
/** Loads the pages in order, one at each idle moment, and none while `busy`. */
export function loadOneByOne(pages: (() => Promise<unknown>)[], busy: () => boolean): void {
  const queue = [...pages];
  const next = () => {
    if (busy()) return void setTimeout(() => idle(next), BUSY_RECHECK_MS);
    const page = queue.shift();
    if (!page) return;
    page()
      .catch(() => undefined)
      .finally(() => idle(next));
  };
  idle(next);
}
function idle(fn: () => void) {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 2000 });
  else setTimeout(fn, 200);
}

/**
 * What shows while a page loads: the outline of that page (its header, then rows, cards or sections in grey), the way
 * Linear, Notion and LinkedIn do, so a click always changes the screen at once and never leaves it blank. It fades in
 * after a beat (`.loading-in`), so a page that is already downloaded shows no flash at all. `path` picks the outline;
 * without it, a generic one.
 */
export function PageLoading({ path = '' }: { path?: string }) {
  const online = useOnline();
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
