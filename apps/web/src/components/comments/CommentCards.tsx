/**
 * Plan 46: one post in the feed, drawn the way LinkedIn draws it in Orbit's colours. Who posted it (photo, the name
 * that opens their LinkedIn with LinkedIn's small logo after it, headline, how long ago), the post's words cut after a
 * few lines with "see more", its pictures or video cover, then the comment Orbit already wrote, sitting in a comment
 * bubble under the post. The comment is the field itself: a click into it edits it, with no instruction text. Send is
 * the one big button, and the card reads as sent the moment it is pressed. Skip is a quiet symbol in the corner.
 * "Message" opens a short private note to the author instead, which goes from the student's own LinkedIn and puts the
 * author in their pipeline once it went.
 */
import { COMMENT_DM_MAX_CHARS, COMMENT_MEDIA_MAX, type CommentCard, type CommentMedia } from '@orbit/core';
import { Check, Clock, MessageCircle, Play, Send, X } from 'lucide-react';
import { useId, useState } from 'react';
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
  postPreview,
  softProblem,
  whoLine,
} from '../../engine/comments';
import { Avatar, Button, Chip, cx, Skeleton } from '../../ui';
import { IconButton } from '../../ui/IconButton';
import { LinkedInName } from '../../ui/LinkedInName';
import { FitTextarea } from '../FitTextarea';

/** The student, as the comment box shows them. */
export interface Me {
  name: string;
  photo?: string;
}

const CARD = 'rounded-[var(--radius-card)] border border-line bg-canvas shadow-[var(--shadow-card)]';

/** Photo, name (it opens their LinkedIn), headline and time (it opens the post), with the ask; Skip at the far right. */
function Header({
  card,
  now,
  onSkip,
  busy,
}: {
  card: CommentCard;
  now: Date;
  onSkip?: () => void;
  busy?: boolean;
}) {
  const who = whoLine(card.author);
  const ago = agoShort(card.postedAt, now);
  const ask = ASK_WORDS[card.ask];
  const when = ago === 'Just now' ? ago : `${ago} ago`;
  return (
    <div className="flex items-start gap-3">
      <Avatar name={card.author.name} src={card.author.photo} size={44} lazy />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <LinkedInName
            url={card.author.url}
            name={card.author.name}
            className="text-[14px] font-semibold text-ink"
            testId="comment-author"
          />
          {ask && (
            <Chip tone="accent" data-testid="comment-ask">
              {ask}
            </Chip>
          )}
        </div>
        {who && <div className="truncate text-[12.5px] leading-snug text-ink-3">{who}</div>}
        {ago && (
          <div className="mt-0.5 text-[12px] text-ink-3">
            {card.url ? (
              <a
                href={card.url}
                target="_blank"
                rel="noopener noreferrer"
                title="Open the post on LinkedIn"
                className="hover:text-ink hover:underline"
                data-testid="comment-time"
              >
                {when}
              </a>
            ) : (
              <span data-testid="comment-time">{when}</span>
            )}
          </div>
        )}
      </div>
      {onSkip && (
        <IconButton
          icon={X}
          label="Skip this post"
          onClick={onSkip}
          disabled={busy}
          className="-mr-1.5 -mt-1"
          data-testid="comment-skip"
        />
      )}
    </div>
  );
}

/** The post's words, cut after a few lines until the student asks for the rest, then its pictures. */
function PostText({ card }: { card: CommentCard }) {
  const [open, setOpen] = useState(false);
  const { text, cut } = postPreview(card.body);
  return (
    <>
      <div
        className="mt-3 whitespace-pre-wrap text-[14px] leading-relaxed text-ink"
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
      {(card.reactions !== undefined || card.comments !== undefined) && (
        <div className="mt-2.5 flex gap-3 border-b border-line pb-2.5 text-[12px] text-ink-3">
          {card.reactions !== undefined && <span>{card.reactions} reactions</span>}
          {card.comments !== undefined && <span>{card.comments} comments</span>}
        </div>
      )}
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

/** A comment as LinkedIn shows one: the writer's name in a soft grey bubble, with no photo beside it. */
function Bubble({
  me,
  children,
  testId,
  className,
}: {
  me: Me;
  children: React.ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <div className={cx('min-w-0 rounded-[0_12px_12px_12px] bg-canvas-2', className)} data-testid={testId}>
      <div className="px-3 pt-2 text-[12.5px] font-semibold text-ink">{me.name || 'You'}</div>
      {children}
    </div>
  );
}

/** A post waiting in the feed: the comment ready to send, and a message to the author as the other way in. */
export function FeedCard({
  card,
  now,
  me,
  busy,
  onSend,
  onSkip,
  onDm,
}: {
  card: CommentCard;
  now: Date;
  me: Me;
  /** what is running on this card */
  busy?: 'skip' | 'dm';
  onSend: (text: string) => void;
  onSkip: () => void;
  onDm: (text: string) => void;
}) {
  const [text, setText] = useState(card.draft ?? '');
  const [dmOpen, setDmOpen] = useState(false);
  const [dmText, setDmText] = useState(card.dmDraft || dmFallback(card));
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

  return (
    <article
      className={cx(CARD, 'p-4 sm:p-5')}
      data-testid="comment-card"
      data-status={sent ? 'posted' : card.status}
    >
      <Header card={card} now={now} onSkip={sent ? undefined : onSkip} busy={!!busy} />
      <PostText card={card} />

      <div className="mt-3">
        {sent ? (
          <Bubble me={me} testId="comment-final" className="pb-2">
            <p className="whitespace-pre-wrap px-3 text-[14px] leading-relaxed text-ink">
              {card.final ?? text}
            </p>
          </Bubble>
        ) : (
          // the comment is the field: a click into it edits it; a soft shade on hover says so without words
          <Bubble
            me={me}
            testId="comment-draft"
            className="cursor-text transition-colors hover:bg-[#efede9] focus-within:bg-[#efede9]"
          >
            <label htmlFor={boxId} className="sr-only">
              Your comment
            </label>
            <FitTextarea
              id={boxId}
              value={text}
              minRows={1}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write a comment"
              className="block cursor-text !rounded-none !border-0 !bg-transparent !px-3 !pb-2 !pt-0.5 !text-ink focus:!ring-0"
              data-testid="comment-text"
            />
          </Bubble>
        )}
        {!sent && soft && <p className="mt-1.5 text-[12px] text-warn">{soft}</p>}
        {!sent && failed && <p className="mt-1.5 text-[12px] text-ink-3">{failed}</p>}
      </div>

      {dmSent && (
        <p
          className="mt-3 inline-flex items-center gap-1.5 text-[13px] text-good"
          data-testid="comment-dm-sent"
        >
          <Check size={14} aria-hidden /> Message sent. {first || 'They'} is in your pipeline.
        </p>
      )}
      {card.dm?.status === 'queued' && (
        <p className="mt-3 text-[13px] text-ink-3" data-testid="comment-dm-queued">
          LinkedIn was busy. Orbit sends your message in a few minutes.
        </p>
      )}

      <div className="mt-4 flex items-center gap-2">
        {sent ? (
          <span
            className="inline-flex items-center gap-1.5 text-[13px] text-ink-2"
            data-testid="comment-posted"
          >
            <Check size={14} aria-hidden /> Commented on LinkedIn
          </span>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={!!stop || !!busy}
            title={stop}
            onClick={() => onSend(text)}
            data-testid="comment-post"
          >
            <Send size={14} aria-hidden /> Send
          </Button>
        )}
        {!dmSent && card.dm?.status !== 'queued' && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDmOpen((o) => !o)}
            aria-expanded={dmOpen}
            data-testid="comment-dm-toggle"
          >
            <MessageCircle size={14} aria-hidden /> {first ? `Message ${first}` : 'Message'}
          </Button>
        )}
        {due && !sent && (
          <span
            className="ml-auto inline-flex items-center gap-1 text-[12px] text-ink-3"
            data-testid="comment-due"
          >
            <Clock size={13} aria-hidden /> Orbit sends at {due}
          </span>
        )}
      </div>

      {dmOpen && !dmSent && card.dm?.status !== 'queued' && (
        <div className="mt-3 rounded-[10px] border border-line bg-canvas-2/60 p-3" data-testid="comment-dm">
          <label htmlFor={dmId} className="mb-1.5 block text-[12px] font-medium text-ink-3">
            A private message to {first || 'them'}
          </label>
          <FitTextarea
            id={dmId}
            value={dmText}
            minRows={3}
            onChange={(e) => setDmText(e.target.value)}
            data-testid="comment-dm-text"
          />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-3">
            <span>If you are not connected yet, it goes as the note on a connection request.</span>
            <span className={cx(dmText.trim().length > COMMENT_DM_MAX_CHARS && 'text-bad')}>
              {dmText.trim().length}/{COMMENT_DM_MAX_CHARS}
            </span>
          </div>
          {card.dm?.status === 'failed' && card.dm.problem && (
            <p className="mt-1.5 text-[12px] text-bad" data-testid="comment-dm-problem">
              {card.dm.problem}
            </p>
          )}
          <div className="mt-2.5 flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              loading={busy === 'dm'}
              disabled={!!dmStop || (!!busy && busy !== 'dm')}
              title={dmStop}
              onClick={() => onDm(dmText)}
              data-testid="comment-dm-send"
            >
              Send message
            </Button>
          </div>
        </div>
      )}
    </article>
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
