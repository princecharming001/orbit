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
  type ForumPost,
  type ForumSort,
  type ForumThread,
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
  CornerDownRight,
  Flag,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  markSeen,
  movePost,
  readForum,
  readThread,
  replyInThread,
  seenCounts,
  startThread,
} from '../../engine/community';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { Avatar, Button, cx, Input, Skeleton, Textarea, useToast } from '../../ui';
import { RowMenu, type RowMenuItem } from '../../ui/RowMenu';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { CompanyLogo } from '../CompanyLogo';
import { CompanyField } from './CompanyField';
import { LevelPill, Problem } from './GroupCommunity';

const TAP = 'pointer-coarse:min-h-11';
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

export function ForumTab({ user, group }: { user: User; group: SchoolGroup }) {
  const [open, setOpen] = useState<string>();
  const [sort, setSort] = useState<ForumSort>('hot');
  // the threads as this sort last showed them in this visit, here at once; another sort keeps the rows on screen until
  // its own land. In memory only: what members wrote is theirs to edit and delete
  const mine = `${user.id}:${group.slug}`;
  const [threads, setThreads] = useLastAnswer<ForumThread[]>(`forum:${mine}:${sort}`, {
    visitOnly: true,
    within: mine,
  });
  const [failed, setFailed] = useState<string>();
  const [query, setQuery] = useState('');
  const [seen, setSeen] = useState<Record<string, number>>({});
  const load = () => {
    if (open) return;
    void readForum(user, group.slug, undefined, sort).then((r) => {
      if (r.ok) {
        setThreads(r.value.threads);
        setFailed(undefined);
      } else setFailed(r.message);
    });
    void seenCounts(user.id).then(setSeen);
  };
  useEffect(load, [group.slug, open, sort]);

  if (open) return <ThreadView user={user} group={group} id={open} onBack={() => setOpen(undefined)} />;
  // a forum that could not be read leaves the threads from last time standing
  if (failed && !threads) return <Problem text={`The forum could not be read just now. ${failed}`} />;
  const q = query.trim().toLowerCase();
  const shown = (threads ?? []).filter(
    (t) =>
      !q ||
      t.company.toLowerCase().includes(q) ||
      t.snippet.toLowerCase().includes(q) ||
      (t.author?.name ?? t.startedBy).toLowerCase().includes(q),
  );
  return (
    <div data-testid="forum-channel">
      <NewPost user={user} group={group} onDone={setOpen} />
      {!threads ? (
        <div className="mt-4 space-y-3" data-testid="forum-loading">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 rounded-[12px]" />
          ))}
        </div>
      ) : threads.length ? (
        <>
          <div className="mb-3 mt-4 flex flex-wrap items-center gap-2">
            <SegmentedControl
              options={SORTS.map((s) => ({ ...s, testId: `forum-sort-${s.value}` }))}
              value={sort}
              onChange={setSort}
              label="Sort posts"
              data-testid="forum-sort"
            />
            {threads.length > 6 && (
              <label className="relative ml-auto min-w-[140px] flex-1 sm:max-w-[220px]">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
                  aria-hidden
                />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search posts"
                  aria-label="Search posts"
                  className="h-8 pl-8 text-[13px]"
                  data-testid="forum-search"
                />
              </label>
            )}
          </div>
          {shown.length ? (
            <ul className="space-y-2" data-testid="forum-threads">
              {shown.map((t) => (
                <ThreadCard key={t.id} t={t} seen={seen[t.id]} onOpen={() => setOpen(t.id)} />
              ))}
            </ul>
          ) : (
            <p className="px-1 py-4 text-[13px] text-ink-3" data-testid="forum-no-match">
              Nothing matches “{query.trim()}”.
            </p>
          )}
        </>
      ) : (
        <div
          className="mt-4 rounded-[12px] border border-dashed border-line px-4 py-7 text-center"
          data-testid="forum-empty"
        >
          <MessageSquare size={20} className="mx-auto text-ink-3" aria-hidden />
          <div className="mt-2 text-[14px] font-medium">No posts yet</div>
          <p className="mx-auto mt-1 max-w-[34ch] text-[13px] text-ink-2">
            Ask a question or share what you know about a company. Everyone in the group sees it.
          </p>
        </div>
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
        <span key={`${f.name}${i}`} className="flex rounded-full ring-2 ring-canvas">
          <Avatar name={f.name} src={f.avatarUrl ?? undefined} size={18} lazy />
        </span>
      ))}
    </span>
  );
}

/**
 * A post in the channel, a card like Reddit's and Circle's: who wrote it and when, the company it is about when it
 * names one, the start of what they wrote, then its score, replies and who wrote last. Unread replies are counted.
 */
function ThreadCard({ t, seen, onOpen }: { t: ForumThread; seen: number | undefined; onOpen: () => void }) {
  const unread = seen === undefined ? 0 : Math.max(0, t.posts - seen);
  const replies = Math.max(0, t.posts - 1);
  const author = t.author ?? { name: t.startedBy, avatarUrl: null };
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cx(
          'block w-full rounded-[12px] border border-line-2 bg-canvas px-3.5 py-3 text-left transition-[border-color,box-shadow] hover:border-line hover:shadow-[0_1px_3px_rgba(0,0,0,0.06)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
          TAP,
        )}
        data-testid="forum-thread"
        data-thread={t.id}
      >
        <span className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-3">
          <Avatar name={author.name} src={author.avatarUrl ?? undefined} size={20} lazy />
          <span
            className={cx('truncate text-ink', seen === undefined ? 'font-semibold' : 'font-medium')}
            data-testid="forum-thread-author"
          >
            {author.name}
          </span>
          <span className="shrink-0" title={new Date(t.createdAt).toLocaleString()}>
            · {ago(t.createdAt)}
          </span>
          {t.company && (
            <span
              className="inline-flex min-w-0 items-center gap-1 rounded-full border border-line-2 py-px pl-1 pr-2 text-[11.5px] text-ink-2"
              data-testid="forum-thread-company"
            >
              <CompanyLogo name={t.company} size={13} decorative />
              <span className="truncate">{t.company}</span>
            </span>
          )}
          {unread > 0 && (
            <span
              className="ml-auto shrink-0 rounded-full bg-accent px-1.5 py-px text-[11px] font-medium text-white tabular"
              data-testid="forum-unread"
            >
              {unread} new
            </span>
          )}
        </span>
        {t.snippet && (
          <span
            className="mt-1.5 line-clamp-3 block text-[14px] leading-snug text-ink"
            data-testid="forum-snippet"
          >
            {t.snippet}
          </span>
        )}
        <span className="mt-2 flex items-center gap-3 text-[12px] text-ink-3 tabular">
          <span className="inline-flex items-center gap-1" title="Votes on its posts, up minus down">
            <ArrowBigUp size={14} aria-hidden />
            <span data-testid="forum-thread-score">{t.score}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <MessageSquare size={12} aria-hidden />
            {replies ? plural(replies, 'reply', 'replies') : 'No replies yet'}
          </span>
          <Faces faces={replies ? t.faces : []} />
          {replies > 0 && (
            <span className="ml-auto shrink-0" title={new Date(t.lastPostAt).toLocaleString()}>
              last {ago(t.lastPostAt)}
            </span>
          )}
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
  above,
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
  /** a field that sits in the bottom row, left of the buttons */
  above?: ReactNode;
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
        {above && <div className="min-w-0 flex-1">{above}</div>}
        <span className={cx('shrink-0 text-[11.5px] tabular', left < 100 ? 'text-warn' : 'text-ink-3')}>
          {left < 200 ? `${left} left` : <span className="hidden sm:inline">⌘ Enter to send</span>}
        </span>
        {!above && <span className="flex-1" />}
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

/**
 * Start a post: a quiet line that opens into a box on a tap, the way LinkedIn and Circle start one. The company is
 * optional; when named, its logo stands in the field and on the post.
 */
function NewPost({
  user,
  group,
  onDone,
}: {
  user: User;
  group: SchoolGroup;
  onDone: (threadId: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [company, setCompany] = useState('');
  const [picked, setPicked] = useState<string>();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const close = () => {
    setOpened(false);
    setProblem(undefined);
  };
  const go = async () => {
    if (!body.trim()) return;
    setBusy(true);
    const r = await startThread(user, group.slug, {
      company: company.trim() || undefined,
      body: body.trim(),
    });
    setBusy(false);
    if (!r.ok) return setProblem(r.message);
    setBody('');
    setCompany('');
    setPicked(undefined);
    close();
    onDone(r.value.threadId);
  };
  if (!opened)
    return (
      <button
        type="button"
        onClick={() => setOpened(true)}
        className={cx(
          'flex w-full items-center gap-2.5 rounded-[12px] border border-line-2 bg-canvas px-3 py-2.5 text-left text-[14px] text-ink-3 transition-colors hover:border-line',
          TAP,
        )}
        data-testid="forum-new"
      >
        <Avatar name={user.fullName || 'You'} src={user.avatarUrl} size={28} />
        <span className="min-w-0 flex-1 truncate">Ask the group or share what you know</span>
        <Plus size={16} className="shrink-0" aria-hidden />
      </button>
    );
  return (
    <div className="space-y-2 rounded-[12px] border border-line bg-canvas p-3" data-testid="forum-composer">
      <Composer
        value={body}
        onChange={setBody}
        onSend={() => void go()}
        onCancel={close}
        busy={busy}
        placeholder="A question, a tip, how a process went"
        label="New post"
        send="Post"
        rows={3}
        autoFocus
        testId="forum-new-post"
        above={
          <CompanyField
            user={user}
            value={company}
            picked={picked}
            onChange={(v, p) => {
              setCompany(v);
              setPicked(p);
            }}
            small
            className="max-w-[240px]"
            testId="forum-company"
          />
        }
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
}: {
  user: User;
  group: SchoolGroup;
  id: string;
  onBack: () => void;
}) {
  const toast = useToast();
  // the thread as it was last open in this visit, here at once and read again behind
  const [kept, setKept, , forget] = useLastAnswer<{ thread: ForumThread; posts: ForumPost[] }>(
    `forum:thread:${user.id}:${group.slug}:${id}`,
    { visitOnly: true },
  );
  const thread = kept?.thread;
  const posts = kept?.posts;
  const setPosts = (next: (all: ForumPost[] | undefined) => ForumPost[] | undefined) =>
    setKept((k) => {
      const posts = k && next(k.posts);
      return k && posts ? { ...k, posts } : k;
    });
  const setThread = (next: (t: ForumThread) => ForumThread) =>
    setKept((k) => k && { ...k, thread: next(k.thread) });
  const [failed, setFailed] = useState<string>();
  const [replySort, setReplySort] = useState<ReplySort>('top');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // the reply open under one post, and the post being edited
  const [answering, setAnswering] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void readThread(user, group.slug, id).then((r) => {
      if (r.ok) {
        setKept({ thread: r.value.thread, posts: r.value.posts });
        void markSeen(user.id, id, r.value.thread.posts);
      } else {
        // a thread the server no longer shows is not shown from memory the next time either
        forget();
        setFailed(r.message);
      }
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
    setThread((t) => ({ ...t, posts: t.posts + 1 }));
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
      toast.push({ text: 'Post deleted', tone: 'good' });
      return onBack();
    }
    const answered = posts?.some((x) => x.parentId === p.id && !x.deleted);
    setPosts((all) =>
      answered ? all?.map((x) => (x.id === p.id ? r.value.post : x)) : all?.filter((x) => x.id !== p.id),
    );
    setThread((t) => ({ ...t, posts: Math.max(0, t.posts - 1) }));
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
          aria-label="Back to the forum"
          data-testid="forum-back"
        >
          <ArrowLeft size={15} aria-hidden />
        </Button>
        {thread &&
          (thread.company ? (
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-line-2 bg-canvas-2/50">
              <CompanyLogo name={thread.company} size={18} decorative />
            </span>
          ) : (
            <Avatar
              name={thread.author?.name ?? thread.startedBy}
              src={thread.author?.avatarUrl ?? undefined}
              size={32}
            />
          ))}
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold leading-snug">
            {thread ? thread.company || `${thread.author?.name ?? thread.startedBy}'s post` : 'Post'}
          </h3>
          {thread && (
            <div className="text-[12px] text-ink-3">
              {plural(Math.max(0, thread.posts - 1), 'reply', 'replies')}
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
        title={own ? 'Your own post' : 'Helpful'}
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
