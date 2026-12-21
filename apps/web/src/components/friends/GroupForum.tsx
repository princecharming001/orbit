/**
 * The forums of a school group: a track for each kind of recruiting, a thread for each company, and replies members
 * vote up or down. The shape is the one Reddit, Digg and GitHub Discussions settled on (Mobbin): a vote pill on every
 * post, the first post on top, answers one level under the reply they answer, Top or New for the replies, and Hot,
 * New or Top for the threads. The ranking rules live in @orbit/core (hotScore, wilson, orderPosts) so the server, this
 * page and the tests agree.
 *
 * Every vote, reply, edit and delete shows at once and is put back if the server says no.
 */
import {
  COLLAPSE_AT,
  type CommunityMember,
  FORUM_TRACKS,
  type ForumPost,
  type ForumResponse,
  type ForumSort,
  type ForumThread,
  type GroupStanding,
  orderPosts,
  POST_MAX,
  type ReplySort,
  type SchoolGroup,
  type User,
} from '@orbit/core';
import {
  ArrowBigDown,
  ArrowBigUp,
  ArrowLeft,
  ChevronRight,
  CornerDownRight,
  Flag,
  Flame,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  markSeen,
  movePost,
  readForum,
  readThread,
  replyInThread,
  seenCounts,
  startThread,
} from '../../engine/community';
import { Avatar, Button, cx, Input, Skeleton, Textarea, useToast } from '../../ui';
import { RowMenu, type RowMenuItem } from '../../ui/RowMenu';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { CompanyLogo } from '../CompanyLogo';
import { LevelPill, Problem } from './GroupCommunity';

const TAP = 'pointer-coarse:min-h-11';
const trackName = (id: string) => FORUM_TRACKS.find((t) => t.id === id)?.name ?? id;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "now", "12m", "3h", "4d", "Dec 4": how a forum says when, short enough for a meta line. */
export function ago(iso: string, now = new Date()): string {
  const s = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 30 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** A vote changed on the page before the server answers: the counts move the way the server will move them. */
export function withVote(p: ForumPost, value: -1 | 0 | 1): ForumPost {
  const up = p.up - (p.myVote === 1 ? 1 : 0) + (value === 1 ? 1 : 0);
  const down = p.down - (p.myVote === -1 ? 1 : 0) + (value === -1 ? 1 : 0);
  return { ...p, up, down, score: up - down, myVote: value, voted: value === 1, helpful: up };
}

const SORTS: { value: ForumSort; label: string; title: string }[] = [
  {
    value: 'hot',
    label: 'Hot',
    title: 'Votes and replies, cooling with time: what people are talking about now',
  },
  { value: 'new', label: 'New', title: 'The newest threads first' },
  { value: 'top', label: 'Top', title: 'The most votes first' },
];

type View =
  | { kind: 'tracks' }
  | { kind: 'track'; track: string }
  | { kind: 'thread'; track: string; id: string; from: 'tracks' | 'track' };

export function ForumTab({
  user,
  group,
  onStanding,
}: {
  user: User;
  group: SchoolGroup;
  onStanding: (s: GroupStanding) => void;
}) {
  const [view, setView] = useState<View>({ kind: 'tracks' });
  const [sort, setSort] = useState<ForumSort>('hot');
  // the answer and the track it is for, so a track never shows the front page's empty list while it loads
  const [loaded, setLoaded] = useState<{ track: string | undefined; forum: ForumResponse }>();
  const [failed, setFailed] = useState<string>();
  const [composing, setComposing] = useState(false);
  const [query, setQuery] = useState('');
  const [seen, setSeen] = useState<Record<string, number>>({});
  const track = view.kind === 'track' ? view.track : undefined;
  const load = () => {
    if (view.kind === 'thread') return;
    void readForum(user, group.slug, track, sort).then((r) => {
      if (r.ok) {
        setLoaded({ track, forum: r.value });
        setFailed(undefined);
      } else setFailed(r.message);
    });
    void seenCounts(user.id).then(setSeen);
  };
  useEffect(load, [group.slug, view.kind, track, sort]);
  const open = (t: ForumThread, from: 'tracks' | 'track') =>
    setView({ kind: 'thread', track: t.track, id: t.id, from });

  if (view.kind === 'thread')
    return (
      <ThreadView
        user={user}
        group={group}
        id={view.id}
        onBack={() =>
          setView(view.from === 'tracks' ? { kind: 'tracks' } : { kind: 'track', track: view.track })
        }
        onStanding={onStanding}
      />
    );
  if (failed) return <Problem text={`The forum could not be read just now. ${failed}`} />;
  const forum = loaded && loaded.track === track ? loaded.forum : undefined;
  if (!forum)
    return (
      <div className="space-y-3" data-testid="forum-loading">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 rounded-[12px]" />
        ))}
      </div>
    );

  if (view.kind === 'tracks')
    return (
      <div className="space-y-4" data-testid="forum-tracks">
        {forum.hot.length > 0 && (
          <section data-testid="forum-hot">
            <h3 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
              <Flame size={13} className="text-accent" aria-hidden /> Hot right now
            </h3>
            <ul className="space-y-2">
              {forum.hot.map((t) => (
                <ThreadCard key={t.id} t={t} seen={seen[t.id]} showTrack onOpen={() => open(t, 'tracks')} />
              ))}
            </ul>
          </section>
        )}
        <section>
          {forum.hot.length > 0 && <h3 className="mb-2 text-[12.5px] font-medium text-ink-2">Tracks</h3>}
          <ul className="divide-y divide-line-2 overflow-hidden rounded-[12px] border border-line-2">
            {FORUM_TRACKS.map((t) => {
              const s = forum.tracks.find((x) => x.track === t.id);
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setView({ kind: 'track', track: t.id });
                    }}
                    className={cx(
                      'flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-canvas-2/60',
                      TAP,
                    )}
                    data-testid="forum-track"
                    data-track={t.id}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-medium leading-snug">{t.name}</span>
                      <span className="block truncate text-[12.5px] leading-snug text-ink-3">{t.hint}</span>
                    </span>
                    <span
                      className="shrink-0 text-[12.5px] text-ink-3 tabular"
                      data-testid="forum-track-count"
                    >
                      {s?.threads ? plural(s.threads, 'thread') : 'No threads'}
                    </span>
                    <ChevronRight size={15} className="shrink-0 text-ink-3" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    );

  const q = query.trim().toLowerCase();
  const shown = q ? forum.threads.filter((t) => t.company.toLowerCase().includes(q)) : forum.threads;
  return (
    <div data-testid="forum-threads">
      <div className="mb-3 flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          className={cx('-ml-2 px-2', TAP)}
          onClick={() => {
            setView({ kind: 'tracks' });
            setComposing(false);
          }}
          aria-label="All tracks"
          data-testid="forum-back"
        >
          <ArrowLeft size={15} aria-hidden />
        </Button>
        <h3 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{trackName(view.track)}</h3>
        <Button
          size="sm"
          variant={composing ? 'subtle' : 'primary'}
          className={TAP}
          onClick={() => setComposing((c) => !c)}
          data-testid="forum-new"
        >
          <Plus size={14} aria-hidden /> New thread
        </Button>
      </div>
      {composing && (
        <NewThread
          user={user}
          group={group}
          track={view.track}
          companies={forum.threads.map((t) => t.company)}
          onCancel={() => setComposing(false)}
          onDone={(id) => {
            setComposing(false);
            setView({ kind: 'thread', track: view.track, id, from: 'track' });
          }}
        />
      )}
      {forum.threads.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SegmentedControl
            options={SORTS.map((s) => ({ ...s, testId: `forum-sort-${s.value}` }))}
            value={sort}
            onChange={setSort}
            label="Sort threads"
            data-testid="forum-sort"
          />
          {forum.threads.length > 6 && (
            <label className="relative ml-auto min-w-[140px] flex-1 sm:max-w-[220px]">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
                aria-hidden
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a company"
                aria-label="Find a company"
                className="h-8 pl-8 text-[13px]"
                data-testid="forum-search"
              />
            </label>
          )}
        </div>
      )}
      {shown.length ? (
        <ul className="space-y-2">
          {shown.map((t) => (
            <ThreadCard key={t.id} t={t} seen={seen[t.id]} onOpen={() => open(t, 'track')} />
          ))}
        </ul>
      ) : forum.threads.length ? (
        <p className="px-1 py-4 text-[13px] text-ink-3" data-testid="forum-no-match">
          No thread for “{query.trim()}” yet. Start it with New thread.
        </p>
      ) : (
        !composing && (
          <div
            className="rounded-[12px] border border-dashed border-line px-4 py-7 text-center"
            data-testid="forum-empty"
          >
            <MessageSquare size={20} className="mx-auto text-ink-3" aria-hidden />
            <div className="mt-2 text-[14px] font-medium">No {trackName(view.track)} threads yet</div>
            <p className="mx-auto mt-1 max-w-[34ch] text-[13px] text-ink-2">
              Start the one for a company you are recruiting at. Classmates add what they know.
            </p>
          </div>
        )
      )}
    </div>
  );
}

/** The faces of the last few people who wrote, overlapping. */
function Faces({ faces }: { faces: ForumThread['faces'] }) {
  if (!faces.length) return null;
  return (
    <span className="flex -space-x-1" aria-hidden>
      {faces.map((f, i) => (
        <span key={`${f.name}${i}`} className="rounded-full ring-2 ring-canvas">
          <Avatar name={f.name} src={f.avatarUrl ?? undefined} size={18} lazy />
        </span>
      ))}
    </span>
  );
}

/**
 * A thread in a list, a card like Unity's and Reddit's: the company's logo and name, the start of the first post,
 * then its score, replies, who wrote last and when. A thread with posts the student has not read says how many.
 */
function ThreadCard({
  t,
  seen,
  showTrack,
  onOpen,
}: {
  t: ForumThread;
  seen: number | undefined;
  showTrack?: boolean;
  onOpen: () => void;
}) {
  const unread = seen === undefined ? 0 : Math.max(0, t.posts - seen);
  const replies = Math.max(0, t.posts - 1);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cx(
          'flex w-full gap-3 rounded-[12px] border border-line-2 bg-canvas px-3.5 py-3 text-left transition-[border-color,box-shadow] hover:border-line hover:shadow-[0_1px_3px_rgba(0,0,0,0.06)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
          TAP,
        )}
        data-testid="forum-thread"
        data-thread={t.id}
      >
        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-line-2 bg-canvas-2/50">
          <CompanyLogo name={t.company} size={20} decorative />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cx(
                'truncate text-[14.5px] leading-snug',
                seen === undefined ? 'font-semibold' : 'font-medium',
              )}
            >
              {t.company}
            </span>
            {showTrack && (
              <span className="shrink-0 rounded-full bg-canvas-2 px-2 py-px text-[11px] text-ink-3">
                {trackName(t.track)}
              </span>
            )}
            {unread > 0 && (
              <span
                className="shrink-0 rounded-full bg-accent px-1.5 py-px text-[11px] font-medium text-white tabular"
                data-testid="forum-unread"
              >
                {unread} new
              </span>
            )}
          </span>
          {t.snippet && (
            <span
              className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-ink-2"
              data-testid="forum-snippet"
            >
              {t.snippet}
            </span>
          )}
          <span className="mt-1.5 flex items-center gap-3 text-[12px] text-ink-3 tabular">
            <span className="inline-flex items-center gap-1" title="Votes on its posts, up minus down">
              <ArrowBigUp size={14} aria-hidden />
              <span data-testid="forum-thread-score">{t.score}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <MessageSquare size={12} aria-hidden />
              {replies ? plural(replies, 'reply', 'replies') : 'No replies yet'}
            </span>
            <Faces faces={t.faces} />
            <span className="ml-auto shrink-0" title={new Date(t.lastPostAt).toLocaleString()}>
              {ago(t.lastPostAt)}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

/** A textarea that sends on Cmd or Ctrl + Enter and counts down near the limit. */
function Composer({
  value,
  onChange,
  onSend,
  onCancel,
  busy,
  placeholder,
  label,
  send = 'Reply',
  rows = 2,
  autoFocus,
  testId,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onCancel?: () => void;
  busy: boolean;
  placeholder: string;
  label: string;
  send?: string;
  rows?: number;
  autoFocus?: boolean;
  testId: string;
}) {
  const left = POST_MAX - value.length;
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && value.trim() && !busy) {
      e.preventDefault();
      onSend();
    }
    if (e.key === 'Escape' && onCancel) onCancel();
  };
  return (
    <div className="space-y-2">
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={keys}
        placeholder={placeholder}
        aria-label={label}
        rows={rows}
        maxLength={POST_MAX}
        autoFocus={autoFocus}
        className="resize-none text-[14px]"
        data-testid={`${testId}-body`}
      />
      <div className="flex items-center gap-2">
        <span className={cx('text-[11.5px] tabular', left < 100 ? 'text-warn' : 'text-ink-3')}>
          {left < 200 ? `${left} left` : <span className="hidden sm:inline">⌘ Enter to send</span>}
        </span>
        <span className="flex-1" />
        {onCancel && (
          <Button
            size="sm"
            variant="ghost"
            className={TAP}
            onClick={onCancel}
            data-testid={`${testId}-cancel`}
          >
            Cancel
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          className={TAP}
          disabled={busy || !value.trim()}
          loading={busy}
          onClick={onSend}
          data-testid={`${testId}-send`}
        >
          {send}
        </Button>
      </div>
    </div>
  );
}

function NewThread({
  user,
  group,
  track,
  companies,
  onCancel,
  onDone,
}: {
  user: User;
  group: SchoolGroup;
  track: string;
  companies: string[];
  onCancel: () => void;
  onDone: (threadId: string) => void;
}) {
  const [company, setCompany] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // a company that already has a thread here gets added to, never a second thread: say so before they write
  const existing = companies.find((c) => c.toLowerCase() === company.trim().toLowerCase());
  const go = async () => {
    if (!company.trim() || !body.trim()) return;
    setBusy(true);
    const r = await startThread(user, group.slug, { track, company: company.trim(), body: body.trim() });
    setBusy(false);
    if (r.ok) onDone(r.value.threadId);
    else setProblem(r.message);
  };
  return (
    <div
      className="mb-3 space-y-2 rounded-[12px] border border-line-2 bg-canvas-2/30 p-3"
      data-testid="forum-composer"
    >
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">
          <CompanyLogo name={company.trim() || ' '} size={16} decorative />
        </span>
        <Input
          value={company}
          onChange={(e) => setCompany(e.target.value)}
          placeholder="Company, like Goldman Sachs"
          aria-label="Company"
          maxLength={80}
          className="pl-9"
          autoFocus
          data-testid="forum-company"
        />
      </div>
      {existing && (
        <p className="text-[12px] text-ink-3" data-testid="forum-company-exists">
          {existing} already has a thread here: your post is added to it.
        </p>
      )}
      <Composer
        value={body}
        onChange={setBody}
        onSend={() => void go()}
        onCancel={onCancel}
        busy={busy}
        placeholder="What you know: the process, the timing, what they ask, who to talk to"
        label="First post"
        send="Post"
        rows={4}
        testId="forum-new-post"
      />
      {problem && <Problem text={problem} />}
    </div>
  );
}

function ThreadView({
  user,
  group,
  id,
  onBack,
  onStanding,
}: {
  user: User;
  group: SchoolGroup;
  id: string;
  onBack: () => void;
  onStanding: (s: GroupStanding) => void;
}) {
  const toast = useToast();
  const [thread, setThread] = useState<ForumThread>();
  const [posts, setPosts] = useState<ForumPost[]>();
  const [failed, setFailed] = useState<string>();
  const [replySort, setReplySort] = useState<ReplySort>('top');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // the reply open under one post, and the post being edited
  const [answering, setAnswering] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const bottom = useRef<HTMLDivElement>(null);
  void onStanding;
  useEffect(() => {
    void readThread(user, group.slug, id).then((r) => {
      if (r.ok) {
        setThread(r.value.thread);
        setPosts(r.value.posts);
        void markSeen(user.id, id, r.value.thread.posts);
      } else setFailed(r.message);
    });
  }, [group.slug, id]);
  const ordered = useMemo(() => (posts ? orderPosts(posts, replySort) : []), [posts, replySort]);
  const put = (p: ForumPost) => setPosts((all) => all?.map((x) => (x.id === p.id ? p : x)));
  const say = (text: string) => toast.push({ text, tone: 'bad' });

  const send = async (body: string, parentId?: string) => {
    setBusy(true);
    const r = await replyInThread(user, group.slug, id, body.trim(), parentId);
    setBusy(false);
    if (!r.ok) {
      say(r.message);
      return false;
    }
    setPosts((p) => [...(p ?? []), r.value]);
    setThread((t) => t && { ...t, posts: t.posts + 1 });
    void markSeen(user.id, id, (thread?.posts ?? 0) + 1);
    return true;
  };
  const vote = async (p: ForumPost, value: -1 | 0 | 1) => {
    put(withVote(p, value));
    const r = await movePost(user, group.slug, p.id, { move: 'vote', value });
    if (r.ok) put(r.value.post);
    else {
      put(p);
      say(r.message);
    }
  };
  const edit = async (p: ForumPost, body: string) => {
    put({ ...p, body, editedAt: new Date().toISOString() });
    setEditing(undefined);
    const r = await movePost(user, group.slug, p.id, { move: 'edit', body });
    if (r.ok) put(r.value.post);
    else {
      put(p);
      say(r.message);
    }
  };
  const remove = async (p: ForumPost) => {
    const r = await movePost(user, group.slug, p.id, { move: 'delete' });
    if (!r.ok) return say(r.message);
    if (r.value.threadGone) {
      toast.push({ text: 'Deleted. The thread had no other posts, so it is closed.', tone: 'good' });
      return onBack();
    }
    const answered = posts?.some((x) => x.parentId === p.id && !x.deleted);
    setPosts((all) =>
      answered ? all?.map((x) => (x.id === p.id ? r.value.post : x)) : all?.filter((x) => x.id !== p.id),
    );
    setThread((t) => t && { ...t, posts: Math.max(0, t.posts - 1) });
    toast.push({ text: 'Post deleted', tone: 'good' });
  };
  const report = async (p: ForumPost) => {
    put({ ...p, reported: true });
    const r = await movePost(user, group.slug, p.id, { move: 'report' });
    if (r.ok) {
      put(r.value.post);
      toast.push({ text: 'Reported. Thanks: three reports hide a post.', tone: 'good' });
    } else {
      put(p);
      say(r.message);
    }
  };

  const replies = ordered.length - 1;
  return (
    <div data-testid="forum-thread-view">
      <div className="mb-3 flex items-center gap-2.5">
        <Button
          size="sm"
          variant="ghost"
          className={cx('-ml-2 px-2', TAP)}
          onClick={onBack}
          aria-label="Back to threads"
          data-testid="forum-back"
        >
          <ArrowLeft size={15} aria-hidden />
        </Button>
        {thread && (
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-line-2 bg-canvas-2/50">
            <CompanyLogo name={thread.company} size={18} decorative />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold leading-snug">{thread?.company ?? 'Thread'}</h3>
          {thread && (
            <div className="text-[12px] text-ink-3">
              {trackName(thread.track)} · {plural(thread.posts, 'post')}
            </div>
          )}
        </div>
      </div>
      {failed ? (
        <Problem text={failed} />
      ) : !posts ? (
        <div className="space-y-3">
          <Skeleton className="h-28 rounded-[12px]" />
          <Skeleton className="h-16 rounded-[12px]" />
        </div>
      ) : (
        <>
          <ul>
            {ordered.map(({ post, depth }, i) => (
              <li key={post.id} data-depth={depth}>
                {i === 1 && (
                  <div className="mb-1 mt-4 flex items-center gap-2 border-t border-line-2 pt-3">
                    <span className="text-[13px] font-medium" data-testid="forum-reply-count">
                      {plural(replies, 'reply', 'replies')}
                    </span>
                    <span className="flex-1" />
                    <SegmentedControl
                      options={[
                        { value: 'top', label: 'Top', title: 'Best first', testId: 'forum-replies-top' },
                        { value: 'new', label: 'New', title: 'Newest first', testId: 'forum-replies-new' },
                      ]}
                      value={replySort}
                      onChange={setReplySort}
                      label="Sort replies"
                    />
                  </div>
                )}
                <PostItem
                  post={post}
                  first={i === 0}
                  depth={depth}
                  editing={editing === post.id}
                  answering={answering === post.id}
                  busy={busy}
                  onVote={(v) => void vote(post, v)}
                  onAnswer={() => setAnswering((a) => (a === post.id ? undefined : post.id))}
                  onSendAnswer={async (body) => {
                    if (await send(body, post.id)) setAnswering(undefined);
                  }}
                  onEdit={() => setEditing(post.id)}
                  onSaveEdit={(body) => void edit(post, body)}
                  onCancelEdit={() => setEditing(undefined)}
                  onDelete={() => void remove(post)}
                  onReport={() => void report(post)}
                />
              </li>
            ))}
          </ul>
          {replies === 0 && (
            <p
              className="mt-3 border-t border-line-2 pt-3 text-[13px] text-ink-3"
              data-testid="forum-no-replies"
            >
              No replies yet. Add what you know, or ask what you want to know.
            </p>
          )}
          <div
            ref={bottom}
            className="sticky bottom-0 -mx-1 mt-4 border-t border-line-2 bg-canvas/95 px-1 pb-1 pt-3 backdrop-blur"
            data-testid="forum-reply"
          >
            <Composer
              value={text}
              onChange={setText}
              onSend={() =>
                void send(text).then((ok) => {
                  if (ok) setText('');
                })
              }
              busy={busy}
              placeholder={`Add to the ${thread?.company ?? ''} thread`}
              label="Reply"
              testId="forum-reply"
            />
          </div>
        </>
      )}
    </div>
  );
}

/** The vote pill: up, the score, down. Up is "helpful" and gives the author 2 ELO; down only ranks the post lower. */
function VotePill({ post, onVote }: { post: ForumPost; onVote: (v: -1 | 0 | 1) => void }) {
  const own = post.mine;
  const btn =
    'inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:cursor-default disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 pointer-coarse:h-9 pointer-coarse:w-9';
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-full border',
        post.myVote === 1
          ? 'border-accent/30 bg-accent/10'
          : post.myVote === -1
            ? 'border-line bg-canvas-2'
            : 'border-line-2',
      )}
      data-testid="forum-vote"
    >
      <button
        type="button"
        className={cx(btn, post.myVote === 1 ? 'text-accent' : 'text-ink-3 hover:text-accent')}
        aria-label="Helpful"
        aria-pressed={post.myVote === 1}
        title={own ? 'Your own post' : `Helpful: gives ${post.author.name.split(' ')[0]} 2 ELO`}
        disabled={own}
        onClick={() => onVote(post.myVote === 1 ? 0 : 1)}
        data-testid="forum-helpful"
      >
        <ArrowBigUp size={17} fill={post.myVote === 1 ? 'currentColor' : 'none'} aria-hidden />
      </button>
      <span
        className={cx(
          'min-w-[1.5ch] text-center text-[12.5px] font-medium tabular',
          post.myVote === 1 ? 'text-accent' : post.myVote === -1 ? 'text-ink-2' : 'text-ink-2',
        )}
        data-testid="forum-score"
      >
        {post.score}
      </span>
      <button
        type="button"
        className={cx(btn, post.myVote === -1 ? 'text-ink' : 'text-ink-3 hover:text-ink')}
        aria-label="Not helpful"
        aria-pressed={post.myVote === -1}
        title={own ? 'Your own post' : 'Not helpful: moves it down. Costs nobody anything'}
        disabled={own}
        onClick={() => onVote(post.myVote === -1 ? 0 : -1)}
        data-testid="forum-downvote"
      >
        <ArrowBigDown size={17} fill={post.myVote === -1 ? 'currentColor' : 'none'} aria-hidden />
      </button>
    </span>
  );
}

function Byline({ m, post, first }: { m: CommunityMember; post: ForumPost; first: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Avatar name={m.name} src={m.avatarUrl ?? undefined} size={first ? 28 : 24} lazy />
      <span className="min-w-0 truncate text-[13.5px] font-medium">{m.name}</span>
      <LevelPill level={m.level} />
      <span className="shrink-0 text-[12px] text-ink-3" title={new Date(post.createdAt).toLocaleString()}>
        {ago(post.createdAt)}
        {post.editedAt && (
          <span title={`Edited ${new Date(post.editedAt).toLocaleString()}`} data-testid="forum-edited">
            {' · edited'}
          </span>
        )}
      </span>
    </div>
  );
}

function PostItem({
  post,
  first,
  depth,
  editing,
  answering,
  busy,
  onVote,
  onAnswer,
  onSendAnswer,
  onEdit,
  onSaveEdit,
  onCancelEdit,
  onDelete,
  onReport,
}: {
  post: ForumPost;
  first: boolean;
  depth: 0 | 1;
  editing: boolean;
  answering: boolean;
  busy: boolean;
  onVote: (v: -1 | 0 | 1) => void;
  onAnswer: () => void;
  onSendAnswer: (body: string) => void;
  onEdit: () => void;
  onSaveEdit: (body: string) => void;
  onCancelEdit: () => void;
  onDelete: () => void;
  onReport: () => void;
}) {
  // a post voted well below zero folds away, the way a forum keeps noise out of the way without hiding it
  const [open, setOpen] = useState(post.score > COLLAPSE_AT);
  const [draft, setDraft] = useState(post.body);
  const [answer, setAnswer] = useState('');
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setDraft(post.body), [post.body, editing]);
  const shell = cx(
    'relative',
    depth === 1 ? 'ml-4 border-l-2 border-line-2 pl-3.5 pt-2.5' : first ? 'pt-1' : 'pt-4',
  );
  if (post.deleted)
    return (
      <div className={shell} data-testid="forum-post-item" data-state="deleted">
        <p className="text-[13px] italic text-ink-3">[deleted]</p>
      </div>
    );
  if (post.hidden && !post.mine)
    return (
      <div className={shell} data-testid="forum-post-item" data-state="hidden">
        <p className="text-[13px] italic text-ink-3">Hidden after reports from members.</p>
      </div>
    );
  if (!open)
    return (
      <div className={shell} data-testid="forum-post-item" data-state="folded">
        <button
          type="button"
          className={cx('text-[12.5px] text-ink-3 hover:text-ink', TAP)}
          onClick={() => setOpen(true)}
          data-testid="forum-unfold"
        >
          {post.author.name} · {post.score} · folded after down votes. Show
        </button>
      </div>
    );
  const menu: RowMenuItem[] = post.mine
    ? [
        { label: 'Edit', icon: <Pencil size={14} />, onSelect: onEdit, testId: 'forum-edit' },
        {
          label: 'Delete',
          icon: <Trash2 size={14} />,
          tone: 'bad',
          onSelect: () => setConfirming(true),
          testId: 'forum-delete',
        },
      ]
    : [
        {
          label: post.reported ? 'Reported' : 'Report',
          icon: <Flag size={14} />,
          onSelect: onReport,
          disabled: post.reported,
          title: post.reported ? 'You reported this post' : undefined,
          testId: 'forum-report',
        },
      ];
  return (
    <div className={shell} data-testid="forum-post-item" data-first={first || undefined}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Byline m={post.author} post={post} first={first} />
        </div>
        <RowMenu items={menu} label={`More for ${post.author.name}'s post`} testId="forum-post-menu" />
      </div>
      {post.hidden && post.mine && (
        <p
          className="mt-1.5 rounded-[8px] bg-warn-soft px-2.5 py-1.5 text-[12px]"
          data-testid="forum-hidden-note"
        >
          Members reported this post, so others no longer see it.
        </p>
      )}
      {editing ? (
        <div className="mt-2">
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={() => onSaveEdit(draft.trim())}
            onCancel={onCancelEdit}
            busy={false}
            placeholder="Your post"
            label="Edit post"
            send="Save"
            rows={3}
            autoFocus
            testId="forum-edit"
          />
        </div>
      ) : (
        <p
          className={cx(
            'mt-2 whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]',
            first ? 'text-[14.5px]' : 'text-[14px]',
          )}
          data-testid="forum-post-body"
        >
          {post.body}
        </p>
      )}
      {confirming && (
        <div
          className="mt-2 flex flex-wrap items-center gap-2 rounded-[10px] bg-canvas-2 px-3 py-2 text-[12.5px]"
          data-testid="forum-delete-confirm"
        >
          <span className="min-w-0 flex-1">Delete this post? Helpful votes on it stop counting.</span>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              setConfirming(false);
              onDelete();
            }}
            data-testid="forum-delete-yes"
          >
            Delete
          </Button>
        </div>
      )}
      {!editing && (
        <div className="mt-2 flex items-center gap-1">
          <VotePill post={post} onVote={onVote} />
          {depth === 0 && !first && (
            <Button
              size="sm"
              variant="ghost"
              className={cx('h-7 px-2 text-[12.5px] text-ink-3 hover:text-ink', TAP)}
              onClick={onAnswer}
              aria-expanded={answering}
              data-testid="forum-answer"
            >
              <CornerDownRight size={13} aria-hidden /> Reply
            </Button>
          )}
        </div>
      )}
      {answering && (
        <div className="ml-4 mt-2 border-l-2 border-line-2 pl-3.5" data-testid="forum-answer-box">
          <Composer
            value={answer}
            onChange={setAnswer}
            onSend={() => {
              onSendAnswer(answer);
              setAnswer('');
            }}
            onCancel={onAnswer}
            busy={busy}
            placeholder={`Reply to ${post.author.name.split(' ')[0]}`}
            label={`Reply to ${post.author.name}`}
            autoFocus
            testId="forum-answer"
          />
        </div>
      )}
    </div>
  );
}
