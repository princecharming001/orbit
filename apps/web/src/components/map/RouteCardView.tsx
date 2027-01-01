/**
 * One route on the Map ("chain and ring"): the people in order as chips, "You › Harris › Naomi", each with their
 * photo (initials where Orbit has none) and a name that links to their profile, and the route's strength as a small
 * ring with the number inside. The picked route opens into a timeline, one row per person from You down to the
 * person searched for: each row a photo and the full name, with how they know the one before under it ("Your strong
 * tie", "Connected to Harris on LinkedIn"), joined by a thin line that never touches a photo, and its one action
 * below. The others stay one line each and open on a click. Numbers behind the words are on hover. The ring is the
 * keyboard control that picks the route.
 *
 * Drawn with no database or router of its own: what depends on the page around it (who is a friend, how a photo and a
 * name are drawn and where a name leads) comes from the route host (routeHost.tsx). The app's RouteCard and the Chrome
 * extension's sidebar are this one card with a host each.
 */
import type { Person, ReachHop } from '@orbit/core';
import { TIE_BAND_LABELS, tieBand } from '@orbit/core';
import type { ReactNode } from 'react';
import { userTieWeight, type WarmReachPath } from '../../engine/routeTie';
import { cx } from '../../ui/basics';
import { firstOf, RouteChain } from './RouteChain';
import { RouteAvatar, RouteName, useRouteHost } from './routeHost';
import { StrengthRing, strengthWord } from './StrengthRing';

/** A tie that is only a LinkedIn connection says nothing the timeline does not: it gets no line of its own. */
const BARE_LINKEDIN = /^You're connected with .+ on LinkedIn/;

const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Evidence that reads the same either way round ("worked with", "is connected to"), safe to say from the far side. */
const ONE_WAY = /\b(introduced|recommended|mentioned)\b/;

/**
 * Why the person before on the route knows this one, said about this one: the hop's evidence "Harris is connected to
 * Naomi on LinkedIn" becomes "Connected to Harris on LinkedIn", "Harris worked with Naomi at Ramp (2021 to 2023)"
 * becomes "Worked with Harris at Ramp, 2021 to 2023". Evidence that only reads one way round ("recommended Naomi on
 * LinkedIn") is kept as it is, with its subject; so is anything not in the usual shape.
 */
export function reasonAbout(text: string, fromFirst: string, toFirst: string): string {
  const t = text.trim().replace(/\.$/, '');
  if (!t) return '';
  const lead = `${fromFirst} `;
  if (!fromFirst || !toFirst || fromFirst === toFirst || !t.startsWith(lead)) return t;
  const rest = t.slice(lead.length);
  const name = new RegExp(`\\b${escapeRe(toFirst)}\\b`, 'g');
  const parts = rest.split(', and ');
  if (parts.some((part) => ONE_WAY.test(part) || (part.match(name)?.length ?? 0) !== 1)) return t;
  return capFirst(
    parts
      .map((part) =>
        part
          .replace(/^is /, '')
          .replace(name, fromFirst)
          // years and dates read as a trailing phrase: "at Ramp, 2021 to 2023", "met Harris, Mar 2024"
          .replace(/ \(((?:since )?\d{4}(?: to \d{4})?|[A-Z][a-z]{2} \d{4})\)$/, ', $1'),
      )
      .join(', and '),
  );
}

export function RouteCardView({
  path,
  index,
  selected,
  onSelect,
  target,
  named,
  village,
  reasons,
  reading,
  action,
  targetLine,
  fullLast,
  lead,
  leadName,
  closedLine,
  captionOf,
  pickHint = 'Show it on the map',
}: {
  path: WarmReachPath;
  index: number;
  /** the picked route: open, as a timeline with its action */
  selected: boolean;
  onSelect: () => void;
  target: Person;
  /** a person on the route by id (the target is always known, from the search) */
  named: (id: string) => Person | undefined;
  /** the same introducer in the Warm-intro service's intros: said on the route, never listed twice */
  village?: { way: string };
  /** explanations on: the student's own tie in words under their tie */
  reasons: boolean;
  /** Orbit is still reading LinkedIn for this pair */
  reading: (from?: Person, to?: Person) => boolean;
  action: ReactNode;
  /** what the person at the end does (their title there), under their name: a company's ways in say it */
  targetLine?: string;
  /** the one-line route writes the last person's whole name: the card is about them */
  fullLast?: boolean;
  /** the one-line route names only this person, the others are photos, so every closed card is the same height */
  lead?: 'last' | 'first';
  leadName?: string;
  /** the line under a closed card's route, in place of `targetLine` (with `lead` first, how the student knows them) */
  closedLine?: string;
  /** the card's own name for screen readers, in place of "Route 2 · 2 hops" */
  captionOf?: (hops: number) => string;
  /** what picking the route does, for screen readers */
  pickHint?: string;
}) {
  const head = path.hops[0]!;
  const first = named(head.toId);
  const hops = path.hops.length;
  const tieScore = first ? Math.round(userTieWeight(first) * 100) : 0;
  // a friend on Orbit is a close tie whatever the messages between them say; a classmate says where from
  const { useIsFriend, opensWithFriend } = useRouteHost();
  const isFriend = useIsFriend();
  const friendly =
    hops < 2
      ? undefined
      : isFriend(head.toId) || opensWithFriend(path)
        ? 'Your friend on Orbit'
        : path.friend
          ? head.text
          : undefined;
  const line =
    closedLine ??
    targetLine ??
    (lead === 'first'
      ? (friendly ??
        (hops > 2
          ? `Knows ${firstOf(named(path.hops[1]!.toId))}`
          : hops === 1 && BARE_LINKEDIN.test(head.text)
            ? 'Connected on LinkedIn'
            : `Your ${TIE_BAND_LABELS[tieBand(tieScore)].toLowerCase()} tie`))
      : undefined);
  const caption = captionOf?.(hops) ?? `Route ${index + 1} · ${hops} ${hops === 1 ? 'hop' : 'hops'}`;
  const ring = (
    <button
      type="button"
      data-route-pick
      onClick={onSelect}
      aria-pressed={selected}
      aria-expanded={selected}
      aria-label={`${caption}, ${strengthWord(path).toLowerCase()}, ${Math.round(
        Math.max(0, Math.min(1, path.score)) * 100,
      )} of 100. ${pickHint}`}
      data-word={strengthWord(path)}
      className={cx(
        'shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        selected ? 'absolute top-3 right-3' : 'self-start',
      )}
    >
      <StrengthRing path={path} testId={path.weak && hops > 1 ? 'reach-path-weak' : 'reach-path-score'} />
    </button>
  );
  return (
    <>
      {/* after a tie the student writes to first, the routes through others are the other ways in */}
      {path.other === 'first' && !lead && (
        <h3
          className="pt-1 text-[12.5px] font-medium leading-[18px] text-ink-2"
          data-testid="reach-other-ways"
        >
          Other ways in
        </h3>
      )}
      {/* the ring is the keyboard control for picking the route; the card is the mouse's larger target */}
      <div
        className={cx(
          'relative border rounded-[12px] transition-colors',
          selected
            ? 'border-accent/55 bg-accent-soft/35 p-3'
            : 'border-line px-3 py-2.5 cursor-pointer hover:bg-canvas-2',
        )}
        onClick={(e) => {
          // a name, the action and the ring do their own thing
          if ((e.target as HTMLElement).closest('a,button')) return;
          onSelect();
        }}
        data-testid="reach-path"
        data-selected={selected ? 'true' : undefined}
      >
        <span className="sr-only">{caption}</span>
        {selected ? (
          <>
            {ring}
            <ol className="-mt-1.5 pr-12" data-testid="reach-timeline">
              <TimelineRow first last={false} avatar={<YouDot />} />
              {path.hops.map((h, k) => {
                const p = named(h.toId);
                const last = k === hops - 1;
                const checking = k > 0 && reading(named(h.fromId), p);
                return (
                  <TimelineRow
                    key={k}
                    first={false}
                    last={last}
                    testId="reach-hop"
                    avatar={
                      <RouteAvatar
                        person={p}
                        id={h.toId}
                        size={28}
                        friend={k === 0 && opensWithFriend(path)}
                      />
                    }
                  >
                    {p ? (
                      <RouteName
                        person={p}
                        className="block truncate text-[13px] leading-[18px] font-medium text-ink"
                        title={`${p.displayName}: ${h.text}`}
                      >
                        {p.displayName}
                      </RouteName>
                    ) : (
                      <span
                        className="block text-[13px] leading-[18px] font-medium text-ink"
                        data-testid="reach-hop-name"
                      >
                        …
                      </span>
                    )}
                    {last && targetLine && (
                      <span
                        className="block truncate text-[12px] leading-[16px] text-ink-3"
                        title={targetLine}
                        data-testid="reach-target-line"
                      >
                        {targetLine}
                      </span>
                    )}
                    {/* how the student knows them and the proof, on one line: the whole of it on hover, or wrapped on a phone, which has none */}
                    <span
                      className={cx('block text-[12px] leading-[16px] text-ink-3', k === 0 && 'md:truncate')}
                      title={
                        k === 0 && reasons && !friendly && h.text && !BARE_LINKEDIN.test(h.text)
                          ? h.text
                          : undefined
                      }
                    >
                      {k === 0 ? (
                        <>
                          {first && (
                            <span
                              title={friendly ? undefined : `Your tie: ${tieScore} of 100. ${h.text}`}
                              data-testid="reach-hop-tie"
                            >
                              {friendly ?? `Your ${TIE_BAND_LABELS[tieBand(tieScore)].toLowerCase()} tie`}
                            </span>
                          )}
                          {village && (
                            <span data-testid="reach-village">
                              {first ? ' · ' : ''}Warm-intro service: {village.way.toLowerCase()}
                            </span>
                          )}
                          {reasons && !friendly && h.text && !BARE_LINKEDIN.test(h.text) && (
                            <>
                              {' · '}
                              <span data-testid="reach-hop-text">{h.text}</span>
                            </>
                          )}
                        </>
                      ) : (
                        <HopReason hop={h} named={named} />
                      )}
                      {checking && (
                        <span data-testid="reach-hop-checking">
                          {' · '}
                          Checking…
                        </span>
                      )}
                    </span>
                  </TimelineRow>
                );
              })}
            </ol>
            {path.weak && hops > 1 && reasons && (
              <p className="mt-1 pl-[38px] text-[12px] leading-[16px] text-ink-3">
                You know {firstOf(first)} only slightly, but LinkedIn says {firstOf(first)} knows{' '}
                {target.firstName}: a weaker route, and a real one.
              </p>
            )}
            <div className="mt-2 pl-[38px]">{action}</div>
          </>
        ) : (
          <div className="flex items-center gap-3">
            {line ? (
              <div className="min-w-0 flex-1">
                <RouteChain
                  hops={path.hops}
                  named={named}
                  fullLast={fullLast}
                  lead={lead}
                  leadName={leadName}
                />
                <div
                  className="mt-1 truncate text-[12px] leading-[16px] text-ink-3"
                  title={line}
                  data-testid="reach-target-line"
                >
                  {line}
                </div>
              </div>
            ) : (
              <RouteChain
                hops={path.hops}
                named={named}
                fullLast={fullLast}
                lead={lead}
                leadName={leadName}
              />
            )}
            {ring}
          </div>
        )}
        {village && !selected && (
          <span className="sr-only" data-testid="reach-village">
            Warm-intro service: {village.way.toLowerCase()}
          </span>
        )}
      </div>
    </>
  );
}

/** The student, at the top of a timeline: a dark circle the size of the photos below it. */
export function YouDot() {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center w-7 h-7 rounded-full bg-ink text-white text-[10px] font-semibold"
      data-testid="reach-you"
    >
      You
    </span>
  );
}

/**
 * One row of the timeline: the photo in a 28px column and the words beside it, centred on the photo. The line to the
 * next row runs down the column's middle, from 4px under this photo to 4px over the next one: two 2px segments, one
 * at the bottom of this row and one at the top of the next, that meet at the rows' shared edge. Rows are at least
 * 48px, so photos sit 20px apart and the line between them is 12px, whatever the words do.
 */
export function TimelineRow({
  first,
  last,
  dashed,
  avatar,
  testId,
  children,
}: {
  first: boolean;
  last: boolean;
  /** nobody connects the two yet */
  dashed?: boolean;
  avatar: ReactNode;
  testId?: string;
  children?: ReactNode;
}) {
  const line = dashed
    ? 'bg-[repeating-linear-gradient(to_bottom,color-mix(in_srgb,var(--color-ink-3)_55%,transparent)_0_3px,transparent_3px_6px)]'
    : 'bg-line';
  return (
    <li className="flex min-h-12 gap-2.5" data-testid={testId}>
      <span className="flex w-7 shrink-0 flex-col items-center">
        <span className={cx('w-[2px] flex-1 mb-1', first ? 'invisible' : line)} data-line="in" aria-hidden />
        {avatar}
        <span className={cx('w-[2px] flex-1 mt-1', last ? 'invisible' : line)} data-line="out" aria-hidden />
      </span>
      {children && <span className="min-w-0 flex-1 self-center py-1.5">{children}</span>}
    </li>
  );
}

/** Why the one before knows this person, from the hop's evidence, with how well they know each other on hover. */
function HopReason({ hop, named }: { hop: ReachHop; named: (id: string) => Person | undefined }) {
  const reason = reasonAbout(hop.text, firstOf(named(hop.fromId)), firstOf(named(hop.toId)));
  return (
    <span
      title={`How well they know each other: ${Math.round(hop.weight * 100)} of 100`}
      data-testid="reach-hop-band"
      data-band={hop.band}
    >
      {reason || `Knows ${firstOf(named(hop.fromId))}`}
      {hop.fading ? ', quiet lately' : ''}
    </span>
  );
}
