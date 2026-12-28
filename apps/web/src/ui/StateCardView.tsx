/**
 * One shape for every place Orbit has nothing to show or something went wrong: a small quiet visual, one short title,
 * one line saying what happened and what happens next, and at most one main action with one quiet second one.
 *
 * Tones: `empty` (nothing yet), `problem` (it failed and can be tried again; amber, never an alarm), `offline`,
 * `limit` (a daily limit; the line says when it resets) and `locked` (needs a connection or a sign-in).
 * Drawn with nothing but React, so the Chrome extension's sidebar uses it as it is; the app's `StateCard` adds its links.
 * Sizes: `inline` sits inside a side panel or a card, left aligned and compact; `page` is centered with more air.
 */
import { CircleAlert, Hourglass, Inbox, Lock, type LucideIcon, WifiOff } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { Button, buttonLook, cx } from './basics';

export type StateTone = 'empty' | 'problem' | 'offline' | 'limit' | 'locked';
export type StateSize = 'inline' | 'page';

export interface StateAction {
  label: string;
  onClick?: () => void;
  /** a page of Orbit: the action is a link */
  to?: string;
  /** the action is being worked on (a retry): a spinner in the button, and no second click */
  loading?: boolean;
  /**
   * How loud the main action is. A page's next step is the green pill; undoing something (clear a search) or an
   * action inside a panel is the white one. Left out, a page gets `primary` and an inline state `secondary`.
   */
  look?: 'primary' | 'secondary';
  disabled?: boolean;
  testId?: string;
}

const TONE: Record<StateTone, { icon: LucideIcon; ring: string }> = {
  empty: { icon: Inbox, ring: 'bg-canvas-2 text-ink-2' },
  problem: { icon: CircleAlert, ring: 'bg-warn-soft text-warn' },
  offline: { icon: WifiOff, ring: 'bg-canvas-2 text-ink-2' },
  limit: { icon: Hourglass, ring: 'bg-warn-soft text-warn' },
  locked: { icon: Lock, ring: 'bg-accent-soft text-accent' },
};

export function StateCardView({
  tone = 'empty',
  size = 'page',
  icon,
  title,
  body,
  action,
  secondary,
  actions,
  children,
  framed,
  busy,
  className,
  testId,
  titleTestId,
  bodyTestId,
  Go,
}: {
  tone?: StateTone;
  size?: StateSize;
  /** the drawing in the circle; each tone has its own when this is left out */
  icon?: LucideIcon;
  title: ReactNode;
  /** one line: what happened in plain words, and what happens next */
  body?: ReactNode;
  action?: StateAction;
  secondary?: StateAction;
  /** buttons this card cannot describe (a dialog's own trigger): they take the place of `action` and `secondary` */
  actions?: ReactNode;
  /** something more under the actions: details to open, a second quiet block */
  children?: ReactNode;
  /** a hairline box around it, for a state that sits among other cards */
  framed?: boolean;
  /** a retry is running: read out as busy */
  busy?: boolean;
  className?: string;
  testId?: string;
  titleTestId?: string;
  bodyTestId?: string;
  /** how this page links to another of Orbit's (the app's router link); without one, every action is a button */
  Go?: ComponentType<{ to: string; className?: string; children: ReactNode; 'data-testid'?: string }>;
}) {
  const Icon = icon ?? TONE[tone].icon;
  const page = size === 'page';
  const btn = page ? 'md' : 'sm';
  const look = action?.look ?? (page ? 'primary' : 'secondary');
  const main =
    action &&
    (action.to && Go ? (
      <Go to={action.to} className={buttonLook(look, btn)} data-testid={action.testId}>
        {action.label}
      </Go>
    ) : (
      <Button
        variant={look}
        size={btn}
        onClick={action.onClick}
        loading={action.loading}
        disabled={action.disabled}
        className="pointer-coarse:min-h-11"
        data-testid={action.testId}
      >
        {action.label}
      </Button>
    ));
  // the second action is a text action: medium weight, underlined on hover (styles: `a.underline, button.underline`)
  const quiet = cx(
    'underline inline-flex items-center text-ink-2 hover:text-ink pointer-coarse:min-h-11 disabled:opacity-40',
    page ? 'h-9 px-1 text-[14px]' : 'h-8 px-0.5 text-[13px]',
  );
  const second =
    secondary &&
    (secondary.to && Go ? (
      <Go to={secondary.to} className={quiet} data-testid={secondary.testId}>
        {secondary.label}
      </Go>
    ) : (
      <button
        type="button"
        className={quiet}
        onClick={secondary.onClick}
        disabled={secondary.disabled || secondary.loading}
        aria-busy={secondary.loading || undefined}
        data-testid={secondary.testId}
      >
        {secondary.label}
      </button>
    ));
  const hasActions = !!(main || second || actions);
  return (
    <div
      // a problem is announced when it appears; everything else waits its turn
      role={tone === 'problem' ? 'alert' : 'status'}
      aria-busy={busy || undefined}
      data-state-tone={tone}
      data-state-size={size}
      data-testid={testId}
      className={cx(
        'fade-up min-w-0',
        page ? 'flex flex-col items-center text-center px-4' : 'flex items-start gap-3 text-left',
        page && (framed ? 'py-10' : 'py-12'),
        framed && 'border border-line rounded-[12px] bg-canvas',
        framed && !page && 'p-3.5',
        className,
      )}
    >
      <span
        className={cx(
          'shrink-0 inline-flex items-center justify-center rounded-full',
          page ? 'w-10 h-10' : 'w-8 h-8',
          TONE[tone].ring,
        )}
        aria-hidden
      >
        <Icon size={page ? 18 : 15} strokeWidth={1.75} />
      </span>
      <div className={cx('min-w-0', page ? 'mt-4 w-full flex flex-col items-center' : 'flex-1 pt-[5px]')}>
        <p
          className={cx(
            'font-medium text-ink tracking-[-0.01em] text-balance',
            page ? 'text-[16px] leading-snug' : 'text-[13.5px] leading-[1.35]',
          )}
          data-testid={titleTestId}
        >
          {title}
        </p>
        {body && (
          <p
            className={cx(
              'text-ink-2 text-pretty',
              page ? 'mt-1.5 text-[14px] leading-relaxed max-w-[26rem]' : 'mt-1 text-[13px] leading-[1.45]',
            )}
            data-testid={bodyTestId}
          >
            {body}
          </p>
        )}
        {hasActions && (
          <div
            className={cx(
              'flex flex-wrap items-center',
              page ? 'mt-5 justify-center gap-x-3 gap-y-2' : 'mt-2.5 gap-x-3 gap-y-1.5',
            )}
          >
            {actions ?? (
              <>
                {main}
                {second}
              </>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
