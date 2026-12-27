// first, and before the imports below are run: it starts the app's download for a browser that opened it last time
import './openFirst';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { fakeEngineRequest } from './chat/testing/flag';
import type { ChatEngine } from './chat/types';
import { handlePreloadError } from './components/ErrorBoundary';
import { db } from './db/schema';
import { installErrorReporting } from './errorReport';
import { framedByAnotherSite, showOpenOrbitLink } from './frameGuard';
import { isAccountMode, isSignedIn, loadSession } from './integrations/orbitApi';
import { loadPrefs } from './integrations/prefs';
import { isKept, keepFiles } from './keepFiles';
import { afterOpen, holdOpen } from './lib/afterOpen';
import { startUsage } from './lib/analytics';
import { appPath, OWN_PAGE, openedApp, rememberApp } from './openFirst';
import { loadApp, loadLanding, preloadPage } from './pages/lazyPages';
import { watchForNewVersion } from './staleTab';
import { readOpening } from './state/session';
import './styles/index.css';
import { inWalkFrame } from './walkFrame';

/** Everything that happens before the first render, and only when Orbit is the page itself (not framed). */
function startup(): void {
  // End-to-end tests drive live changes (someone new, a stage change) through the same database the app reads.
  if (navigator.webdriver) (window as unknown as { __orbitDb: typeof db }).__orbitDb = db;
  // the walkthrough's frame: the page it lies over sees to all of this
  if (inWalkFrame) return;
  // A crash nothing handled is reported to Orbit's server (name, message, top frames, the page's path, the build;
  // src/errorReport.ts), so it is seen by someone
  installErrorReporting();

  // A part of the app this tab loads later was replaced by a deploy since the tab opened: load the new version once
  // (a second miss within a minute is left to the page's own message, so it never loops). Offline, or in the first
  // seconds after the connection came back, a file that did not load is the network, not a deploy: nothing reloads
  // then (the idle preload of the other pages hits this the moment the wifi drops), and a page whose code is
  // missing says it is offline in its place
  window.addEventListener('vite:preloadError', (e) => {
    if (handlePreloadError(e.payload)) e.preventDefault();
  });

  // A tab left open across a deploy loads the new version when the student comes back to it (src/staleTab.ts)
  if (import.meta.env.PROD && !navigator.webdriver) watchForNewVersion();

  // Opening Orbit again takes the app's files from this device (public/sw.js), once this opening is out of the way
  afterOpen(keepFiles);

  // How fast Orbit answers, kept in this browser for Settings, Stop buttons, Speed (lib/speed.ts)
  afterOpen(() => import('./lib/speed').then((m) => m.startSpeed()));

  // How Orbit is used, counted only in a build with a PostHog key (lib/analytics.ts)
  afterOpen(startUsage);
}

// The chat quality bench (plan 28, e2e/chat-live.spec.ts) runs the real model in the real UI: a browser under
// automation that set `window.__ORBIT_ANTHROPIC_KEY__` before the app loaded gets that key saved as the student's own,
// the way Settings would save it. Only under automation; a normal browser never has navigator.webdriver, and the key
// is read once and never written anywhere else.
async function liveKey(): Promise<void> {
  if (!navigator.webdriver) return;
  const g = window as unknown as { __ORBIT_ANTHROPIC_KEY__?: unknown };
  if (typeof g.__ORBIT_ANTHROPIC_KEY__ !== 'string' || !g.__ORBIT_ANTHROPIC_KEY__) return;
  const { writePrefs } = await import('./integrations/prefs');
  // only the chat runs on the model: with drafts on, the demo's playback would write every message through Claude
  writePrefs({
    anthropicApiKey: g.__ORBIT_ANTHROPIC_KEY__,
    llmDailyRequestCap: 500,
    llmDailyTokenCap: 50_000_000,
    llmFeatures: { drafts: false, chat: true },
  });
  delete g.__ORBIT_ANTHROPIC_KEY__;
}

// The chat's scripted engine for the e2e tests: only under automation, only when the first URL asks for it, and
// loaded as its own chunk so a normal visit never downloads it.
async function chatEngine(): Promise<ChatEngine | undefined> {
  const fake = fakeEngineRequest();
  if (!fake) return undefined;
  const { createFakeChatEngine } = await import('./chat/testing/fakeEngine');
  return createFakeChatEngine({ mode: fake.mode });
}

/**
 * What this visit draws first, downloaded while the page starts and waited for before it is drawn, so the start-up
 * splash gives way to the screen itself and not to a spinner first. A student who is already signed in opens straight
 * into the app, whose code is not part of the first download; anyone else at the front door gets the landing page,
 * which is small and is asked for at once (on a first visit the browser has yet to create the database, a second or
 * more on a phone). Log in, setup and the sign-in hand-backs ask for neither. Never an error: a file that cannot be had
 * is left to the page's own message.
 */
function firstScreen(who: Promise<string | undefined>): Promise<unknown> {
  if (inWalkFrame) {
    // asked for while the made-up student is put together
    loadApp().catch(() => undefined);
    return Promise.resolve();
  }
  const path = appPath();
  // with no connection only what this device kept can be had, and waiting for the rest would hold the splash for good
  if (navigator.onLine === false)
    return who
      .then(async (userId) => (userId && (await isKept('AppShellRoot')) ? loadApp() : undefined))
      .catch(() => undefined);
  if (OWN_PAGE.test(path)) return Promise.resolve();
  if (path === '/welcome') return loadLanding().catch(() => undefined);
  // opening the database takes longer than either download needs to begin: the one this browser needed last time is
  // begun at once (the app's was, before this file's imports were run: openFirst.ts), and the other only if that turns
  // out wrong
  const app = openedApp() ? loadApp() : undefined;
  // the page in the address too, beside the shell it opens in
  if (app) preloadPage(path);
  const landing = path === '/' && !app ? loadLanding() : undefined;
  app?.catch(() => undefined);
  landing?.catch(() => undefined);
  return who
    .then((userId): Promise<unknown> | undefined => {
      rememberApp(!!userId);
      if (userId) return app ?? loadApp();
      return path === '/' ? (landing ?? loadLanding()) : undefined;
    })
    .catch(() => undefined);
}

// Local prefs (API key, client id, AI settings) live in IndexedDB; load them before the first render
// so synchronous readers see them.
// Account mode only: the stored Orbit session (its refresh token), and the hooks that queue the student's own changes
// for the server.
async function account(): Promise<void> {
  if (!isAccountMode()) return;
  await loadSession().catch(() => undefined);
  // The sync engine is among the largest parts of the app, and only a student who is already signed in has changes to
  // queue at the start: a visitor who is not does not download it. It watches the tables from the moment sign-in ends
  // (pages/AuthDone.tsx) or the app opens (components/AppShellRoot.tsx).
  if (!isSignedIn()) return;
  // a file that cannot be had does not keep the app from opening: the shell installs them too, before it draws
  await import('./engine/serverSync').then(
    (m) => m.installOutboxHooks(),
    () => undefined,
  );
}

// Clickjacking (src/frameGuard.ts): inside another site's frame Orbit draws one plain link and never starts, so
// nothing in it (Approve, Send) can be clicked through a page laid over it.
if (framedByAnotherSite()) showOpenOrbitLink(document, import.meta.env.BASE_URL);
else {
  // the first drawing comes before anything that waits its turn (lib/afterOpen.ts)
  const drawn = holdOpen();
  startup();
  // who this is, and their own rows, from this browser: the first render then draws the app and not a spinner
  const who = readOpening().catch(() => undefined);
  Promise.all([
    who,
    loadPrefs()
      .catch(() => undefined)
      .then(liveKey),
    chatEngine(),
    account(),
    firstScreen(who),
  ]).then(([, , engine]) => {
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <App chatEngine={engine} />
      </React.StrictMode>,
    );
    // two frames on, it is on screen; a tab opened behind another draws no frames, so there it is a moment
    requestAnimationFrame(() => requestAnimationFrame(drawn));
    setTimeout(drawn, 2000);
  });
}
