/**
 * An app's logo at the size of a home screen icon, on the Integrations page. `AppMark` draws itself this way inside
 * a tile (`MarkAsTile`), so each app names its mark once and the panel's heading keeps the small one.
 */
import type { ReactNode } from 'react';
import { bundledLogo } from '../../engine/logoImage';
import { cx } from '../../ui';
import cal from './logos/cal.webp';
import calendly from './logos/calendly.webp';
import claude from './logos/claude.webp';
import fathom from './logos/fathom.webp';
import fireflies from './logos/fireflies.webp';
import granola from './logos/granola.webp';
import meet from './logos/meet.webp';
import wispr from './logos/wispr.webp';

/** Each app's own icon. `full` ones carry their own background and fill the tile; the rest sit on white. */
const ICONS: Record<string, { src: string; full?: boolean; size?: string }> = {
  'cal.com': { src: cal, full: true },
  'calendly.com': { src: calendly, size: 'h-[76%] w-[76%]' },
  'claude.ai': { src: claude, full: true },
  'fathom.ai': { src: fathom, full: true },
  'fireflies.ai': { src: fireflies },
  'granola.ai': { src: granola, full: true },
  'meet.google.com': { src: meet },
  'wisprflow.ai': { src: wispr, full: true },
};

const Google = () => (
  <svg viewBox="0 0 48 48" className="h-[58%] w-[58%]" aria-hidden>
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

const LinkedIn = () => (
  <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden>
    <rect width="24" height="24" fill="#0a66c2" />
    <path
      fill="#fff"
      transform="translate(3.4 3.2) scale(.72)"
      d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.064 2.064 0 1 1 0-4.128 2.064 2.064 0 0 1 0 4.128zM7.119 20.452H3.555V9h3.564v11.452z"
    />
  </svg>
);

export function TileMark({ logo, children }: { logo?: string; children?: ReactNode }) {
  const icon = logo ? ICONS[logo] : undefined;
  const other = logo && !icon ? bundledLogo(logo) : undefined;
  const full = icon?.full || logo === 'linkedin.com';
  return (
    <span
      className={cx(
        'flex h-[76px] w-[76px] items-center justify-center overflow-hidden rounded-[17px] bg-white text-[22px] font-medium text-ink',
        !full && 'shadow-[inset_0_0_0_1px_#e9e7e4]',
        '[&>.lucide]:h-[38px] [&>.lucide]:w-[38px]',
      )}
      aria-hidden
    >
      {logo === 'google.com' ? (
        <Google />
      ) : logo === 'linkedin.com' ? (
        <LinkedIn />
      ) : icon ? (
        <img
          src={icon.src}
          alt=""
          className={cx('object-contain', icon.full ? 'h-full w-full' : (icon.size ?? 'h-[66%] w-[66%]'))}
        />
      ) : other ? (
        <img src={other} alt="" className="h-[66%] w-[66%] object-contain" />
      ) : (
        children
      )}
    </span>
  );
}

export const drawTile = (logo: string | undefined, children: ReactNode) => (
  <TileMark logo={logo}>{children}</TileMark>
);
