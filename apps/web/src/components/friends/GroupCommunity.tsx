/**
 * The bounties of a school group, in the group's drawer: ask for an intro and say what it is worth to you, $1 to $50,
 * and help with someone else's. Open lists the group's, Yours the ones the student asked or offered on here. ELO is kept
 * for the Profile and never shown here. Asking and helping go through the normal friend flow; the friend always forwards.
 */
import type { SchoolGroup, User } from '@orbit/core';
import { ChevronLeft, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tabs as TextTabs } from '../../chat/ui/cards/outreach/parts';
import { bountyOpen, bountyState, listed, loadGroupBounties, postBounty } from '../../engine/bounties';
import { useLive } from '../../state/useLive';
import { Button, cx, Skeleton } from '../../ui';
import { BountyCard } from './BountyCard';
import { BountyForm } from './BountyForm';
import type { BountyPeople } from './BountyThread';
import { useMyBounties } from './useMyBounties';

const TAP = 'pointer-coarse:min-h-11';

/** "Trusted": the level a member has reached. */
export function LevelPill({ level }: { level: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-canvas-2 px-2 py-px text-[11.5px] font-medium leading-snug text-ink-2">
      {level}
    </span>
  );
}

export const Problem = ({ text }: { text: string }) => (
  <p
    className="rounded-[8px] bg-warn-soft px-3 py-2 text-[12.5px] leading-snug"
    role="alert"
    data-testid="community-problem"
  >
    {text}
  </p>
);

// ---- bounties --------------------------------------------------------------------------------------------------------

type Tab = 'open' | 'yours';

export function BountiesTab({
  user,
  group,
  people,
  openBounty,
  openChat,
}: {
  user: User;
  group: SchoolGroup;
  people: BountyPeople;
  /** a bounty to show first, from a link */
  openBounty?: string;
  /** a chat to open, from a link: its claim */
  openChat?: string;
}) {
  const s = useLive(bountyState);
  const slug = group.slug;
  const ids = s.userId === user.id ? s.groups[slug] : undefined;
  const { asked, helping, lines, failed: yoursFailed } = useMyBounties(user);
  const [failed, setFailed] = useState<string>();
  const [composing, setComposing] = useState(false);
  const [tab, setTab] = useState<Tab>(openChat ? 'yours' : 'open');
  /** the bounty open on its own, with its bio: one pressed in a list, or the one a link names */
  const [picked, setPicked] = useState(openBounty);
  /** the one just left: its card is brought back into view, with the keyboard on it */
  const left = useRef<string>(undefined);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void loadGroupBounties(user, slug).then(setFailed);
  }, [user.id, slug]);
  const all = useMemo(
    () => ids && listed(s, ids).filter((b) => bountyOpen(b) || b.status === 'done'),
    [s, ids],
  );
  const yours = useMemo(
    () => asked && helping && [...asked, ...helping].filter((b) => b.groupSlug === slug),
    [asked, helping, slug],
  );
  // one that was deleted or ended is on neither list: the lists are back by themselves
  const one = picked ? [...(all ?? []), ...(yours ?? [])].find((b) => b.id === picked) : undefined;
  useEffect(() => {
    if (one) {
      left.current = one.id;
      box.current?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const card = left.current && box.current?.querySelector(`[data-bounty="${CSS.escape(left.current)}"]`);
    left.current = undefined;
    if (!card) return;
    card.scrollIntoView?.({ block: 'center' });
    card.querySelector<HTMLElement>('[data-testid="bounty-open"]')?.focus({ preventScroll: true });
  }, [one?.id]);
  if (failed && !all) return <Problem text={`The bounties could not be read just now. ${failed}`} />;
  if (one)
    return (
      <div data-testid="bounty-one" ref={box}>
        <button
          type="button"
          onClick={() => setPicked(undefined)}
          className={cx(
            '-ml-1 mb-3 inline-flex items-center gap-1 rounded-[6px] pr-1.5 text-[13px] font-medium text-ink-2 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/25',
            TAP,
          )}
          data-testid="bounty-back"
        >
          <ChevronLeft size={16} aria-hidden /> All bounties
        </button>
        <ul>
          <BountyCard user={user} b={one} lines={lines} people={people} />
        </ul>
      </div>
    );
  const list = tab === 'open' ? all : yours;
  const label = (words: string, n: number | undefined) => (
    <>
      {words}
      {!!n && <span className="tabular text-ink-3">{n}</span>}
    </>
  );
  return (
    <div data-testid="bounties" ref={box}>
      <div className="mb-2 flex items-center gap-3" data-testid="bounty-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold leading-tight">Intro bounties</h3>
          <p className="mt-0.5 text-balance text-[13px] leading-snug text-ink-2">
            Put a price on how much an intro matters.
          </p>
        </div>
        {!composing && (
          <Button
            size="sm"
            variant="secondary"
            className={cx('shrink-0', TAP)}
            onClick={() => setComposing(true)}
            data-testid="bounty-new"
          >
            <Plus size={14} aria-hidden /> Ask for an intro
          </Button>
        )}
      </div>
      <div className="mb-4">
        <TextTabs<Tab>
          flush
          testId="bounties-tab"
          at={tab}
          onPick={setTab}
          items={[
            { id: 'open', label: label('Open', all?.filter(bountyOpen).length) },
            { id: 'yours', label: label('Yours', yours?.filter(bountyOpen).length) },
          ]}
        />
      </div>
      {composing && (
        <BountyForm
          user={user}
          onClose={() => setComposing(false)}
          onSubmit={async (v) => {
            const no = await postBounty(user, slug, v);
            if (!no) setComposing(false);
            return no;
          }}
        />
      )}
      {tab === 'yours' && !list && yoursFailed ? (
        <Problem text={`Your bounties could not be read just now. ${yoursFailed}`} />
      ) : !list ? (
        <Skeleton className="h-28 rounded-[14px]" />
      ) : list.length ? (
        <ul className="space-y-3">
          {list.map((b) => (
            <BountyCard
              key={b.id}
              user={user}
              b={b}
              lines={lines}
              people={people}
              onOpen={() => setPicked(b.id)}
              openChat={
                openChat && (b.myClaim?.id === openChat || b.claims?.some((c) => c.id === openChat))
                  ? openChat
                  : undefined
              }
            />
          ))}
        </ul>
      ) : (
        !composing && (
          <div className="px-4 py-8 text-center" data-testid="bounty-empty">
            <div className="text-[14px] font-medium">
              {tab === 'open' ? 'No open bounties' : 'Nothing of yours yet'}
            </div>
            <p className="mx-auto mt-1 max-w-[34ch] text-[13px] text-ink-2">
              {tab === 'open'
                ? 'Need an intro at a company? Ask here and say what it’s worth to you.'
                : 'What you ask, and what you help with, shows up here.'}
            </p>
          </div>
        )
      )}
    </div>
  );
}
