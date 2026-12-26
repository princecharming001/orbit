import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Gauge, HardDrive, Minus, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isStaleChunk, reloadOnce } from '../components/ErrorBoundary';
import { Logo } from '../components/Logo';
import { CalendarIcon, GmailIcon, LinkedInIcon } from '../components/landing/AppIcons';
import { FadeImg } from '../components/landing/FadeImg';
import { FeatureReel } from '../components/landing/FeatureReel';
import { Hero } from '../components/landing/Hero';
import { prefersReducedMotion } from '../components/landing/motion';
import { PlacesToMeet } from '../components/landing/PlacesToMeet';
import { BoardPreview, DraftsPreview, Point, PrepShowcase, Stage } from '../components/landing/Showcase';
import { Superconnectors } from '../components/landing/Superconnectors';
import { TrustedBy } from '../components/landing/TrustedBy';
import { db } from '../db/schema';
import { noteStorageError } from '../db/storageHealth';
import { demoFace } from '../engine/demoFaces';
import { DEMO_USER_ID, demoResetPrompt } from '../engine/demoUser';
import { savedProfiles } from '../engine/savedProfiles';
import { startGoogleSignIn } from '../integrations/orbitApi';
import { envGoogleClientId } from '../integrations/prefs';
import { useSession } from '../state/session';
import { useAccount } from '../state/useAccount';
import { isOffline, whenOnline } from '../state/useOnline';
import { Avatar, Button, Chip, cx, Modal, Spinner, useToast } from '../ui';
import { connectText, faqItems, type PromiseKey, privacyLine, promises } from './landingCopy';
import { loadApp } from './lazyPages';
import { onboardingPath } from './onboardingPath';

// the interactive map draws on a canvas with the app's map engine: loaded after the page itself (and, with no
// connection, once there is one)
const NetworkDemo = lazy(whenOnline(() => import('../components/landing/NetworkDemo')));

// Nothing the demo, setup or the app itself need is downloaded with this page (a visitor who only reads it never pays
// for the engine): each is fetched by `import()` the first time it is wanted, and on a good connection a little
// ahead of that (`warm`, below)
const loadDemoEngine = () => import('../engine/demo');
const loadAccountEngine = () => import('../engine/account');

/** Fetch the code the demo and setup will ask for, so pressing the button finds it already here. Safe to call often. */
function warm(): void {
  void loadApp().catch(() => undefined);
  void loadDemoEngine().catch(() => undefined);
  void loadAccountEngine().catch(() => undefined);
}

/** Made-up faces beside the closing line. */
const FOOTER_FACES = ['Maya', 'Omar', 'Sofia', 'Theo'];

const HEADER_LINKS: [href: string, name: string][] = [
  ['#how', 'How it works'],
  ['#map', 'The map'],
  ['#faq', 'FAQ'],
];

export function Landing() {
  const nav = useNavigate();
  const account = useAccount();
  const { loading, userId, setUserId } = useSession();
  // The stored profile for the current session (null when there is none). Until it is known the page shows no
  // buttons: a click in that window would load the demo over real data without asking. The answer carries the id it
  // was read for, because a live query keeps returning its previous answer (the "no user" read made while the session
  // was loading) for a render after its key changes.
  const stored = useLiveQuery<{ for: string | undefined; user: User | null }>(
    async () => ({ for: userId, user: userId ? ((await db.users.get(userId)) ?? null) : null }),
    [userId],
  );
  // the profiles saved in this browser (after a Log out there is one, and "Get started" must not quietly make a second)
  const saved = useLiveQuery(() => savedProfiles(DEMO_USER_ID), []);
  const resolving = loading || !stored || stored.for !== userId || saved === undefined;
  const user = resolving ? undefined : (stored?.user ?? undefined);
  const [askingNew, setAskingNew] = useState(false);
  // what loading the demo would discard, asked in the app's own dialog before it goes ahead
  const [askingDemo, setAskingDemo] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const wide = useWide();
  const [menu, setMenu] = useState(false);
  // what the hero's search box asked for, handed to the map (the count makes the same words twice a new search)
  const [ask, setAsk] = useState<{ text: string; n: number } | undefined>();
  const toast = useToast();
  // A visitor who stays on the page (not one who leaves within seconds) on a connection that is not slow or metered has
  // the code behind the buttons downloaded in the background, once the browser is idle, so the demo and setup open
  // quickly; otherwise it waits for a press (or the pointer arriving on a button).
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (c?.saveData || (c?.effectiveType && c.effectiveType !== '4g')) return;
    const w = window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const t = setTimeout(
      () => (w.requestIdleCallback ? w.requestIdleCallback(warm, { timeout: 4000 }) : warm()),
      6000,
    );
    return () => clearTimeout(t);
  }, []);
  /**
   * Run a press's first step, the download of the engine. If it cannot be had (no connection, or a deploy replaced the
   * file since this page opened) the pill clears at once and the student is told, never left on "Preparing demo": a
   * deploy loads the new page once.
   */
  const withEngine = async <T,>(load: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await load();
    } catch (e) {
      setBusy(undefined);
      if (isStaleChunk(e) && reloadOnce()) return undefined;
      toast.push({
        text: isOffline()
          ? "You're offline. Try again when you're back online."
          : "That didn't load. Check your connection and try again.",
        tone: 'bad',
      });
      return undefined;
    }
  };
  // the page promises only what this build does: Gmail and Calendar only when this build can connect them
  const google = !!envGoogleClientId();
  const onboarded = !!(userId && user?.onboardingCompletedAt);
  const midSetup = !!(userId && user && !user.onboardingCompletedAt);
  const isDemo = user?.id === DEMO_USER_ID;
  const demo = async (opts: { confirmed?: boolean } = {}) => {
    if (resolving) return;
    if (isDemo && onboarded) return nav('/');
    // Never wipe what someone has already set up without saying so.
    const prompt = demoResetPrompt(user);
    if (prompt && !opts.confirmed) return setAskingDemo(prompt);
    setAskingDemo(undefined);
    setBusy('Preparing demo…');
    // the app's own code downloads while the demo is built, so it is here when the demo opens
    void loadApp().catch(() => undefined);
    const engine = await withEngine(loadDemoEngine);
    if (!engine) return;
    let saved: Promise<void> | undefined;
    const u = await engine.loadDemo({
      reset: true,
      onProgress: (m) => setBusy(`${m}…`),
      onSaving: (write) => {
        // no room on this device: said once in plain words (db/storageHealth.ts), and the demo works until it is closed
        saved = write.catch((e) => void noteStorageError(e));
      },
    });
    // The end-to-end tests save the demo here, as it was just built and before the app opens on it, and put that copy
    // back in later tests instead of building it again (e2e/demoSnapshot.ts). Only under automation.
    if (navigator.webdriver) {
      const w = window as unknown as {
        __orbitDemoBuilt?: () => Promise<void>;
        __orbitDemoSaved?: Promise<void>;
      };
      w.__orbitDemoSaved = saved;
      if (w.__orbitDemoBuilt) await saved;
      await w.__orbitDemoBuilt?.();
    }
    await setUserId(u.id);
    nav('/');
  };
  const start = async (opts: { fresh?: boolean } = {}) => {
    if (resolving) return;
    // the demo holds nothing of the student's: their own setup replaces it
    if (isDemo) {
      setBusy('Clearing the demo…');
      const engine = await withEngine(loadAccountEngine);
      if (!engine) return;
      const u = await engine.leaveDemoForOwnSetup();
      await setUserId(u.id);
      nav(onboardingPath(2), { replace: true });
      return;
    }
    // An existing user continues where they are; only a first visit creates a new local profile.
    if (onboarded) return nav('/');
    if (midSetup && user) return nav(onboardingPath(user.onboardingStep));
    // Logged out of a profile saved in this browser: say so before a second, empty one is made
    if (!opts.fresh && !account.mode && !userId && saved?.length) return setAskingNew(true);
    setAskingNew(false);
    setBusy('Creating your space…');
    const engine = await withEngine(loadAccountEngine);
    if (!engine) return;
    const u = await engine.createLocalUser();
    await setUserId(u.id);
    nav(onboardingPath(2), { replace: true });
  };
  const startLabel = isDemo
    ? 'Set up Orbit for me'
    : onboarded
      ? 'Open Orbit'
      : midSetup
        ? 'Continue setup'
        : 'Get started';
  // Log in is offered to a visitor of a build with accounts, and to someone with a profile saved in this browser
  const logInAction =
    account.mode && !account.signedIn
      ? () => startGoogleSignIn()
      : !account.mode && (!userId || isDemo) && saved?.length
        ? () => nav('/login')
        : undefined;
  const logIn = logInAction ? (
    <QuietButton onClick={logInAction} disabled={!!busy} testId="landing-login">
      Log in
    </QuietButton>
  ) : null;
  // a search from the hero, or a card's button, is answered by the sample map further down
  const search = (text: string) => {
    setAsk((a) => ({ text, n: (a?.n ?? 0) + 1 }));
    document
      .getElementById('try-map')
      ?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  return (
    <div className="min-h-full bg-white text-ink selection:bg-ink selection:text-white [&_*]:selection:bg-ink [&_*]:selection:text-white">
      {busy && (
        // whichever button was pressed, the progress shows where the student is looking
        <div
          className="fixed bottom-6 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-50 flex items-center justify-center gap-2 rounded-full bg-ink text-white px-4 py-2.5 text-[13px] shadow-[0_8px_30px_rgba(0,0,0,0.18)]"
          role="status"
          data-testid="landing-progress"
        >
          <Spinner className="border-white/30 border-t-white" /> {busy}
        </div>
      )}
      {/* after Log out: the profile saved in this browser is the one way back; a new, empty one is a choice */}
      <Modal open={askingNew} onClose={() => setAskingNew(false)} title="You already have a profile here">
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="landing-saved-ask">
          <p>
            {saved?.[0]?.fullName || 'Your profile'} is saved in this browser, with everything in it. Log in
            to pick up where you left off, or start a new, empty profile.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="primary" onClick={() => nav('/login')} data-testid="landing-saved-login">
              Log in
            </Button>
            <Button
              onClick={() => void start({ fresh: true })}
              disabled={!!busy}
              data-testid="landing-saved-new"
            >
              Start a new profile
            </Button>
          </div>
        </div>
      </Modal>
      {/* Try the demo over a profile with something in it: said in the app's own dialog, never a browser's */}
      <Modal
        open={!!askingDemo}
        onClose={() => setAskingDemo(undefined)}
        title={
          user?.onboardingCompletedAt ? 'Replace your data with the demo?' : 'Leave your setup for the demo?'
        }
      >
        <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="landing-demo-ask">
          <p>{askingDemo?.replace(/ Continue\?$/, '')}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              variant="danger"
              onClick={() => void demo({ confirmed: true })}
              data-testid="landing-demo-confirm"
            >
              Load the demo
            </Button>
            <Button onClick={() => setAskingDemo(undefined)} data-testid="landing-demo-cancel">
              {midSetup ? 'Continue setup' : 'Keep my data'}
            </Button>
          </div>
        </div>
      </Modal>
      <header className="sticky top-0 z-40 h-[68px] lg:h-[92px]">
        {/* the page fades out under the bar instead of being cut by a line */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-canvas-2 from-35% to-canvas-2/0 lg:h-[168px]"
          aria-hidden
        />
        <div className="relative flex h-full items-center gap-3 px-4 text-[15px] font-medium tracking-[-0.01875em] lg:gap-5 lg:px-7">
          {wide && (
            <>
              <a
                href="#top"
                className="inline-flex h-8 w-8 items-center justify-center"
                aria-label="Orbit"
                onPointerEnter={(e) => goRound(e.currentTarget)}
              >
                <Logo size={28} />
              </a>
              <nav className="flex items-center gap-6 text-ink-3" aria-label="Page">
                {HEADER_LINKS.map(([href, name]) => (
                  <a key={href} className="transition-colors hover:text-ink" href={href}>
                    {name}
                  </a>
                ))}
              </nav>
            </>
          )}
          <a
            href="#top"
            className="text-[21px] leading-none font-semibold tracking-[-0.045em] text-ink lg:absolute lg:left-1/2 lg:-translate-x-1/2 lg:text-[23px]"
          >
            ORBIT
          </a>
          {/* a phone's bar keeps logging in and the next step: the rest is in the hero and the menu */}
          <div className="ml-auto flex items-center lg:gap-1" data-testid="landing-actions">
            {resolving ? null : isDemo && onboarded ? (
              <>
                {wide && <QuietButton onClick={() => nav('/')}>Back to the demo</QuietButton>}
                {wide && logIn}
                <PillButton onClick={() => void start()} disabled={!!busy}>
                  Set up Orbit for me
                </PillButton>
              </>
            ) : onboarded ? (
              <PillButton onClick={() => nav('/')}>Open Orbit</PillButton>
            ) : (
              <>
                {logIn}
                {wide && !midSetup && (
                  <QuietButton onClick={() => void demo()} disabled={!!busy}>
                    Try the demo
                  </QuietButton>
                )}
                <PillButton onClick={() => void start()} onWarm={warm} disabled={!!busy}>
                  {startLabel}
                </PillButton>
              </>
            )}
          </div>
          {!wide && (
            <button
              type="button"
              className="-mr-2 inline-flex h-11 w-9 items-center justify-center text-ink"
              aria-label={menu ? 'Close menu' : 'Open menu'}
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
              data-testid="landing-menu"
            >
              <span className="relative h-2 w-4" aria-hidden>
                {/* two lines that cross into a close mark */}
                {[0, 1].map((k) => (
                  <span
                    key={k}
                    className={cx(
                      'absolute left-0 h-[1.5px] w-4 rounded-full bg-current transition-[top,rotate] duration-200',
                      menu ? cx('top-[3px]', k ? '-rotate-45' : 'rotate-45') : k ? 'top-1.5' : 'top-0',
                    )}
                  />
                ))}
              </span>
            </button>
          )}
        </div>
        {!wide && menu && (
          <nav
            className="fade-up absolute inset-x-3 top-[68px] flex flex-col items-start rounded-[20px] bg-white p-2 text-[17px] font-medium tracking-[-0.02em] shadow-[0_20px_60px_-10px_rgba(0,0,0,0.2)]"
            aria-label="Menu"
          >
            {HEADER_LINKS.map(([href, name]) => (
              <a key={href} className="w-full px-4 py-3" href={href} onClick={() => setMenu(false)}>
                {name}
              </a>
            ))}
            {!resolving && onboarded && isDemo && logIn}
          </nav>
        )}
      </header>

      <div id="top" className="-mt-[68px] bg-canvas-2 pt-[68px] lg:-mt-[92px] lg:pt-[92px]">
        <Hero
          onSearch={search}
          onJoin={() => void start()}
          cta={
            resolving ? (
              <Spinner />
            ) : (
              <>
                <PillButton big onClick={() => void start()} onWarm={warm} disabled={!!busy}>
                  {startLabel}
                </PillButton>
                {/* a wide screen has this one in the bar above */}
                {wide ? null : isDemo && onboarded ? (
                  <QuietButton onClick={() => nav('/')}>Back to the demo</QuietButton>
                ) : onboarded ? null : (
                  <QuietButton onClick={() => void demo()} disabled={!!busy}>
                    Try the demo
                  </QuietButton>
                )}
              </>
            )
          }
          note={
            isDemo && onboarded
              ? "You are in the demo, with a made-up student's data. Setting up your own clears it."
              : onboarded
                ? `Your data on this browser belongs to ${user?.fullName || 'your profile'}. To try the demo instead, use Reset to demo in Settings under Data & privacy.`
                : undefined
          }
        />
      </div>

      <FeatureReel google={google} />
      <PlacesToMeet onPick={search} />
      <TrustedBy />
      <Superconnectors onPick={search} />

      <div className="mx-auto max-w-[1440px]">
        <HowItWorks google={google} />

        <div id="features" className="scroll-mt-16">
          <Feature
            id="map"
            title="See who can get you in, before you write a word."
            points={[
              'Everyone you know, ranked by how well they fit your goals and how easy they are to reach.',
              'The warmest route to anyone, through people you already know, with a score for every hop.',
              'Try it below on a sample network: type a company or a person.',
            ]}
          >
            <div id="try-map" className="scroll-mt-20 lg:scroll-mt-24">
              <Suspense
                fallback={
                  <div className="h-[600px] rounded-[20px] border border-line bg-canvas motion-safe:animate-pulse" />
                }
              >
                <NetworkDemo ask={ask} />
              </Suspense>
            </div>
          </Feature>

          <Feature
            title="Every message drafted in your voice. Sent only when you say."
            points={[
              'Each draft starts from what you know about them: a post, a shared school, what they said last time.',
              'Thank-yous, follow-ups and times to meet are waiting for you each morning, most urgent first.',
              'You read it, change what you like and send it yourself.',
            ]}
          >
            <Stage testId="lp-stage-drafts">
              <div className="p-3 sm:p-8 lg:p-12">
                <DraftsPreview />
              </div>
            </Stage>
          </Feature>

          <Feature
            title="Every chat on one board, each with its next step."
            points={[
              'Replies move a chat along by themselves: replied, scheduling, scheduled.',
              'A chat that goes quiet is flagged, with one short follow-up ready.',
              'After a call, the thank-you is drafted and the next nudge is on the calendar.',
            ]}
          >
            <Stage testId="lp-stage-board">
              <div className="p-3 sm:p-8 lg:p-10">
                <BoardPreview />
              </div>
            </Stage>
          </Feature>

          <Feature
            title="Walk into every call ready."
            points={[
              'A short deck for the minute before a call: who they are, what you share, where you left off.',
              'Your 30-second intro, openers and three questions worth asking.',
              'Deep research on a person when you want more, with every claim linked to its source.',
            ]}
          >
            <Stage testId="lp-stage-prep" interactive>
              <div className="p-4 sm:p-10 lg:p-14">
                <PrepShowcase />
              </div>
            </Stage>
          </Feature>
        </div>

        <section id="privacy" className="scroll-mt-10 px-4 pt-24 lg:px-8 lg:pt-32">
          <Reveal>
            <div className="grid lg:grid-cols-2 gap-6 lg:gap-12 items-end">
              <div>
                <h2 className="text-balance text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px] max-w-[560px]">
                  You stay in charge of every word.
                </h2>
              </div>
              <p className="text-[15px] md:text-[16px] leading-[1.6] text-ink-3 max-w-[520px]">
                {privacyLine(google)}
              </p>
            </div>
          </Reveal>
          <Reveal delay={80}>
            <div
              className="mt-10 grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-4"
              data-testid="lp-promises"
            >
              {promises(google).map(({ key, title, text }) => {
                const Icon = PROMISE_ICONS[key];
                return (
                  <div key={title} className="border-t border-line pt-5" data-testid="lp-promise">
                    <Icon size={22} strokeWidth={1.75} aria-hidden />
                    <h3 className="mt-6 text-[20px] leading-[1.2] font-medium tracking-[-0.03em]">{title}</h3>
                    <p className="mt-2 text-[15px] leading-[1.45] tracking-[-0.015em] text-ink-3">{text}</p>
                  </div>
                );
              })}
            </div>
          </Reveal>
        </section>

        <section
          id="faq"
          className="grid scroll-mt-10 gap-10 px-4 py-24 md:grid-cols-[1fr_1.3fr] lg:px-8 lg:py-32"
        >
          <Reveal>
            <h2 className="text-balance text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px] max-w-[420px]">
              What students ask before starting.
            </h2>
          </Reveal>
          <Reveal delay={80}>
            <Faq items={faqItems(google)} />
          </Reveal>
        </section>
      </div>

      <footer className="bg-canvas-2 px-4 py-16 lg:px-[72px] lg:py-20">
        <div className="flex flex-wrap items-end justify-between gap-x-20 gap-y-12">
          <div>
            <h2 className="text-[48px] leading-none font-bold tracking-[-0.04em] text-ink lg:text-[72px]">
              Meet who’s
              <br />
              <span className="flex items-center gap-[0.25em]">
                next
                <span className="flex" aria-hidden data-testid="footer-faces">
                  {FOOTER_FACES.map((f, k) => (
                    <span
                      key={f}
                      className={cx(
                        'h-[0.889em] w-[0.889em] overflow-hidden rounded-[0.222em] border border-white bg-[#eceae7] transition-[translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1',
                        k > 0 && '-ml-[0.3em]',
                        k % 2 ? 'rotate-6' : '-rotate-6',
                      )}
                    >
                      <FadeImg
                        src={demoFace(f)}
                        wait={k * 80}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    </span>
                  ))}
                </span>
              </span>
            </h2>
            <div className="mt-8 flex min-h-14 flex-wrap gap-4">
              {resolving ? null : (
                <>
                  <PillButton big wide onClick={() => void start()} onWarm={warm} disabled={!!busy}>
                    {startLabel}
                  </PillButton>
                  {logInAction && !(onboarded && !isDemo) ? (
                    <PillButton big wide grey onClick={logInAction} disabled={!!busy}>
                      Log in
                    </PillButton>
                  ) : onboarded ? null : (
                    <PillButton big wide grey onClick={() => void demo()} disabled={!!busy}>
                      Try the demo
                    </PillButton>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="flex gap-16 text-[20px] leading-[23px] font-medium tracking-[-0.02em]">
            <nav className="flex flex-col items-start gap-6" aria-label="Product">
              <h3 className="mb-5 tracking-[-0.04em] text-ink-3">Product</h3>
              <a className="hover:opacity-60" href="#how">
                How it works
              </a>
              <a className="hover:opacity-60" href="#map">
                The map
              </a>
              <a className="hover:opacity-60" href="#features">
                Features
              </a>
              <a className="hover:opacity-60" href="#faq">
                FAQ
              </a>
            </nav>
            <nav className="flex flex-col items-start gap-6" aria-label="Footer">
              <h3 className="mb-5 tracking-[-0.04em] text-ink-3">Info</h3>
              {/* static pages (public/about, public/privacy, public/terms), so Google and anyone else can read them */}
              <a
                className="hover:opacity-60"
                href={`${import.meta.env.BASE_URL}about/`}
                data-testid="landing-about"
              >
                About
              </a>
              <a className="hover:opacity-60" href={`${import.meta.env.BASE_URL}terms/`}>
                Terms
              </a>
              <a
                className="hover:opacity-60"
                href={`${import.meta.env.BASE_URL}privacy/`}
                data-testid="landing-privacy-policy"
              >
                Privacy
              </a>
              <Link className="hover:opacity-60" to="/remove-me" data-testid="landing-remove-me">
                Remove me
              </Link>
            </nav>
          </div>
        </div>
        {/* every face on this page is made up (public/demo-faces): there is nobody to credit */}
      </footer>
    </div>
  );
}

/** True on a screen wide enough for the whole bar; a phone gets the short one. Where it cannot be asked, wide. */
function useWide(): boolean {
  const query = '(min-width: 1024px)';
  const [wide, setWide] = useState(
    () => typeof window.matchMedia !== 'function' || window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

/** The round button of the bar, the hero and the footer: black, or grey for the second choice. */
function PillButton({
  big,
  wide,
  grey,
  onClick,
  onWarm,
  disabled,
  children,
}: {
  big?: boolean;
  wide?: boolean;
  grey?: boolean;
  onClick: () => void;
  onWarm?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={onWarm}
      onFocus={onWarm}
      disabled={disabled}
      className={cx(
        'inline-flex items-center justify-center rounded-full whitespace-nowrap transition-[background-color,transform] active:scale-[0.98] disabled:opacity-60',
        grey ? 'bg-[#e6e5e3] text-ink hover:bg-[#dcdbd8]' : 'bg-ink text-white hover:bg-[#2a2a2a]',
        big
          ? 'h-14 px-7 text-[16px] font-semibold tracking-[-0.02em]'
          : 'h-10 px-4 text-[14px] font-medium lg:h-12 lg:px-6 lg:text-[15px]',
        wide && 'min-w-[140px]',
      )}
    >
      {children}
    </button>
  );
}

/** Sends the moon on Orbit's mark once round its orbit. The numbers are the ellipse Logo draws. */
function goRound(link: HTMLElement) {
  const moon = link.querySelector('circle:last-of-type');
  if (!moon || typeof moon.animate !== 'function' || prefersReducedMotion()) return;
  if (moon.getAnimations().some((a) => a.playState === 'running')) return;
  const at = (turn: number) => {
    const a = turn - 0.698;
    const x = 13 * Math.cos(a);
    const y = 6.2 * Math.sin(a);
    return [0.906 * x + 0.423 * y, -0.423 * x + 0.906 * y] as const;
  };
  const [x0, y0] = at(0);
  const steps = Array.from({ length: 37 }, (_, i) => {
    const [x, y] = at((i / 36) * 2 * Math.PI);
    return { transform: `translate(${(x - x0).toFixed(2)}px, ${(y - y0).toFixed(2)}px)` };
  });
  moon.animate(steps, { duration: 1100, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' });
}

/** The plain-word button beside it. */
function QuietButton({
  onClick,
  disabled,
  testId,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className="inline-flex h-11 items-center justify-center rounded-full px-4 text-[15px] font-medium whitespace-nowrap text-ink-3 transition-colors hover:text-ink disabled:opacity-60 lg:h-12 lg:px-5"
    >
      {children}
    </button>
  );
}

/** Fades content up the first time it scrolls into view; reduced motion and old browsers show it at once. */
function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setShown(true);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true);
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={cx('reveal', shown && 'is-in', className)}
      style={{ transitionDelay: shown ? `${delay}ms` : undefined }}
    >
      {children}
    </div>
  );
}

function Faq({ items }: { items: [string, string][] }) {
  const [open, setOpen] = useState(0);
  return (
    <div className="border-t border-line">
      {items.map(([q, a], i) => {
        const on = open === i;
        return (
          <div key={q} className="border-b border-line">
            <button
              type="button"
              onClick={() => setOpen(on ? -1 : i)}
              aria-expanded={on}
              className="w-full py-5 flex items-center justify-between gap-4 text-left text-[16px] md:text-[17px] tracking-[-0.01em] focus-visible:outline-none focus-visible:underline"
            >
              {q}
              <span className="w-6 h-6 rounded-full border border-line inline-flex items-center justify-center shrink-0 text-ink-2">
                {on ? <Minus size={12} /> : <Plus size={12} />}
              </span>
            </button>
            <div
              className={cx(
                'grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]',
                on ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
              )}
            >
              <p className="overflow-hidden text-[14.5px] leading-relaxed text-ink-3 pr-10">
                <span className="block pb-5">{a}</span>
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** One feature: its number and title on the left, what it does on the right, and the product itself below. */
function Feature({
  id,
  title,
  points,
  children,
}: {
  id?: string;
  title: string;
  points: string[];
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-10 px-4 pt-24 lg:px-8 lg:pt-32">
      <Reveal>
        <div className="grid lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] gap-6 lg:gap-16 items-start">
          <div>
            <h2 className="text-balance text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px] max-w-[640px]">
              {title}
            </h2>
          </div>
          <ul className="max-w-[520px] space-y-3 lg:pt-2">
            {points.map((p) => (
              <Point key={p}>{p}</Point>
            ))}
          </ul>
        </div>
      </Reveal>
      <Reveal delay={100} className="mt-8 md:mt-10">
        {children}
      </Reveal>
    </section>
  );
}

/** The quiet panel each step's picture sits in, all the same height so the four line up. */
function StepPanel({ children }: { children: ReactNode }) {
  return <div className="flex w-full flex-col justify-center">{children}</div>;
}

/** The four steps, from LinkedIn to a booked call, each with a small piece of the product. */
function HowItWorks({ google }: { google: boolean }) {
  const sources: { name: string; icon: ReactNode }[] = google
    ? [
        { name: 'LinkedIn', icon: <LinkedInIcon /> },
        { name: 'Gmail', icon: <GmailIcon /> },
        { name: 'Calendar', icon: <CalendarIcon /> },
      ]
    : [{ name: 'LinkedIn', icon: <LinkedInIcon /> }];
  const steps: { title: string; text: string; visual: ReactNode }[] = [
    {
      title: 'Connect',
      text: connectText(google),
      visual: (
        <StepPanel>
          <ul className="space-y-1.5">
            {sources.map((s) => (
              <li key={s.name} className="flex items-center gap-2.5 text-[12.5px]">
                <span className="w-7 h-7 rounded-[8px] border border-line bg-white inline-flex items-center justify-center shrink-0">
                  {s.icon}
                </span>
                <span className="flex-1 text-ink">{s.name}</span>
                <span className="inline-flex items-center gap-1 text-[11.5px] text-good">
                  <Check size={12} strokeWidth={2.5} aria-hidden /> Connected
                </span>
              </li>
            ))}
          </ul>
        </StepPanel>
      ),
    },
    {
      title: 'Find the way in',
      text: 'See who is worth a coffee chat and the warmest route to them, scored, through people you already know.',
      visual: (
        <StepPanel>
          {/* one line: you, the person who can introduce you, them; the score under it */}
          <div className="flex items-center justify-center gap-2">
            <span className="w-8 h-8 rounded-full bg-ink text-white inline-flex items-center justify-center text-[10.5px] font-medium shrink-0">
              You
            </span>
            <span className="flow-line w-9" aria-hidden />
            <Avatar name="Daniel Okafor" src={demoFace('Daniel')} size={32} />
            <span className="flow-line w-9" style={{ ['--flow-delay' as string]: '1.4s' }} aria-hidden />
            <Avatar name="Maya Chen" src={demoFace('Maya')} size={32} />
          </div>
          <div className="mt-5 flex items-center justify-center gap-2 text-[12px]">
            <span className="text-ink-3">Via Daniel</span>
            <Chip tone="good" className="h-[20px] text-[11px]">
              Strong · 74
            </Chip>
          </div>
        </StepPanel>
      ),
    },
    {
      title: 'Write and approve',
      text: 'Every message drafted in your voice from what you know. Nothing goes out until you approve it.',
      visual: (
        <StepPanel>
          <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
            <Avatar name="Maya Chen" src={demoFace('Maya')} size={18} />
            To Maya Chen
          </div>
          <p className="mt-1.5 text-[12px] leading-[1.45] text-ink-2 line-clamp-2">
            Thanks for Friday, and for the tip on telling one project story.
          </p>
          <div className="mt-2 flex justify-end gap-1.5">
            <span className="h-6 px-2.5 rounded-full border border-line bg-canvas inline-flex items-center text-[11px] text-ink-2">
              Edit
            </span>
            <span className="h-6 px-2.5 rounded-full bg-accent text-white inline-flex items-center text-[11px] font-medium">
              Approve
            </span>
          </div>
        </StepPanel>
      ),
    },
    {
      title: 'Prep and follow up',
      text: 'A prep deck before each call, the thank-you after it, and a nudge when a chat goes quiet.',
      visual: (
        <StepPanel>
          <ol className="relative space-y-1.5 text-[12px]">
            <span className="absolute left-[5px] top-2 bottom-2 w-px bg-line" aria-hidden />
            {[
              { when: 'Tue 1:55', what: 'Prep deck ready', tone: 'var(--color-accent)' },
              { when: 'Tue 2:00', what: 'Chat with Maya', tone: 'var(--color-ink)' },
              { when: 'Wed', what: 'Thank-you drafted', tone: 'var(--color-good)' },
              { when: 'Later', what: 'Check-in if quiet', tone: 'var(--color-warn)' },
            ].map((e) => (
              <li key={e.what} className="relative flex items-center gap-2.5">
                <span
                  className="glass-dot w-[12px] h-[12px] shrink-0"
                  style={{ ['--dot' as string]: e.tone }}
                  aria-hidden
                />
                <span className="w-[62px] shrink-0 text-ink-3 tabular">{e.when}</span>
                <span className="text-ink truncate">{e.what}</span>
              </li>
            ))}
          </ol>
        </StepPanel>
      ),
    },
  ];
  return (
    <section id="how" className="scroll-mt-10 px-4 pt-24 lg:px-8 lg:pt-32">
      <Reveal>
        <div className="grid lg:grid-cols-2 gap-6 lg:gap-12 items-end">
          <div>
            <h2 className="text-balance text-[32px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[48px] max-w-[560px]">
              From LinkedIn to a booked call.
            </h2>
          </div>
          <p className="text-[15px] md:text-[16px] leading-[1.6] text-ink-3 max-w-[480px]">
            Orbit does the finding, the writing and the remembering. You decide who to meet and press send.
          </p>
        </div>
      </Reveal>
      <Reveal delay={80}>
        <ol className="mt-8 grid gap-x-6 gap-y-10 sm:grid-cols-2 xl:grid-cols-4" data-testid="lp-steps">
          {steps.map((s) => (
            <li key={s.title} data-testid="lp-step">
              <div className="flex aspect-[4/3] items-center justify-center rounded-[12px] bg-canvas-2 p-5 xl:aspect-square">
                <div className="w-full max-w-[280px]">{s.visual}</div>
              </div>
              <h3 className="mt-5 text-[22px] leading-[1.15] font-medium tracking-[-0.04em] sm:text-[26px]">
                {s.title}
              </h3>
              <p className="mt-2 text-[16px] leading-[1.4] tracking-[-0.02em] text-ink-3">{s.text}</p>
            </li>
          ))}
        </ol>
      </Reveal>
    </section>
  );
}

const PROMISE_ICONS: Record<PromiseKey, typeof ShieldCheck> = {
  sent: ShieldCheck,
  pace: Gauge,
  browser: HardDrive,
  wipe: Trash2,
};
