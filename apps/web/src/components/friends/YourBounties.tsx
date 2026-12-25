/**
 * The student's own bounties (plan 52), first on the Friends page: the ones they offered to help with, and the ones
 * they asked, across their groups. The same cards stand in a group's drawer under Yours.
 */
import type { Bounty, BountyChat, SchoolGroup, SchoolGroupSlug, User } from '@orbit/core';
import { bountyOrder } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Act, Tabs } from '../../chat/ui/cards/outreach/parts';
import {
  bountyOpen,
  bountyState,
  listed,
  listsBehind,
  loadMyBounties,
  ownClaim,
} from '../../engine/bounties';
import { bountyLines, catchUpBountyLines } from '../../engine/bountyChats';
import { useLive } from '../../state/useLive';
import { Skeleton, useToast } from '../../ui';
import { BountyCard } from './BountyCard';
import type { BountyPeople } from './BountyThread';

const NO_LINES: ReadonlyMap<string, BountyChat> = new Map();
/** Cards shown before "Show all". */
const SHOWN = 4;

/**
 * The student's bounties, read once when a list of them opens and again when the pull brings a line they do not know:
 * someone offered, an offer ended, a bounty closed. New words in a chat come with the line itself.
 */
export function useMyBounties(user: User) {
  const s = useLive(bountyState);
  const mine = s.userId === user.id ? s : undefined;
  const [failed, setFailed] = useState<string>();
  const held = useLiveQuery(() => bountyLines(user.id), [user.id]);
  const lines = held ?? NO_LINES;
  useEffect(() => {
    void loadMyBounties(user).then(setFailed);
    void catchUpBountyLines(user);
  }, [user.id]);
  const moved = [...lines.values()].map((l) => `${l.claimId}:${l.state}:${l.bountyState}`).join();
  useEffect(() => {
    if (listsBehind(bountyState.get(), [...lines.values()])) void loadMyBounties(user);
  }, [moved]);
  const asked = useMemo(() => {
    const ids = mine?.asked;
    // a bounty the student called off is gone; the ones helping still have its chat
    return ids && listed(mine, ids).filter((b) => b.status !== 'cancelled');
  }, [mine]);
  const helping = useMemo(() => {
    const ids = mine?.helping;
    return ids && listed(mine, ids);
  }, [mine]);
  return { asked, helping, lines, ready: !!(asked && helping && held), failed: asked ? undefined : failed };
}

const isActive = (b: Bounty) => bountyOpen(b) && (b.mine || ownClaim(b)?.status === 'active');

/** What is still going on first, with something to read on top, then by day and by age. */
export function byNeed(list: readonly Bounty[], lines: ReadonlyMap<string, BountyChat>, now: Date): Bounty[] {
  const unread = new Set([...lines.values()].filter((l) => l.unread > 0).map((l) => l.bountyId));
  return [...list].sort(
    (a, b) =>
      Number(unread.has(b.id)) - Number(unread.has(a.id)) ||
      Number(isActive(b)) - Number(isActive(a)) ||
      bountyOrder(a, b, now),
  );
}

type Tab = 'helping' | 'asked';

export function YourBounties({
  user,
  groups,
  people,
  openChat,
  onChatShown,
  onOpenGroup,
}: {
  user: User;
  /** the groups the student is in */
  groups: SchoolGroup[];
  people: BountyPeople;
  /** a chat to open, from a link: its claim */
  openChat?: string;
  /** the link was followed, or its chat is not the student's */
  onChatShown: (found: boolean) => void;
  onOpenGroup: (slug: SchoolGroupSlug) => void;
}) {
  const toast = useToast();
  const { asked, helping, lines, ready, failed } = useMyBounties(user);
  const [tab, setTab] = useState<Tab>();
  const [chat, setChat] = useState<string>();
  const [all, setAll] = useState(false);
  // where it opened stays where it is: reading the one new message must not turn the page under it
  const start = useRef<Tab>(undefined);
  // the order stands while the student reads: a card never moves from under a press
  const order = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] });

  useEffect(() => {
    if (!openChat || !asked || !helping) return;
    const theirs = asked.some((b) => b.claims?.some((c) => c.id === openChat));
    const mine = helping.some((b) => b.myClaim?.id === openChat);
    if (theirs || mine) {
      setTab(theirs ? 'asked' : 'helping');
      setAll(true);
      setChat(openChat);
    } else toast.push({ text: 'That chat is not here anymore.', tone: 'neutral' });
    onChatShown(theirs || mine);
  }, [openChat, !asked || !helping]);

  if (!groups.length) return null;
  const unreadIn = (list: Bounty[] | undefined) =>
    !!list?.some((b) => [...lines.values()].some((l) => l.bountyId === b.id && l.unread > 0));
  // opened where something waits, else where something is going on
  if (ready && !start.current)
    start.current =
      !unreadIn(helping) && (unreadIn(asked) || (!helping?.some(isActive) && asked?.some(isActive)))
        ? 'asked'
        : 'helping';
  const at: Tab = tab ?? start.current ?? 'helping';
  const list = at === 'asked' ? asked : helping;
  const key = `${at}:${(list ?? [])
    .map((b) => b.id)
    .sort()
    .join()}`;
  if (list && order.current.key !== key)
    order.current = { key, ids: byNeed(list, lines, new Date()).map((b) => b.id) };
  const inOrder = list && order.current.ids.flatMap((id) => list.find((b) => b.id === id) ?? []);
  const shown = all ? inOrder : inOrder?.slice(0, SHOWN);
  const count = (l: Bounty[] | undefined) => l?.filter(isActive).length || undefined;
  const label = (words: string, l: Bounty[] | undefined) => (
    <>
      {words}
      {!!count(l) && <span className="tabular text-ink-3">{count(l)}</span>}
    </>
  );
  const home = groups[0]!;
  return (
    <section className="min-w-0 order-first @4xl:order-none" data-testid="your-bounties">
      <h2 className="mb-1 text-[16px] font-semibold">Bounties</h2>
      <Tabs<Tab>
        flush
        testId="your-bounties"
        at={at}
        onPick={(t) => {
          setTab(t);
          setAll(false);
        }}
        items={[
          { id: 'helping', label: label('Helping', helping) },
          { id: 'asked', label: label('You asked', asked) },
        ]}
      />
      <div className="pt-4">
        {failed ? (
          <p className="text-[13px] text-ink-2" role="alert" data-testid="your-bounties-failed">
            Your bounties could not be read just now. {failed}
          </p>
        ) : !shown || !ready ? (
          <Skeleton className="h-24 rounded-[14px]" />
        ) : shown.length ? (
          <>
            <ul className="space-y-3">
              {shown.map((b) => (
                <BountyCard
                  key={b.id}
                  user={user}
                  b={b}
                  lines={lines}
                  people={people}
                  across
                  openChat={
                    chat && (b.myClaim?.id === chat || b.claims?.some((c) => c.id === chat))
                      ? chat
                      : undefined
                  }
                />
              ))}
            </ul>
            {(inOrder?.length ?? 0) > shown.length && (
              <div className="mt-3">
                <Act quiet onClick={() => setAll(true)} testId="your-bounties-all">
                  Show all {inOrder?.length}
                </Act>
              </div>
            )}
          </>
        ) : (
          <p
            className="flex flex-wrap items-center gap-x-3 text-[13px] text-ink-3"
            data-testid="your-bounties-empty"
          >
            <span>
              {at === 'helping'
                ? 'Nothing yet. Open a group to see who needs an intro.'
                : 'Ask for an intro from a group.'}
            </span>
            <Act onClick={() => onOpenGroup(home.slug)} testId="your-bounties-open">
              Open {home.name}
            </Act>
          </p>
        )}
      </div>
    </section>
  );
}
