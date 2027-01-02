/**
 * "Best ways in": the one list under a company's name. The student's strongest paths into the company, ranked (engine/waysIn.ts strongestWaysIn): writing to someone there they really know ("You › Nishita"), or an
 * introduction through someone they really know ("You › Yash › Shrey Katyal"). Each is the Map's own route card
 * (RouteCard), with what the person does there under their name and the card's one action: Write to them, or Ask for
 * the intro. One quiet control under the three brings the next three; it says so when there are no more.
 *
 * On the Map (`known` given) it is two sections of the same cards: the people the student already knows who work there
 * or used to, then the ways to a referral, each through one person they know. One card is open across both. With
 * neither, the heading says so and `fallback` takes their place (the people there to write to directly).
 */
import { type Person, TIE_BAND_LABELS, tieBand } from '@orbit/core';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { isStandIn } from '../../engine/friendWays';
import { firstShown, showMore, shownAtFirst, type WayIn, type WaysIn } from '../../engine/waysIn';
import { Button, cx } from '../../ui';
import { CometLoader } from '../../ui/CometLoader';
import { askLabel } from '../DraftDrawer';
import { QUIET, TAP } from './quiet';
import { RouteCard } from './RouteCard';
import { firstOf } from './RouteChain';

/** What a way in needs to be a card: who is on it, and its one action. */
export interface WayActs {
  /** a person on a route by id (the person the way leads to is always known) */
  named: (id: string) => Person | undefined;
  /** explanations on: how the student knows the first person on a route through someone, in words */
  reasons: boolean;
  /** where the intro request for this way stands, so its button says so */
  askState?: (way: WayIn) => 'drafted' | 'asked' | undefined;
  onAsk: (way: WayIn) => void;
  asking?: (way: WayIn) => boolean;
  onWrite: (way: WayIn) => void;
  writing?: (way: WayIn) => boolean;
  /** show this person's routes on the Map */
  onOpen?: (personId: string) => void;
}

/**
 * One way in as the Map's route card. Closed, it is always two lines: the route with only the person it leads to
 * named, then what they do there and who is asked ("Software Engineer · through Ines"). `also` takes the place of
 * what they do ("Also at Figma", on a person's panel).
 */
export function WayCard({
  way: w,
  index,
  selected,
  onSelect,
  also,
  named,
  reasons,
  askState,
  onAsk,
  asking,
  onWrite,
  writing,
  onOpen,
}: WayActs & { way: WayIn; index: number; selected: boolean; onSelect: () => void; also?: string }) {
  const target = w.entry.person;
  const path = w.entry.route.path!;
  const who = (id: string) => (id === target.id ? target : named(id));
  const first = firstOf(target);
  const via = firstOf(who(path.hops[0]!.toId));
  const does = w.former ? 'Used to work there' : target.currentTitle?.trim();
  const line =
    [
      also ?? does,
      w.former && target.isAlumni ? 'Alum' : undefined,
      w.kind === 'intro' ? `through ${via}` : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || `Your ${TIE_BAND_LABELS[tieBand(Math.round(path.score * 100))].toLowerCase()} tie`;
  return (
    <RouteCard
      path={path}
      index={index}
      selected={selected}
      onSelect={onSelect}
      target={target}
      named={who}
      // writing to someone yourself always says how you know them
      reasons={w.kind === 'direct' ? true : reasons}
      reading={() => false}
      targetLine={does || undefined}
      closedLine={line.charAt(0).toUpperCase() + line.slice(1)}
      lead="last"
      captionOf={() =>
        w.kind === 'direct'
          ? `Way in ${index + 1}: write to ${target.displayName}`
          : `Way in ${index + 1}: to ${target.displayName} through ${via}`
      }
      action={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {w.kind === 'intro' ? (
            <Button
              size="sm"
              variant="primary"
              className={TAP}
              onClick={() => onAsk(w)}
              loading={asking?.(w)}
              data-testid="way-in-action"
            >
              {askLabel(askState?.(w), via)}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              className={TAP}
              onClick={() => onWrite(w)}
              loading={writing?.(w)}
              data-testid="way-in-action"
            >
              Write to {first}
            </Button>
          )}
          {onOpen && !isStandIn(target.id) && (
            <button
              type="button"
              className={cx(QUIET, TAP)}
              onClick={() => onOpen(target.id)}
              data-testid="way-in-open"
            >
              See on the map
            </button>
          )}
        </div>
      }
    />
  );
}

/** One quiet control under a list. */
function More({ onClick, testId, children }: { onClick: () => void; testId: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className={cx(QUIET, TAP, 'inline-flex items-center gap-1')}
      onClick={onClick}
      data-testid={testId}
    >
      {children}
      <ChevronDown size={13} className="text-ink-3" aria-hidden />
    </button>
  );
}

function Heading({ children, toggle, testId }: { children: ReactNode; toggle?: ReactNode; testId?: string }) {
  return (
    <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
      <h3 className="text-[12.5px] font-medium leading-[18px] text-ink-2" data-testid={testId}>
        {children}
      </h3>
      {toggle}
    </div>
  );
}

export function BestWaysIn({
  ways,
  known,
  toggle,
  fallback,
  others,
  deeper,
  why,
  className,
  ...act
}: WayActs & {
  ways: WaysIn;
  /** the Map: who the student knows there, now or before, as a section of their own (engine/waysIn.ts knownThere) */
  known?: readonly WayIn[];
  /** who may introduce the student (Close ties, All connections), small, beside the heading it changes */
  toggle?: ReactNode;
  /** with no way in: the people to write to directly */
  fallback?: ReactNode;
  /** people there with no way to them yet, after the last way in: the end of "Show more" */
  others?: ReactNode;
  /** people there Orbit has not looked for a route to yet, and how to look: "Show more ways in" does it at the end */
  deeper?: { left: number; run: () => Promise<void> };
  /** explanations on: why an intro is suggested to someone the student already has on their map */
  why?: string;
  className?: string;
}) {
  // a way without a drawn path cannot be a card (the Map always gives one)
  const drawn = ways.ways.filter((w) => !!w.entry.route.path);
  // the referral section is strongest first throughout, so a higher number never stands under a lower one
  const list = known ? drawn.filter((w) => w.kind === 'intro').sort((a, b) => b.score - a.score) : drawn;
  const lead = known ? firstShown(list.length) : Math.min(shownAtFirst(ways), list.length);
  const mine = known ?? [];
  const [shown, setShown] = useState(lead);
  const [shownMine, setShownMine] = useState(0);
  const [picked, setPicked] = useState<string>();
  const [looking, setLooking] = useState(false);
  const [withOthers, setWithOthers] = useState(false);
  // fewer ways than before (the student narrowed who may introduce them): never more cards than there are ways
  const count = Math.min(Math.max(shown, lead), list.length);
  const countMine = Math.min(Math.max(shownMine, firstShown(mine.length)), mine.length);
  const more = list.length - count;
  const further = (deeper?.left ?? 0) > 0;
  // someone can be in both sections, by their own tie and by a route through someone: the kind tells the two apart
  const keyOf = (w: WayIn) => `${w.kind}:${w.entry.person.id}`;
  const cards = [...mine.slice(0, countMine), ...list.slice(0, count)];
  const open = cards.some((w) => keyOf(w) === picked) ? picked : cards[0] && keyOf(cards[0]);
  const lookFurther = async () => {
    if (!deeper) return;
    setLooking(true);
    try {
      await deeper.run();
    } finally {
      setLooking(false);
      // what the deeper look found shows at once, three at most
      setShown((n) => n + 3);
    }
  };
  const cardsOf = (from: readonly WayIn[], at: number, testId: string) => (
    <ol className="space-y-2" data-testid={testId}>
      {from.map((w, i) => (
        <li
          key={keyOf(w)}
          className="min-w-0"
          data-testid="way-in"
          data-kind={w.kind}
          data-person={w.entry.person.id}
          data-slight={w.slight ? 'true' : undefined}
          data-former={w.former ? 'true' : undefined}
        >
          <WayCard
            way={w}
            index={at + i}
            selected={keyOf(w) === open}
            onSelect={() => setPicked(keyOf(w))}
            {...act}
          />
        </li>
      ))}
    </ol>
  );
  const none = !mine.length && !lead;
  return (
    <section className={className} data-testid="best-ways" data-warm={ways.warm} data-shown={count}>
      {mine.length > 0 && (
        <div className="mb-5" data-testid="ways-known">
          <Heading>People you know there</Heading>
          {cardsOf(mine.slice(0, countMine), 0, 'known-list')}
          {mine.length > countMine && (
            <div className="mt-2">
              <More onClick={() => setShownMine(showMore(countMine, mine.length))} testId="known-more">
                Show more people
              </More>
            </div>
          )}
        </div>
      )}
      <Heading toggle={toggle} testId={lead ? undefined : 'ways-none'}>
        {none
          ? 'No warm way in yet'
          : !known
            ? 'Best ways in'
            : lead
              ? 'Ways to a referral'
              : 'No way to a referral yet'}
      </Heading>
      {none ? (
        fallback
      ) : (
        <>
          {lead > 0 && cardsOf(list.slice(0, count), countMine, 'best-ways-list')}
          {why && lead > 0 && list.slice(0, count).some((w) => w.kind === 'intro') && (
            <p className="mt-2 text-[12px] leading-[16px] text-ink-3" data-testid="ways-why">
              {why}
            </p>
          )}
          {withOthers && others && <div className="mt-2">{others}</div>}
          <div className={cx(lead > 0 && 'mt-2', 'min-h-[18px] empty:hidden')} aria-live="polite">
            {looking ? (
              <p
                className="flex items-center gap-2 text-[12.5px] leading-[18px] text-ink-3"
                data-testid="ways-looking"
                aria-busy="true"
              >
                <CometLoader size={18} />
                Looking for more ways in
              </p>
            ) : more > 0 || further ? (
              <More
                onClick={() => (more > 0 ? setShown(showMore(count, list.length)) : void lookFurther())}
                testId="ways-more"
              >
                Show more ways in
              </More>
            ) : others && !withOthers ? (
              <More onClick={() => setWithOthers(true)} testId="ways-others">
                Show more people
              </More>
            ) : count > lead ? (
              <p className="text-[12.5px] leading-[18px] text-ink-3" data-testid="ways-done">
                That is every way in Orbit found.
              </p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
