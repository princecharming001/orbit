/**
 * Plan 46: one post in the feed, laid out like X's reply card. The author's photo on the left and everything else in
 * one column beside it: name, time and headline, the post's words cut after a few lines with "see more", one quiet line
 * of why it is worth a comment, then the comment Orbit already wrote in its own tinted box ("Replying to", the words,
 * and small pills to rewrite them). A click into the words edits them. Under the box: the word count on the left,
 * Message and the Send pill on the right. The name opens the author in Orbit; LinkedIn's logo beside it opens LinkedIn.
 * Skip is a quiet × in the corner.
 */
import {
  COMMENT_DM_MAX_CHARS,
  COMMENT_MEDIA_MAX,
  COMMENT_REDRAFT_STYLES,
  type CommentCard,
  type CommentMedia,
  type CommentRedraftStyle,
} from '@orbit/core';
import { Check, Clock, ExternalLink, Play, RotateCcw, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import {
  ASK_WORDS,
  agoShort,
  blockingProblem,
  dmBlockingProblem,
  dmFallback,
  dueWords,
  errorWords,
  firstName,
  isSent,
  knowsAuthor,
  postPreview,
  REDRAFT_LABELS,
  softProblem,
  whoLine,
  whyChips,
  wordCount,
} from '../../engine/comments';
import { Avatar, Button, Chip, cx, Skeleton, Working } from '../../ui';
import { IconButton } from '../../ui/IconButton';
import { LinkedInLogo } from '../../ui/LinkedInName';
import { FitTextarea } from '../FitTextarea';

/** The student, as the comment box shows them. */
export interface Me {
  name: string;
  photo?: string;
}

const CARD =
  'rounded-[12px] border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.05),0_1px_6px_rgba(0,0,0,0.03)]';

/**
 * The author's name, which opens them in Orbit (added to People when they are not there yet), then LinkedIn's small
 * logo, which opens their LinkedIn.
 */
function AuthorName({
  card,
  onOpenPerson,
  className,
}: {
  card: CommentCard;
  onOpenPerson?: () => void;
  className?: string;
}) {
  return (
    <>
      {onOpenPerson ? (
        <button
          type="button"
          onClick={onOpenPerson}
          title={`Open ${card.author.name} in Orbit`}
          className={cx(
            'min-w-0 truncate text-left text-ink hover:underline focus-visible:underline focus-visible:outline-none',
            className,
          )}
          data-testid="comment-author"
        >
          {card.author.name}
        </button>
      ) : (
        <span className={cx('min-w-0 truncate text-ink', className)} data-testid="comment-author">
          {card.author.name}
        </span>
      )}
      {card.author.url && (
        <a
          href={card.author.url}
          target="_blank"
          rel="noopener noreferrer"
          title="Open their LinkedIn"
          aria-label={`${card.author.name} on LinkedIn`}
          className="shrink-0 self-center rounded-[3px] opacity-80 hover:opacity-100"
          data-testid="comment-author-linkedin"
        >
          <LinkedInLogo size={14} />
        </a>
      )}
    </>
  );
}

/**
 * The row beside the photo: name and time on the first line, the headline under it, Skip as a quiet × at the far
 * right. The post itself runs under it, across the whole card.
 */
function Header({
  card,
  now,
  onSkip,
  onOpenPerson,
}: {
  card: CommentCard;
  now: Date;
  onSkip?: () => void;
  /** the author's page in Orbit */
  onOpenPerson?: () => void;
}) {
  const who = whoLine(card.author);
  const ago = agoShort(card.postedAt, now);
  const ask = ASK_WORDS[card.ask] || (card.event ? 'Recruiting event' : '');
  const when = ago === 'Just now' ? 'now' : ago;
  return (
    <div className="flex min-w-0 items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[14px] leading-5">
          <AuthorName card={card} onOpenPerson={onOpenPerson} className="font-semibold" />
          {ago && (
            <>
              <span className="text-ink-3" aria-hidden>
                ·
              </span>
              {card.url ? (
                <a
                  href={card.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open the post on LinkedIn"
                  className="shrink-0 text-ink-3 hover:text-ink hover:underline"
                  data-testid="comment-time"
                >
                  {when}
                </a>
              ) : (
                <span className="shrink-0 text-ink-3" data-testid="comment-time">
                  {when}
                </span>
              )}
            </>
          )}
          {ask && (
            <Chip tone="accent" className="ml-1 shrink-0" data-testid="comment-ask">
              {ask}
            </Chip>
          )}
        </div>
        {who && <div className="truncate text-[13px] leading-5 text-ink-3">{who}</div>}
      </div>
      {onSkip && (
        <IconButton
          icon={X}
          label="Skip this post"
          onClick={onSkip}
          className="-mr-2 shrink-0"
          data-testid="comment-skip"
        />
      )}
    </div>
  );
}

/** Under the post, one quiet line: why it is worth a comment now, then how many reacted. */
function PostMeta({ card, now }: { card: CommentCard; now: Date }) {
  const chips = whyChips(card, now);
  const parts: React.ReactNode[] = chips.map((c) => (
    <span
      key={c.key}
      className={c.tone === 'good' ? 'text-good' : undefined}
      data-testid={`comment-why-${c.key}`}
    >
      {c.text}
    </span>
  ));
  if (card.reactions !== undefined) parts.push(<span key="reactions">{card.reactions} reactions</span>);
  if (!parts.length) return null;
  return (
    <div
      className="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12.5px] text-ink-3"
      data-testid={chips.length ? 'comment-why' : undefined}
    >
      {parts.map((part, i) => (
        <span key={(part as { key: string }).key} className="inline-flex items-center gap-1.5">
          {i > 0 && <span aria-hidden>·</span>}
          {part}
        </span>
      ))}
    </div>
  );
}

/** The post's words, cut after a few lines until the student asks for the rest, then its pictures. */
function PostText({ card }: { card: CommentCard }) {
  const [open, setOpen] = useState(false);
  const { text, cut } = postPreview(card.body, 220, 3);
  return (
    <>
      <div
        className="mt-3 whitespace-pre-wrap text-[14px] leading-[1.55] text-ink"
        data-testid="comment-post-body"
      >
        {open || !cut ? card.body.trim() : text}
        {cut && (
          <>
            {!open && '... '}
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className={cx('text-ink-3 hover:text-ink hover:underline', open && 'ml-1')}
              data-testid="comment-see-more"
            >
              {open ? 'see less' : 'see more'}
            </button>
          </>
        )}
      </div>
      <PostMedia media={card.media} url={card.url} />
    </>
  );
}

/** One picture of a post, or a video's cover with a play badge (the video opens on LinkedIn). */
function MediaTile({
  item,
  url,
  className,
  onBroken,
}: {
  item: CommentMedia;
  url?: string;
  className?: string;
  onBroken: () => void;
}) {
  const img = (
    <img
      src={item.url}
      alt=""
      width={item.width}
      height={item.height}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={onBroken}
      className="block h-full max-h-[inherit] w-full object-cover"
    />
  );
  if (item.type !== 'video')
    return (
      <div className={cx('overflow-hidden bg-canvas-2', className)} data-testid="comment-media-image">
        {img}
      </div>
    );
  const badge = (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white shadow-[0_1px_4px_rgba(0,0,0,0.3)] transition-transform group-hover:scale-105">
        <Play size={18} className="ml-0.5" fill="currentColor" aria-hidden />
      </span>
    </span>
  );
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Play the video on LinkedIn"
      className={cx('group relative block overflow-hidden bg-canvas-2', className)}
      data-testid="comment-media-video"
    >
      {img}
      {badge}
    </a>
  ) : (
    <div className={cx('relative overflow-hidden bg-canvas-2', className)} data-testid="comment-media-video">
      {img}
      {badge}
    </div>
  );
}

/** The post's pictures under its words: one at full width, two to four in a tidy grid. One that fails to load goes. */
function PostMedia({ media, url }: { media?: CommentMedia[]; url?: string }) {
  const [broken, setBroken] = useState<string[]>([]);
  const items = (media ?? [])
    .filter((m) => m.url.startsWith('https://') && !broken.includes(m.url))
    .slice(0, COMMENT_MEDIA_MAX);
  if (!items.length) return null;
  const drop = (u: string) => () => setBroken((b) => (b.includes(u) ? b : [...b, u]));
  if (items.length === 1) {
    const one = items[0]!;
    return (
      <div className="mt-3" data-testid="comment-media" data-count={1}>
        <MediaTile
          item={one}
          url={url}
          onBroken={drop(one.url)}
          className="max-h-[420px] w-full rounded-[10px]"
        />
      </div>
    );
  }
  return (
    <div
      className="mt-3 grid grid-cols-2 gap-1 overflow-hidden rounded-[10px]"
      data-testid="comment-media"
      data-count={items.length}
    >
      {items.map((m, i) => (
        <MediaTile
          key={m.url}
          item={m}
          url={url}
          onBroken={drop(m.url)}
          // two side by side; three: the first takes the whole top row; four: two by two
          className={
            items.length === 2
              ? 'aspect-[4/5]'
              : items.length === 3 && i === 0
                ? 'col-span-2 aspect-[2/1]'
                : 'aspect-square'
          }
        />
      ))}
    </div>
  );
}

/**
 * A post waiting in the feed: the comment ready to send, with one-tap rewrites under it, and a message to the author as
 * the other way in. Once sent, the card folds to who it was for and what was said.
 */
export function FeedCard({
  card,
  now,
  me,
  selected,
  onSelect,
  onSend,
  onSkip,
  onDm,
  onRedraft,
  onOpenPerson,
}: {
  card: CommentCard;
  now: Date;
  me: Me;
  /** the author's page in Orbit (added to People when they are not there yet) */
  onOpenPerson?: () => void;
  /** the post the keys act on */
  selected?: boolean;
  onSelect?: () => void;
  onSend: (text: string) => void;
  onSkip: () => void;
  onDm: (text: string) => void;
  /** another version of the comment; answers the new words, or nothing when it did not work */
  onRedraft?: (style: CommentRedraftStyle, text: string) => Promise<string | undefined>;
}) {
  const [text, setText] = useState(card.draft ?? '');
  const [dmOpen, setDmOpen] = useState(false);
  const [dmText, setDmText] = useState(card.dmDraft || dmFallback(card));
  // the plain message, for someone the student already talks to: only while they have not typed over it
  useEffect(() => {
    if (!dmOpen || card.dmDraft) return;
    let gone = false;
    void knowsAuthor(card)
      .then((known) => {
        if (known && !gone) setDmText((t) => (t === dmFallback(card) ? dmFallback(card, true) : t));
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [dmOpen, card]);
  const [rewriting, setRewriting] = useState<CommentRedraftStyle>();
  const boxId = useId();
  const dmId = useId();
  // sent, or waiting a few seconds to go: the student sees both as sent
  const sent = isSent(card.status);
  const dmSent = card.dm?.status === 'sent';
  const stop = blockingProblem(text);
  const dmStop = dmBlockingProblem(dmText);
  const soft = softProblem(text, card.ask);
  const failed = errorWords(card.error);
  const due = dueWords(card.dueAt);
  const first = firstName(card.author.name);
  const words = wordCount(text);

  const rewrite = async (style: CommentRedraftStyle) => {
    if (!onRedraft || rewriting) return;
    setRewriting(style);
    try {
      const next = await onRedraft(style, text);
      // what the student typed while it was being written stays theirs
      if (next) setText((now) => (now === text ? next : now));
    } finally {
      setRewriting(undefined);
    }
  };

  // the post as LinkedIn draws it: photo and name in one row, then the post, its media and the comment across the
  // whole card, with no indent down the left
  const post = (onSkipHere?: () => void) => (
    <div>
      <div className="flex items-center gap-3">
        <Avatar name={card.author.name} src={card.author.photo} size={40} lazy />
        <div className="min-w-0 flex-1">
          <Header card={card} now={now} onSkip={onSkipHere} onOpenPerson={onOpenPerson} />
        </div>
      </div>
      <PostText card={card} />
      {!sent && <PostMeta card={card} now={now} />}
    </div>
  );

  if (sent)
    return (
      <article
        className={cx(CARD, 'p-4 sm:p-5', selected && 'ring-2 ring-accent/35')}
        data-testid="comment-card"
        data-card-id={card.id}
        data-status="posted"
        onFocusCapture={onSelect}
        onMouseDown={onSelect}
      >
        {post()}
        <div className="mt-4 rounded-[10px] bg-canvas-2 px-3.5 py-3" data-testid="comment-final">
          <div className="text-[12.5px] font-medium text-ink-2">{me.name || 'You'}</div>
          <p className="mt-0.5 whitespace-pre-wrap text-[14.5px] leading-[1.55] text-ink">
            {card.final ?? text}
          </p>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          {card.status === 'posted' ? (
            <span className="inline-flex items-center gap-1.5 text-good" data-testid="comment-posted">
              <Check size={14} aria-hidden /> Commented on LinkedIn
            </span>
          ) : (
            // sent from the student's side; Orbit spaces sends out so LinkedIn sees one at a time, which is said
            // quietly after the done state (never "Sending")
            <span className="inline-flex items-center gap-1.5 text-good" data-testid="comment-sending">
              <Check size={14} aria-hidden /> Sent
              <span className="text-ink-3">· shows on LinkedIn {due ? `at ${due}` : 'in a moment'}</span>
            </span>
          )}
          {card.url && (
            <a
              href={card.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-ink-3 hover:text-ink hover:underline"
            >
              View post <ExternalLink size={12} aria-hidden />
            </a>
          )}
          {dmSent && (
            <span className="inline-flex items-center gap-1.5 text-good" data-testid="comment-dm-sent">
              <Check size={14} aria-hidden /> Message sent. {first || 'They'} is in your pipeline.
            </span>
          )}
        </div>
      </article>
    );

  return (
    <article
      className={cx(CARD, 'p-4 transition-shadow sm:p-5', selected && 'ring-2 ring-accent/35')}
      data-testid="comment-card"
      data-card-id={card.id}
      data-status={card.status}
      data-selected={selected ? 'true' : undefined}
      onFocusCapture={onSelect}
      onMouseDown={onSelect}
    >
      {post(onSkip)}

      {/* the reply in its own tinted box, as Nextdoor and LinkedIn set a comment apart from the post it answers */}
      <div className="mt-4">
        <div
          className={cx(
            'rounded-[10px] border border-transparent bg-canvas-2 px-3.5 pb-2.5 pt-2.5 transition-colors focus-within:border-line focus-within:bg-canvas',
            rewriting && 'animate-pulse',
          )}
        >
          <label htmlFor={boxId} className="block text-[12px] text-ink-3">
            Replying to <span className="font-medium text-ink-2">{first || 'them'}</span>
          </label>
          <div className="mt-0.5 cursor-text" data-testid="comment-draft">
            <FitTextarea
              id={boxId}
              value={text}
              minRows={1}
              disabled={!!rewriting}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Cmd or Ctrl with Enter sends, as in X's and LinkedIn's own boxes; Escape leaves the box
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if (!stop) onSend(text);
                } else if (e.key === 'Escape') e.currentTarget.blur();
              }}
              placeholder="Write a comment"
              className="block cursor-text !rounded-none !border-0 !bg-transparent !p-0 !text-[14.5px] !leading-[1.55] !text-ink focus:!ring-0"
              data-testid="comment-text"
            />
          </div>
          {onRedraft && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5" data-testid="comment-rewrites">
              {COMMENT_REDRAFT_STYLES.map((style) => (
                <button
                  key={style}
                  type="button"
                  onClick={() => void rewrite(style)}
                  disabled={!!rewriting}
                  className="inline-flex h-6 items-center gap-1 rounded-full border border-line bg-canvas px-2.5 text-[12px] text-ink-2 transition-colors hover:border-[#cfccc6] hover:text-ink disabled:cursor-default disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20"
                  data-testid={`comment-rewrite-${style}`}
                >
                  {rewriting === style && <Working />}
                  {REDRAFT_LABELS[style]}
                </button>
              ))}
            </div>
          )}
        </div>
        {soft && <p className="mt-1.5 text-[12px] text-warn">{soft}</p>}
        {failed && <p className="mt-1.5 text-[12px] text-ink-3">{failed}</p>}
        {card.dm?.status === 'queued' && (
          <p className="mt-2 text-[13px] text-ink-3" data-testid="comment-dm-queued">
            Message sent. LinkedIn was busy, so it lands there in a few minutes.
          </p>
        )}
        {dmSent && (
          <p
            className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-good"
            data-testid="comment-dm-sent"
          >
            <Check size={14} aria-hidden /> Message sent. {first || 'They'} is in your pipeline.
          </p>
        )}

        {/* the count on the left, Message and Send on the right */}
        <div className="mt-3 flex items-center gap-2">
          {due ? (
            <span
              className="mr-auto inline-flex items-center gap-1 text-[12px] text-ink-3"
              data-testid="comment-due"
            >
              <Clock size={13} aria-hidden /> Sends at {due}
            </span>
          ) : (
            <span
              className={cx(
                'mr-auto text-[12px] tabular-nums',
                // a comment of a few words says nothing; a short one reads as a person's, so only those are amber
                words > 0 && words < 8 ? 'text-warn' : 'text-ink-3',
              )}
              data-testid="comment-words"
            >
              {words} words
            </span>
          )}
          {!dmSent && card.dm?.status !== 'queued' && (
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full"
              onClick={() => setDmOpen((o) => !o)}
              aria-expanded={dmOpen}
              data-testid="comment-dm-toggle"
            >
              Message {first || 'them'}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            className="rounded-full px-4"
            disabled={!!stop || !!rewriting}
            title={stop}
            onClick={() => onSend(text)}
            data-testid="comment-post"
          >
            Send
          </Button>
        </div>

        {dmOpen && !dmSent && card.dm?.status !== 'queued' && (
          <div className="mt-3 rounded-[10px] border border-line p-3" data-testid="comment-dm">
            <label htmlFor={dmId} className="mb-1.5 block text-[12.5px] text-ink-3">
              Private message to {first || 'them'}
            </label>
            <FitTextarea
              id={dmId}
              value={dmText}
              minRows={3}
              onChange={(e) => setDmText(e.target.value)}
              data-testid="comment-dm-text"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-3">
              <span>Not connected yet? It goes as the note on a connection request.</span>
              <span className="flex items-center gap-2">
                <span
                  className={cx('tabular-nums', dmText.trim().length > COMMENT_DM_MAX_CHARS && 'text-bad')}
                >
                  {dmText.trim().length}/{COMMENT_DM_MAX_CHARS}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="rounded-full"
                  disabled={!!dmStop}
                  title={dmStop}
                  onClick={() => onDm(dmText)}
                  data-testid="comment-dm-send"
                >
                  Send message
                </Button>
              </span>
            </div>
            {card.dm?.status === 'failed' && card.dm.problem && (
              <p className="mt-1.5 text-[12px] text-bad" data-testid="comment-dm-problem">
                {card.dm.problem}
              </p>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

/**
 * One post on the Sent or Skipped tab: who posted it and when, then what the student said (sent) or the start of the
 * post (skipped, with Bring back).
 */
export function HistoryRow({
  card,
  now,
  me,
  onRestore,
  onOpenPerson,
}: {
  card: CommentCard;
  now: Date;
  me: Me;
  onRestore?: () => void;
  onOpenPerson?: () => void;
}) {
  const sentAt = agoShort(card.postedAtOrbit, now);
  const said = card.final ?? card.draft ?? '';
  return (
    <div className="flex items-start gap-3 px-4 py-3.5" data-testid="comment-row" data-card-id={card.id}>
      <Avatar name={card.author.name} src={card.author.photo} size={36} lazy />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <AuthorName card={card} onOpenPerson={onOpenPerson} className="text-[13.5px] font-semibold" />
          </span>
          {card.author.company && <span className="text-[12px] text-ink-3">{card.author.company}</span>}
          {onRestore
            ? card.postedAt && (
                <span className="text-[12px] text-ink-3">· {agoShort(card.postedAt, now)}</span>
              )
            : sentAt && (
                <span className="text-[12px] text-ink-3">
                  · sent {sentAt === 'Just now' ? 'just now' : `${sentAt} ago`}
                </span>
              )}
        </div>
        {onRestore ? (
          <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-ink-2">
            {postPreview(card.body, 160, 2).text}
          </p>
        ) : (
          <p className="mt-1 line-clamp-3 text-[13px] leading-snug text-ink-2">
            <span className="font-medium text-ink">{me.name ? `${firstName(me.name)}: ` : 'You: '}</span>
            {said}
          </p>
        )}
      </div>
      {onRestore ? (
        <Button size="sm" variant="ghost" onClick={onRestore} data-testid="comment-restore">
          <RotateCcw size={13} aria-hidden /> Bring back
        </Button>
      ) : (
        card.url && (
          <a
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View the post on LinkedIn"
            className="shrink-0 rounded-full p-1.5 text-ink-3 hover:bg-canvas-2 hover:text-ink"
          >
            <ExternalLink size={14} aria-hidden />
          </a>
        )
      )}
    </div>
  );
}

/** Cards while the feed loads. */
export function CommentCardsSkeleton() {
  return (
    <div className="space-y-4" data-testid="comments-loading">
      {[0, 1].map((i) => (
        <div key={i} className={cx(CARD, 'p-5')}>
          <div className="flex items-center gap-3">
            <Skeleton className="h-11 w-11 rounded-full" />
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3 w-56" />
            </div>
          </div>
          <Skeleton className="mt-4 h-3.5 w-full" />
          <Skeleton className="mt-2 h-3.5 w-5/6" />
          <Skeleton className="mt-2 h-3.5 w-2/3" />
          <Skeleton className="mt-4 h-16 w-full rounded-[12px]" />
        </div>
      ))}
    </div>
  );
}
