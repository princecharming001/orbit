import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ChatEngineOverride } from './chat/engineOverride';
import type { ChatEngine } from './chat/types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MembershipRedirect } from './components/MembershipRedirect';
import { StorageNotice } from './components/StorageNotice';
import { startTour } from './components/tour/startTour';
import { UsageWatch } from './components/UsageWatch';
import { isBrowserOnly } from './engine/ownProfile';
import { isAccountMode } from './integrations/orbitApi';
import { LegacyRedirect } from './legacyRoutes';
import { keepAfterSetup } from './lib/afterSetup';
import {
  AccountSync,
  ApiPage,
  AppShellRoot,
  AuthApp,
  AuthDone,
  ChatsPage,
  ChatWithPanel,
  CommentsPage,
  CompanyPage,
  ConnectPage,
  ConnectSendPage,
  Discover,
  EmailStopPage,
  ExtensionPage,
  FriendsPage,
  InboxPage,
  Landing,
  LogInPage,
  MapPage,
  NotesNew,
  Onboarding,
  People,
  PersonPage,
  RemoveMePage,
  RolesPage,
  SendManyPage,
  SettingsPage,
} from './pages/lazyPages';
import { InShellNotFound, NotFoundPage, STATIC_PAGES, StaticPageRedirect } from './pages/NotFound';
import { onboardingPath } from './pages/onboardingPath';
import { STEP } from './pages/onboardingSteps';
import { RouteTitle } from './RouteTitle';
import { SessionProvider, useSession } from './state/session';
import { useAccount } from './state/useAccount';
import { Spinner, ToastProvider } from './ui';
import { inWalkFrame } from './walkFrame';

const WalkStart = lazy(() => import('./components/walk/WalkStart'));
/** The dev server that shows nothing but the walkthrough. */
const ONLY_WALK = import.meta.env.DEV && import.meta.env.VITE_ORBIT_WALK === '1';

// on the server that only shows the walkthrough, the made-up student has Orbi too, to try once it is over
if (ONLY_WALK) Object.assign(globalThis, { __ORBIT_DEMO_FEATURES__: ['mascot'] });

/**
 * The dev server that opens on the walkthrough and goes on to Orbi's questions, as a made-up student, each load from
 * the start; with ?goals in the address, straight on the questions.
 */
const ONLY_ASK = import.meta.env.DEV && import.meta.env.VITE_ORBIT_ASK === '1' && !inWalkFrame;
const JUST_GOALS = ONLY_ASK && new URLSearchParams(window.location.search).has('goals');
if (ONLY_ASK) {
  Object.assign(globalThis, {
    __ORBIT_DEMO_FEATURES__: ['mascot'],
    __ORBIT_GOALS__: 'on',
    __ORBIT_MORNING__: 'off',
  });
  for (const k of Object.keys(localStorage)) if (k.startsWith('orbit:goal:')) localStorage.removeItem(k);
}
let asked = false;
function AskOnly({ children }: { children: React.ReactNode }) {
  const { loading, userId, setUserId } = useSession();
  useEffect(() => {
    if (!ONLY_ASK || loading) return;
    if (!userId) {
      if (asked) return;
      asked = true;
      return void import('./engine/demo').then(async ({ loadDemo }) =>
        setUserId((await loadDemo({ reset: true })).id),
      );
    }
    if (!JUST_GOALS) {
      // asked again until it is up: in development the first answer goes with the first of two mounts
      const w = setInterval(() => {
        if (document.querySelector('.walk-host')) clearInterval(w);
        else startTour();
      }, 400);
      return () => clearInterval(w);
    }
    // Orbi is pressed for them, once it is there
    const t = setInterval(() => {
      const bot = document.querySelector<HTMLElement>('[data-testid="mascot-button"]');
      if (!bot) return;
      clearInterval(t);
      if (bot.getAttribute('aria-expanded') !== 'true') bot.click();
    }, 300);
    return () => clearInterval(t);
  }, [loading, userId, setUserId]);
  if (ONLY_ASK && (loading || !userId)) return null;
  return <>{children}</>;
}

/** On the server that only shows the walkthrough, every address starts it: nobody meets the landing or log in page. */
function WalkOnly({ children }: { children: React.ReactNode }) {
  const { loading, userId } = useSession();
  const { pathname } = useLocation();
  if (!ONLY_WALK || pathname === '/walkthrough') return <>{children}</>;
  if (loading) return null;
  if (!userId || !sessionStorage.getItem('orbit:walk')) return <Navigate to="/walkthrough" replace />;
  return <>{children}</>;
}

/** The walkthrough's address: where it starts in its own frame, and for a student a way to ask for it. */
function Walkthrough() {
  const here = inWalkFrame || ONLY_WALK;
  const { userId } = useSession();
  useEffect(() => {
    if (!here && userId) startTour();
  }, [here, userId]);
  if (!here) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={null}>
      <WalkStart />
    </Suspense>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const { loading, user, userId } = useSession();
  const loc = useLocation();
  if (loading || (userId && !user))
    return (
      <div className="h-full flex items-center justify-center">
        <Spinner />
      </div>
    );
  if (!userId) return <Navigate to="/" replace state={{ from: loc.pathname }} />;
  // with Orbit accounts, a profile that never signed in goes to the Welcome step, where Google is the way on. Not from
  // Settings: what this browser holds can still be downloaded or deleted there
  if (isAccountMode() && isBrowserOnly(userId) && !/^\/(onboarding|settings)/.test(loc.pathname))
    return <Navigate to={onboardingPath(STEP.welcome)} replace />;
  if (user && !user.onboardingCompletedAt && !loc.pathname.startsWith('/onboarding')) {
    keepAfterSetup(loc.pathname);
    return <Navigate to={onboardingPath(user.onboardingStep)} replace />;
  }
  return <>{children}</>;
}

/**
 * The app's layout route: the shell for someone signed in (with the chat at "/"), the landing page for everyone
 * else at "/". One shell instance serves every page, so moving between the chat and a page never remounts it.
 */
function Home() {
  const { loading, userId } = useSession();
  const loc = useLocation();
  if (loading)
    return (
      <div className="h-full flex items-center justify-center">
        <Spinner />
      </div>
    );
  if (!userId) {
    // a friend's invite opened signed out: kept through sign-in and setup, and opened once setup is done
    keepAfterSetup(loc.pathname);
    return loc.pathname === '/' ? <Landing /> : <Navigate to="/" replace state={{ from: loc.pathname }} />;
  }
  return (
    <Gate>
      <AppShellRoot />
    </Gate>
  );
}

/**
 * An address Orbit has no page for. Someone signed in and set up gets the answer inside the app's shell, so the sidebar
 * and the way back are still there; anyone else gets the bare page (the landing page would be a different answer to
 * the same mistyped address).
 */
function UnknownAddress() {
  const { loading, user, userId } = useSession();
  if (!loading && userId && user?.onboardingCompletedAt)
    return (
      <Routes>
        <Route element={<Home />}>
          <Route path="*" element={<InShellNotFound />} />
        </Route>
      </Routes>
    );
  return <NotFoundPage />;
}

/** Account sync runs only in a build with Orbit accounts and only while signed in: nothing else downloads its code. */
function AccountSyncWhenSignedIn() {
  const account = useAccount();
  if (!account.mode || !account.signedIn) return null;
  return <AccountSync />;
}

/** The boundary around every route, cleared when the student moves to another page. */
function RoutesBoundary({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  return <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>;
}

export function App({ chatEngine }: { chatEngine?: ChatEngine }) {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <SessionProvider>
        <ChatEngineOverride engine={chatEngine}>
          <ToastProvider>
            <AccountSyncWhenSignedIn />
            {/* a paid feature refused for want of a membership (402) opens the pay step */}
            <MembershipRedirect />
            {/* the tab's title follows the page ("People, Orbit") */}
            <RouteTitle />
            {/* the browser ran out of space, or another tab changed the database: said plainly, with Reload */}
            <StorageNotice />
            {/* who is here and which page is open, for the usage count (off without a PostHog key) */}
            <UsageWatch />
            <RoutesBoundary>
              <AskOnly>
                <WalkOnly>
                  <Routes>
                    {/* the landing page stays reachable for someone signed in (a bookmark, the demo's way back) */}
                    <Route path="/welcome" element={<Landing />} />
                    {/* public: using Orbit from Claude, another assistant or a program */}
                    <Route path="/api" element={<ApiPage />} />
                    <Route path="/walkthrough" element={<Walkthrough />} />
                    {/* Log in: Google with Orbit accounts, the profiles saved in this browser without them */}
                    <Route path="/login" element={<LogInPage />} />
                    {/* the plain HTML pages next to the app, written without the slash at the end */}
                    {STATIC_PAGES.map((page) => (
                      <Route key={page} path={`/${page}`} element={<StaticPageRedirect page={page} />} />
                    ))}
                    {/* public: anyone can ask Orbit never to research them (docs/plan/20 §5) */}
                    <Route path="/remove-me" element={<RemoveMePage />} />
                    {/* Unsubscribe in the email about inviting friends */}
                    <Route path="/email/stop" element={<EmailStopPage />} />
                    {/* an assistant asks to use this student's Orbit, and messages it wrote wait for a press */}
                    <Route path="/connect" element={<ConnectPage />} />
                    <Route path="/connect/send/:id" element={<ConnectSendPage />} />
                    {/* Orbit's Chrome extension asks to sign in (core extension/api.ts CONNECT_PATH) */}
                    <Route path="/extension" element={<ExtensionPage />} />
                    {/* Google sign-in comes back here in account mode (orbit-api redirects with #code or #error) */}
                    <Route path="/auth/done" element={<AuthDone />} />
                    <Route path="/auth/app" element={<AuthApp />} />
                    <Route
                      path="/onboarding/:step"
                      element={
                        <Gate>
                          <Onboarding />
                        </Gate>
                      }
                    />
                    <Route element={<Home />}>
                      <Route index element={<ChatWithPanel />} />
                      {/* Today's cards are in Drafts and its brief in the chat; the Pipeline is the People board */}
                      <Route path="/today" element={<LegacyRedirect />} />
                      <Route path="/pipeline" element={<LegacyRedirect />} />
                      <Route path="/people" element={<People />} />
                      <Route path="/people/:id" element={<PersonPage />} />
                      <Route path="/companies/:id" element={<CompanyPage />} />
                      <Route path="/map" element={<MapPage />} />
                      <Route path="/discover" element={<Discover />} />
                      {/* plan 44: roles that fit, behind the owner's feature switch (the page says so when it is off) */}
                      <Route path="/roles" element={<RolesPage />} />
                      {/* plan 46: comments on hiring posts, the owner's alone until it is launched */}
                      <Route path="/comments" element={<CommentsPage />} />
                      {/* plan 29 Part A: friends pool their networks; a join link lands here with its code */}
                      <Route path="/friends" element={<FriendsPage />} />
                      <Route path="/friends/join/:code" element={<FriendsPage />} />
                      <Route path="/inbox" element={<InboxPage />} />
                      <Route path="/chats" element={<ChatsPage />} />
                      {/* the nav calls this page Drafts: a typed or bookmarked /drafts lands there too */}
                      <Route path="/drafts" element={<Navigate to="/inbox" replace />} />
                      <Route path="/notes/new" element={<NotesNew />} />
                      {/* plan 38: many people, one review, one press */}
                      <Route path="/send" element={<SendManyPage />} />
                      <Route path="/settings" element={<SettingsPage />} />
                      <Route path="/settings/:section" element={<SettingsPage />} />
                    </Route>
                    {/* an address Orbit has no page for says so, instead of showing some other page */}
                    <Route path="*" element={<UnknownAddress />} />
                  </Routes>
                </WalkOnly>
              </AskOnly>
            </RoutesBoundary>
          </ToastProvider>
        </ChatEngineOverride>
      </SessionProvider>
    </BrowserRouter>
  );
}
