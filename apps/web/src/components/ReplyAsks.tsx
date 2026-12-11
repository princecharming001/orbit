/**
 * What a reply asks of the student, one card each: a time someone picked (`BookCallCard`: nothing is booked and no
 * invite goes until the student presses the button; Orbit never sends on its own) and a reply read as a no
 * (`ClosedCard`: what Orbit did, with Undo, since one reading of one reply can be wrong). A question someone asked is
 * the Needs you card (NeedsYouCard.tsx).
 */
import type { Suggestion, User } from '@orbit/core';
import { STAGE_LABELS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import { bookOffered, undoClose } from '../engine/replyFunnel';
import { useSession } from '../state/session';
import { Button, Chip, useToast } from '../ui';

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
  // said at once; the calendar and Google's invite are done behind, and only a refusal says more
  const book = async () => {
    if (busy) return;
    setBusy(true);
    toast.push({ text: `Booked. The invite is on its way to ${first}.`, tone: 'good', ttl: 6000 });
    try {
      const r = await bookOffered(user, s.id).catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error ? e.message : 'Try again.',
      }));
      if (!r.ok) toast.push({ text: `Not booked. ${r.message}`, tone: 'bad', ttl: 12_000 });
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
  s.kind === 'book_call' || (s.kind === 'needs_you' && !!s.payload.closed);

/**
 * What a reply raised for this one person, on their page: a time to book, or a no that closed the chat (with Undo).
 * They sit where the reply is.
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
        s.kind === 'book_call' ? <BookCallCard key={s.id} s={s} /> : <ClosedCard key={s.id} s={s} />,
      )}
    </div>
  );
}
