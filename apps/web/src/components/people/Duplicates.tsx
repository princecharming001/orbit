/**
 * The one quiet place for "are these the same person?": a single line on People ("2 possible duplicates") that opens
 * the pairs Orbit could not decide itself (engine/people.ts `openDuplicateQuestions`). Never a card in Today, Drafts or
 * the morning brief, never a nudge. Pairs Orbit can decide (the only one by that name) are merged without asking.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db } from '../../db/schema';
import { type DuplicateQuestion, decideMerge, mergeNames, openDuplicateQuestions } from '../../engine/people';
import { useSession } from '../../state/session';
import { Button, Modal, useToast } from '../../ui';
import { MergePair } from '../MergePair';

/** The open questions, read again whenever a question opens or closes. */
export function useDuplicateQuestions(userId: string | undefined): DuplicateQuestion[] {
  const pendingKey = useLiveQuery(
    async () =>
      userId
        ? (
            await db.merges
              .where('userId')
              .equals(userId)
              .filter((m) => m.status === 'pending')
              .primaryKeys()
          )
            .sort()
            .join(',')
        : '',
    [userId],
  );
  const [list, setList] = useState<DuplicateQuestion[]>([]);
  useEffect(() => {
    if (!userId || !pendingKey) {
      setList([]);
      return;
    }
    let live = true;
    void openDuplicateQuestions(userId)
      .then((xs) => live && setList(xs))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [userId, pendingKey]);
  return list;
}

export function DuplicatesLine() {
  const { userId } = useSession();
  const questions = useDuplicateQuestions(userId);
  const [open, setOpen] = useState(false);
  if (!questions.length && !open) return null;
  const n = questions.length;
  return (
    <>
      {n > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="-mt-2 mb-4 text-[13px] text-ink-3 hover:text-ink underline-offset-2 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 rounded"
          data-testid="people-duplicates"
        >
          {n} possible duplicate{n > 1 ? 's' : ''}
        </button>
      )}
      {open && <DuplicatesDialog questions={questions} onClose={() => setOpen(false)} />}
    </>
  );
}

function DuplicatesDialog({ questions, onClose }: { questions: DuplicateQuestion[]; onClose: () => void }) {
  // the last answer closes it
  useEffect(() => {
    if (!questions.length) onClose();
  }, [questions.length, onClose]);
  return (
    <Modal open onClose={onClose} title="Possible duplicates" width={560}>
      <div className="space-y-5" data-testid="people-duplicates-dialog">
        {questions.map((q) => (
          <DuplicatePair key={q.mergeId} q={q} onLeave={onClose} />
        ))}
      </div>
    </Modal>
  );
}

function DuplicatePair({ q, onLeave }: { q: DuplicateQuestion; onLeave: () => void }) {
  const { user } = useSession();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const names = mergeNames(q.a, q.b);
  const decide = async (accept: boolean) => {
    if (!user) return;
    setBusy(true);
    try {
      const r = await decideMerge(user.id, q.mergeId, accept);
      if (r === 'missing') return;
      toast.push({
        text: accept ? `Merged into ${q.a.displayName}.` : 'Kept as two people. Orbit will not ask again.',
        tone: accept ? 'good' : 'neutral',
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="people-duplicate">
      <MergePair a={q.a} b={q.b} onNavigate={onLeave} />
      {asking ? (
        <div className="mt-2 rounded-lg border border-line p-3" role="alertdialog" aria-label="Confirm merge">
          <p className="text-[13px]">
            Merge {names.b} into {names.a}? Their emails, notes and chats are combined under {q.a.displayName}
            . This cannot be undone.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void decide(true)}
              data-testid="people-duplicate-confirm"
            >
              Merge them
            </Button>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button disabled={busy} onClick={() => setAsking(true)} data-testid="people-duplicate-merge">
            Same person, merge
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void decide(false)}
            data-testid="people-duplicate-keep"
          >
            Different people
          </Button>
        </div>
      )}
    </div>
  );
}
