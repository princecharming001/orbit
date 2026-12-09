/**
 * Plan 46, Comments: the tab. Orbit looks through LinkedIn, through the student's own account, for people announcing
 * internships and early jobs; for each good post it writes one comment in the student's voice. The student reads it,
 * changes what they like and taps Post. Auto posting is off until the student turns it on, and says what it risks.
 *
 * One column of cards, like Roles: Ready, Posted, Skipped. The whole comment is always visible; the post's own words
 * are behind "Read the post". The tab is the owner's alone until it is launched.
 */
import type { CommentCard, CommentsListResponse } from '@orbit/core';
import { MessageSquareText, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CommentCardsSkeleton,
  PostedCard,
  ReadyCard,
  SkippedCard,
} from '../components/comments/CommentCards';
import {
  type CommentView,
  commentsAct,
  commentsList,
  commentsLook,
  commentsSettings,
  statusLine,
  stoppedWords,
} from '../engine/comments';
import { useFeature } from '../engine/features';
import { isServerUser } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import { Button, ButtonLink, EmptyState, Input, PageHeader, Switch, Tabs, useToast } from '../ui';

/** How often the list is read again while a look is running, and for how long. */
const POLL_MS = 8000;
const POLL_TIMES = 12;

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
  return <CommentsBody />;
}

function CommentsBody() {
  const toast = useToast();
  const [view, setView] = useState<CommentView>('ready');
  const [data, setData] = useState<CommentsListResponse>();
  /** which tab `data` was read for: a list read for another tab is never drawn as this one's */
  const [dataView, setDataView] = useState<CommentView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [looking, setLooking] = useState(false);
  const [askAuto, setAskAuto] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  const [focus, setFocus] = useState('');
  const poll = useRef<{ left: number; since?: string; timer?: ReturnType<typeof setTimeout> }>({ left: 0 });
  const first = useRef(false);
  const wanted = useRef<CommentView>('ready');
  const alive = useRef(true);
  const now = new Date();

  const load = useCallback(async (v: CommentView): Promise<CommentsListResponse | undefined> => {
    wanted.current = v;
    const r = await commentsList(v);
    // a read for a tab the student has left is dropped, so a slow one never overwrites the tab they are on
    if (!alive.current || wanted.current !== v) return undefined;
    if (!r.ok) {
      setError(r.message);
      return undefined;
    }
    setError(undefined);
    setData(r.value);
    setDataView(v);
    return r.value;
  }, []);

  useEffect(() => {
    alive.current = true;
    void load(view);
    return () => {
      alive.current = false;
      clearTimeout(poll.current.timer);
    };
  }, [view, load]);

  useEffect(() => {
    if (data) setFocus((f) => (focusOpen ? f : data.settings.focus));
  }, [data, focusOpen]);

  /** After a look starts, the list is read again every few seconds until something new has arrived. */
  const watch = useCallback(
    (since: string | undefined) => {
      clearTimeout(poll.current.timer);
      poll.current = { left: POLL_TIMES, since };
      setLooking(true);
      const step = async () => {
        if (!alive.current) return;
        const d = await load(view);
        poll.current.left--;
        const arrived = d?.lastLook && d.lastLook.at !== poll.current.since;
        if (arrived || poll.current.left <= 0) {
          setLooking(false);
          if (arrived && d?.lastLook?.stopped)
            toast.push({ text: stoppedWords(d.lastLook.stopped) || 'Orbit could not look right now.' });
          return;
        }
        poll.current.timer = setTimeout(step, POLL_MS);
      };
      poll.current.timer = setTimeout(step, POLL_MS);
    },
    [load, view, toast],
  );

  const look = useCallback(
    async (quiet?: boolean) => {
      const r = await commentsLook();
      if (!r.ok) {
        if (!quiet) toast.push({ text: r.message, tone: 'bad' });
        return;
      }
      if (!r.value.started) {
        if (!quiet) toast.push({ text: r.value.problem ?? 'Orbit could not look right now.' });
        return;
      }
      if (!quiet) toast.push({ text: 'Looking now. New posts show up in a minute or two.' });
      watch(data?.lastLook?.at);
    },
    [data, toast, watch],
  );

  // the very first visit: nothing has been looked for yet, so look now instead of waiting for the next round
  useEffect(() => {
    if (!data || first.current) return;
    if (data.lastLook || data.account || data.settings.paused || data.counts.ready > 0) return;
    first.current = true;
    void look(true);
  }, [data, look]);

  const after = async (
    id: string,
    fn: () => Promise<{ ok: true; text?: string } | { ok: false; text: string }>,
  ) => {
    if (busy) return;
    setBusy(id);
    try {
      const r = await fn();
      if (!r.ok) toast.push({ text: r.text, tone: 'bad' });
      else if (r.text) toast.push({ text: r.text });
      await load(view);
    } finally {
      setBusy(undefined);
    }
  };

  const post = (card: CommentCard, text: string) =>
    after(card.id, async () => {
      const r = await commentsAct({ id: card.id, act: 'post', text });
      if (!r.ok) return { ok: false, text: r.message };
      if (r.value.problem) return { ok: false, text: r.value.problem };
      return { ok: true, text: 'Posted on LinkedIn.' };
    });
  const skip = (card: CommentCard) =>
    after(card.id, async () => {
      const r = await commentsAct({ id: card.id, act: 'skip' });
      if (!r.ok) return { ok: false, text: r.message };
      return { ok: true };
    });
  const restore = (card: CommentCard) =>
    after(card.id, async () => {
      const r = await commentsAct({ id: card.id, act: 'restore' });
      if (!r.ok) return { ok: false, text: r.message };
      if (r.value.problem) return { ok: false, text: r.value.problem };
      return { ok: true, text: 'Back in Ready.' };
    });
  /** Copied and opened: the student pastes it themselves, then says so, and the card moves to Posted. */
  const copied = (card: CommentCard, text: string) => {
    toast.push({
      text: 'Copied. Paste it under the post.',
      action: {
        label: 'I posted it',
        onClick: () => {
          void after(card.id, async () => {
            const r = await commentsAct({ id: card.id, act: 'copied', text });
            return r.ok
              ? { ok: true as const, text: 'Moved to Posted.' }
              : { ok: false as const, text: r.message };
          });
        },
      },
      ttl: 30_000,
    });
  };

  const setMode = async (mode: 'review' | 'auto') => {
    const r = await commentsSettings({ mode });
    setAskAuto(false);
    if (!r.ok) return toast.push({ text: r.message, tone: 'bad' });
    toast.push({
      text: mode === 'auto' ? 'Auto posting is on.' : 'Auto posting is off. Nothing posts without your tap.',
    });
    await load(view);
  };
  const setPaused = async (paused: boolean) => {
    const r = await commentsSettings({ paused });
    if (!r.ok) return toast.push({ text: r.message, tone: 'bad' });
    await load(view);
  };
  const saveFocus = async () => {
    const r = await commentsSettings({ focus });
    if (!r.ok) return toast.push({ text: r.message, tone: 'bad' });
    toast.push({ text: focus.trim() ? 'Orbit will look for that first.' : 'Focus cleared.' });
    setFocusOpen(false);
    await load(view);
  };

  if (!data && !error)
    return (
      <div data-testid="comments-page">
        <PageHeader title="Comments" />
        <CommentCardsSkeleton />
      </div>
    );
  if (!data)
    return (
      <div data-testid="comments-page">
        <PageHeader title="Comments" />
        <EmptyState
          title="Comments did not load"
          body={error}
          action={<Button onClick={() => void load(view)}>Try again</Button>}
          testId="comments-error"
        />
      </div>
    );

  const { settings, counts, cards, account, lastLook } = data;
  const auto = settings.mode === 'auto';
  return (
    <div data-testid="comments-page">
      <PageHeader
        title="Comments"
        subtitle={
          <span data-testid="comments-status">
            {account
              ? 'Connect LinkedIn and Orbit finds posts for you to comment on.'
              : looking && !counts.ready
                ? 'Looking for posts now.'
                : statusLine({ ...counts, lastLookAt: lastLook?.at, now })}
          </span>
        }
        actions={
          <Button
            size="sm"
            onClick={() => void look()}
            loading={looking}
            disabled={!!account || settings.paused}
            data-testid="comments-look"
          >
            <RefreshCw size={14} aria-hidden /> Look now
          </Button>
        }
      />

      {account ? (
        <EmptyState
          icon={MessageSquareText}
          title={account === 'sign_in' ? 'LinkedIn needs you to sign in again' : 'Connect your LinkedIn'}
          body="Orbit looks for hiring posts and posts your comments through your own LinkedIn account, and nothing else."
          action={<ButtonLink to="/settings/integrations">Open Settings</ButtonLink>}
          testId="comments-account"
        />
      ) : (
        <>
          <Tabs
            variant="line"
            value={view}
            onChange={setView}
            items={[
              { value: 'ready', label: 'Ready', count: counts.ready },
              { value: 'posted', label: 'Posted', count: counts.posted },
              { value: 'skipped', label: 'Skipped', count: counts.skipped },
            ]}
          />

          {settings.paused && (
            <div
              className="mb-4 flex flex-wrap items-center gap-3 rounded-[6px] bg-canvas-2 px-3 py-2.5 text-[13px]"
              data-testid="comments-paused"
            >
              <span>Comments is paused. Orbit is not looking and nothing posts.</span>
              <Button size="sm" onClick={() => void setPaused(false)}>
                Turn it on
              </Button>
            </div>
          )}

          <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-ink-2">
            <label className="inline-flex items-center gap-2">
              <Switch
                checked={auto}
                label="Post for me"
                onChange={(next) => (next ? setAskAuto(true) : void setMode('review'))}
                data-testid="comments-auto"
              />
              Post for me
            </label>
            <button
              type="button"
              onClick={() => setFocusOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 text-ink-3 hover:text-ink"
              data-testid="comments-focus-toggle"
            >
              <Search size={13} aria-hidden />
              {settings.focus ? `Focus: ${settings.focus}` : 'Add a focus'}
            </button>
            {!settings.paused && (
              <button
                type="button"
                onClick={() => void setPaused(true)}
                className="text-ink-3 hover:text-ink"
                data-testid="comments-pause"
              >
                Pause
              </button>
            )}
          </div>

          {askAuto && (
            <div
              className="mb-5 rounded-[var(--radius-card)] border border-line bg-canvas p-4 text-[13px] leading-relaxed"
              data-testid="comments-auto-ask"
            >
              <p className="font-medium text-[14px]">Let Orbit post for you?</p>
              <p className="mt-1 text-ink-2">
                Orbit would post the comments it wrote, as you, on weekdays between 9 and 5, a few minutes
                apart, at most {Math.min(settings.dailyCap, 3)} a day at first. LinkedIn does not allow
                automated commenting, and it can restrict an account that does it. Posting by tapping Post
                yourself is safer.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void setMode('auto')}
                  data-testid="comments-auto-yes"
                >
                  Turn on posting
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAskAuto(false)}>
                  Keep asking me
                </Button>
              </div>
            </div>
          )}

          {focusOpen && (
            <form
              className="mb-5 flex max-w-xl flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                void saveFocus();
              }}
              data-testid="comments-focus"
            >
              <Input
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                maxLength={200}
                placeholder="A field or a city, like data science or New York"
                aria-label="Focus"
              />
              <Button size="sm" variant="primary" type="submit" className="self-start sm:self-center">
                Save
              </Button>
            </form>
          )}

          {dataView !== view ? (
            <CommentCardsSkeleton />
          ) : (
            <CardList
              view={view}
              cards={cards}
              now={now}
              busy={busy}
              looking={looking}
              lastLook={lastLook}
              onPost={post}
              onSkip={skip}
              onRestore={restore}
              onCopied={copied}
            />
          )}
        </>
      )}
    </div>
  );
}

function CardList({
  view,
  cards,
  now,
  busy,
  looking,
  lastLook,
  onPost,
  onSkip,
  onRestore,
  onCopied,
}: {
  view: CommentView;
  cards: CommentCard[];
  now: Date;
  busy: string | undefined;
  looking: boolean;
  lastLook: CommentsListResponse['lastLook'];
  onPost: (c: CommentCard, text: string) => void;
  onSkip: (c: CommentCard) => void;
  onRestore: (c: CommentCard) => void;
  onCopied: (c: CommentCard, text: string) => void;
}) {
  if (!cards.length) {
    if (view === 'ready' && looking)
      return (
        <div data-testid="comments-looking">
          <EmptyState
            icon={Search}
            title="Looking for posts"
            body="Orbit is searching LinkedIn for people hiring interns and new grads. This takes a minute or two."
          />
        </div>
      );
    if (view === 'ready')
      return (
        <div data-testid="comments-empty">
          <EmptyState
            icon={MessageSquareText}
            title="Nothing new right now"
            body={
              lastLook?.stopped
                ? stoppedWords(lastLook.stopped)
                : 'Orbit looks a few times a day. Posts worth a comment show up here with one already written.'
            }
          />
        </div>
      );
    return (
      <div data-testid="comments-empty">
        <EmptyState
          icon={MessageSquareText}
          title={view === 'posted' ? 'Nothing posted yet' : 'Nothing skipped'}
          body={
            view === 'posted'
              ? 'Comments you post, from here or by hand, are listed here.'
              : 'Posts you skip, and ones Orbit left out, wait here for a week.'
          }
        />
      </div>
    );
  }
  return (
    <ul className="space-y-4" data-testid="comments-list">
      {cards.map((c) => (
        <li key={c.id}>
          {view === 'posted' ? (
            <PostedCard card={c} now={now} />
          ) : view === 'skipped' ? (
            <SkippedCard card={c} now={now} busy={busy === c.id} onRestore={() => onRestore(c)} />
          ) : (
            <ReadyCard
              // a new draft (a comment written again, a card brought back) starts the box over
              key={`${c.id}:${c.draft ?? ''}`}
              card={c}
              now={now}
              busy={busy === c.id}
              onPost={(t) => onPost(c, t)}
              onSkip={() => onSkip(c)}
              onCopied={(t) => onCopied(c, t)}
            />
          )}
        </li>
      ))}
    </ul>
  );
}
