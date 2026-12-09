/**
 * Plan 46: one post as a card. Who posted it and what it asks, one line of what it says, the whole comment in a box as
 * tall as its words (the student can change any of it), and two buttons. The post's own words wait behind "Read the
 * post", never pasted as a wall. A card that cannot be posted says so in plain words and keeps the student's text.
 */
import type { CommentCard } from '@orbit/core';
import { Check, ChevronDown, Clock, Copy, ExternalLink } from 'lucide-react';
import { useId, useState } from 'react';
import {
  ASK_NOTE,
  ASK_WORDS,
  agoShort,
  blockingProblem,
  dueWords,
  errorWords,
  NO_DRAFT_WORDS,
  skipWords,
  softProblem,
  whoLine,
} from '../../engine/comments';
import { Avatar, Button, Chip, cx, Skeleton } from '../../ui';
import { FitTextarea } from '../FitTextarea';

/** The line that names the person: avatar, name, role and company, the ask, and how long ago. */
function Who({ card, now }: { card: CommentCard; now: Date }) {
  const who = whoLine(card.author);
  const ask = ASK_WORDS[card.ask];
  const ago = agoShort(card.postedAt, now);
  return (
    <div className="flex items-start gap-3">
      <Avatar name={card.author.name} size={36} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {card.author.url ? (
            <a
              href={card.author.url}
              target="_blank"
              rel="noreferrer"
              className="text-[14px] font-medium hover:underline"
            >
              {card.author.name}
            </a>
          ) : (
            <span className="text-[14px] font-medium">{card.author.name}</span>
          )}
          {ago && <span className="text-[12px] text-ink-3">{ago}</span>}
          {ask && (
            <Chip tone="accent" data-testid="comment-ask">
              {ask}
            </Chip>
          )}
        </div>
        {who && <div className="text-[13px] text-ink-3">{who}</div>}
      </div>
    </div>
  );
}

/** "Read the post": the post's own words, whole, when the student wants them. */
function ReadPost({ card }: { card: CommentCard }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 text-[13px] text-ink-3 hover:text-ink"
        data-testid="comment-read"
      >
        <ChevronDown size={14} className={cx('transition-transform', open && 'rotate-180')} aria-hidden />
        {open ? 'Hide the post' : 'Read the post'}
      </button>
      {open && (
        <div
          id={id}
          className="mt-2 rounded-[6px] bg-canvas-2 px-3 py-2.5 text-[13px] leading-relaxed text-ink-2 whitespace-pre-wrap"
          data-testid="comment-post-body"
        >
          {card.body}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-3">
            {card.reactions !== undefined && <span>{card.reactions} reactions</span>}
            {card.comments !== undefined && <span>{card.comments} comments</span>}
            {card.url && (
              <a
                href={card.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:text-ink"
              >
                Open on LinkedIn <ExternalLink size={12} aria-hidden />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A post waiting for the student: the comment to edit, Post, Skip, and Copy and open. */
export function ReadyCard({
  card,
  now,
  busy,
  onPost,
  onSkip,
  onCopied,
}: {
  card: CommentCard;
  now: Date;
  busy: boolean;
  onPost: (text: string) => void;
  onSkip: () => void;
  /** the student copied it and opened the post: ask later whether they posted it */
  onCopied: (text: string) => void;
}) {
  const [text, setText] = useState(card.draft ?? '');
  const id = useId();
  const stop = blockingProblem(text);
  const soft = softProblem(text, card.ask);
  const note = !card.draft && card.draftNote ? NO_DRAFT_WORDS[card.draftNote] : undefined;
  const failed = errorWords(card.error);
  const due = dueWords(card.dueAt);
  const copyAndOpen = async () => {
    const t = text.trim();
    if (!t) return;
    try {
      await navigator.clipboard?.writeText(t);
    } catch {
      /* the student can still select it by hand */
    }
    if (card.url) window.open(card.url, '_blank', 'noopener,noreferrer');
    onCopied(t);
  };
  return (
    <article
      className="rounded-[var(--radius-card)] border border-line bg-canvas p-4 shadow-[var(--shadow-card)] sm:p-5"
      data-testid="comment-card"
      data-status={card.status}
    >
      <Who card={card} now={now} />
      {card.summary && (
        <p className="mt-3 text-[14px] leading-relaxed text-ink-2" data-testid="comment-summary">
          {card.summary}
        </p>
      )}
      <ReadPost card={card} />

      <label htmlFor={id} className="mt-4 mb-1.5 block text-[12px] font-medium text-ink-3">
        Your comment
      </label>
      {note && <p className="mb-2 text-[13px] text-ink-3">{note}</p>}
      <FitTextarea
        id={id}
        value={text}
        minRows={2}
        onChange={(e) => setText(e.target.value)}
        placeholder="Write something specific about what the post says."
        data-testid="comment-text"
      />
      {soft && <p className="mt-1.5 text-[12px] text-warn">{soft}</p>}
      {failed && <p className="mt-1.5 text-[12px] text-ink-3">{failed}</p>}
      {ASK_NOTE[card.ask] && <p className="mt-1.5 text-[12px] text-ink-3">{ASK_NOTE[card.ask]}</p>}

      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          <Button size="sm" variant="ghost" onClick={onSkip} disabled={busy} data-testid="comment-skip">
            Skip
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={copyAndOpen}
            disabled={busy || !!stop}
            title="Copies the comment and opens the post, so you paste it yourself"
            data-testid="comment-copy"
          >
            <Copy size={14} aria-hidden /> Copy and open
          </Button>
        </div>
        <div className="flex items-center gap-3 sm:ml-auto">
          {due && (
            <span className="inline-flex items-center gap-1 text-[12px] text-ink-3" data-testid="comment-due">
              <Clock size={13} aria-hidden /> Orbit posts at {due}
            </span>
          )}
          <Button
            size="sm"
            variant="primary"
            className="w-full sm:w-auto"
            loading={busy}
            disabled={!!stop}
            title={stop}
            onClick={() => onPost(text)}
            data-testid="comment-post"
          >
            Post
          </Button>
        </div>
      </div>
    </article>
  );
}

/** A comment that went out: the exact words, and when. */
export function PostedCard({ card, now }: { card: CommentCard; now: Date }) {
  const byHand = card.skipReason === 'by_hand';
  const when = agoShort(card.postedAtOrbit, now);
  return (
    <article
      className="rounded-[var(--radius-card)] border border-line bg-canvas p-4 sm:p-5"
      data-testid="comment-card"
      data-status="posted"
    >
      <Who card={card} now={now} />
      <p
        className="mt-3 whitespace-pre-wrap rounded-[6px] bg-canvas-2 px-3 py-2.5 text-[14px] leading-relaxed"
        data-testid="comment-final"
      >
        {card.final ?? card.draft}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-3">
        <span className="inline-flex items-center gap-1">
          <Check size={13} aria-hidden />
          {byHand ? 'Posted by you' : 'Posted by Orbit for you'}
          {when ? `, ${when === 'Just now' ? 'just now' : `${when} ago`}` : ''}
        </span>
        {card.url && (
          <a
            href={card.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 hover:text-ink"
          >
            Open post <ExternalLink size={12} aria-hidden />
          </a>
        )}
      </div>
    </article>
  );
}

/** A post that was left out, and why, with a way back. */
export function SkippedCard({
  card,
  now,
  busy,
  onRestore,
}: {
  card: CommentCard;
  now: Date;
  busy: boolean;
  onRestore: () => void;
}) {
  const canBack = card.skipReason !== 'old' && card.skipReason !== 'post_gone';
  return (
    <article
      className="rounded-[var(--radius-card)] border border-line bg-canvas p-4 sm:p-5"
      data-testid="comment-card"
      data-status={card.status}
    >
      <Who card={card} now={now} />
      {card.summary && <p className="mt-3 text-[14px] leading-relaxed text-ink-2">{card.summary}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <span className="text-[13px] text-ink-3">{skipWords(card)}</span>
        {canBack && (
          <Button size="sm" variant="ghost" onClick={onRestore} disabled={busy} data-testid="comment-restore">
            Bring it back
          </Button>
        )}
      </div>
    </article>
  );
}

/** Cards while the list loads. */
export function CommentCardsSkeleton() {
  return (
    <div className="space-y-4" data-testid="comments-loading">
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-[var(--radius-card)] border border-line bg-canvas p-5">
          <div className="flex items-center gap-3">
            <Skeleton className="h-9 w-9 rounded-full" />
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3 w-56" />
            </div>
          </div>
          <Skeleton className="mt-4 h-3.5 w-3/4" />
          <Skeleton className="mt-4 h-20 w-full" />
        </div>
      ))}
    </div>
  );
}
