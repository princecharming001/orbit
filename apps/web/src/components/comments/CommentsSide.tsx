/**
 * Plan 46, Comments: what sits beside the feed. On a wide screen it is a column of its own, sticky as the feed scrolls
 * (like the right rail of LinkedIn or X): today at a glance (how many went out of today's allowance, how many are
 * ready, when Orbit last looked), what Orbit looks for, "Post for me", and the keys that move through the feed. On a
 * phone the same pieces sit above the feed, the shortcuts left out.
 */
import { COMMENT_CAPS, type CommentsListResponse, joinFocus, splitFocus } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { db } from '../../db/schema';
import {
  commentsSettings,
  failureWords,
  focusCheck,
  focusSuggestions,
  profileFocus,
} from '../../engine/comments';
import { useSession } from '../../state/session';
import { Button, cx, Kbd, modKeyLabel, Switch, useToast } from '../../ui';
import { ChipsField } from '../../ui/ChipsField';

export type Meta = Omit<CommentsListResponse, 'cards' | 'nextCursor'>;

const PANEL = 'rounded-[10px] border border-line bg-canvas shadow-[var(--shadow-card)]';

/**
 * Today: the comments that went out of today's 30 as a green bar that fills, then how many are ready. `compact`: one line, for the top of the feed on a phone.
 */
export function TodayCard({ meta, compact }: { meta: Meta; compact?: boolean }) {
  const { postedToday, leftToday, drafted } = meta.counts;
  const allowed = postedToday + leftToday;
  if (compact)
    return (
      <p
        className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3"
        data-testid="comments-today"
      >
        <span className="font-medium text-ink">
          {postedToday} of {allowed} sent today
        </span>
        <span aria-hidden>·</span>
        <span>{drafted} ready</span>
      </p>
    );
  return (
    <section className={cx(PANEL, 'p-4')} data-testid="comments-today">
      <h2 className="text-[12px] font-medium text-ink-3">Today</h2>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span className="text-[28px] font-normal leading-none tracking-[-0.02em] tabular-nums text-ink">
          {postedToday}
        </span>
        <span className="text-[13px] text-ink-3">of {allowed} sent</span>
      </div>
      {allowed > 0 && (
        <div
          className="relative mt-3 h-[3px] rounded-full bg-line-2"
          role="progressbar"
          aria-label="Comments sent today"
          aria-valuemin={0}
          aria-valuemax={allowed}
          aria-valuenow={postedToday}
          data-testid="comments-today-bar"
        >
          {postedToday > 0 && (
            // Orbit's comet: a tail fading into its green, with a small dark head where the day has got to
            <div
              className="absolute inset-y-0 left-0 min-w-[10px] transition-[width] duration-500"
              style={{ width: `${Math.min(100, (postedToday / allowed) * 100)}%` }}
            >
              <span className="absolute inset-y-0 left-0 right-[3px] rounded-full bg-[linear-gradient(90deg,transparent,var(--color-good))]" />
              <span className="absolute -top-[1px] right-0 h-[5px] w-[6px] rounded-full bg-ink" />
            </div>
          )}
        </div>
      )}
      <dl className="mt-3.5 space-y-1.5 text-[13px]">
        <div className="flex justify-between gap-3">
          <dt className="text-ink-3">Ready to send</dt>
          <dd className="tabular-nums text-ink">{drafted}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ink-3">Sent in all</dt>
          <dd className="tabular-nums text-ink">{meta.counts.posted}</dd>
        </div>
      </dl>
    </section>
  );
}

/** The keys that move through the feed, for a wide screen. */
export function ShortcutsCard() {
  const mod = modKeyLabel();
  const rows: [React.ReactNode, string][] = [
    [
      <>
        <Kbd>J</Kbd> <Kbd>K</Kbd>
      </>,
      'Next and previous post',
    ],
    [<Kbd key="e">E</Kbd>, 'Edit the comment'],
    [
      <>
        <Kbd>{mod}</Kbd> <Kbd>Enter</Kbd>
      </>,
      'Send it',
    ],
    [<Kbd key="s">S</Kbd>, 'Skip the post'],
    [<Kbd key="o">O</Kbd>, 'Open it on LinkedIn'],
  ];
  return (
    <section className={cx(PANEL, 'p-4')} data-testid="comments-shortcuts">
      <h2 className="text-[12px] font-medium text-ink-3">Keys</h2>
      <ul className="mt-2.5 space-y-2 text-[13px] text-ink-2">
        {rows.map(([keys, what]) => (
          <li key={what} className="flex items-center justify-between gap-3">
            <span>{what}</span>
            <span className="flex shrink-0 items-center gap-1">{keys}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Older accounts may still be paused from before: say so, with a way back on. */
export function PausedNote({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  return (
    <div
      className="mb-4 flex flex-wrap items-center gap-3 rounded-[6px] bg-canvas-2 px-3 py-2.5 text-[13px]"
      data-testid="comments-paused"
    >
      <span>Comments is paused. Orbit is not looking and nothing is sent.</span>
      <Button
        size="sm"
        onClick={async () => {
          const r = await commentsSettings({ paused: false });
          if (!r.ok) return toast.push({ text: failureWords(r), tone: 'bad' });
          onDone();
        }}
      >
        Turn it on
      </Button>
    </div>
  );
}

/** What Orbit looks for, and whether it sends by itself (and how many a day). */
export function Controls({
  userId,
  meta,
  onSaved,
}: {
  userId: string;
  meta: Meta;
  onSaved: (s: Meta['settings']) => void;
}) {
  const toast = useToast();
  const { user } = useSession();
  const { settings } = meta;
  const auto = settings.mode === 'auto';
  const [askAuto, setAskAuto] = useState(false);
  const [focus, setFocus] = useState<string[]>(() => splitFocus(settings.focus));
  const focusId = useId();
  // what the student told Orbit in setup: a starting focus, and suggestions of their own
  const setup = useLiveQuery(
    async () => ({
      goals: await db.goals.get(userId),
      companies: await db.targetCompanies.where('userId').equals(userId).toArray(),
    }),
    [userId],
  );
  const own = useMemo(
    () =>
      setup
        ? [
            ...setup.companies.map((c) => c.nameRaw),
            ...(setup.goals?.targetRoles ?? []),
            ...(setup.goals?.targetLocations ?? []),
            ...(setup.goals?.targetIndustries ?? []),
          ].filter(Boolean)
        : [],
    [setup],
  );

  const saveFocus = useCallback(
    async (values: string[], quiet = false) => {
      const before = focus;
      setFocus(values);
      const r = await commentsSettings({ focus: joinFocus(values) });
      if (!r.ok) {
        setFocus(before);
        if (!quiet) toast.push({ text: failureWords(r), tone: 'bad' });
        return;
      }
      onSaved(r.value.settings);
    },
    [focus, onSaved, toast],
  );

  // the first visit: the focus starts as what the student said in setup, saved once so it is never filled in again
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !setup || settings.focusSet || settings.focus) return;
    prefilled.current = true;
    const start = profileFocus(user, setup.goals, setup.companies);
    if (start.length) void saveFocus(start, true);
  }, [setup, settings.focusSet, settings.focus, user, saveFocus]);

  const setMode = async (mode: 'review' | 'auto') => {
    setAskAuto(false);
    const r = await commentsSettings({ mode });
    if (!r.ok) return toast.push({ text: failureWords(r), tone: 'bad' });
    onSaved(r.value.settings);
    toast.push({
      text: mode === 'auto' ? 'Orbit will send them for you.' : 'Nothing is sent without your tap.',
    });
  };

  return (
    <section
      className="mb-5 space-y-4 rounded-[10px] border border-line bg-canvas p-4 shadow-[var(--shadow-card)]"
      data-testid="comments-controls"
    >
      <div>
        <label htmlFor={focusId} className="mb-1.5 block text-[12px] font-medium text-ink-3">
          Looking for
        </label>
        <ChipsField
          id={focusId}
          values={focus}
          onChange={(v) => void saveFocus(v)}
          suggest={(q) => focusSuggestions(q, own, focus)}
          check={focusCheck}
          addOnBlur
          compact
          placeholder="Add a focus, like data science or New York"
          testId="comments-focus"
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <label className="inline-flex items-center gap-2 text-[13px] text-ink-2">
          <Switch
            checked={auto}
            label="Post for me"
            onChange={(next) => (next ? setAskAuto(true) : void setMode('review'))}
            data-testid="comments-auto"
          />
          Post for me
        </label>
        {auto && <DailyCap value={settings.dailyCap} onSaved={onSaved} />}
      </div>

      {askAuto && (
        <div
          className="rounded-[6px] bg-canvas-2 p-3.5 text-[13px] leading-relaxed"
          data-testid="comments-auto-ask"
        >
          <p className="font-medium text-[14px]">Let Orbit send them for you?</p>
          <p className="mt-1 text-ink-2">
            Orbit would send the comments it wrote, as you, on weekdays between 9 and 5, several minutes
            apart, at most {Math.min(settings.dailyCap, COMMENT_CAPS.perDay)} a day. LinkedIn does not allow
            automated commenting, and it can restrict an account that does it. Tapping Send yourself is safer.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() => void setMode('auto')}
              data-testid="comments-auto-yes"
            >
              Turn it on
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAskAuto(false)}>
              Keep asking me
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** How many a day Orbit may send by itself: a thin slider, saved a moment after the student lets go. */
function DailyCap({ value, onSaved }: { value: number; onSaved: (s: Meta['settings']) => void }) {
  const toast = useToast();
  const id = useId();
  const [cap, setCap] = useState(value);
  const saved = useRef(value);
  useEffect(() => {
    if (cap === saved.current) return;
    const t = setTimeout(async () => {
      const r = await commentsSettings({ dailyCap: cap });
      if (!r.ok) {
        setCap(saved.current);
        return toast.push({ text: failureWords(r), tone: 'bad' });
      }
      saved.current = r.value.settings.dailyCap;
      onSaved(r.value.settings);
    }, 500);
    return () => clearTimeout(t);
  }, [cap, onSaved, toast]);
  const max = COMMENT_CAPS.perDay;
  const fill = ((cap - 1) / (max - 1)) * 100;
  return (
    <div className="flex min-w-[220px] flex-1 items-center gap-3" data-testid="comments-cap">
      <label htmlFor={id} className="shrink-0 text-[13px] text-ink-2">
        A day
      </label>
      <input
        id={id}
        type="range"
        min={1}
        max={max}
        step={1}
        value={cap}
        onChange={(e) => setCap(Number(e.target.value))}
        aria-valuetext={`${cap} a day`}
        style={{
          background: `linear-gradient(to right, var(--color-accent) ${fill}%, var(--color-line) ${fill}%)`,
        }}
        className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent/30 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
        data-testid="comments-cap-input"
      />
      <span
        className="w-5 shrink-0 text-right text-[13px] font-medium tabular-nums text-ink"
        data-testid="comments-cap-value"
      >
        {cap}
      </span>
    </div>
  );
}
