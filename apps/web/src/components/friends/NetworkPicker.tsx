/**
 * Whose networks are searched: the people picked, as faces with a way to take each one out, and a plus that finds more.
 * Friends come first in the list, then anyone else the student has in Orbit. A friend's face carries a thin green ring,
 * here and in the list, and nothing is said about it beyond the hover: their network is the one they share, everyone
 * else's is what the student's own Orbit can see.
 */
import type { Friend, Person } from '@orbit/core';
import { Plus, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { allPeople } from '../../db/rows';
import { matchRank, searchTerms } from '../../engine/search';
import { Avatar, cx, Input } from '../../ui';

/** Someone whose network is searched: a friend who shares theirs, or anyone else the student has. */
export type Picked =
  | { kind: 'friend'; id: string; name: string; photoUrl?: string; friend: Friend }
  | { kind: 'person'; id: string; name: string; photoUrl?: string; person: Person };

/** As many as the server searches at once. */
export const PICK_MAX = 8;
const LISTED = 6;
const FRIEND_RING = 'var(--color-accent)';

export const pickFriend = (friend: Friend): Picked => ({
  kind: 'friend',
  id: friend.userId,
  name: friend.name,
  ...(friend.avatarUrl ? { photoUrl: friend.avatarUrl } : {}),
  friend,
});
const pickPerson = (person: Person): Picked => ({
  kind: 'person',
  id: person.id,
  name: person.displayName,
  ...(person.photoUrl ? { photoUrl: person.photoUrl } : {}),
  person,
});
export const firstOf = (p: Pick<Picked, 'name'>) => p.name.split(' ')[0]!;

function Face({ p, size }: { p: Picked; size: number }) {
  return (
    <span title={p.kind === 'friend' ? 'Your friend on Orbit' : undefined} className="inline-flex">
      <Avatar
        name={p.name}
        src={p.photoUrl}
        id={p.id}
        size={size}
        ring={p.kind === 'friend' ? FRIEND_RING : undefined}
      />
      {p.kind === 'friend' && <span className="sr-only">Friend</span>}
    </span>
  );
}

export function NetworkPicker({
  userId,
  picked,
  friends,
  onChange,
}: {
  userId: string;
  picked: readonly Picked[];
  /** the friends who share people with the student */
  friends: readonly Friend[];
  onChange: (next: Picked[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const [active, setActive] = useState(0);
  const [people, setPeople] = useState<Person[]>([]);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const toWords = () => box.current?.querySelector('input')?.focus({ preventScroll: true });
  useEffect(() => {
    if (!open) return;
    // without moving the panel under it, which a plain focus does
    toWords();
    let live = true;
    void allPeople(userId)
      .then((all) => live && setPeople(all))
      .catch(() => undefined);
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => {
      live = false;
      document.removeEventListener('pointerdown', away);
    };
  }, [open, userId]);

  const options = useMemo(() => {
    if (!open) return [];
    const terms = searchTerms(words);
    const typed = words.trim().toLowerCase();
    const taken = new Set(picked.map((p) => p.id));
    // a friend is one entry, under their own network, never again as the student's record of them
    const asFriend = new Set(friends.flatMap((f) => (f.personId ? [f.personId] : [])));
    const mates = friends
      .filter((f) => f.shares > 0 && !taken.has(f.userId) && (!typed || f.name.toLowerCase().includes(typed)))
      .map(pickFriend);
    const others = people
      .flatMap((p) => {
        if (taken.has(p.id) || asFriend.has(p.id) || p.hiddenAt) return [];
        const rank = matchRank(p, terms);
        return rank === undefined ? [] : [{ p, rank }];
      })
      .sort((a, b) => a.rank - b.rank || b.p.strength - a.p.strength)
      .slice(0, LISTED)
      .map((x) => pickPerson(x.p));
    return [...mates, ...others].slice(0, LISTED);
  }, [open, words, people, friends, picked]);
  useEffect(() => setActive(0), [words, picked.length]);

  const close = () => {
    setOpen(false);
    setWords('');
    plus.current?.focus({ preventScroll: true });
  };
  const add = (p: Picked) => {
    onChange([...picked, p]);
    setWords('');
    if (picked.length + 1 >= PICK_MAX) return setOpen(false);
    toWords();
  };

  return (
    <div ref={box} className="relative" data-testid="network-picker">
      <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-2" aria-label="Whose networks to search">
        {picked.map((p) => (
          <li
            key={p.id}
            className="group flex items-center gap-2"
            data-testid="network-picked"
            data-kind={p.kind}
          >
            <Face p={p} size={26} />
            <span className="max-w-32 truncate text-[13px] font-medium" title={p.name}>
              {firstOf(p)}
            </span>
            {picked.length > 1 && (
              <button
                type="button"
                className="-ml-1 inline-flex h-6 w-5 items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 pointer-coarse:h-11 pointer-coarse:w-8"
                onClick={() => onChange(picked.filter((x) => x.id !== p.id))}
                aria-label={`Take ${p.name} out`}
                data-testid="network-unpick"
              >
                <X size={13} aria-hidden />
              </button>
            )}
          </li>
        ))}
        {picked.length < PICK_MAX && (
          <li>
            <button
              ref={plus}
              type="button"
              className="inline-flex h-8 items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 pointer-coarse:h-11"
              onClick={() => (open ? close() : setOpen(true))}
              aria-expanded={open}
              data-testid="network-add"
            >
              <span className="grid h-[26px] w-[26px] place-items-center rounded-full border border-dashed border-[#c9c4bc]">
                <Plus size={13} aria-hidden />
              </span>
              {picked.length === 1 && 'Add people'}
              {picked.length > 1 && <span className="sr-only">Add people</span>}
            </button>
          </li>
        )}
      </ul>
      {open && (
        <div className="absolute inset-x-0 top-full z-20 mt-2 rounded-[10px] border border-line bg-canvas p-2 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.22)]">
          <Input
            value={words}
            onChange={(e) => setWords(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                // closes this list, not the panel around it
                e.preventDefault();
                e.stopPropagation();
                close();
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const n = options.length;
                if (n) setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
              } else if (e.key === 'Enter' && options[active]) {
                e.preventDefault();
                add(options[active]);
              }
            }}
            placeholder="A friend, or anyone in your Orbit"
            aria-label="Add someone whose network to search"
            autoComplete="off"
            role="combobox"
            aria-expanded={options.length > 0}
            aria-controls={listId}
            aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
            data-testid="network-add-search"
          />
          <div id={listId} role="listbox" aria-label="People to add" className="mt-1">
            {options.map((o, i) => {
              const line =
                o.kind === 'friend'
                  ? `${o.friend.shares.toLocaleString('en-US')} ${o.friend.shares === 1 ? 'person' : 'people'}`
                  : [o.person.currentTitle, o.person.currentOrganizationRaw].filter(Boolean).join(' at ');
              return (
                <button
                  key={o.id}
                  id={`${listId}-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  // the words keep the focus, so the next name can be typed and Escape closes the list alone
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(o)}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-[8px] px-2 py-1.5 text-left pointer-coarse:min-h-11',
                    i === active && 'bg-canvas-2',
                  )}
                  data-testid="network-add-option"
                  data-kind={o.kind}
                >
                  <Face p={o} size={28} />
                  <span className="min-w-0 flex-1 truncate text-[13.5px]">
                    <span className="font-medium">{o.name}</span>
                    {line && <span className="ml-2 text-[12.5px] text-ink-3">{line}</span>}
                  </span>
                </button>
              );
            })}
            {!options.length && words.trim() && (
              <p className="px-2 py-1.5 text-[13px] text-ink-3" data-testid="network-add-none">
                No one by that name in your Orbit.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
