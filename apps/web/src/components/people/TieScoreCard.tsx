import {
  CLOSE_WITH_PREFIX,
  isCloseWithLine,
  type Person,
  type ScoreCloseTo,
  type TieBand,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Fragment, useEffect, useState } from 'react';
import { db } from '../../db/schema';
import {
  type Closeness,
  closeToLocal,
  explainScore,
  rateCloseness,
  type ScoreView,
  scoreViewOf,
} from '../../engine/closeness';
import { isServerUser } from '../../integrations/orbitApi';
import { useToast } from '../../ui';
import { ClosenessPicker } from '../account/ClosenessPicker';
import { PersonNameLink } from '../MergePair';

const BANDS: TieBand[] = ['faint', 'light', 'warm', 'strong', 'close'];

/** The score as five equal steps (Faint, Light, Warm, Strong, Close: 20 points each), filled up to it. */
function ScoreMeter({ score }: { score: number }) {
  const s = Math.max(0, Math.min(100, score));
  return (
    <div className="mt-2" aria-hidden data-testid="person-score-meter">
      <div className="grid grid-cols-5 gap-1">
        {BANDS.map((b, i) => {
          const fill = Math.max(0, Math.min(1, (s - i * 20) / 20));
          return (
            <div key={b} className="h-1.5 overflow-hidden rounded-full bg-canvas-2">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-700 ease-out"
                style={{ width: `${fill * 100}%`, opacity: 0.45 + i * 0.13 }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** "Close with people you're close to (Kevin Wu, Priya Shah)", each full name a link to that person's page. */
function CloseWithLine({ people }: { people: ScoreCloseTo[] }) {
  return (
    <span data-testid="person-score-close-with">
      {CLOSE_WITH_PREFIX}
      {people.map((p, i) => (
        <Fragment key={p.id}>
          {i > 0 && ', '}
          <PersonNameLink
            person={{ id: p.id, displayName: p.name }}
            className="whitespace-nowrap text-ink"
            testId="person-score-close-with-name"
          />
        </Fragment>
      ))}
      )
    </span>
  );
}

/**
 * The tie score on the person page (plan 16 §3.3): the word over five steps, in the photo card. Pressed, it
 * opens to the sentences behind it and "Not right?" to rate the tie yourself. Account mode asks orbit-api for the explanation; local mode reads what the browser computed.
 */
export function TieScoreCard({ person, userId }: { person: Person; userId: string }) {
  const toast = useToast();
  const label = useLiveQuery(() => db.tieLabels.get(person.id), [person.id]);
  const [server, setServer] = useState<ScoreView>();
  // who they are close to, kept apart from the view: a rating swaps the view for a local copy that carries no list
  const [serverClose, setServerClose] = useState<{ personId: string; people: ScoreCloseTo[] }>();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const account = isServerUser(userId);
  useEffect(() => {
    if (!account) return;
    let live = true;
    explainScore({ id: userId }, person.id).then((r) => {
      if (!live || !r.ok) return;
      setServer(r.view);
      if (r.view.closeTo) setServerClose({ personId: person.id, people: r.view.closeTo });
    });
    return () => {
      live = false;
    };
  }, [account, userId, person.id, label?.closeness]);
  const v = server && server.labelled === label?.closeness ? server : scoreViewOf(person, label ?? undefined);
  // on an account the server names them when it answers; on this device they are read from the person's own edges
  const localClose = useLiveQuery(
    () => (account ? undefined : closeToLocal(person.id)),
    [account, person.id],
  );
  const closeTo = account
    ? serverClose?.personId === person.id
      ? serverClose.people
      : undefined
    : localClose;
  const pick = async (c: Closeness) => {
    setBusy(true);
    try {
      const r = await rateCloseness({ id: userId }, person.id, c);
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'neutral' });
        return;
      }
      setServer(r.view);
      setAsking(false);
      toast.push({ text: `Thanks. ${person.firstName || 'Their'} closeness now reads ${r.view.label}.` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="person-score-card">
      <button
        type="button"
        className="block w-full text-left rounded-[6px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20"
        aria-expanded={open}
        aria-label={`How close you are: ${v.bandLabel}. ${open ? 'Hide' : 'Show'} why`}
        title={`${v.score} of 100`}
        onClick={() => setOpen((o) => !o)}
        data-testid="person-score-open"
      >
        <span className="block text-[14px]" data-testid="person-score">
          {v.bandLabel}
        </span>
        <ScoreMeter score={v.score} />
      </button>
      {open && (
        <div className="fade-up pt-3">
          {v.explanation.length > 0 && (
            <ul className="space-y-1.5 text-[13px] text-ink-2 leading-snug" data-testid="person-score-why">
              {v.explanation.slice(0, 5).map((t, i) => (
                <li key={i}>
                  {closeTo?.length && isCloseWithLine(t) ? <CloseWithLine people={closeTo} /> : t}
                </li>
              ))}
            </ul>
          )}
          {asking ? (
            <div className="mt-3">
              <p className="text-[13px] text-ink-2 mb-2">How close are you, really?</p>
              <ClosenessPicker
                name={person.displayName}
                value={label?.closeness}
                onPick={pick}
                disabled={busy}
              />
            </div>
          ) : (
            <button
              type="button"
              className="mt-2.5 text-[13px] font-medium text-ink hover:underline underline-offset-2 pointer-coarse:min-h-11"
              onClick={() => setAsking(true)}
              data-testid="person-score-not-right"
            >
              Not right?
            </button>
          )}
        </div>
      )}
    </div>
  );
}
