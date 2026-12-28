import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { FeatureReel } from '../components/landing/FeatureReel';
import { LandingFooter, LandingHeader } from '../components/landing/Frame';
import { Hero } from '../components/landing/Hero';
import { PlacesToMeet } from '../components/landing/PlacesToMeet';
import { Faq, PillButton, Reveal } from '../components/landing/parts';
import { Spiral } from '../components/landing/Spiral';
import { Superconnectors } from '../components/landing/Superconnectors';
import { TrustedBy } from '../components/landing/TrustedBy';
import { useStart, warm } from '../components/landing/useStart';
import { noteStorageError } from '../db/storageHealth';
import { envGoogleClientId } from '../integrations/prefs';
import { track } from '../lib/analytics';
import { useSession } from '../state/session';
import { Spinner } from '../ui';
import { faqItems } from './landingCopy';
import { loadApp } from './lazyPages';

export function Landing() {
  const nav = useNavigate();
  const { hash } = useLocation();
  const { setUserId } = useSession();
  const s = useStart();
  const { resolving, busy, user, onboarded, isDemo, start, startLabel } = s;
  useEffect(() => track('landing_viewed'), []);
  // a link from another page to a part of this one ("/welcome#features-reel"): the part is only here once this is drawn
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);
  // the page promises only what this build does: Gmail and Calendar only when this build can connect them
  const google = !!envGoogleClientId();
  // No visitor is offered the demo. The end-to-end tests still open it, from here, and save it as it was just built and
  // before the app opens on it, to put that copy back in later tests (e2e/demoSnapshot.ts). Only under automation.
  useEffect(() => {
    if (resolving || !navigator.webdriver) return;
    const w = window as unknown as {
      __orbitOpenDemo?: () => Promise<void>;
      __orbitDemoBuilt?: () => Promise<void>;
      __orbitDemoSaved?: Promise<void>;
    };
    w.__orbitOpenDemo = async () => {
      w.__orbitOpenDemo = undefined;
      void loadApp().catch(() => undefined);
      const { loadDemo } = await import('../engine/demo');
      let saved: Promise<void> | undefined;
      const u = await loadDemo({
        reset: true,
        onSaving: (write) => {
          saved = write.catch((e) => void noteStorageError(e));
        },
      });
      w.__orbitDemoSaved = saved;
      if (w.__orbitDemoBuilt) await saved;
      await w.__orbitDemoBuilt?.();
      await setUserId(u.id);
      nav('/');
    };
    return () => {
      w.__orbitOpenDemo = undefined;
    };
  }, [resolving, setUserId, nav]);
  return (
    <div className="min-h-full bg-white text-ink selection:bg-ink selection:text-white [&_*]:selection:bg-ink [&_*]:selection:text-white">
      {s.notices}
      <LandingHeader s={s} />

      <div id="top" className="-mt-[68px] bg-canvas-2 pt-[68px] lg:-mt-[92px] lg:pt-[92px]">
        <Hero
          onJoin={() => void start()}
          cta={
            resolving ? (
              <Spinner />
            ) : (
              <PillButton big onClick={() => void start()} onWarm={warm} disabled={busy}>
                {startLabel}
              </PillButton>
            )
          }
          note={
            onboarded && !isDemo
              ? `Your data on this browser belongs to ${user?.fullName || 'your profile'}.`
              : undefined
          }
        />
      </div>

      <FeatureReel />
      <PlacesToMeet />
      <TrustedBy />
      <Superconnectors onFollow={() => void start()} />

      <section
        id="faq"
        className="mx-auto grid max-w-[1240px] scroll-mt-10 gap-10 px-4 py-24 md:grid-cols-[1fr_1.3fr] md:gap-16 lg:gap-28 md:items-center lg:px-8 lg:py-32"
      >
        <Reveal className="relative grid min-h-[320px] place-items-center lg:min-h-[410px]">
          <Spiral className="absolute top-1/2 left-1/2 h-[320px] w-[320px] -translate-x-1/2 -translate-y-1/2 opacity-30 lg:h-[410px] lg:w-[410px]" />
          <h2 className="text-center whitespace-nowrap text-[30px] leading-none font-medium tracking-[-0.04em] text-ink sm:text-[44px] md:text-[28px] lg:text-[36px] xl:text-[44px]">
            What students
            <br /> ask before
            <br /> starting.
          </h2>
        </Reveal>
        <Reveal delay={80}>
          <Faq items={faqItems(google)} />
        </Reveal>
      </section>

      <LandingFooter s={s} />
    </div>
  );
}
