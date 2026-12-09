/**
 * Plan 46: one post in the feed, drawn the way LinkedIn draws it in Orbit's colours. Who posted it (photo, name,
 * headline, how long ago), the post's words cut after a few lines with "see more", then the comment Orbit already
 * wrote, sitting in a comment box under the post. Send is the one big button; a tap on the comment opens it to edit.
 * Skip is a quiet symbol in the corner. "Message" opens a short private note to the author instead, which goes from the
 * student's own LinkedIn and puts the author in their pipeline once it went.
 */
import { COMMENT_DM_MAX_CHARS, type CommentCard } from '@orbit/core';
import { Check, Clock, ExternalLink, MessageCircle, Pencil, Send, X } from 'lucide-react';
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
  postPreview,
  softProblem,
  whoLine,
} from '../../engine/comments';
import { Avatar, Button, Chip, cx, Skeleton } from '../../ui';
import { IconButton } from '../../ui/IconButton';
import { FitTextarea } from '../FitTextarea';

/** The student, as the comment box shows them. */
export interface Me {
  name: string;
  photo?: string;
}

const CARD = 'rounded-[var(--radius-card)] border border-line bg-canvas shadow-[var(--shadow-card)]';

/** Photo, name, headline and time, with the ask and a way to open the post; Skip sits at the far right. */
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
  const name = card.author.url ? (
    <a
      href={card.author.url}
      target="_blank"
      rel="noreferrer"
      className="text-[14px] font-semibold text-ink hover:underline"
    >
      {card.author.name}
    </a>
  ) : (
    <span className="text-[14px] font-semibold text-ink">{card.author.name}</span>
  );
  return (
    <div className="flex items-start gap-3">
      <Avatar name={card.author.name} src={card.author.photo} size={44} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {name}
          {ask && (
            <Chip tone="accent" data-testid="comment-ask">
              {ask}
            </Chip>
          )}
        </div>
        {who && <div className="truncate text-[12.5px] leading-snug text-ink-3">{who}</div>}
        {ago && (
          <div className="mt-0.5 text-[12px] text-ink-3">
            {ago === 'Just now' ? ago : `${ago} ago`}
            {card.url && (
              <>
                {' · '}
                <a
                  href={card.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 hover:text-ink"
                  data-testid="comment-open"
                >
                  Open on LinkedIn <ExternalLink size={11} aria-hidden />
                </a>
              </>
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

/** The post's words, cut after a few lines until the student asks for the rest. */
function PostText({ card }: { card: CommentCard }) {
  const [open, setOpen] = useState(false);
  const { text, cut } = postPreview(card.body);
  return (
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
      {(card.reactions !== undefined || card.comments !== undefined) && (
        <div className="mt-2.5 flex gap-3 border-b border-line pb-2.5 text-[12px] text-ink-3">
          {card.reactions !== undefined && <span>{card.reactions} reactions</span>}
          {card.comments !== undefined && <span>{card.comments} comments</span>}
        </div>
      )}
    </div>
  );
}

/** A comment as LinkedIn shows one: the writer's photo beside a soft grey bubble. */
function Bubble({ me, children, testId }: { me: Me; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex items-start gap-2" data-testid={testId}>
      <Avatar name={me.name} src={me.photo} size={32} />
      <div className="min-w-0 flex-1 rounded-[0_12px_12px_12px] bg-canvas-2 px-3 py-2">
        <div className="text-[12.5px] font-semibold text-ink">{me.name || 'You'}</div>
        {children}
      </div>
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
  busy?: 'send' | 'skip' | 'dm';
  onSend: (text: string) => void;
  onSkip: () => void;
  onDm: (text: string) => void;
}) {
  const [text, setText] = useState(card.draft ?? '');
  const [editing, setEditing] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);
  const [dmText, setDmText] = useState(card.dmDraft || dmFallback(card));
  const boxId = useId();
  const dmId = useId();
  const posted = card.status === 'posted';
  const dmSent = card.dm?.status === 'sent';
  const stop = blockingProblem(text);
  const dmStop = dmBlockingProblem(dmText);
  const soft = softProblem(text, card.ask);
  const failed = errorWords(card.error);
  const due = dueWords(card.dueAt);
  const first = firstName(card.author.name);

  return (
    <article className={cx(CARD, 'p-4 sm:p-5')} data-testid="comment-card" data-status={card.status}>
      <Header card={card} now={now} onSkip={posted ? undefined : onSkip} busy={!!busy} />
      <PostText card={card} />

      <div className="mt-3">
        {posted ? (
          <Bubble me={me} testId="comment-final">
            <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-ink">{card.final ?? text}</p>
          </Bubble>
        ) : editing ? (
          <div className="flex items-start gap-2">
            <Avatar name={me.name} src={me.photo} size={32} />
            <div className="min-w-0 flex-1">
              <label htmlFor={boxId} className="sr-only">
                Your comment
              </label>
              <FitTextarea
                id={boxId}
                value={text}
                minRows={2}
                autoFocus
                onChange={(e) => setText(e.target.value)}
                placeholder="Write something specific about what the post says."
                className="rounded-[12px] bg-canvas"
                data-testid="comment-text"
              />
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="group block w-full text-left"
            aria-label="Edit the comment"
            data-testid="comment-draft"
          >
            <Bubble me={me}>
              <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-ink">
                {text || <span className="text-ink-3">Tap to write a comment.</span>}
              </p>
              <span className="mt-1 inline-flex items-center gap-1 text-[11.5px] text-ink-3 opacity-70 group-hover:opacity-100">
                <Pencil size={11} aria-hidden /> Tap to edit
              </span>
            </Bubble>
          </button>
        )}
        {!posted && soft && <p className="mt-1.5 pl-10 text-[12px] text-warn">{soft}</p>}
        {!posted && failed && <p className="mt-1.5 pl-10 text-[12px] text-ink-3">{failed}</p>}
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
        {posted ? (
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
            loading={busy === 'send'}
            disabled={!!stop || (!!busy && busy !== 'send')}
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
        {due && !posted && (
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
          <div className="mt-4 flex items-start gap-2">
            <Skeleton className="h-8 w-8 rounded-full" />
            <Skeleton className="h-16 flex-1 rounded-[12px]" />
          </div>
        </div>
      ))}
    </div>
  );
}
