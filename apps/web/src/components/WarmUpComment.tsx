/**
 * The comment of a warm-up Orbit runs, waiting for the student's OK. Orbit's privacy policy promises nothing is posted
 * from the student's accounts without their approval of the exact words, so the comment Orbit drafted is shown here
 * with "Post this comment" (those words, as they are), Edit (the student's own words, then the same button) and Skip
 * (no comment). The text approved is the text sent to the server and the only text ever posted; a comment step that
 * comes due with no OK is skipped and nothing is posted.
 *
 * Shown on the plan (WarmUpPlanView.tsx) and on the person page's warm-up card (WarmUpCard.tsx).
 */
import {
  approvedCommentError,
  autoDayLabel,
  type CoffeeChat,
  type User,
  WARMUP_AUTO_CAPS,
  warmUpCommentState,
} from '@orbit/core';
import { useId, useState } from 'react';
import { approveAutoComment } from '../engine/warmupAuto';
import { Button, Textarea, useToast } from '../ui';
import { useFitHeight } from './useFitHeight';

export function WarmUpCommentOk({
  user,
  chat,
  now = new Date(),
}: {
  user: Pick<User, 'id' | 'timezone'>;
  chat: Pick<CoffeeChat, 'id' | 'warmUp'>;
  now?: Date;
}) {
  const toast = useToast();
  const st = warmUpCommentState(chat.warmUp);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(st.state === 'waiting' ? st.draft : '');
  const textId = useId();
  // the whole comment shows, never a scroll inside the box
  useFitHeight(textId, [text, editing]);
  const [busy, setBusy] = useState<'post' | 'skip'>();
  const [problem, setProblem] = useState<string>();
  // answered at once: the box goes the moment Post or Skip is pressed, while the server takes the OK behind
  const [decided, setDecided] = useState(false);
  if (st.state !== 'waiting' || decided) return null;
  const day = autoDayLabel(st.dueAt, now, user.timezone);
  const on = day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : `on ${day}`;

  const decide = async (comment: string | null) => {
    if (busy) return;
    if (comment !== null) {
      const wrong = approvedCommentError(comment);
      if (wrong) {
        setProblem(wrong);
        return;
      }
    }
    setBusy(comment === null ? 'skip' : 'post');
    setProblem(undefined);
    setDecided(true);
    toast.push({
      text: comment === null ? 'No comment will be posted.' : `Orbit posts your comment ${on}.`,
      tone: 'good',
    });
    try {
      const r = await approveAutoComment(user, chat.id, comment).catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error ? e.message : 'Try again.',
      }));
      if (!r.ok) {
        // the box comes back with the reason, and a toast says it wherever the student is now
        setDecided(false);
        setProblem(r.message);
        toast.push({
          text: `Your OK for the comment did not go through. ${r.message}`,
          tone: 'bad',
          ttl: 12_000,
        });
      }
    } finally {
      setBusy(undefined);
    }
  };

  const words = editing ? text : st.draft;
  const left = WARMUP_AUTO_CAPS.commentMaxChars - text.length;
  return (
    <div className="space-y-2" data-testid="warmup-comment-ok">
      {editing ? (
        <>
          <Textarea
            id={textId}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setProblem(undefined);
            }}
            rows={3}
            className="resize-none overflow-hidden"
            aria-label="Your comment"
            placeholder="Write your comment here"
            data-testid="warmup-comment-text"
          />
          <p className="flex justify-between gap-3 text-[12px] text-ink-3">
            <span>Orbit posts exactly these words.</span>
            <span className={left < 0 ? 'text-bad' : undefined} data-testid="warmup-comment-left">
              {left}
            </span>
          </p>
        </>
      ) : (
        <>
          <p className="text-ink" data-testid="warmup-comment-draft">
            {st.draft}
          </p>
          <p className="text-[12px] text-ink-3">
            Orbit drafted this comment. It is posted {on} only if you OK it.
          </p>
        </>
      )}
      {problem && (
        <p className="text-[13px] text-bad" role="alert" data-testid="warmup-comment-problem">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          loading={busy === 'post'}
          disabled={!!busy}
          onClick={() => void decide(words)}
          data-testid="warmup-comment-post"
        >
          Post this comment
        </Button>
        {editing ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!busy}
            onClick={() => {
              setEditing(false);
              setText(st.draft);
              setProblem(undefined);
            }}
            data-testid="warmup-comment-cancel"
          >
            Cancel
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() => setEditing(true)}
            data-testid="warmup-comment-edit"
          >
            Edit
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          loading={busy === 'skip'}
          disabled={!!busy}
          onClick={() => void decide(null)}
          data-testid="warmup-comment-skip"
        >
          Skip
        </Button>
      </div>
    </div>
  );
}
