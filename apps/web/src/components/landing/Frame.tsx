import { type PointerEvent, type ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { demoFace } from '../../engine/demoFaces';
import { cx } from '../../ui';
import { Logo } from '../Logo';
import { FadeImg } from './FadeImg';
import { prefersReducedMotion } from './motion';
import { PillButton, QuietButton } from './parts';
import { type Start, warm } from './useStart';

/** Made-up faces beside the closing line. */
const FOOTER_FACES = ['Maya', 'Omar', 'Sofia', 'Theo'];

/** The public pages that share this frame. */
type Here = 'home' | 'api';

/** The bar at the top of the public pages. */
export function LandingHeader({ s, here = 'home' }: { s: Start; here?: Here }) {
  const nav = useNavigate();
  const { resolving, onboarded, isDemo, midSetup, startLabel } = s;
  const wide = useWide();
  const [menu, setMenu] = useState(false);
  const logIn = s.logInAction ? (
    <QuietButton onClick={s.logInAction} disabled={s.busy} testId="landing-login">
      Log in
    </QuietButton>
  ) : null;
  return (
    <header className="sticky top-0 z-40 h-[68px] lg:h-[92px]">
      {/* the page fades out under the bar instead of being cut by a line */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-canvas-2 from-35% to-canvas-2/0 lg:h-[168px]"
        aria-hidden
      />
      <div className="relative flex h-full items-center gap-3 px-4 text-[15px] font-medium tracking-[-0.01875em] lg:gap-5 lg:px-7">
        {wide && (
          <>
            <PageLink
              here={here}
              to="#top"
              className="inline-flex h-8 w-8 items-center justify-center"
              label="Orbit"
              onPoint={goRound}
            >
              <Logo size={28} />
            </PageLink>
            <nav className="flex items-center gap-6 text-ink-3" aria-label="Page">
              <PageLink
                here={here}
                to="#top"
                className={cx('transition-colors hover:text-ink', here === 'home' && 'text-ink')}
                current={here === 'home'}
              >
                Overview
              </PageLink>
              <Link
                to="/api"
                className={cx('transition-colors hover:text-ink', here === 'api' && 'text-ink')}
                aria-current={here === 'api' ? 'page' : undefined}
              >
                API/MCP
              </Link>
            </nav>
          </>
        )}
        <PageLink
          here={here}
          to="#top"
          className="text-[21px] leading-none font-semibold tracking-[-0.045em] text-ink lg:absolute lg:left-1/2 lg:-translate-x-1/2 lg:text-[23px]"
        >
          ORBIT
        </PageLink>
        {/* a phone's bar keeps logging in and the next step: the rest is in the hero and the menu */}
        <div className="ml-auto flex items-center lg:gap-1" data-testid="landing-actions">
          {resolving ? null : onboarded && !isDemo ? (
            <PillButton onClick={() => nav('/')}>Open Orbit</PillButton>
          ) : (
            <>
              {logIn}
              <PillButton onClick={() => void s.start()} onWarm={warm} disabled={s.busy}>
                {midSetup ? startLabel : 'Sign up'}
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
          <PageLink here={here} to="#top" className="w-full px-4 py-3" onClick={() => setMenu(false)}>
            Overview
          </PageLink>
          <Link to="/api" className="w-full px-4 py-3" onClick={() => setMenu(false)}>
            API/MCP
          </Link>
        </nav>
      )}
    </header>
  );
}

/** The closing line, its buttons and the links, the same on every public page. */
export function LandingFooter({ s, here = 'home' }: { s: Start; here?: Here }) {
  const { resolving, onboarded, isDemo, startLabel, logInAction } = s;
  return (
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
                <PillButton big wide onClick={() => void s.start()} onWarm={warm} disabled={s.busy}>
                  {startLabel}
                </PillButton>
                {logInAction && !(onboarded && !isDemo) ? (
                  <PillButton big wide grey onClick={logInAction} disabled={s.busy}>
                    Log in
                  </PillButton>
                ) : null}
              </>
            )}
          </div>
        </div>
        <div className="flex gap-16 text-[20px] leading-[23px] font-medium tracking-[-0.02em]">
          <nav className="flex flex-col items-start gap-6" aria-label="Product">
            <h3 className="mb-5 tracking-[-0.04em] text-ink-3">Product</h3>
            <PageLink here={here} to="#features-reel" className="hover:opacity-60">
              Features
            </PageLink>
            <PageLink here={here} to="#faq" className="hover:opacity-60">
              FAQ
            </PageLink>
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
  );
}

/** A link to a part of the landing page: a jump when it is the page on the screen, a way there from another. */
function PageLink({
  here,
  to,
  className,
  label,
  current,
  onClick,
  onPoint,
  children,
}: {
  here: Here;
  to: `#${string}`;
  className?: string;
  label?: string;
  /** the link leads to the page one is on */
  current?: boolean;
  onClick?: () => void;
  onPoint?: (link: HTMLElement) => void;
  children: ReactNode;
}) {
  const same = {
    className,
    'aria-label': label,
    'aria-current': current ? ('page' as const) : undefined,
    onClick,
    onPointerEnter: onPoint && ((e: PointerEvent<HTMLElement>) => onPoint(e.currentTarget)),
    children,
  };
  // "/" is the app for someone signed in, so the landing page is asked for by its own address
  return here === 'home' ? <a href={to} {...same} /> : <Link to={`/welcome${to}`} {...same} />;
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
