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
import type { CommentCard, CommentRedraftStyle, CommentsListResponse } from '@orbit/core';
import { Check, MessageSquareText, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CommentCardsSkeleton, FeedCard, HistoryRow, type Me } from '../components/comments/CommentCards';
import {
  Controls,
  type Meta,
  PausedNote,
  ShortcutsCard,
  TodayCard,
} from '../components/comments/CommentsSide';
import {
  commentsAct,
  commentsFeed,
  commentsList,
  commentsLook,
  commentsMore,
  FEED_KINDS,
  FEED_LOW,
  FEED_TIMES,
  type FeedKind,
  type FeedTime,
  failureWords,
  firstName,
  isKind,
  isRecent,
  isSent,
  stoppedWords,
} from '../engine/comments';
import { useFeature } from '../engine/features';
import { instant } from '../engine/instant';
import { addPersonByHand } from '../engine/people';
import { isServerUser } from '../integrations/orbitApi';
import { keepAnswer, lastAnswer, readLastAnswer } from '../lib/lastAnswer';
import { useSession } from '../state/session';
import { readView, useViewState } from '../state/viewState';
import { Button, ButtonLink, cx, EmptyState, PageHeader, useToast, Working } from '../ui';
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

/**
 * What was pressed and is still on its way, by post: kept outside the page, so a post sent, skipped or brought back a
 * moment before the student left does not come back as it was (or get sent twice) when they return too soon.
 */
const onTheWay = new Map<string, 'post' | 'skip' | 'restore'>();

/** A page of the feed with the presses still on their way applied to it. */
const asPressed = (page: CommentCard[], have: CommentCard[]) =>
  page.flatMap((c) => {
    const what = onTheWay.get(c.id);
    if (what === 'skip') return [];
    if (what === 'post') return [have.find((x) => x.id === c.id) ?? c];
    return [c];
  });

/** Cards in order with no repeats: a page that overlaps the last one adds only what is new. */
const merge = (have: CommentCard[], more: CommentCard[]) => {
  const seen = new Set(have.map((c) => c.id));
  return [...have, ...more.filter((c) => !seen.has(c.id))];
};

type LastFeed = { meta: Meta; cards: CommentCard[] };

function CommentsBody({ userId }: { userId: string }) {
  const toast = useToast();
  const { user } = useSession();
  // the feed as it was last shown (the visit before, too), until the server's answer replaces it. It is kept while the
  // student is away (state/viewState), so a press that turns out to have failed after they left can still be put back
  const lastKey = `comments:${userId}`;
  const [last] = useState(() => lastAnswer<LastFeed>(lastKey));
  const [meta, setMeta] = useViewState<Meta | undefined>(`comments:meta:${userId}`, last?.meta);
  const [cards, setCards] = useViewState<CommentCard[]>(`comments:cards:${userId}`, last?.cards ?? []);
  const [cursor, setCursor] = useViewState<string | undefined>(`comments:cursor:${userId}`, undefined);
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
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
  // messages to authors on their way
  const sending = useRef(new Set<string>());
  const [tab, setTab] = useState<'feed' | 'posted' | 'skipped'>('feed');
  // the feed narrowed to one kind of post and to recent ones
  const [kind, setKind] = useState<FeedKind>('all');
  const [time, setTime] = useState<FeedTime>('any');
  const navigate = useNavigate();
  const [history, setHistory] = useViewState<{
    posted?: CommentCard[];
    skipped?: CommentCard[];
  }>(`comments:history:${userId}`, {});
  // the post the keys act on: the one last moved to, clicked or typed in
  const [selected, setSelected] = useState<string>();
  const wide = useWide();
  const shown = useRef(cards);
  shown.current = cards;
  const now = new Date();
  const visibleCards = cards.filter((c) => isKind(c, kind) && isRecent(c, time, now));
  // the posts the keys move through: the ones the filters leave on screen
  const visible = useRef(visibleCards);
  visible.current = visibleCards;
  const me: Me = { name: user?.fullName ?? '', photo: user?.avatarUrl };

  const answered = useRef(false);
  useEffect(() => {
    if (last || readView(`comments:meta:${userId}`)) return;
    void readLastAnswer<LastFeed>(lastKey).then((l) => {
      if (!l || answered.current || !alive.current) return;
      setMeta(l.meta);
      setCards(l.cards);
    });
  }, [last, lastKey, userId, setMeta, setCards]);
  useEffect(() => {
    if (answered.current && meta) keepAnswer<LastFeed>(lastKey, { meta, cards: cards.slice(0, PAGE) });
  }, [lastKey, meta, cards]);

  /** The first page, fresh. `keep` keeps the cards already shown (a look that found more adds to the end). */
  const load = useCallback(
    async (keep?: boolean): Promise<CommentsListResponse | undefined> => {
      const r = await commentsFeed(undefined, PAGE);
      if (!alive.current) return undefined;
      if (!r.ok) {
        setError(failureWords(r));
        return undefined;
      }
      const { cards: page, nextCursor, ...rest } = r.value;
      answered.current = true;
      setError(undefined);
      setMeta(rest);
      setCards((have) => (keep ? merge(have, asPressed(page, have)) : asPressed(page, have)));
      setCursor((c) => (keep ? (c ?? nextCursor) : nextCursor));
      return r.value;
    },
    [setMeta, setCards, setCursor],
  );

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
    if (!meta || !answered.current || quietLooked.current || looking || cursor) return;
    if (meta.account || meta.settings.paused) return;
    if (waiting >= FEED_LOW) return;
    quietLooked.current = true;
    void look(true);
  }, [meta, waiting, cursor, looking, look]);

  const replace = (card: CommentCard) => setCards((have) => have.map((c) => (c.id === card.id ? card : c)));
  /** The counts on the tabs and in Today, moved by what the student just did, until the next read brings the server's. */
  const bump = useCallback((d: Partial<Record<keyof Meta['counts'], number>>) => {
    setMeta((m) => {
      if (!m) return m;
      const counts = { ...m.counts };
      for (const [k, v] of Object.entries(d) as [keyof Meta['counts'], number][])
        counts[k] = Math.max(0, counts[k] + v);
      return { ...m, counts };
    });
  }, []);
  // one function for the page's life, so the slider's and the focus box's saves are not restarted by every poll
  const settingsSaved = useCallback(
    (s: Meta['settings']) => setMeta((m) => (m ? { ...m, settings: s } : m)),
    [],
  );

  /** The author's page in Orbit: found by their LinkedIn, or added to People first. */
  const openPerson = async (card: CommentCard) => {
    const r = await addPersonByHand(
      userId,
      {
        name: card.author.name,
        ...(card.author.url ? { linkedinUrl: card.author.url } : {}),
        ...(card.author.role ? { title: card.author.role } : {}),
        ...(card.author.company ? { company: card.author.company } : {}),
        source: 'linkedin_search',
      },
      user?.school,
    );
    if (!r) return void toast.push({ text: 'Could not open them in Orbit.', tone: 'bad' });
    navigate(`/people/${r.person.id}`);
  };

  /** The next post still waiting after `id`, else the one before it: where the keys go once a post is done. */
  const nextAfter = (id: string): string | undefined => {
    const list = visible.current;
    const at = list.findIndex((c) => c.id === id);
    const later = list.slice(at + 1).find((c) => !isSent(c.status) && c.id !== id);
    return later?.id ?? [...list.slice(0, Math.max(0, at))].reverse().find((c) => !isSent(c.status))?.id;
  };

  /**
   * Send reads as sent the moment it is pressed. The server answers with the card queued (it goes out a few seconds
   * later) or posted; a refusal puts the card back as it was, with the student's words, and says why in plain words.
   */
  const send = async (card: CommentCard, text: string) => {
    if (onTheWay.has(card.id)) return;
    onTheWay.set(card.id, 'post');
    replace({ ...card, status: 'queued', final: text });
    bump({ drafted: -1, posted: 1, postedToday: 1, leftToday: -1 });
    setHistory((h) => ({ ...h, posted: undefined }));
    if (selected === card.id) setSelected(nextAfter(card.id));
    const undo = () => bump({ drafted: 1, posted: -1, postedToday: -1, leftToday: 1 });
    try {
      const r = await commentsAct({ id: card.id, act: 'post', text });
      // a refusal is told even after the student left the page (the toast is the app's, not this page's)
      if (!r.ok) {
        replace(card);
        undo();
        return void toast.push({ text: failureWords(r), tone: 'bad' });
      }
      const back = r.value.card;
      if (r.value.problem) {
        replace(isSent(back.status) ? card : back);
        undo();
        return void toast.push({ text: r.value.problem, tone: 'bad' });
      }
      // still on its way out is sent too, as far as the student can tell
      replace(back.status === 'posting' ? { ...back, status: 'queued' } : back);
    } finally {
      onTheWay.delete(card.id);
    }
  };

  const putBack = (card: CommentCard, at: number) =>
    setCards((have) => {
      if (have.some((c) => c.id === card.id)) return have;
      const next = [...have];
      next.splice(Math.min(at, next.length), 0, card);
      return next;
    });
  // a skip still on its way when Undo is pressed is let through first, so the two never land in the wrong order
  const skips = useRef(new Map<string, Promise<unknown>>());

  /** Back in the feed on the press, where it was; a refusal takes it out again and says why. */
  const restore = (card: CommentCard, at: number) => {
    const waitFor = skips.current.get(card.id);
    if (onTheWay.has(card.id) && !waitFor) return;
    onTheWay.set(card.id, 'restore');
    const hasDraft = !!card.draft;
    const listed = history.skipped;
    bump({ skipped: -1, drafted: hasDraft ? 1 : 0 });
    setHistory((h) => ({ ...h, skipped: h.skipped?.filter((c) => c.id !== card.id) }));
    if (hasDraft) putBack({ ...card, status: 'ready' }, at);
    void instant({
      key: `comment:restore:${card.id}`,
      run: async () => {
        if ((await waitFor?.catch(() => undefined)) === 'failed') return undefined;
        return commentsAct({ id: card.id, act: 'restore' });
      },
      refused: (r) => (!r ? undefined : !r.ok ? failureWords(r) : r.value.problem),
      settle: (r) => {
        if (!r?.ok) return;
        const back = r.value.card;
        if (back.draft && !hasDraft) {
          bump({ drafted: 1 });
          putBack(back, at);
        } else replace(back);
      },
      failed: '',
      onFail: (why) => {
        bump({ skipped: 1, drafted: hasDraft ? -1 : 0 });
        setCards((have) => have.filter((c) => c.id !== card.id));
        setHistory((h) => ({ ...h, skipped: listed }));
        toast.push({ text: `The post is still skipped. ${why}`, tone: 'bad' });
      },
    }).finally(() => onTheWay.delete(card.id));
  };

  /** Gone from the feed on the press; a refusal puts it back where it was. */
  const skip = (card: CommentCard) => {
    if (onTheWay.has(card.id)) return;
    onTheWay.set(card.id, 'skip');
    const at = shown.current.findIndex((c) => c.id === card.id);
    if (selected === card.id) setSelected(nextAfter(card.id));
    setCards((have) => have.filter((c) => c.id !== card.id));
    bump({ drafted: -1, skipped: 1 });
    setHistory((h) => ({ ...h, skipped: undefined }));
    const said = toast.push({
      text: 'Skipped.',
      action: { label: 'Undo', onClick: () => restore(card, at) },
    });
    const done = instant({
      key: `comment:skip:${card.id}`,
      run: () => commentsAct({ id: card.id, act: 'skip' }),
      refused: (r) => (r.ok ? r.value.problem : failureWords(r)),
      settle: () => setHistory((h) => ({ ...h, skipped: undefined })),
      failed: '',
      onFail: (why) => {
        // Undo pressed in the meantime has put it back already
        if (onTheWay.get(card.id) === 'restore') return;
        toast.dismiss(said);
        putBack(card, at);
        bump({ drafted: 1, skipped: -1 });
        setHistory((h) => ({ ...h, skipped: undefined }));
        toast.push({ text: `The post was not skipped. ${why}`, tone: 'bad' });
      },
    });
    skips.current.set(card.id, done);
    void done.finally(() => {
      skips.current.delete(card.id);
      if (onTheWay.get(card.id) === 'skip') onTheWay.delete(card.id);
    });
  };

  /**
   * Send message reads as sent the moment it is pressed: the card says so and the call to LinkedIn goes on behind. A
   * refusal puts the message box back with the reason (and a toast, heard on whatever page the student is on).
   */
  const dm = async (card: CommentCard, text: string) => {
    const key = `dm:${card.id}`;
    if (sending.current.has(key)) return;
    sending.current.add(key);
    const who = firstName(card.author.name) || 'They';
    replace({ ...card, dm: { status: 'sent', text, at: new Date().toISOString() } });
    toast.push({ text: `Message sent. ${who} is in your pipeline.`, tone: 'good' });
    try {
      const r = await commentsAct({ id: card.id, act: 'dm', text });
      const problem = !r.ok ? failureWords(r) : r.value.problem;
      if (problem) {
        replace(r.ok ? r.value.card : { ...card, dm: { status: 'failed', text, problem } });
        return void toast.push({ text: `Your message to ${who} did not go. ${problem}`, tone: 'bad' });
      }
      if (r.ok) replace(r.value.card);
    } finally {
      sending.current.delete(key);
    }
  };

  /** Another version of the comment, written the way the chip says. Answers the new words, or nothing on a refusal. */
  const redraft = async (card: CommentCard, style: CommentRedraftStyle, text: string) => {
    const r = await commentsAct({ id: card.id, act: 'redraft', style, text });
    if (!alive.current) return undefined;
    if (!r.ok) {
      toast.push({ text: failureWords(r), tone: 'bad' });
      return undefined;
    }
    if (r.value.problem) {
      toast.push({ text: r.value.problem, tone: 'bad' });
      return undefined;
    }
    replace(r.value.card);
    return r.value.card.draft;
  };

  // the sent and skipped tabs: read when opened, and again after anything changed them
  useEffect(() => {
    if (tab === 'feed' || history[tab]) return;
    let live = true;
    void commentsList(tab).then((r) => {
      if (!live || !alive.current) return;
      if (!r.ok) return void toast.push({ text: failureWords(r), tone: 'bad' });
      setHistory((h) => ({ ...h, [tab]: r.value.cards }));
    });
    return () => {
      live = false;
    };
  }, [tab, history, toast]);

  // the keys that move through the feed (Superhuman's and Linear's): J and K, E to edit, S to skip, O to open
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (tab !== 'feed' || e.defaultPrevented || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    // Cmd+Enter sends the chosen post's comment as it stands, typing in its box or not (the box sends it itself)
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      const button = selected
        ? document.querySelector<HTMLButtonElement>(
            `[data-card-id="${selected}"] [data-testid="comment-post"]`,
          )
        : null;
      if (!button || button.disabled) return;
      e.preventDefault();
      button.click();
      return;
    }
    if (e.metaKey || e.ctrlKey) return;
    const list = visible.current;
    if (!list.length) return;
    const at = Math.max(
      -1,
      list.findIndex((c) => c.id === selected),
    );
    const go = (i: number) => {
      const c = list[Math.max(0, Math.min(list.length - 1, i))];
      if (!c) return;
      setSelected(c.id);
      document
        .querySelector<HTMLElement>(`[data-card-id="${c.id}"]`)
        ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    };
    const card = at >= 0 ? list[at] : undefined;
    const k = e.key.toLowerCase();
    if (k === 'j' || e.key === 'ArrowDown') {
      if (e.key === 'ArrowDown' && !selected) return;
      e.preventDefault();
      go(at + 1);
    } else if (k === 'k' || e.key === 'ArrowUp') {
      if (e.key === 'ArrowUp' && !selected) return;
      e.preventDefault();
      go(at - 1);
    } else if ((k === 'e' || e.key === 'Enter') && card && !isSent(card.status)) {
      e.preventDefault();
      const box = document.querySelector<HTMLTextAreaElement>(`[data-card-id="${card.id}"] textarea`);
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    } else if (k === 's' && card && !isSent(card.status)) {
      e.preventDefault();
      void skip(card);
    } else if (k === 'o' && card?.url) {
      e.preventDefault();
      window.open(card.url, '_blank', 'noopener,noreferrer');
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  if (!meta && !error)
    return (
      <Shell wide={wide}>
        <PageHeader title="Comments" />
        <CommentCardsSkeleton />
      </Shell>
    );
  if (!meta)
    return (
      <Shell wide={wide}>
        <PageHeader title="Comments" />
        <EmptyState
          title="Comments did not load"
          body={error}
          action={<Button onClick={() => void load()}>Try again</Button>}
          testId="comments-error"
        />
      </Shell>
    );

  const { settings, account, lastLook, counts } = meta;
  const controls = <Controls userId={userId} meta={meta} onSaved={settingsSaved} />;
  const lookButton = (
    <IconButton
      icon={RefreshCw}
      label="Look for posts"
      spinning={looking}
      disabled={!!account || settings.paused || looking}
      onClick={() => void look(false)}
      data-testid="comments-look"
    />
  );
  const side =
    wide && !account ? (
      <div className="space-y-4">
        <TodayCard meta={meta} />
        {controls}
        <ShortcutsCard />
      </div>
    ) : undefined;

  return (
    <Shell wide={wide} side={side}>
      <PageHeader
        title="Comments"
        subtitle="Posts from your target companies, with a comment ready."
        actions={lookButton}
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
          {!wide && (
            <>
              <TodayCard meta={meta} compact />
              <div className="mb-5">{controls}</div>
            </>
          )}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2" data-testid="comments-tabs">
            <SegmentTabs
              value={tab}
              onChange={setTab}
              items={[
                { value: 'feed', label: 'To send', count: counts.drafted },
                { value: 'posted', label: 'Sent', count: counts.posted },
                { value: 'skipped', label: 'Skipped', count: counts.skipped },
              ]}
            />
            {tab === 'feed' && cards.length > 0 && (
              <FeedFilter cards={cards} kind={kind} time={time} onKind={setKind} onTime={setTime} />
            )}
          </div>

          {tab !== 'feed' ? (
            <History
              view={tab}
              cards={history[tab]}
              now={now}
              me={me}
              onRestore={(c) => restore(c, shown.current.length)}
              onOpenPerson={(c) => void openPerson(c)}
            />
          ) : (
            <>
              {visibleCards.length ? (
                <ul className="space-y-4" data-testid="comments-list">
                  {visibleCards.map((c) => (
                    <li key={c.id}>
                      <FeedCard
                        card={c}
                        now={now}
                        me={me}
                        selected={selected === c.id}
                        onSelect={() => setSelected(c.id)}
                        onSend={(t) => void send(c, t)}
                        onSkip={() => skip(c)}
                        onDm={(t) => void dm(c, t)}
                        onRedraft={(style, t) => redraft(c, style, t)}
                        onOpenPerson={() => void openPerson(c)}
                      />
                    </li>
                  ))}
                </ul>
              ) : cards.length ? (
                <div data-testid="comments-filtered-empty">
                  <EmptyState
                    icon={Search}
                    title="No posts like that yet"
                    body={
                      cursor ? 'Loading more posts to look through.' : 'Try another filter, or show them all.'
                    }
                    action={
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setKind('all');
                          setTime('any');
                        }}
                      >
                        Show all posts
                      </Button>
                    }
                  />
                </div>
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
                    title="You are all caught up"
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
                    <More
                      busy={asking || finding || looking}
                      loading={asking}
                      onMore={() => void askMore()}
                    />
                  )}
                </>
              ) : null}
            </>
          )}
        </>
      )}
    </Shell>
  );
}

/**
 * To send, Sent and Skipped as one pill switch (Digg's and Linear's): a grey track with the open one raised in white,
 * so it reads apart from the white cards under it.
 */
function SegmentTabs<T extends string>({
  value,
  onChange,
  items,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { value: T; label: string; count?: number }[];
}) {
  return (
    <div className="inline-flex rounded-full bg-black/[0.055] p-1" role="tablist">
      {items.map((it) => {
        const on = value === it.value;
        return (
          <button
            key={it.value}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(it.value)}
            className={cx(
              'h-7 whitespace-nowrap rounded-full px-3.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
              on
                ? 'bg-canvas font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.1),0_0_0_1px_rgba(0,0,0,0.03)]'
                : 'text-ink-2 hover:text-ink',
            )}
          >
            {it.label}
            {it.count !== undefined && (
              <span className={cx('ml-1.5 text-[12px] tabular-nums', on ? 'text-ink-3' : 'text-ink-3/80')}>
                {it.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One quiet Filter button beside the tabs (an advanced search, not a row of chips): it opens a small menu with the
 * kind of post (each with how many) and how recent. Closed, it says what is on, so a narrowed feed never surprises.
 */
function FeedFilter({
  cards,
  kind,
  time,
  onKind,
  onTime,
}: {
  cards: CommentCard[];
  kind: FeedKind;
  time: FeedTime;
  onKind: (k: FeedKind) => void;
  onTime: (t: FeedTime) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  const waiting = cards.filter((c) => !isSent(c.status));
  const kinds = FEED_KINDS.map((k) => ({ ...k, n: waiting.filter((c) => isKind(c, k.key)).length })).filter(
    (k) => k.key === 'all' || k.key === kind || k.n > 0,
  );
  const on = (kind !== 'all' ? 1 : 0) + (time !== 'any' ? 1 : 0);
  const label = [
    kind !== 'all' ? FEED_KINDS.find((k) => k.key === kind)?.label : '',
    time !== 'any' ? FEED_TIMES.find((t) => t.key === time)?.label : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'inline-flex h-8 max-w-[260px] items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
          on
            ? 'border-ink bg-ink text-white'
            : 'border-line bg-canvas text-ink-2 shadow-[0_1px_1px_rgba(0,0,0,0.03)] hover:border-[#cfccc6] hover:text-ink',
        )}
        data-testid="comments-filter"
      >
        <SlidersHorizontal size={14} aria-hidden className="shrink-0" />
        <span className="truncate">{label || 'Filter'}</span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Filter posts"
          className="pop-in absolute right-0 top-10 z-20 w-[272px] rounded-[12px] border border-line bg-canvas p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.10),0_2px_6px_rgba(0,0,0,0.05)]"
          data-testid="comments-filter-menu"
        >
          <p className="px-2.5 pb-1 pt-1.5 text-[12px] text-ink-3">Kind of post</p>
          <div role="radiogroup" aria-label="Kind of post" data-testid="comments-kinds">
            {kinds.map((k) => {
              const picked = kind === k.key;
              return (
                <button
                  key={k.key}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  onClick={() => onKind(k.key)}
                  className={cx(
                    'flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                    picked ? 'bg-canvas-2 text-ink' : 'text-ink-2 hover:bg-canvas-2 hover:text-ink',
                  )}
                  data-testid={`comments-kind-${k.key}`}
                >
                  <span className="flex-1 truncate">{k.label}</span>
                  {k.key !== 'all' && <span className="tabular-nums text-ink-3">{k.n}</span>}
                  <Check
                    size={14}
                    aria-hidden
                    className={cx('shrink-0', picked ? 'text-ink' : 'invisible')}
                  />
                </button>
              );
            })}
          </div>
          <div className="mx-2.5 my-1.5 border-t border-line-2" />
          <p className="px-2.5 pb-1.5 text-[12px] text-ink-3">Posted</p>
          <div
            role="radiogroup"
            aria-label="How recent"
            className="mx-1 mb-1 grid grid-cols-3 gap-0.5 rounded-full bg-black/[0.055] p-0.5"
            data-testid="comments-time"
          >
            {FEED_TIMES.map((t) => {
              const picked = time === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  onClick={() => onTime(t.key)}
                  className={cx(
                    'h-7 rounded-full text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                    picked
                      ? 'bg-canvas text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                      : 'text-ink-2 hover:text-ink',
                  )}
                  data-testid={`comments-time-${t.key}`}
                >
                  {t.short}
                </button>
              );
            })}
          </div>
          {on > 0 && (
            <button
              type="button"
              onClick={() => {
                onKind('all');
                onTime('any');
              }}
              className="mt-0.5 h-8 w-full rounded-[8px] px-2.5 text-left text-[13px] text-ink-3 hover:bg-canvas-2 hover:text-ink"
              data-testid="comments-filter-clear"
            >
              Clear filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Wide enough for the side column (Tailwind's lg). A screen without matchMedia gets the phone layout. */
const WIDE = '(min-width: 1024px)';
function useWide(): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia?.(WIDE).matches;
  const [wide, setWide] = useState(get);
  useEffect(() => {
    const m = window.matchMedia?.(WIDE);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return wide;
}

/**
 * The page: the feed in a column as narrow as LinkedIn's, and on a wide screen the side column beside it, sticky as
 * the feed scrolls.
 */
function Shell({
  children,
  side,
  wide,
}: {
  children: React.ReactNode;
  side?: React.ReactNode;
  wide: boolean;
}) {
  return (
    <div
      className={
        wide
          ? 'mx-auto grid w-full max-w-[960px] grid-cols-[minmax(0,1fr)_296px] gap-8'
          : 'mx-auto w-full max-w-[600px]'
      }
      data-testid="comments-page"
    >
      <div className="mx-auto w-full min-w-0 max-w-[600px]" data-testid="comments-feed">
        {children}
      </div>
      {wide && (
        <aside className="min-w-0 pt-[52px]" data-testid="comments-side">
          <div className="sticky top-6">{side}</div>
        </aside>
      )}
    </div>
  );
}

/** The sent or the skipped posts, a compact row each, newest first. */
function History({
  view,
  cards,
  now,
  me,
  onRestore,
  onOpenPerson,
}: {
  view: 'posted' | 'skipped';
  cards?: CommentCard[];
  now: Date;
  me: Me;
  onRestore: (c: CommentCard) => void;
  onOpenPerson: (c: CommentCard) => void;
}) {
  if (!cards) return <CommentCardsSkeleton />;
  if (!cards.length)
    return (
      <div data-testid={`comments-${view}-empty`}>
        <EmptyState
          icon={MessageSquareText}
          title={view === 'posted' ? 'Nothing sent yet' : 'Nothing skipped'}
          body={
            view === 'posted'
              ? 'Comments you send show up here, with a link to each post.'
              : 'Posts you skip wait here for a few days, in case you change your mind.'
          }
        />
      </div>
    );
  return (
    <ul
      className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
      data-testid={`comments-${view}`}
    >
      {cards.map((c) => (
        <li key={c.id}>
          <HistoryRow
            card={c}
            now={now}
            me={me}
            onRestore={view === 'skipped' ? () => onRestore(c) : undefined}
            onOpenPerson={() => onOpenPerson(c)}
          />
        </li>
      ))}
    </ul>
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
