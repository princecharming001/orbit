/**
 * A person's name that opens their LinkedIn in a new tab, with LinkedIn's small logo right after it on the same line.
 * This is how the app links to someone's LinkedIn beside their name: the name is the link, never a separate
 * "Open on LinkedIn" line or button. With no link it is the name as plain text, and no logo.
 */
import type { ReactNode } from 'react';
import { cx } from './index';

/** LinkedIn's logo, small and quiet: the blue square with "in". Decorative, so screen readers skip it. */
export function LinkedInLogo({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={cx('shrink-0', className)}
      data-testid="linkedin-logo"
    >
      <rect x="2" y="2" width="20" height="20" fill="#fff" />
      <path
        fill="#0a66c2"
        d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.064 2.064 0 1 1 0-4.128 2.064 2.064 0 0 1 0 4.128zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"
      />
    </svg>
  );
}

export function LinkedInName({
  url,
  name,
  children,
  className,
  logoSize = 14,
  wrap,
  id,
  testId,
}: {
  /** their LinkedIn profile; without one the name is plain text */
  url?: string;
  name: string;
  /** what to show instead of the plain name (the name stays the link's title) */
  children?: ReactNode;
  className?: string;
  logoSize?: number;
  /** a long name wraps onto more lines instead of being cut with "..." */
  wrap?: boolean;
  /** for a card that is named by this (aria-labelledby) */
  id?: string;
  testId?: string;
}) {
  if (!url)
    return (
      <span id={id} className={className} data-testid={testId}>
        {children ?? name}
      </span>
    );
  return (
    <a
      id={id}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`${name} on LinkedIn`}
      // a row that opens something else when clicked does not open it too
      onClick={(e) => e.stopPropagation()}
      className={cx('inline-flex min-w-0 max-w-full items-center gap-1 hover:underline', className)}
      data-testid={testId}
    >
      <span className={wrap ? 'min-w-0 break-words' : 'min-w-0 truncate'}>{children ?? name}</span>
      <LinkedInLogo size={logoSize} />
    </a>
  );
}
