/**
 * Needs you (plan 29 §B1): the replies that asked something only the student knows, each with the question in the
 * person's words and one line to answer it; the answer drafts the reply, which then waits for approval like any other.
 * Under it, the threads the funnel closed (a decline, an unsubscribe) so the student knows, and the breaker's cards.
 *
 * Also here: the card that asks before a call is booked (`BookCallCard`). A reply that names a time the student
 * offered never sends a calendar invite by itself unless they let Orbit send on its own; the card has one button.
 * And the card for a reply read as a no (`ClosedCard`): what Orbit did, with Undo, since one reading of one reply can
 * be wrong.
 */
import type { Suggestion, User } from '@orbit/core';
import { STAGE_LABELS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { answerReply } from '../../engine/autopilotMode';
import { acceptPause, bookOffered, undoClose } from '../../engine/replyFunnel';
import { useSession } from '../../state/session';
import { Button, Chip, Input, useToast } from '../../ui';

export function useOpenAutopilotCards(userId: string | undefined) {
  return useLiveQuery(
    () =>
      userId
        ? db.suggestions
            .where('userId')
            .equals(userId)
            .filter((s) => (s.kind === 'needs_you' || s.kind === 'breaker') && s.status === 'pending')
            .toArray()
            // one card per key, whatever raised it twice
            .then((rows) => rows.filter((s, i) => rows.findIndex((r) => r.dedupeKey === s.dedupeKey) === i))
        : [],
    [userId],
  );
}

/** One question with its answer box. */
export function NeedsYouCard({ s, compact }: { s: Suggestion; compact?: boolean }) {
  const { user } = useSession();
  const toast = useToast();
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const name = (s.payload.personName as string | undefined) ?? 'They';
  const question = (s.payload.question as string | undefined) ?? s.reasonText;
  const send = async () => {
    if (!answer.trim()) return;
    setBusy(true);
    try {
      const r = await answerReply(user, { suggestionId: s.id, answer });
      toast.push({
        text: r.ok
          ? `Drafted the reply to ${name.split(' ')[0]} around your answer. It waits for your approval.`
          : r.message,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={compact ? 'py-2.5' : 'bg-canvas border border-line rounded-[var(--radius-card)] p-4 fade-up'}
      data-testid="needs-you-item"
    >
      <div className="flex items-center gap-2 text-[13.5px] flex-wrap">
        <Chip tone="accent">Needs you</Chip>
        {s.personId ? (
          <Link to={`/people/${s.personId}`} className="font-medium hover:underline">
            {name}
          </Link>
        ) : (
          <span className="font-medium">{name}</span>
        )}
        {s.payload.company ? <span className="text-ink-3">{String(s.payload.company)}</span> : null}
      </div>
      <p className="text-[13.5px] text-ink-2 mt-1" data-testid="needs-you-question">
        {name.split(' ')[0]} asked: "{question}"
      </p>
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <Input
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder="Your answer, in a line"
          aria-label={`Your answer to ${name}`}
          className="flex-1"
          data-testid="needs-you-answer"
        />
        <Button size="sm" type="submit" disabled={busy || !answer.trim()} data-testid="needs-you-send">
          Draft the reply
        </Button>
      </form>
    </div>
  );
}

/**
 * "Dana picked Thu, Oct 8, 2:00 PM. Book it and send the invite?": nothing is on the calendar and no invite has gone
 * until the student presses the button. Not now puts the card away, with Undo.
 */
export function BookCallCard({ s }: { s: Suggestion }) {
  const { user } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const name = (s.payload.personName as string | undefined) ?? 'They';
  const first = name.split(' ')[0];
  const book = async () => {
    setBusy(true);
    try {
      const r = await bookOffered(user, s.id);
      toast.push(
        r.ok
          ? { text: `Booked. The invite is on its way to ${first}.`, tone: 'good', ttl: 6000 }
          : { text: r.message, tone: 'bad', ttl: 8000 },
      );
    } finally {
      setBusy(false);
    }
  };
  const notNow = async () => {
    await db.suggestions.update(s.id, { status: 'dismissed', decidedAt: new Date().toISOString() });
    toast.push({
      text: `Not booked. Nothing was sent to ${first}.`,
      action: {
        label: 'Undo',
        onClick: () => void db.suggestions.update(s.id, { status: 'pending', decidedAt: undefined }),
      },
      ttl: 7000,
    });
  };
  return (
    <div
      className="bg-canvas border border-line rounded-[var(--radius-card)] p-4 fade-up"
      data-testid="book-call-card"
    >
      <div className="flex items-center gap-2 text-[13.5px] flex-wrap">
        <Chip tone="accent">Picked a time</Chip>
        {s.personId ? (
          <Link to={`/people/${s.personId}`} className="font-medium hover:underline">
            {name}
          </Link>
        ) : (
          <span className="font-medium">{name}</span>
        )}
      </div>
      <p className="text-[13.5px] text-ink-2 mt-1" data-testid="book-call-text">
        {s.reasonText}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          loading={busy}
          onClick={() => void book()}
          data-testid="book-call-yes"
        >
          Book and send invite
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void notNow()}
          data-testid="book-call-no"
        >
          Not now
        </Button>
      </div>
    </div>
  );
}

/** Take a close back, and say so: shared by the card's Undo and the toast's. */
export async function undoCloseWithToast(
  user: Pick<User, 'id'>,
  s: Suggestion,
  toast: ReturnType<typeof useToast>,
): Promise<void> {
  const name = ((s.payload.personName as string | undefined) ?? 'They').split(' ')[0];
  const r = await undoClose(user, s.id);
  toast.push(
    r.ok
      ? {
          text: r.stage
            ? `Undone. ${name} is back in ${STAGE_LABELS[r.stage]}.`
            : `Undone. Nothing is closed for ${name}.`,
          tone: 'good',
        }
      : { text: r.message, tone: 'bad' },
  );
}

/**
 * "Dana Lee said no. Moved to Declined." with Undo: the stage, the drafts and the do not contact flag go back to
 * what they were. OK puts the card away and leaves things as they are.
 */
export function ClosedCard({ s }: { s: Suggestion }) {
  const { user } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const name = (s.payload.personName as string | undefined) ?? 'They';
  const undo = async () => {
    setBusy(true);
    try {
      await undoCloseWithToast(user, s, toast);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="bg-canvas border border-line rounded-[var(--radius-card)] p-4 fade-up"
      data-testid="closed-card"
    >
      <div className="flex items-center gap-2 text-[13.5px] flex-wrap">
        <Chip>{s.payload.replyClass === 'unsubscribe' ? 'Asked to stop' : 'Said no'}</Chip>
        {s.personId ? (
          <Link to={`/people/${s.personId}?tab=conversation`} className="font-medium hover:underline">
            {name}
          </Link>
        ) : (
          <span className="font-medium">{name}</span>
        )}
      </div>
      <p className="text-[13.5px] text-ink-2 mt-1" data-testid="closed-text">
        {s.reasonText}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => void undo()} data-testid="closed-undo">
          Undo
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void db.suggestions.update(s.id, { status: 'done', decidedAt: new Date().toISOString() })
          }
          data-testid="closed-ok"
        >
          OK
        </Button>
      </div>
    </div>
  );
}

/** The cards a reply raises that are about one person and ask for a decision or can be taken back. */
const isPersonAsk = (s: Suggestion) =>
  s.kind === 'book_call' ||
  (s.kind === 'needs_you' && !!s.payload.closed) ||
  (s.kind === 'breaker' && !!s.payload.offer);

/**
 * What a reply raised for this one person, on their page: a time to book, a no that closed the chat (with Undo), an
 * offer to pause. They sit where the reply is.
 */
export function PersonAsks({ personId }: { personId: string }) {
  const cards = useLiveQuery(
    () =>
      db.suggestions
        .where('personId')
        .equals(personId)
        .filter((s) => s.status === 'pending' && isPersonAsk(s))
        .toArray(),
    [personId],
  );
  if (!cards?.length) return null;
  return (
    <div className="mb-5 space-y-3" data-testid="person-asks">
      {cards.map((s) =>
        s.kind === 'book_call' ? (
          <BookCallCard key={s.id} s={s} />
        ) : s.kind === 'breaker' ? (
          <BreakerCard key={s.id} s={s} />
        ) : (
          <ClosedCard key={s.id} s={s} />
        ),
      )}
    </div>
  );
}

/** The breaker's card: who pushed back, which goal's first messages paused, and the way to lift it. */
export function BreakerCard({ s }: { s: Suggestion }) {
  const { user } = useSession();
  const toast = useToast();
  const text = (s.payload.text as string | undefined) ?? s.reasonText.replace(/ Read it\?$/, '');
  const goalId = s.payload.goalId as string | null | undefined;
  const resume = async () => {
    if (!user || !goalId) return;
    const { pauseAutopilot } = await import('../../engine/autopilotMode');
    const r = await pauseAutopilot(user, { until: null, goalId });
    if (r.ok) {
      await db.suggestions.update(s.id, { status: 'done', decidedAt: new Date().toISOString() });
      toast.push({ text: 'Resumed. Orbit sends for this goal on its own again.' });
    } else toast.push({ text: r.message });
  };
  // nothing is paused yet: the card offers it, and only the click pauses
  if (s.payload.offer) {
    const pause = async () => {
      if (!user) return;
      const r = await acceptPause(user, s.id);
      if (!r.ok) return void toast.push({ text: r.message, tone: 'bad' });
      toast.push({
        text: r.text,
        action: {
          label: 'Undo',
          onClick: async () => {
            const { pauseAutopilot } = await import('../../engine/autopilotMode');
            await pauseAutopilot(user, { until: null, goalId: r.goalId });
          },
        },
        ttl: 8000,
      });
    };
    return (
      <div
        className="bg-canvas border border-line rounded-[var(--radius-card)] p-4 fade-up"
        data-testid="autopilot-pause-offer"
      >
        <div className="flex items-center gap-2 text-[13.5px] flex-wrap">
          <Chip tone="warn">Pushback</Chip>
          {s.personId && (
            <Link to={`/people/${s.personId}`} className="font-medium hover:underline">
              {String(s.payload.personName ?? 'Read it')}
            </Link>
          )}
        </div>
        <p className="text-[13.5px] text-ink-2 mt-1">{text}</p>
        <div className="mt-2 flex items-center gap-2">
          <Button size="sm" onClick={() => void pause()} data-testid="breaker-pause">
            Pause first messages
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void db.suggestions.update(s.id, { status: 'dismissed', decidedAt: new Date().toISOString() })
            }
            data-testid="breaker-not-now"
          >
            Not now
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div
      className="bg-canvas border border-warn/40 rounded-[var(--radius-card)] p-4 fade-up"
      data-testid="autopilot-breaker-card"
    >
      <div className="flex items-center gap-2 text-[13.5px] flex-wrap">
        <Chip tone="warn">Paused</Chip>
        {s.personId && (
          <Link to={`/people/${s.personId}`} className="font-medium hover:underline">
            {String(s.payload.personName ?? 'Read it')}
          </Link>
        )}
      </div>
      <p className="text-[13.5px] text-ink-2 mt-1">{text}</p>
      <div className="mt-2 flex items-center gap-2">
        {s.personId && (
          <Link to={`/people/${s.personId}?tab=messages`} className="inline-flex">
            <Button size="sm">Read it</Button>
          </Link>
        )}
        {goalId && (
          <Button size="sm" variant="ghost" onClick={() => void resume()} data-testid="breaker-resume">
            Resume this goal
          </Button>
        )}
      </div>
    </div>
  );
}

/** The section on Drafts: the open questions, the breaker's cards, then the closed threads in one line each. */
