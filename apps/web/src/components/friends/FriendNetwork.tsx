/**
 * Search the networks of the people picked: one friend, or several people as one group, friends or not. Everyone they
 * know is one list, the ones they are closest to first, whether or not the student knows them. The words and the
 * closeness choice are both answered by the server over the whole group, never over the page on the screen. Someone
 * several of the picked know is one row with their faces on it; someone the student has too is marked Mutual and opens
 * their page.
 *
 * Intro goes through whoever can make it: a friend is asked right under the row, so the place in the list is kept;
 * through one of the student's own people the ask is drafted to them, for Drafts. A friend's network is the one they
 * share. Anyone else's is what the student's own Orbit can see, so their closeness is drawn paler: it is a guess.
 */
import type { Friend, FriendCloseness, FriendShare, NetworkPerson, NetworkVia, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { allPeople } from '../../db/rows';
import { db } from '../../db/schema';
import { requestIntro } from '../../engine/drafts';
import { CLOSENESS_WORDS, groupNetwork } from '../../engine/friends';
import { forgetForVisit } from '../../lib/lastAnswer';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { Avatar, Button, Chip, cx, Input, LinkedInMark, SkeletonRows, useToast, Working } from '../../ui';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Bars } from '../../ui/table';
import { shareTagline } from './AskIntroBox';
import { AskNote } from './AskNote';
import { NameLink } from './Discover';
import { firstOf, NetworkPicker, type Picked } from './NetworkPicker';

const TAP = 'pointer-coarse:min-h-11';
/** How long the panel waits after the last key before it asks the server. */
export const NETWORK_SEARCH_WAIT_MS = 180;
/** Closeness 1 to 3 as bars out of four, as the student's own preview draws them. */
const BAR_LEVEL: Record<FriendCloseness, number> = { 1: 2, 2: 3, 3: 4 };
/** Faces of who knows them on one row, before the rest are a number. */
const FACES = 3;

/** Everyone, or the people at least one of the picked knows this well. */
type Least = 'all' | '2' | '3';
const leastOf = (l: Least) => (l === 'all' ? {} : { minCloseness: Number(l) as 2 | 3 });

/** "Ana", "Ana and Sam", "Ana, Sam and 2 others". */
export function namesOf(picked: readonly Pick<Picked, 'name'>[]): string {
  const f = picked.map(firstOf);
  if (f.length < 3) return f.join(' and ');
  if (f.length === 3) return `${f[0]}, ${f[1]} and ${f[2]}`;
  return `${f[0]}, ${f[1]} and ${f.length - 2} others`;
}

/** The panel's title: whose network, or how many. */
export function networkTitle(picked: readonly Pick<Picked, 'name'>[]): string {
  return picked.length === 1 ? `${firstOf(picked[0]!)}'s network` : `${picked.length} networks`;
}

export function networkPlaceholder(picked: readonly Picked[]): string {
  const one = picked.length === 1 ? picked[0]! : undefined;
  if (!one) return 'Search everyone they know';
  if (one.kind === 'person') return `Search the people ${firstOf(one)} knows`;
  const n = one.friend.shares;
  return `Search the ${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'} ${firstOf(one)} knows`;
}

/** Nothing to list, said plainly: what was asked for, and never a dead end. */
export function networkNone(picked: readonly Picked[], q: string, least: Least): string {
  const who = namesOf(picked);
  const at = least === 'all' ? '' : ' at that closeness';
  const know = picked.length === 1 ? 'knows' : 'know';
  if (q) return `No one ${who} ${know} matches “${q}”${at}.`;
  if (picked.some((p) => p.kind === 'friend')) return `No one${at} yet.`;
  return `Orbit cannot see who ${who} ${know}${at} yet.`;
}

/** Who a person can be reached through: the friend who knows them best, else one of the student's own people. */
function introducerOf(
  p: NetworkPerson,
  picked: readonly Picked[],
): { by: Picked; via: NetworkVia } | undefined {
  const find = (v: NetworkVia) => picked.find((x) => x.id === (v.friendUserId ?? v.personId));
  const friend = p.via.find((v) => v.friendUserId);
  // someone the student knows already needs no introduction from another of their own people
  const via = friend ?? (p.via.some((v) => v.youKnow) ? undefined : p.via[0]);
  const by = via && find(via);
  return by && via ? { by, via } : undefined;
}

/** One row's key: the first of the picked who knows them, and their id with them. */
const keyOf = (p: NetworkPerson) => `${p.via[0]?.friendUserId ?? ''}:${p.via[0]?.targetId}`;

export function FriendNetwork({
  user,
  picked,
  friends,
  onPick,
  onAsk,
}: {
  user: User;
  /** whose networks are searched, one or more */
  picked: Picked[];
  /** the friends who can be added */
  friends: readonly Friend[];
  onPick: (next: Picked[]) => void;
  /** file the ask with a friend; `failed` is called when it did not go, so the row can be asked again */
  onAsk: (
    friend: Friend,
    target: FriendShare,
    note: string,
    failed: () => void,
    linkedin: boolean,
  ) => Promise<boolean>;
}) {
  const toast = useToast();
  const nav = useNavigate();
  const [failed, setFailed] = useState<string>();
  const [more, setMore] = useState(false);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [least, setLeast] = useState<Least>('all');
  // the row whose ask is being written, and the people asked about since the panel opened
  const [asking, setAsking] = useState<string>();
  const [justAsked, setJustAsked] = useState<ReadonlySet<string>>(new Set());
  const turn = useRef(0);

  // someone who is not a friend: LinkedIn is asked which of the student's connections know them (kept two weeks, and
  // inside the day's allowance), and the list is read again when it answers
  const [mutuals, setMutuals] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const looked = useRef(new Set<string>());
  useEffect(() => {
    for (const p of picked) {
      if (p.kind !== 'person' || looked.current.has(p.id)) continue;
      looked.current.add(p.id);
      void import('../../engine/externalRoutes')
        .then(({ targetMutuals }) => targetMutuals(user, p.person))
        .then((r) => (r.ok ? r.mutuals.flatMap((m) => (m.personId ? [m.personId] : [])) : []))
        .catch(() => [])
        .then((ids) => setMutuals((now) => new Map(now).set(p.id, ids)));
    }
  }, [picked, user]);
  const checking = picked.some((p) => p.kind === 'person' && !mutuals.has(p.id));

  const of = picked.map((p) => p.id).join(',');
  const known = picked.map((p) => mutuals.get(p.id)?.join('+') ?? '').join(',');
  const query = {
    friendUserIds: picked.filter((p) => p.kind === 'friend').map((p) => p.id),
    people: picked
      .filter((p) => p.kind === 'person')
      .map((p) => {
        const ids = mutuals.get(p.id);
        return { personId: p.id, ...(ids?.length ? { mutualIds: [...ids] } : {}) };
      }),
    ...(q ? { q } : {}),
    ...leastOf(least),
  };

  // The first page of these networks as it was the last time they were open in this visit: there at once, read again
  // behind. Only the whole list is kept (no words typed, any closeness), and in memory only: who a friend knows is
  // theirs, and gone from here with the tab. Rows on screen stay until the next answer lands, whatever was asked.
  const wholeKey = !q && least === 'all' ? `friends:network:${user.id}:${of}:${known}` : undefined;
  const [page, setPage, fresh] = useLastAnswer<{
    people: NetworkPerson[];
    total: number;
    next: string | null;
    of: string;
  }>(wholeKey, { visitOnly: true, within: user.id });

  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), NETWORK_SEARCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [typed]);
  useEffect(() => {
    const n = ++turn.current;
    setFailed(undefined);
    void groupNetwork(user, query).then((r) => {
      // only the answer to the latest question lands; the rows on screen stay until it does
      if (n !== turn.current) return;
      if (!r.ok) {
        // networks that could not be read are not shown from memory the next time; the rows on screen stay
        if (wholeKey) forgetForVisit(wholeKey);
        return setFailed(r.message);
      }
      setPage({ people: r.value.people, total: r.value.total, next: r.value.nextCursor, of });
    });
    return () => {
      turn.current++;
    };
    // the query is made of exactly these
  }, [user.id, of, known, q, least]);

  const loadMore = async () => {
    // the next page is asked for from the server's own answer, never from the one kept from last time
    if (!page?.next || more || !fresh) return;
    setMore(true);
    const n = turn.current;
    const r = await groupNetwork(user, { ...query, cursor: page.next });
    setMore(false);
    if (n !== turn.current) return;
    if (!r.ok) return setFailed(r.message);
    setPage((cur) => {
      if (!cur) return cur;
      const have = new Set(cur.people.map(keyOf));
      return {
        ...cur,
        people: [...cur.people, ...r.value.people.filter((p) => !have.has(keyOf(p)))],
        next: r.value.nextCursor,
      };
    });
  };

  // who the student has too, by LinkedIn profile: the name then opens their own page of that person
  const [mine, setMine] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    void allPeople(user.id)
      .then((all) => {
        if (live)
          setMine(
            new Map(
              all.flatMap((p) => (p.linkedinSlug ? [[p.linkedinSlug.toLowerCase(), p.id] as const] : [])),
            ),
          );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [user.id]);
  const waiting = useLiveQuery(() => db.friendAsks.where('ownerId').equals(user.id).toArray(), [user.id], []);
  // asks already written to the student's own people, `intro:<who>:<about whom>`
  const drafted = useLiveQuery(
    () =>
      db.suggestions
        .where('dedupeKey')
        .startsWith('intro:')
        .filter(
          (s) =>
            s.userId === user.id &&
            !!s.outboundMessageId &&
            s.status !== 'dismissed' &&
            s.status !== 'expired',
        )
        .toArray(),
    [user.id],
    [],
  );
  // by who was asked and about whom, so a person two friends know can still be asked for through the other
  const asked = useMemo(
    () =>
      new Set([
        ...justAsked,
        ...drafted.map((s) => s.dedupeKey.slice('intro:'.length)),
        ...waiting
          .filter((a) => a.askerUserId === user.id && a.status === 'asked')
          .map((a) => `${a.friendUserId}:${a.targetPersonId}`),
      ]),
    [justAsked, waiting, drafted, user.id],
  );
  const mark = (key: string, on: boolean) =>
    setJustAsked((now) => {
      const next = new Set(now);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  /** Through one of the student's own people: the ask is written to them and waits in Drafts. Nothing is sent. */
  const draftAsk = async (by: Picked, p: NetworkPerson, targetId: string, key: string) => {
    mark(key, true);
    const r = await requestIntro(user, by.id, targetId).catch(() => undefined);
    if (!r) {
      mark(key, false);
      toast.push({
        text: `The ask to ${firstOf(by)} could not be drafted. Try again.`,
        tone: 'bad',
        ttl: 9000,
      });
      return;
    }
    toast.push({
      text: `Your ask to ${firstOf(by)} about ${p.displayName.split(' ')[0]} is in Drafts.`,
      tone: 'good',
      ttl: 9000,
      action: { label: 'Open', onClick: () => nav(`/inbox?card=${r.suggestion.id}`) },
    });
  };
  const narrowed = !!q || least !== 'all';
  const group = picked.length > 1;
  const who = namesOf(picked);

  return (
    <div className="space-y-3" data-testid="friend-network">
      <NetworkPicker userId={user.id} picked={picked} friends={friends} onChange={onPick} />
      <div className="relative">
        <Search
          size={15}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none"
          aria-hidden
        />
        <Input
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={networkPlaceholder(picked)}
          aria-label={`Search the people ${who} ${group ? 'know' : 'knows'}`}
          className="pl-9"
          data-testid="friend-network-search"
        />
      </div>
      <div className="flex min-h-9 items-center justify-between gap-3">
        <SegmentedControl<Least>
          label={`How well ${who} ${group ? 'know' : 'knows'} them`}
          value={least}
          onChange={setLeast}
          options={[
            { value: 'all', label: 'Everyone', testId: 'friend-network-all' },
            {
              value: '2',
              label: 'Knows well',
              title: `${group ? 'One of them' : who} knows them well, or better`,
              testId: 'friend-network-well',
            },
            { value: '3', label: 'Close', testId: 'friend-network-close' },
          ]}
          data-testid="friend-network-least"
        />
        <span
          className="flex shrink-0 items-center gap-2 text-[12.5px] tabular-nums text-ink-3"
          aria-live="polite"
          data-testid="friend-network-count"
        >
          {checking && (
            <span title="Checking LinkedIn for who they know" data-testid="friend-network-checking">
              <Working />
            </span>
          )}
          {(narrowed || group || picked[0]?.kind === 'person') && page?.of === of && page.total > 0
            ? `${page.total.toLocaleString('en-US')} ${page.total === 1 ? 'person' : 'people'}`
            : ''}
        </span>
      </div>
      {failed && (
        <p className="text-[13px] text-bad" role="alert" data-testid="friend-network-failed">
          {failed}
        </p>
      )}
      {!page && !failed && <SkeletonRows rows={8} avatar={36} divided testId="friend-network-loading" />}
      {page?.of === of && !page.people.length && !failed && !checking && (
        <p className="py-2 text-[13px] text-ink-3" data-testid="friend-network-none">
          {networkNone(picked, q, least)}
        </p>
      )}
      {!!page?.people.length && (
        <ul
          className={cx('divide-y divide-line-2 transition-opacity', page.of !== of && 'opacity-40')}
          aria-busy={page.of !== of || undefined}
        >
          {page.people.map((p) => {
            const key = keyOf(p);
            const mineId =
              p.via.find((v) => v.personId)?.targetId ??
              (p.linkedinSlug ? mine.get(p.linkedinSlug.toLowerCase()) : undefined);
            const best = p.via[0]!;
            const through = introducerOf(p, picked);
            const askKey = through && `${through.by.id}:${through.via.targetId}`;
            const knowers = p.via.flatMap(
              (v) => picked.find((x) => x.id === (v.friendUserId ?? v.personId)) ?? [],
            );
            const line = shareTagline(p);
            const open = asking === key;
            const share: FriendShare | undefined = through && { ...p, personId: through.via.targetId };
            return (
              <li key={key} className="py-2.5" data-testid="friend-network-row">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar
                    name={p.displayName}
                    src={p.photoUrl ?? undefined}
                    id={mineId ?? best.targetId}
                    size={36}
                    lazy
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <NameLink
                        to={mineId ? `/people/${mineId}` : undefined}
                        className={cx(
                          'truncate text-[13.5px] font-medium text-ink',
                          mineId && 'hover:underline underline-offset-2',
                        )}
                        testId="friend-network-name"
                      >
                        {p.displayName}
                      </NameLink>
                      {p.linkedinSlug && (
                        <LinkedInMark
                          url={`https://www.linkedin.com/in/${p.linkedinSlug}`}
                          name={p.displayName}
                          testId="friend-network-linkedin"
                        />
                      )}
                    </div>
                    {line && (
                      <div className="truncate text-[12.5px] text-ink-3" title={line}>
                        {line}
                      </div>
                    )}
                  </div>
                  {mineId && p.via.some((v) => v.friendUserId) && (
                    <Chip
                      title="You know them too"
                      data-testid="friend-network-mutual"
                      className="max-sm:hidden"
                    >
                      Mutual
                    </Chip>
                  )}
                  {group && <Knowers knowers={knowers} />}
                  <span className={cx('inline-flex', !best.friendUserId && 'opacity-50')}>
                    <Bars
                      level={BAR_LEVEL[p.closeness]}
                      label={
                        best.reason ??
                        `How well ${knowers[0] ? firstOf(knowers[0]) : who} knows them: ${CLOSENESS_WORDS[p.closeness]}`
                      }
                      testId="friend-network-closeness"
                    />
                  </span>
                  {!through || !askKey ? (
                    <span className="w-12 shrink-0" />
                  ) : asked.has(askKey) ? (
                    <span
                      className="w-12 shrink-0 text-right text-[12.5px] text-ink-3"
                      data-testid="friend-network-asked"
                    >
                      {through.by.kind === 'friend' ? 'Asked' : 'Drafted'}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={cx(
                        'w-12 shrink-0 text-right text-[12.5px] text-ink-2 hover:text-ink hover:underline underline-offset-2',
                        TAP,
                      )}
                      onClick={() =>
                        through.by.kind === 'friend'
                          ? setAsking(open ? undefined : key)
                          : void draftAsk(through.by, p, through.via.targetId, askKey)
                      }
                      aria-expanded={through.by.kind === 'friend' ? open : undefined}
                      aria-label={`Ask ${firstOf(through.by)} to introduce you to ${p.displayName}`}
                      data-testid="friend-network-intro"
                    >
                      Intro
                    </button>
                  )}
                </div>
                {open && through?.by.kind === 'friend' && share && askKey && (
                  <AskNote
                    friend={through.by.friend}
                    target={share}
                    onSend={(s, note, linkedin) => {
                      mark(askKey, true);
                      return onAsk(
                        (through.by as Extract<Picked, { kind: 'friend' }>).friend,
                        s,
                        note,
                        () => mark(askKey, false),
                        linkedin,
                      );
                    }}
                    onClose={() => setAsking(undefined)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {page?.next && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void loadMore()}
          loading={more}
          data-testid="friend-network-more"
        >
          Show more
        </Button>
      )}
    </div>
  );
}

/** Who of the picked knows this person: small overlapping faces, their names on hover. */
function Knowers({ knowers }: { knowers: readonly Picked[] }) {
  const names = namesOf(knowers);
  const rest = knowers.length - FACES;
  return (
    <span
      className="flex shrink-0 items-center -space-x-1.5"
      role="img"
      aria-label={`Known by ${names}`}
      title={knowers.map((k) => k.name).join(', ')}
      data-testid="friend-network-knowers"
    >
      {knowers.slice(0, FACES).map((k) => (
        <span key={k.id} className="inline-flex rounded-full ring-2 ring-canvas">
          <Avatar name={k.name} src={k.photoUrl} id={k.id} size={20} />
        </span>
      ))}
      {rest > 0 && <span className="pl-2.5 text-[11.5px] tabular-nums text-ink-3">+{rest}</span>}
    </span>
  );
}
