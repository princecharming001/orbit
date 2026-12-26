/**
 * "Match to a person" on an open call (Conversations): one field that suggests as the student types, their own people
 * at once and LinkedIn once typing pauses. Picking someone matches the call there and then; the toast takes it back.
 */
import type { Person } from '@orbit/core';
import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePeople } from '../db/rows';
import { likelyFor, type MatchPick, matchCall, matchesFor } from '../engine/callMatch';
import { type FoundView, lookUpLinkedInPeople, lookUpLinkedInProfile } from '../engine/linkedinSearch';
import { linkedInProfileLink } from '../integrations/postings';
import { useSession } from '../state/session';
import { Avatar, cx, Spinner, useToast } from '../ui';
import { Suggest, type Suggestion } from '../ui/Suggest';
import { typedEmail } from './AddPerson';

/** each LinkedIn search spends one of the day's few, so it waits for a pause and a few letters */
const SEARCH_AFTER_MS = 450;
const MIN_QUERY = 3;

type Note = 'looking' | 'none' | 'not_connected' | 'limit' | 'unavailable';
const NOTES: Record<Exclude<Note, 'looking'>, string> = {
  none: 'Nobody found.',
  not_connected: 'Connect LinkedIn to search it here too.',
  limit: "That's today's LinkedIn searches.",
  unavailable: 'LinkedIn did not answer just now.',
};

const mine = (p: Person): Suggestion => ({
  value: p.displayName,
  sub: [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(', ') || p.primaryEmail || p.headline,
  mark: <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={30} />,
  data: { person: p } satisfies MatchPick,
});
const theirs = (f: FoundView): Suggestion => ({
  value: f.name,
  sub: ['LinkedIn', f.headline].filter(Boolean).join(' · '),
  mark: <Avatar name={f.name} src={f.pictureUrl} id={f.id} size={30} />,
  data: { found: f } satisfies MatchPick,
});

export function MatchCall({
  eventId,
  person,
  className,
}: {
  eventId: string;
  person?: Person;
  className?: string;
}) {
  const { user, userId } = useSession();
  const people = usePeople(userId ?? undefined);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);
  const list = people?.list;
  const except = person?.id;
  const likely = useMemo(() => (open && list ? likelyFor(list, person).map(mine) : []), [open, list, person]);
  const suggest = useCallback(
    (typed: string) => {
      setNote(undefined);
      return linkedInProfileLink(typed) ? [] : matchesFor(list ?? [], typed, except).map(mine);
    },
    [list, except],
  );
  const more = useCallback(
    async (typed: string, current: () => boolean): Promise<Suggestion[]> => {
      if (!userId) return [];
      const here = matchesFor(list ?? [], typed, except);
      const link = linkedInProfileLink(typed);
      // an address is not a name: LinkedIn is not asked
      if (typedEmail(typed) || (!link && typed.length < MIN_QUERY)) {
        if (!here.length) setNote('none');
        return [];
      }
      await new Promise((r) => setTimeout(r, SEARCH_AFTER_MS));
      if (!current()) return [];
      setNote('looking');
      const say = (n?: Note) => current() && setNote(n);
      try {
        if (link) {
          const r = await lookUpLinkedInProfile({ id: userId }, link);
          if (!r.ok) {
            say(r.reason === 'not_found' ? 'none' : r.reason);
            return [];
          }
          say(undefined);
          return ['person' in r ? mine(r.person) : theirs(r.found)];
        }
        const r = await lookUpLinkedInPeople({ id: userId }, typed);
        if (!r.ok) {
          say(r.reason);
          return [];
        }
        const have = new Set(here.map((p) => p.id));
        const found = r.people.filter((f) => !f.knownPersonId || !have.has(f.knownPersonId)).slice(0, 6);
        say(here.length || found.length ? undefined : 'none');
        return found.map(theirs);
      } catch {
        say('unavailable');
        return [];
      }
    },
    [list, except, userId],
  );
  if (!user) return null;

  const match = async (pick: MatchPick) => {
    setBusy(true);
    setNote(undefined);
    try {
      const r = await matchCall(user, { eventId, personId: except }, pick);
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad' });
        return;
      }
      setOpen(false);
      setQ('');
      toast.push({
        text: `Matched to ${r.name}.`,
        tone: 'good',
        ttl: 8000,
        action: {
          label: 'Undo',
          onClick: () =>
            void r.undo().then((done) => {
              if (!done) toast.push({ text: 'Could not undo that just now.', tone: 'bad' });
            }),
        },
      });
    } catch {
      toast.push({ text: 'Could not match them just now.', tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <button
        type="button"
        className={cx(
          'text-[14.5px] text-ink-3 underline decoration-line underline-offset-4 hover:text-ink hover:decoration-ink pointer-coarse:min-h-11',
          className,
        )}
        onClick={() => setOpen(true)}
        data-testid="match-open"
      >
        Match to a person
      </button>
    );
  return (
    <div className={cx('w-full max-w-[360px] pt-1', className)} data-testid="match-call">
      <Suggest
        value={q}
        onChange={(v) => {
          setQ(v);
          if (!v.trim()) setNote(undefined);
        }}
        suggest={suggest}
        more={more}
        minChars={2}
        initial={likely}
        onPick={(s) => void match(s.data as MatchPick)}
        onKeyDown={(e) => {
          // the first Escape closes the suggestions, the next one the field
          if (e.key === 'Escape' && e.currentTarget.getAttribute('aria-expanded') !== 'true') setOpen(false);
        }}
        placeholder="Name, email or LinkedIn link"
        aria-label="Match to a person"
        disabled={busy}
        autoFocus
        data-testid="match-input"
      />
      {(busy || note) && (
        <p
          className="mt-1.5 flex items-center gap-2 text-[13px] text-ink-3"
          role="status"
          data-testid="match-note"
        >
          {busy || note === 'looking' ? (
            <>
              <Spinner /> {busy ? 'Matching' : 'Looking on LinkedIn'}
            </>
          ) : (
            NOTES[note!]
          )}
          {!busy && note === 'not_connected' && (
            <Link to="/settings/integrations" className="text-ink underline underline-offset-2">
              Connect
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
