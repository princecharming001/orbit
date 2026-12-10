/**
 * Plan 46, Comments: the tab. Orbit looks through LinkedIn, through the student's own account, for people announcing
 * internships and early jobs, and writes one comment for each good post in the student's voice. The tab is one feed
 * of those posts, a page at a time as the student scrolls, each with its comment already written: Send is one tap, a
 * tap on the comment edits it, and the X in the corner skips the post. When few are left, Orbit quietly looks again.
 * At the very end of the feed Orbit asks for more (/comments/more): the next few posts drafted now, or, when none are
 * left, a look starts and the feed is read again now and then until new posts arrive. A Send reads as sent at once.
 *
 * Above the feed: what Orbit looks for (the focus, filled from setup until the student changes it) and "Post for me",
 * which says what it risks before it turns on and then asks how many a day. The tab is the owner's alone until it is
 * launched.
 */
import {
  COMMENT_CAPS,
  type CommentCard,
  type CommentsListResponse,
  joinFocus,
  splitFocus,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { MessageSquareText, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CommentCardsSkeleton, FeedCard, type Me } from '../components/comments/CommentCards';
import { db } from '../db/schema';
import {
  commentsAct,
  commentsFeed,
  commentsLook,
  commentsMore,
  commentsSettings,
  FEED_LOW,
  failureWords,
  firstName,
  focusCheck,
  focusSuggestions,
  isSent,
  profileFocus,
  stoppedWords,
} from '../engine/comments';
import { useFeature } from '../engine/features';
import { isServerUser } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import { Button, ButtonLink, EmptyState, PageHeader, Switch, useToast, Working } from '../ui';
import { ChipsField } from '../ui/ChipsField';
import { IconButton } from '../ui/IconButton';

/** How often the feed is read again while a look is running, and for how long. */
const POLL_MS = 8000;
const POLL_TIMES = 12;
/** A page of the feed. */
const PAGE = 10;
/** After /comments/more found nothing, it is not asked again for this long. */
const MORE_REST_MS = 8000;
/** While a look /comments/more started is running, the feed is read again this often, for at most this long. */
const FIND_POLL_MS = 20_000;
const FIND_FOR_MS = 180_000;

export function CommentsPage() {
  const { userId } = useSession();
  const on = useFeature('comments', userId);
  if (!userId) return null;
  if (!on)
    return (
      <div data-testid="comments-off">
        <EmptyState
          title="Comments is not on for you yet"
          body="Comments is being tried on one account first. Nothing to do until it is ready."
        />
      </div>
    );
  if (!isServerUser(userId))
    return (
      <div data-testid="comments-demo">
        <EmptyState
          title="Comments needs an Orbit account"
          body="Sign in with Google in Settings, then Orbit can look for posts through your LinkedIn."
          action={<ButtonLink to="/settings/integrations">Open Settings</ButtonLink>}
        />
      </div>
    );
  return <CommentsBody userId={userId} />;
}

type Meta = Omit<CommentsListResponse, 'cards' | 'nextCursor'>;
type Busy = { id: string; what: 'skip' | 'dm' };

/** Cards in order with no repeats: a page that overlaps the last one adds only what is new. */
const merge = (have: CommentCard[], more: CommentCard[]) => {
  const seen = new Set(have.map((c) => c.id));
  return [...have, ...more.filter((c) => !seen.has(c.id))];
};

function CommentsBody({ userId }: { userId: string }) {
  const toast = useToast();
  const { user } = useSession();
  const [meta, setMeta] = useState<Meta>();
  const [cards, setCards] = useState<CommentCard[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<Busy>();
  const [looking, setLooking] = useState(false);
  // the end of the feed: /comments/more is running; a look it started is being waited on; the server has no such route
  const [asking, setAsking] = useState(false);
  const [finding, setFinding] = useState(false);
  const [moreGone, setMoreGone] = useState(false);
  const alive = useRef(true);
  const quietLooked = useRef(false);
  const poll = useRef<{ left: number; since?: string; timer?: ReturnType<typeof setTimeout> }>({ left: 0 });
  // one /comments/more at a time, and none for a short while after one that found nothing
  const ask = useRef({ inFlight: false, restUntil: 0 });
  const find = useRef<{ until: number; timer?: ReturnType<typeof setTimeout> }>({ until: 0 });
  const sending = useRef(new Set<string>());
  const shown = useRef(cards);
  shown.current = cards;
  const now = new Date();
  const me: Me = { name: user?.fullName ?? '', photo: user?.avatarUrl };

  /** The first page, fresh. `keep` keeps the cards already shown (a look that found more adds to the end). */
  const load = useCallback(async (keep?: boolean): Promise<CommentsListResponse | undefined> => {
    const r = await commentsFeed(undefined, PAGE);
    if (!alive.current) return undefined;
    if (!r.ok) {
      setError(failureWords(r));
      return undefined;
    }
    const { cards: page, nextCursor, ...rest } = r.value;
    setError(undefined);
    setMeta(rest);
    setCards((have) => (keep ? merge(have, page) : page));
    setCursor((c) => (keep ? (c ?? nextCursor) : nextCursor));
    return r.value;
  }, []);

  const loadMore = useCallback(async () => {
    if (!cursor || more) return;
    setMore(true);
    const r = await commentsFeed(cursor, PAGE);
    if (!alive.current) return;
    setMore(false);
    if (!r.ok) return toast.push({ text: failureWords(r), tone: 'bad' });
    setCards((have) => merge(have, r.value.cards));
    setCursor(r.value.nextCursor);
  }, [cursor, more, toast]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      clearTimeout(poll.current.timer);
      clearTimeout(find.current.timer);
    };
  }, [load]);

  /**
   * /comments/more started a look: the feed is read again every 20 seconds, for up to 3 minutes, and what is new goes
   * at the end. It stops once new posts arrived; the end of the feed then asks for more again by itself.
   */
  const startFinding = useCallback(() => {
    clearTimeout(find.current.timer);
    find.current = { until: Date.now() + FIND_FOR_MS };
    setFinding(true);
    const step = async () => {
      if (!alive.current) return;
      const before = new Set(shown.current.map((c) => c.id));
      const d = await load(true);
      if (!alive.current) return;
      const arrived = !!d?.cards.some((c) => !before.has(c.id));
      if (arrived || Date.now() + FIND_POLL_MS > find.current.until) {
        // nothing came: the end of the feed waits for the student to scroll before it asks again
        if (!arrived) ask.current.restUntil = Date.now() + MORE_REST_MS;
        setFinding(false);
        return;
      }
      find.current.timer = setTimeout(step, FIND_POLL_MS);
    };
    find.current.timer = setTimeout(step, FIND_POLL_MS);
  }, [load]);

  /** The end of the feed with no page after it: the next few posts drafted now, or a look started. */
  const askMore = useCallback(async () => {
    const a = ask.current;
    if (a.inFlight || moreGone || Date.now() < a.restUntil) return;
    a.inFlight = true;
    setAsking(true);
    const r = await commentsMore();
    a.inFlight = false;
    if (!alive.current) return;
    setAsking(false);
    if (!r.ok) {
      // an older server has no such route: the feed simply ends there
      if (r.status === 404) setMoreGone(true);
      else a.restUntil = Date.now() + MORE_REST_MS;
      return;
    }
    const fresh = r.value.cards.filter((c) => !shown.current.some((s) => s.id === c.id));
    if (fresh.length) return void setCards((have) => merge(have, fresh));
    a.restUntil = Date.now() + MORE_REST_MS;
    if (r.value.looking) startFinding();
  }, [moreGone, startFinding]);

  /** After a look starts, the feed is read again every few seconds until the look has finished. */
  const watch = useCallback(
    (since: string | undefined, quiet: boolean) => {
      clearTimeout(poll.current.timer);
      poll.current = { left: POLL_TIMES, since };
      setLooking(true);
      const step = async () => {
        if (!alive.current) return;
        const d = await load(true);
        poll.current.left--;
        const arrived = d?.lastLook && d.lastLook.at !== poll.current.since;
        if (arrived || poll.current.left <= 0) {
          setLooking(false);
          if (arrived && d?.lastLook?.stopped && !quiet)
            toast.push({ text: stoppedWords(d.lastLook.stopped) || 'Orbit could not look right now.' });
          return;
        }
        poll.current.timer = setTimeout(step, POLL_MS);
      };
      poll.current.timer = setTimeout(step, POLL_MS);
    },
    [load, toast],
  );

  const look = useCallback(
    async (quiet: boolean) => {
      if (!quiet) setLooking(true);
      const r = await commentsLook();
      if (!alive.current) return;
      if (!r.ok || !r.value.started) {
        setLooking(false);
        if (!quiet)
          toast.push(
            r.ok
              ? { text: r.value.problem ?? 'Orbit could not look right now.' }
              : { text: failureWords(r), tone: 'bad' },
          );
        return;
      }
      if (!quiet) toast.push({ text: 'Looking now. New posts show up in a minute or two.' });
      watch(meta?.lastLook?.at, quiet);
    },
    [meta, toast, watch],
  );

  // few posts left to send and nothing more to page through: look again, quietly, once a visit
  const waiting = cards.filter((c) => !isSent(c.status)).length;
  useEffect(() => {
    if (!meta || quietLooked.current || looking || cursor) return;
    if (meta.account || meta.settings.paused) return;
    if (waiting >= FEED_LOW) return;
    quietLooked.current = true;
    void look(true);
  }, [meta, waiting, cursor, looking, look]);

  const replace = (card: CommentCard) => setCards((have) => have.map((c) => (c.id === card.id ? card : c)));
  // one function for the page's life, so the slider's and the focus box's saves are not restarted by every poll
  const settingsSaved = useCallback(
    (s: Meta['settings']) => setMeta((m) => (m ? { ...m, settings: s } : m)),
    [],
  );

  const run = async (b: Busy, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(b);
    try {
      await fn();
    } finally {
      if (alive.current) setBusy(undefined);
    }
  };

  /**
   * Send reads as sent the moment it is pressed. The server answers with the card queued (it goes out a few seconds
   * later) or posted; a refusal puts the card back as it was, with the student's words, and says why in plain words.
   */
  const send = async (card: CommentCard, text: string) => {
    if (sending.current.has(card.id)) return;
    sending.current.add(card.id);
    replace({ ...card, status: 'queued', final: text });
    try {
      const r = await commentsAct({ id: card.id, act: 'post', text });
      if (!alive.current) return;
      if (!r.ok) {
        replace(card);
        return void toast.push({ text: failureWords(r), tone: 'bad' });
      }
      const back = r.value.card;
      if (r.value.problem) {
        replace(isSent(back.status) ? card : back);
        return void toast.push({ text: r.value.problem, tone: 'bad' });
      }
      // still on its way out is sent too, as far as the student can tell
      replace(back.status === 'posting' ? { ...back, status: 'queued' } : back);
    } finally {
      sending.current.delete(card.id);
    }
  };

  const restore = async (card: CommentCard, at: number) => {
    const r = await commentsAct({ id: card.id, act: 'restore' });
    if (!r.ok || r.value.problem)
      return void toast.push({ text: r.ok ? r.value.problem! : failureWords(r), tone: 'bad' });
    setCards((have) => {
      if (have.some((c) => c.id === card.id)) return have;
      const next = [...have];
      next.splice(Math.min(at, next.length), 0, r.value.card);
      return next;
    });
  };

  const skip = (card: CommentCard) =>
    run({ id: card.id, what: 'skip' }, async () => {
      const r = await commentsAct({ id: card.id, act: 'skip' });
      if (!r.ok) return void toast.push({ text: failureWords(r), tone: 'bad' });
      const at = cards.findIndex((c) => c.id === card.id);
      setCards((have) => have.filter((c) => c.id !== card.id));
      toast.push({
        text: 'Skipped.',
        action: { label: 'Undo', onClick: () => void restore(card, at) },
      });
    });

  const dm = (card: CommentCard, text: string) =>
    run({ id: card.id, what: 'dm' }, async () => {
      const r = await commentsAct({ id: card.id, act: 'dm', text });
      if (!r.ok) return void toast.push({ text: failureWords(r), tone: 'bad' });
      replace(r.value.card);
      if (r.value.problem) return void toast.push({ text: r.value.problem, tone: 'bad' });
      const who = firstName(card.author.name) || 'They';
      toast.push({
        text:
          r.value.card.dm?.status === 'queued'
            ? 'LinkedIn was busy. Orbit sends it in a few minutes.'
            : `Message sent. ${who} is in your pipeline.`,
      });
    });

  if (!meta && !error)
    return (
      <Column>
        <PageHeader title="Comments" />
        <CommentCardsSkeleton />
      </Column>
    );
  if (!meta)
    return (
      <Column>
        <PageHeader title="Comments" />
        <EmptyState
          title="Comments did not load"
          body={error}
          action={<Button onClick={() => void load()}>Try again</Button>}
          testId="comments-error"
        />
      </Column>
    );

  const { settings, account, lastLook } = meta;
  return (
    <Column>
      <PageHeader
        title="Comments"
        subtitle="Posts from people at the companies you want, with a comment already written for you."
        actions={
          <IconButton
            icon={RefreshCw}
            label="Look for posts"
            spinning={looking}
            disabled={!!account || settings.paused || looking}
            onClick={() => void look(false)}
            data-testid="comments-look"
          />
        }
      />

      {account ? (
        <EmptyState
          icon={MessageSquareText}
          title={account === 'sign_in' ? 'LinkedIn needs you to sign in again' : 'Connect your LinkedIn'}
          body="Orbit looks for hiring posts and sends your comments through your own LinkedIn account, and nothing else."
          action={<ButtonLink to="/settings/integrations">Open Settings</ButtonLink>}
          testId="comments-account"
        />
      ) : (
        <>
          {settings.paused && <PausedNote onDone={() => void load(true)} />}
          <Controls userId={userId} meta={meta} onSaved={settingsSaved} />

          {cards.length ? (
            <ul className="space-y-4" data-testid="comments-list">
              {cards.map((c) => (
                <li key={c.id}>
                  <FeedCard
                    card={c}
                    now={now}
                    me={me}
                    busy={busy?.id === c.id ? busy.what : undefined}
                    onSend={(t) => void send(c, t)}
                    onSkip={() => void skip(c)}
                    onDm={(t) => void dm(c, t)}
                  />
                </li>
              ))}
            </ul>
          ) : looking ? (
            <div data-testid="comments-looking">
              <EmptyState
                icon={Search}
                title="Looking for posts"
                body="Orbit is searching LinkedIn for people hiring interns and new grads, and writing a comment for each. This takes a minute or two."
              />
            </div>
          ) : (
            <div data-testid="comments-empty">
              <EmptyState
                icon={MessageSquareText}
                title="Nothing to send right now"
                body={
                  (lastLook?.stopped && stoppedWords(lastLook.stopped)) ||
                  'Orbit looks a few times a day. Posts worth a comment show up here with one already written.'
                }
              />
            </div>
          )}

          {cursor ? (
            <More busy={more} loading={more} onMore={() => void loadMore()} />
          ) : cards.length > 0 ? (
            <>
              {(looking || finding) && (
                <p
                  className="flex items-center justify-center gap-2 py-6 text-[13px] text-ink-3"
                  data-testid="comments-looking-more"
                >
                  <Working /> Finding more posts…
                </p>
              )}
              {!moreGone && (
                <More busy={asking || finding || looking} loading={asking} onMore={() => void askMore()} />
              )}
            </>
          ) : null}
        </>
      )}
    </Column>
  );
}

/** The feed's one narrow column, like LinkedIn's: never the whole width of the page. */
function Column({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[560px]" data-testid="comments-page">
      {children}
    </div>
  );
}

/**
 * The end of the loaded feed: more loads as it comes into view, or by a tap where that is not possible. While it stays
 * in view it asks again each time what was running (`busy`) finishes, so a short answer is followed by the next one;
 * the caller decides when asking again is too soon.
 */
function More({ busy, loading, onMore }: { busy: boolean; loading: boolean; onMore: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const canWatch = typeof IntersectionObserver !== 'undefined';
  const [seen, setSeen] = useState(false);
  const latest = useRef(onMore);
  latest.current = onMore;
  useEffect(() => {
    const el = end.current;
    if (!el || !canWatch) return;
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setSeen(last.isIntersecting);
      },
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [canWatch]);
  useEffect(() => {
    if (seen && !busy) latest.current();
  }, [seen, busy]);
  return (
    <div ref={end} className="flex justify-center py-6">
      {canWatch ? (
        loading && <span className="text-[13px] text-ink-3">Loading more posts</span>
      ) : (
        <Button size="sm" variant="ghost" loading={loading} onClick={onMore} data-testid="comments-more">
          Show more posts
        </Button>
      )}
    </div>
  );
}

/** Older accounts may still be paused from before: say so, with a way back on. */
function PausedNote({ onDone }: { onDone: () => void }) {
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
function Controls({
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
      className="mb-5 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
      data-testid="comments-controls"
    >
      <div>
        <label htmlFor={focusId} className="mb-0.5 block text-[12px] font-medium text-ink-3">
          Looking for
        </label>
        <ChipsField
          id={focusId}
          values={focus}
          onChange={(v) => void saveFocus(v)}
          suggest={(q) => focusSuggestions(q, own, focus)}
          check={focusCheck}
          addOnBlur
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
            Orbit would send the comments it wrote, as you, on weekdays between 9 and 5, a few minutes apart,
            at most {Math.min(settings.dailyCap, COMMENT_CAPS.perDayFirstTwoWeeks)} a day at first. LinkedIn
            does not allow automated commenting, and it can restrict an account that does it. Tapping Send
            yourself is safer.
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
        className="w-4 shrink-0 text-right text-[13px] font-medium tabular-nums text-ink"
        data-testid="comments-cap-value"
      >
        {cap}
      </span>
    </div>
  );
}
