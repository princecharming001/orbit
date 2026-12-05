import type { MessageKind, OutboundStatus, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { db } from '../db/schema';
import { composeDraft } from '../engine/drafts';
import { Drawer, useToast, useWorking } from '../ui';
import { MessageRow } from './DraftMessage';
import { NextStepPanel } from './people/NextStep';

/**
 * A draft opened where the student is. Writing to someone from a list (a company's people, Discover, Chats, the Map)
 * used to move them to that person's page; the draft now opens in a panel over the list, is read, edited and sent
 * there, and the panel closes itself. The address keeps which draft is open (`?compose=<draft id>`): Back closes it,
 * a reload reopens it.
 */
export const COMPOSE_PARAM = 'compose';

/** Set on the history entry the opener made, so closing the panel goes back to the page as it was. */
const OPENED_HERE = { composeHere: true };

/** A draft that has left the student's hands: approved and on its way, sent, or withdrawn. */
const DONE: OutboundStatus[] = ['queued', 'sending', 'approved', 'sent', 'cancelled'];

/** Open a draft the student has started in the panel over this page. */
export function useOpenDraft(): (draftId: string) => void {
  const [params, setParams] = useSearchParams();
  return (draftId) => {
    const next = new URLSearchParams(params);
    next.set(COMPOSE_PARAM, draftId);
    setParams(next, { state: OPENED_HERE });
  };
}

/** The `busy` key of one "Write to" button, so that button alone spins. */
export function writeKey(personId: string, kind: MessageKind = 'outreach'): string {
  return `write:${kind}:${personId}`;
}

/**
 * "Write to X" from a list: Orbit writes the draft (or finds the one already started) and opens it over the page.
 * A cold LinkedIn contact still gets the choice between a warm-up and writing now, which lives on their page, so
 * that one case goes there. A page with other slow buttons passes its own `useWorking()`.
 */
export function useWriteHere(user: User | null | undefined, working?: ReturnType<typeof useWorking>) {
  const nav = useNavigate();
  const toast = useToast();
  const openDraft = useOpenDraft();
  const own = useWorking();
  const { busy, run } = working ?? own;
  const write = useCallback(
    async (personId: string, kind: MessageKind = 'outreach') => {
      if (!user) return;
      const person = await db.people.get(personId);
      const first = person?.firstName ?? 'them';
      await run(writeKey(personId, kind), `Writing to ${first}…`, async () => {
        const r = await composeDraft(user, personId, kind);
        if (r.kind === 'draft') openDraft(r.draft.id);
        else if (r.kind === 'warmup_started')
          toast.push({
            text: `Warm-up started for ${first}. The first step is in Drafts.`,
            tone: 'good',
            ttl: 8000,
            action: { label: 'Open in Drafts', onClick: () => nav(`/inbox?person=${personId}`) },
          });
        // their page asks which way, or for an email or a LinkedIn link when there is none
        else if (r.kind === 'warmup_choice' || r.kind === 'no_way_to_reach')
          nav(`/people/${personId}?draft=${kind}`);
        else toast.push({ text: 'Orbit could not find them to write to.', tone: 'bad' });
      });
    },
    [user, run, nav, toast, openDraft],
  );
  return { write, busy };
}

/**
 * A draft open in a panel on the right, over whatever the student was looking at: the same row Drafts shows, already
 * open, to read, edit and send. Whoever opens it says which draft and what closing does; the panel closes itself
 * when the draft is sent, discarded or not there. `DraftDrawer` keeps the draft in the address; a table that lives
 * inside another page (Find people, also in a chat card) keeps it itself.
 */
export function DraftPanel({ id, onClose }: { id: string | undefined; onClose: () => void }) {
  // undefined: still reading; `o: null`: looked and it is not there (discarded). The id comes back with the row.
  const read = useLiveQuery(
    async () => (id ? { id, o: (await db.outbound.get(id)) ?? null } : undefined),
    [id],
  );
  const o = read && read.id === id ? read.o : undefined;
  const person = useLiveQuery(
    async () => (o?.personId ? db.people.get(o.personId) : undefined),
    [o?.personId],
  );
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // sent (the toast with Undo carries on from here), discarded, or never there: the panel gets out of the way
  const gone = !!id && o !== undefined && (o === null || DONE.includes(o.status));
  useEffect(() => {
    if (gone) closeRef.current();
  }, [gone]);

  if (!id || !o || gone) return null;
  return (
    <Drawer
      open
      onClose={onClose}
      width={520}
      testId="draft-panel"
      title={
        person ? (
          <>
            Write to{' '}
            <Link
              to={`/people/${person.id}`}
              className="rounded-sm underline decoration-line decoration-1 underline-offset-4 hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              data-testid="draft-panel-person"
            >
              {person.firstName}
            </Link>
          </>
        ) : (
          'Your draft'
        )
      }
      footer={
        <Link
          to={person ? `/inbox?person=${person.id}` : '/inbox'}
          className="text-ink-3 underline underline-offset-2 hover:text-ink"
          data-testid="draft-panel-open-drafts"
        >
          Open in Drafts
        </Link>
      }
    >
      {/* a row is a list item: with no list round it the browser drew a bullet at the panel's left edge */}
      <ul>
        <MessageRow o={o} person={person ?? undefined} open onOpenChange={(open) => !open && onClose()} />
      </ul>
    </Drawer>
  );
}

/** The open draft, kept in the address (`?compose=`): Back closes it, a reload reopens it. */
export function DraftDrawer() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const nav = useNavigate();
  const id = params.get(COMPOSE_PARAM) ?? undefined;

  // one close per opening: a second one (Escape while it is closing itself) would go back twice
  const closing = useRef(false);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if ((location.state as { composeHere?: boolean } | null)?.composeHere) {
      nav(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete(COMPOSE_PARAM);
    setParams(next, { replace: true });
  }, [location.state, nav, params, setParams]);
  useEffect(() => {
    void id;
    closing.current = false;
  }, [id]);
  return <DraftPanel id={id} onClose={close} />;
}

/** Both panels a page needs to act on a draft where the student is: a next step (`?next=`) and a draft (`?compose=`). */
export function StepDrawers() {
  return (
    <>
      <NextStepPanel />
      <DraftDrawer />
    </>
  );
}

/** Where an intro request stands, by "connector:target", so the button that made it can say so. */
export function useIntroAsks(userId: string | undefined): Map<string, 'drafted' | 'asked'> {
  const rows = useLiveQuery(async () => {
    if (!userId) return [];
    const asks = (await db.suggestions.where('userId').equals(userId).toArray()).filter(
      (s) => s.kind === 'intro_request' && s.dedupeKey?.startsWith('intro:'),
    );
    // a request approved a moment ago is on its way while its card waits out the Undo: that is asked, not drafted
    const drafts = await db.outbound.bulkGet(asks.map((s) => s.outboundMessageId ?? ''));
    const going: OutboundStatus[] = ['approved', 'queued', 'sending', 'handed_off', 'sent'];
    return asks.map((s, i) => ({ s, sentOrGoing: going.includes(drafts[i]?.status ?? 'draft') }));
  }, [userId]);
  const out = new Map<string, 'drafted' | 'asked'>();
  for (const { s, sentOrGoing } of rows ?? []) {
    const key = s.dedupeKey!.slice('intro:'.length);
    if (s.status === 'sent' || s.status === 'approved' || s.status === 'edited') out.set(key, 'asked');
    else if (s.status === 'pending') out.set(key, sentOrGoing ? 'asked' : 'drafted');
  }
  return out;
}

/** What an "Ask X for an intro" button says once the request exists: drafted and waiting, or sent. */
export function askLabel(state: 'drafted' | 'asked' | undefined, first: string): string {
  if (state === 'asked') return `Asked ${first}`;
  if (state === 'drafted') return `Review your ask to ${first}`;
  return `Ask ${first} for an intro`;
}
