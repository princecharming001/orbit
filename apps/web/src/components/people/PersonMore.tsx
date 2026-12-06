/**
 * The person page's More menu, and what it opens (audit PL-13, PL-35): Find an intro, Edit details, Merge duplicates,
 * the two ways to set someone aside in plain words (not interested in networking, was selling to me), Remove with Undo,
 * and how the student knows them. The page itself carries none of these: fewer controls, one menu.
 */
import type { Person } from '@orbit/core';
import { RELATIONSHIP_LABELS } from '@orbit/core';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { suggestCompanies } from '../../data/companies';
import { hasLink, isEmailShape, linkedInLinkProblem } from '../../data/profileInput';
import { db } from '../../db/schema';
import {
  editPersonDetails,
  hidePerson,
  mergePeople,
  possibleDuplicatesOf,
  restorePersonEdit,
  setRelationshipType,
  unhidePerson,
} from '../../engine/people';
import { aboutPerson, removePerson, restoreRemoved } from '../../engine/removePerson';
import { rankPeople } from '../../engine/search';
import { useSession } from '../../state/session';
import { Avatar, Button, cx, Input, Label, Modal, useToast } from '../../ui';
import { Suggest } from '../../ui/Suggest';
import { MergePair } from '../MergePair';
import { ColdPitchAction } from './ColdPitchLine';
import { DismissDetails } from './DismissDetails';
import { MenuItem } from './MenuItem';

/** "Hidden" beside the name, with the way back right there (it was one More away). */
export function HiddenMark({ person }: { person: Pick<Person, 'id' | 'firstName' | 'hiddenAt'> }) {
  const toast = useToast();
  if (!person.hiddenAt) return null;
  return (
    <span className="inline-flex items-center gap-2 text-[12.5px] text-ink-3" data-testid="person-hidden">
      <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[12px] font-medium text-warn">Hidden</span>
      <button
        type="button"
        className="underline underline-offset-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-sm"
        onClick={async () => {
          await unhidePerson(person.id);
          toast.push({ text: `${person.firstName} is back in People, Today and the map.` });
        }}
        data-testid="person-show-again"
      >
        Show again
      </button>
    </span>
  );
}

export function PersonMore({ person, onFindIntro }: { person: Person; onFindIntro: () => void }) {
  const toast = useToast();
  const nav = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'merge' | 'remove'>();
  /** a record the edit found had the same address: Merge opens with it picked */
  const [mergeWith, setMergeWith] = useState<string>();
  const first = person.firstName;
  const closeMenu = () =>
    document.querySelector<HTMLDetailsElement>('[data-testid="person-more"]')?.removeAttribute('open');
  const open = (d: 'edit' | 'merge' | 'remove') => {
    closeMenu();
    setDialog(d);
  };
  return (
    <>
      <DismissDetails className="relative group/more" data-testid="person-more">
        <summary
          className="list-none cursor-pointer h-8 px-3 rounded-full inline-flex items-center gap-1 text-[13px] text-ink-2 hover:text-ink hover:bg-canvas-2 [&::-webkit-details-marker]:hidden"
          aria-label="More actions"
        >
          More <ChevronDown size={14} aria-hidden />
        </summary>
        <div className="pop-in absolute right-0 z-20 mt-1 w-72 rounded-[var(--radius-card)] border border-line bg-canvas p-1.5 shadow-[var(--shadow-card)] max-sm:fixed max-sm:inset-x-4 max-sm:w-auto max-sm:max-h-[50dvh] max-sm:overflow-y-auto max-sm:overscroll-contain">
          <MenuItem
            label="Find an intro"
            hint={`Who you know that could introduce you to ${first}`}
            onClick={() => {
              closeMenu();
              onFindIntro();
            }}
            testId="person-find-intro"
          />
          <MenuItem label="Edit details" onClick={() => open('edit')} testId="person-edit" />
          <MenuItem label="Merge duplicates" onClick={() => open('merge')} testId="person-merge" />
          <div className="my-1 border-t border-line" />
          {person.hiddenAt ? (
            <MenuItem
              label="Show again"
              hint={`Put ${first} back in People, Today and the map`}
              testId="person-unhide"
              onClick={async () => {
                closeMenu();
                await unhidePerson(person.id);
                toast.push({ text: `${first} is back in People, Today and the map.` });
              }}
            />
          ) : (
            <MenuItem
              label="Hide from my lists"
              hint={`Off People, Today and the map. Nothing is deleted`}
              testId="person-hide"
              onClick={async () => {
                closeMenu();
                await hidePerson(person.id);
                toast.push({
                  text: `${first} is hidden from People, Today and the map. Nothing was deleted.`,
                  action: { label: 'Undo', onClick: () => void unhidePerson(person.id) },
                  ttl: 8000,
                });
              }}
            />
          )}
          {/* someone selling to the student: out of every suggestion, still in People */}
          <ColdPitchAction person={person} onDone={closeMenu} />
          <MenuItem
            label="Remove"
            hint={`Delete ${first} from Orbit. You can undo it`}
            onClick={() => open('remove')}
            testId="person-remove"
            danger
          />
          {/* how they know them, as one tap: the chosen one is filled, tapped again it is cleared */}
          <div
            className="mt-1 border-t border-line px-2.5 pt-2.5 pb-1.5"
            role="group"
            aria-labelledby={`rel-${person.id}`}
            data-testid="person-relationship"
          >
            <div className="flex items-baseline justify-between gap-2 mb-2">
              <span id={`rel-${person.id}`} className="text-[12px] font-medium text-ink-2">
                How you know them
              </span>
              <span className="text-[11px] text-ink-3">Sets the tone</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(RELATIONSHIP_LABELS)
                .filter(([k]) => k !== 'unknown')
                .map(([k, l]) => {
                  const on = person.relationshipType === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        const before = person.relationshipType;
                        void setRelationshipType(person.id, (on ? 'unknown' : k) as never);
                        toast.push({
                          text: on
                            ? `Cleared how you know ${first}.`
                            : `${l} saved. Drafts to ${first} will fit.`,
                          action: {
                            label: 'Undo',
                            onClick: () => void setRelationshipType(person.id, before),
                          },
                          ttl: 6000,
                        });
                      }}
                      className={cx(
                        'h-7 px-2.5 rounded-full text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                        on
                          ? 'bg-ink text-white chip-on'
                          : 'border border-line text-ink-2 hover:text-ink hover:border-[#d4d2ce]',
                      )}
                    >
                      {l}
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      </DismissDetails>
      {dialog === 'edit' && (
        <EditDetails
          person={person}
          onClose={() => setDialog(undefined)}
          onSameAs={(id) => {
            setMergeWith(id);
            setDialog('merge');
          }}
        />
      )}
      {dialog === 'merge' && (
        <MergeDuplicates
          person={person}
          initialOtherId={mergeWith}
          onClose={() => {
            setDialog(undefined);
            setMergeWith(undefined);
          }}
        />
      )}
      {dialog === 'remove' && (
        <RemoveConfirm
          person={person}
          onClose={() => setDialog(undefined)}
          onRemoved={() => nav('/people', { replace: true })}
        />
      )}
    </>
  );
}

// ---------- Edit details ----------

/** The words under a field that does not fit, or undefined. Pure, so the form and its test ask the same question. */
export function editProblems(f: { name: string; email: string; linkedinUrl: string }): {
  name?: string;
  email?: string;
  linkedinUrl?: string;
} {
  const out: { name?: string; email?: string; linkedinUrl?: string } = {};
  if (!f.name.trim()) out.name = 'Add a name.';
  else if (hasLink(f.name.trim(), true)) out.name = 'That looks like a link. Type their name here.';
  if (f.email.trim() && !isEmailShape(f.email)) out.email = 'That does not look like an email address.';
  const li = linkedInLinkProblem(f.linkedinUrl);
  if (li) out.linkedinUrl = li;
  return out;
}

function EditDetails({
  person,
  onClose,
  onSameAs,
}: {
  person: Person;
  onClose: () => void;
  /** another record has this email or profile: open Merge with it picked */
  onSameAs: (otherId: string) => void;
}) {
  const { user } = useSession();
  const toast = useToast();
  const [f, setF] = useState({
    name: person.displayName,
    company: person.currentOrganizationRaw ?? '',
    title: person.currentTitle ?? '',
    email: person.primaryEmailAsWritten ?? person.primaryEmail ?? '',
    linkedinUrl: person.linkedinUrl ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [clash, setClash] = useState<{ id: string; name: string; what: 'email' | 'LinkedIn link' }>();
  const [error, setError] = useState<string>();
  const problems = editProblems(f);
  const bad = Object.keys(problems).length > 0;
  const set = (k: keyof typeof f) => (v: string) => {
    setClash(undefined);
    setError(undefined);
    setF((cur) => ({ ...cur, [k]: v }));
  };
  const save = async () => {
    if (!user || bad) return;
    setBusy(true);
    try {
      const r = await editPersonDetails(user.id, person.id, f);
      if (!r.ok) {
        if (r.otherId) {
          const other = await db.people.get(r.otherId);
          return setClash({
            id: r.otherId,
            name: other?.displayName ?? 'Someone',
            what: r.reason === 'email' ? 'email' : 'LinkedIn link',
          });
        }
        return setError(
          r.reason === 'name'
            ? 'Add a name.'
            : r.reason === 'email'
              ? 'That does not look like an email address.'
              : r.reason === 'linkedin'
                ? (linkedInLinkProblem(f.linkedinUrl) ?? 'That is not a LinkedIn profile link.')
                : 'Could not save. Try again.',
        );
      }
      onClose();
      toast.push({
        text: `Saved ${r.person.firstName}'s details.`,
        tone: 'good',
        action: { label: 'Undo', onClick: () => void restorePersonEdit(person.id, r.before) },
        ttl: 7000,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Edit details" keepOnBackdrop>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        data-testid="person-edit-form"
      >
        <div>
          <Label htmlFor="pe-name" required>
            Full name
          </Label>
          <Input
            id="pe-name"
            value={f.name}
            onChange={(e) => set('name')(e.target.value)}
            aria-invalid={!!problems.name}
            aria-describedby={problems.name ? 'pe-name-error' : undefined}
            data-autofocus
            data-testid="person-edit-name"
          />
          {problems.name && (
            <p id="pe-name-error" className="text-[12px] text-bad mt-1" data-testid="person-edit-name-error">
              {problems.name}
            </p>
          )}
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <Label htmlFor="pe-company" optional>
              Company
            </Label>
            <Suggest
              id="pe-company"
              value={f.company}
              onChange={set('company')}
              suggest={(x) => suggestCompanies(x)}
              placeholder="Evercore"
              data-testid="person-edit-company"
            />
          </div>
          <div>
            <Label htmlFor="pe-title" optional>
              Role
            </Label>
            <Input
              id="pe-title"
              value={f.title}
              onChange={(e) => set('title')(e.target.value)}
              placeholder="Analyst"
              data-testid="person-edit-title"
            />
          </div>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <Label htmlFor="pe-email" optional>
              Email
            </Label>
            <Input
              id="pe-email"
              type="email"
              value={f.email}
              onChange={(e) => set('email')(e.target.value)}
              aria-invalid={!!problems.email}
              aria-describedby={problems.email ? 'pe-email-error' : undefined}
              data-testid="person-edit-email"
            />
            {problems.email && (
              <p
                id="pe-email-error"
                className="text-[12px] text-bad mt-1"
                data-testid="person-edit-email-error"
              >
                {problems.email}
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="pe-li" optional>
              LinkedIn link
            </Label>
            <Input
              id="pe-li"
              value={f.linkedinUrl}
              onChange={(e) => set('linkedinUrl')(e.target.value)}
              placeholder="linkedin.com/in/priya-shah"
              aria-invalid={!!problems.linkedinUrl}
              aria-describedby={problems.linkedinUrl ? 'pe-li-error' : undefined}
              data-testid="person-edit-linkedin"
            />
            {problems.linkedinUrl && (
              <p
                id="pe-li-error"
                className="text-[12px] text-bad mt-1"
                data-testid="person-edit-linkedin-error"
              >
                {problems.linkedinUrl}
              </p>
            )}
          </div>
        </div>
        {clash && (
          <p className="text-[13px] text-bad" data-testid="person-edit-clash">
            {clash.name} already has that {clash.what}. If they are the same person,{' '}
            <button
              type="button"
              className="underline underline-offset-2 font-medium"
              onClick={() => onSameAs(clash.id)}
              data-testid="person-edit-merge"
            >
              merge them
            </button>
            .
          </p>
        )}
        {error && <p className="text-[13px] text-bad">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={bad || busy} data-testid="person-edit-save">
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- Merge duplicates ----------

function MergeDuplicates({
  person,
  initialOtherId,
  onClose,
}: {
  person: Person;
  initialOtherId?: string;
  onClose: () => void;
}) {
  const { user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [likely, setLikely] = useState<Person[]>();
  const [everyone, setEveryone] = useState<Person[]>([]);
  const [q, setQ] = useState('');
  const [otherId, setOtherId] = useState(initialOtherId);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!user) return;
    let live = true;
    void possibleDuplicatesOf(user.id, person.id).then((ps) => live && setLikely(ps));
    void db.people
      .where('userId')
      .equals(user.id)
      .filter((p) => p.isHuman && p.id !== person.id)
      .toArray()
      .then((ps) => live && setEveryone(ps));
    return () => {
      live = false;
    };
  }, [user, person.id]);
  const other = otherId
    ? (likely?.find((p) => p.id === otherId) ?? everyone.find((p) => p.id === otherId))
    : undefined;
  const typed = q.trim();
  const found = typed.length >= 2 ? rankPeople(everyone, typed, 5) : [];
  const merge = async () => {
    if (!user || !other) return;
    setBusy(true);
    try {
      await mergePeople(user.id, person.id, other.id);
      onClose();
      toast.push({
        text: `Merged ${other.displayName} into ${person.displayName}.`,
        tone: 'good',
        ttl: 7000,
      });
      // this page stays: the record kept is the one the student is looking at
      nav(`/people/${person.id}`, { replace: true });
    } finally {
      setBusy(false);
    }
  };
  const row = (p: Person) => (
    <button
      key={p.id}
      type="button"
      onClick={() => {
        setOtherId(p.id);
        setAsking(false);
      }}
      className="w-full flex items-center gap-3 rounded-[10px] px-2.5 py-2 text-left hover:bg-canvas-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      data-testid="merge-candidate"
    >
      <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium" title={p.displayName}>
          {p.displayName}
        </span>
        <span className="block truncate text-[12.5px] text-ink-3">
          {[p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' at ') ||
            p.primaryEmail ||
            p.headline ||
            ''}
        </span>
      </span>
    </button>
  );
  return (
    <Modal open onClose={onClose} title="Merge duplicates" width={560}>
      <div data-testid="person-merge-dialog">
        {other ? (
          <>
            <MergePair a={person} b={other} />
            {asking ? (
              <div
                className="mt-3 rounded-lg border border-line p-3"
                role="alertdialog"
                aria-label="Confirm merge"
              >
                <p className="text-[13px]">
                  Merge {other.displayName} into {person.displayName}? Their emails, notes and chats are
                  combined under {person.displayName}. You can undo this on People for 30 days.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => void merge()}
                    data-testid="person-merge-confirm"
                  >
                    Merge them
                  </Button>
                  <Button onClick={() => setAsking(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={() => setAsking(true)} data-testid="person-merge-ask">
                  Same person, merge
                </Button>
                <Button variant="ghost" onClick={() => setOtherId(undefined)}>
                  Back
                </Button>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="text-[13px] text-ink-2">
              Pick the other record for {person.firstName}. It is merged into this page.
            </p>
            <div className="mt-2" data-testid="merge-likely">
              {likely === undefined ? (
                <p className="px-2.5 py-2 text-[13px] text-ink-3">Looking…</p>
              ) : likely.length ? (
                <>
                  <p className="px-2.5 pt-1 pb-1 text-[12px] font-medium text-ink-3">
                    Looks like the same person
                  </p>
                  {likely.map(row)}
                </>
              ) : (
                <p className="px-2.5 py-2 text-[13px] text-ink-3" data-testid="merge-none">
                  No other record looks like {person.firstName}. Search for the one you mean.
                </p>
              )}
            </div>
            <div className="mt-3">
              <Label htmlFor="merge-search">Search</Label>
              <Input
                id="merge-search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="A name, or a company"
                data-testid="merge-search"
              />
              {typed.length >= 2 && (
                <div className="mt-1">
                  {found.length ? (
                    found.map(row)
                  ) : (
                    <p className="px-2.5 py-2 text-[13px] text-ink-3">Nobody matches.</p>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------- Remove ----------

function RemoveConfirm({
  person,
  onClose,
  onRemoved,
}: {
  person: Person;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { user } = useSession();
  const toast = useToast();
  const [about, setAbout] = useState<{ messages: number; notes: number }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!user) return;
    let live = true;
    void aboutPerson(user.id, person.id).then((a) => live && setAbout(a));
    return () => {
      live = false;
    };
  }, [user, person.id]);
  const remove = async () => {
    if (!user) return;
    setBusy(true);
    try {
      const removed = await removePerson(user.id, person.id);
      onClose();
      if (!removed) return;
      onRemoved();
      toast.push({
        text: `${person.displayName} was removed.`,
        action: {
          label: 'Undo',
          onClick: () =>
            void restoreRemoved(removed).then(() => toast.push({ text: `${person.displayName} is back.` })),
        },
        ttl: 15000,
        sticky: true,
      });
    } finally {
      setBusy(false);
    }
  };
  const kept: ReactNode =
    about && (about.messages || about.notes)
      ? ` Their ${[about.messages ? `${about.messages} ${about.messages === 1 ? 'message' : 'messages'}` : '', about.notes ? `${about.notes} ${about.notes === 1 ? 'note' : 'notes'}` : ''].filter(Boolean).join(' and ')} go too.`
      : '';
  return (
    <Modal open onClose={onClose} title={`Remove ${person.displayName}?`} width={440}>
      <div data-testid="person-remove-dialog">
        <p className="text-[13.5px]">
          This takes {person.firstName} out of Orbit, with their chats and everything Orbit holds about them.
          {kept} You can undo it right after.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => void remove()}
            data-testid="person-remove-confirm"
          >
            Remove
          </Button>
        </div>
      </div>
    </Modal>
  );
}
