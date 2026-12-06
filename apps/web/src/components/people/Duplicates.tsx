/**
 * The one quiet place for "are these the same person?": a single line on People ("2 merged for you · 1 possible
 * duplicate"). It opens the pairs Orbit could not decide itself (engine/people.ts `openDuplicateQuestions`) and, under
 * them, the merges of the last 30 days, each with Undo (engine/merged.ts). Never a card in Today, Drafts or the
 * morning brief, never a nudge. Pairs Orbit can decide (the only one by that name) are merged without asking, which
 * is why every merge can be taken back here.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { type MergedItem, mergedAgo, mergedForYou, undoMerged } from '../../engine/merged';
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

/**
 * The merges that can still be undone. Read when People opens and again whenever a merge is made or taken back in
 * this browser; `drop` takes a row off at once.
 */
export function useMerged(userId: string | undefined): { merged: MergedItem[]; drop: (key: string) => void } {
  const localKey = useLiveQuery(
    async () => (userId ? (await db.kv.where('key').startsWith('merge.undo:').primaryKeys()).join(',') : ''),
    [userId],
  );
  const [merged, setMerged] = useState<MergedItem[]>([]);
  useEffect(() => {
    if (!userId || localKey === undefined) {
      setMerged([]);
      return;
    }
    let live = true;
    void mergedForYou(userId)
      .then((xs) => live && setMerged(xs))
      .catch(() => live && setMerged([]));
    return () => {
      live = false;
    };
  }, [userId, localKey]);
  const drop = useCallback((key: string) => setMerged((xs) => xs.filter((x) => x.key !== key)), []);
  return { merged, drop };
}

/** "Merged for you" when Orbit made them all, "Merged by you" when the student did, "Merged" for a mix. */
function mergedTitle(merged: MergedItem[]): string {
  if (merged.every((m) => m.by === 'orbit')) return 'Merged for you';
  return merged.every((m) => m.by === 'student') ? 'Merged by you' : 'Merged';
}

export function DuplicatesLine() {
  const { userId } = useSession();
  const questions = useDuplicateQuestions(userId);
  const { merged, drop } = useMerged(userId);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const n = questions.length;
  const words = [
    merged.length ? `${merged.length} ${mergedTitle(merged).toLowerCase()}` : '',
    n ? `${n} possible duplicate${n > 1 ? 's' : ''}` : '',
  ].filter(Boolean);
  // nothing to answer and nothing merged lately: no line at all
  if (!words.length && !open) return null;
  return (
    <>
      {words.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="-mt-2 mb-4 text-[13px] text-ink-3 hover:text-ink underline-offset-2 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 rounded"
          data-testid="people-duplicates"
        >
          {words.join(' · ')}
        </button>
      )}
      {open && <DuplicatesDialog questions={questions} merged={merged} onUndone={drop} onClose={close} />}
    </>
  );
}

function DuplicatesDialog({
  questions,
  merged,
  onUndone,
  onClose,
}: {
  questions: DuplicateQuestion[];
  merged: MergedItem[];
  onUndone: (key: string) => void;
  onClose: () => void;
}) {
  // the last answer closes it, as it always has (the questions may arrive a moment after it opens). With only the
  // merged list in it, the last undo does.
  const asked = useRef(false);
  if (questions.length) asked.current = true;
  const done = !questions.length && (asked.current || !merged.length);
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  const title = mergedTitle(merged);
  return (
    <Modal open onClose={onClose} title={questions.length ? 'Possible duplicates' : title} width={560}>
      <div className="space-y-5" data-testid="people-duplicates-dialog">
        {questions.map((q) => (
          <DuplicatePair key={q.mergeId} q={q} onLeave={onClose} />
        ))}
        {merged.length > 0 && (
          <section
            className={questions.length ? 'border-t border-line pt-4' : undefined}
            data-testid="people-merged"
          >
            {questions.length > 0 && <h3 className="mb-1 text-[13px] font-medium text-ink-2">{title}</h3>}
            <ul>
              {merged.map((m) => (
                <MergedRow
                  key={m.key}
                  m={m}
                  mixed={title === 'Merged'}
                  onUndone={onUndone}
                  onLeave={onClose}
                />
              ))}
            </ul>
          </section>
        )}
      </div>
    </Modal>
  );
}

/** A text button, as quiet as the line on People; `QUIET` is the grey one, for what is not the main thing. */
const TEXT_BUTTON =
  'text-[13px] underline-offset-2 hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 rounded';
const QUIET = `${TEXT_BUTTON} text-ink-3 hover:text-ink`;

/** One merge: the name (a link to the person kept), when it happened, and a quiet Undo that asks once. */
function MergedRow({
  m,
  mixed,
  onUndone,
  onLeave,
}: {
  m: MergedItem;
  /** the list holds Orbit's merges and the student's: say which are the student's */
  mixed: boolean;
  onUndone: (key: string) => void;
  onLeave: () => void;
}) {
  const { user } = useSession();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    if (!user) return;
    setBusy(true);
    try {
      const r = await undoMerged(user.id, m);
      if (r.status === 'failed') {
        toast.push({ text: r.message, tone: 'bad' });
        return;
      }
      onUndone(m.key);
      toast.push({
        text:
          r.status === 'undone' ? `${m.name} is two people again.` : 'This merge can no longer be undone.',
        tone: 'neutral',
      });
    } catch {
      toast.push({ text: 'That did not work. Try again.', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <li
      className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 py-1 text-[13.5px]"
      data-testid="people-merged-row"
    >
      {asking ? (
        <span
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1"
          role="alertdialog"
          aria-label="Confirm undo"
        >
          <span className="min-w-0 flex-1">Make {m.name} two people again?</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void undo()}
            className={`${TEXT_BUTTON} font-medium text-ink`}
            data-testid="people-merged-confirm"
          >
            Undo merge
          </button>
          <button type="button" disabled={busy} onClick={() => setAsking(false)} className={QUIET}>
            Cancel
          </button>
        </span>
      ) : (
        <>
          {/* room around the name, so the focus ring on it is not cut off where the line is clipped */}
          <span className="-m-1 min-w-0 flex-1 truncate p-1">
            <Link
              to={`/people/${m.personId}`}
              onClick={onLeave}
              className="underline-offset-2 hover:underline"
            >
              {m.name}
            </Link>
            <span className="text-ink-3">
              {' · '}
              {mixed && m.by === 'student' ? 'merged by you' : 'merged'} {mergedAgo(m.at)}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setAsking(true)}
            className={QUIET}
            data-testid="people-merged-undo"
          >
            Undo
          </button>
        </>
      )}
    </li>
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
            . You can undo this on People for 30 days.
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
