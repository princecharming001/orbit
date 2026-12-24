import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { featureOn } from '../engine/features';
import { rankPeople } from '../engine/search';
import { taglineOf } from '../engine/tagline';
import { useSession } from '../state/session';
import { Avatar, cx, Modal } from '../ui';
import { matchActions, type PaletteAction, paletteActions } from './commandActions';
import { openMorningBrief } from './morningAsk';
import { startTour } from './tour/startTour';

/** In an empty box, the people nearest to you come after the pages, so the pages are never pushed out of sight. */
const IDLE_PEOPLE = 3;

export function CommandPalette({
  open,
  onClose,
  account = true,
  onAddPerson,
}: {
  open: boolean;
  onClose: () => void;
  /** the student has an Orbit account: Friends is offered only then (it is not in the nav without one) */
  account?: boolean;
  /** "Add a person" opens the dialog where the student is (the shell draws it) */
  onAddPerson?: () => void;
}) {
  const { userId } = useSession();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const nav = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  const people =
    useLiveQuery(
      () =>
        userId
          ? db.people
              .where('userId')
              .equals(userId)
              .filter((p) => p.isHuman && !p.hiddenAt)
              .toArray()
          : [],
      [userId],
    ) ?? [];
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    // every page and settings section, found by the words a student would type (plan 44: Roles only while it is on)
    const actions = matchActions(
      paletteActions({
        roles: featureOn('roles', userId),
        comments: featureOn('comments', userId),
        account,
      }),
      s,
    );
    // a name that starts with what was typed ranks first ("Lena" finds Lena Novak before Elena Cohen), then a word
    // in the name that starts with it, then anything else that contains it (company, title); closer people first
    const ppl = rankPeople(people, s, s ? 8 : IDLE_PEOPLE);
    const personRows = ppl.map((p) => ({
      kind: 'person' as const,
      id: p.id,
      label: p.displayName,
      sub:
        taglineOf({ headline: p.headline }) ??
        [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' · '),
      action: undefined as PaletteAction | undefined,
      person: p,
    }));
    const actionRows = actions.map((a) => ({
      kind: 'action' as const,
      id: a.id,
      label: a.label,
      sub: undefined,
      action: a as PaletteAction | undefined,
      person: undefined,
    }));
    // an empty box lists the pages first, and a word that names a page puts it first ("chats" is the Chats page, not
    // a person at Chats Inc); any other word is a person first
    const pagesFirst = !s || actions.some((a) => a.label.toLowerCase().includes(s));
    return pagesFirst ? [...actionRows, ...personRows] : [...personRows, ...actionRows];
  }, [q, people, userId, account]);
  // where the student was before the palette opened: Escape, or choosing a page, gives that place back
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQ('');
      setIdx(0);
      setTimeout(() => ref.current?.focus(), 10);
      return;
    }
    const back = before.current;
    before.current = null;
    if (back) setTimeout(() => back.isConnected && back.focus({ preventScroll: true }), 0);
  }, [open]);
  const go = (r: { person?: Person; action?: PaletteAction; id: string }) => {
    onClose();
    if (r.action?.run === 'morning') openMorningBrief();
    else if (r.action?.run === 'add-person') onAddPerson?.();
    else if (r.action?.run === 'tour') startTour();
    else if (r.action?.to) nav(r.action.to);
    else if (r.person) nav(`/people/${r.person.id}`);
  };
  return (
    <Modal open={open} onClose={onClose} title="Search people and actions" width={560}>
      <input
        ref={ref}
        aria-label="Search people and actions"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setIdx(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIdx((i) => Math.min(i + 1, results.length - 1));
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIdx((i) => Math.max(i - 1, 0));
          }
          if (e.key === 'Enter' && results[idx]) go(results[idx]!);
        }}
        placeholder="Search a person, a company or a page"
        className="w-full h-10 rounded-lg border border-line px-3 text-[14px] focus:outline-none focus:ring-2 focus:ring-accent/30"
      />
      <ul className="mt-3 max-h-[360px] overflow-y-auto scroll-thin -mx-2">
        {results.map((r, i) => (
          <li key={`${r.kind}-${r.id}`}>
            <button
              onMouseEnter={() => setIdx(i)}
              onClick={() => go(r)}
              className={cx(
                'w-full text-left px-2 h-11 rounded-lg flex items-center gap-3',
                i === idx ? 'bg-canvas-2' : '',
              )}
            >
              {r.kind === 'person' && r.person ? (
                <Avatar name={r.label} src={r.person.photoUrl} id={r.id} size={26} />
              ) : (
                <span className="w-[26px] h-[26px] rounded-md bg-accent-soft text-accent inline-flex items-center justify-center text-[12px] font-semibold">
                  →
                </span>
              )}
              <span className="flex-1 min-w-0">
                <span className="block truncate">{r.label}</span>
                {r.sub && <span className="block text-[12px] text-ink-3 truncate">{r.sub}</span>}
              </span>
            </button>
          </li>
        ))}
        {!results.length && (
          <li className="px-2 py-6 text-center text-ink-3 text-[13px]" data-testid="palette-none">
            Nothing matches that. Try a name, a company, or a page like Drafts, Map or Settings.
          </li>
        )}
      </ul>
    </Modal>
  );
}
