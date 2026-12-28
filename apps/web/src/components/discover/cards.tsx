/**
 * Discover's cards: a new person a LinkedIn search found (FoundCardView), a person already in the network
 * (NetworkCardView), and the proactive pick in "Suggested for you" (SuggestionCard). Every card is a photo, a name
 * and the one most telling fact (engine/discoverLines discoverFact). The feed's cards add Match, Closeness and Reply
 * odds as thin bars and one glass button; a pick has neither, and is pressed anywhere.
 */
import type { Person } from '@orbit/core';
import { linkedInProfileUrl } from '@orbit/core';
import { Bookmark, PenLine, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { contactOf } from '../../engine/contact';
import type { DiscoverCard, FoundAction, FoundCard, NetworkCard } from '../../engine/discoverFeed';
import { discoverFact, discoverLines } from '../../engine/discoverLines';
import { displayTitle } from '../../engine/headlineParts';
import {
  isColdRecommendation,
  outreachChannelFor,
  type RecommendationDismissReason,
} from '../../engine/recommend';
import { Button, buttonLook, cx, LinkedInMark, Working } from '../../ui';
import { LinkedInName } from '../../ui/LinkedInName';
import { useScrollFade } from '../../ui/scrollFade';
import { RoleLine } from '../SuggestionCard';
import { CardPhoto } from './CardPhoto';
import { DismissMenu, ScoreBars } from './parts';

/** Someone the student has already been in touch with gets a message, not a first one. */
const writeLabel = (p: Person) => {
  if (!p.contact && !p.contactMark) return p.lastInteractionAt ? 'Write a message' : 'Write first message';
  const v = contactOf(p);
  if (v.state === 'reached_out') return v.via === 'request' ? 'Write first message' : 'Follow up';
  return v.state === 'none' || v.state === 'they_wrote' ? 'Write first message' : 'Write a message';
};
const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

/** The words of a new person's main action. */
export function foundActionLabel(c: FoundCard, action: FoundAction = c.action): string {
  if (action === 'intro' && c.colleague) return `Ask ${c.colleague.firstName} for an intro`;
  if (action === 'save') return 'Save for later';
  if (action === 'write') return 'Write first message';
  return 'Warm up';
}

/** The key one card action runs under (`useWorking`), so the button clicked, and only it, shows the spinner. */
export const actionKey = (id: string, action: string) => `${id}:${action}`;

/** Any action on this one card is under way: its own buttons wait for it, every other card's stay live. */
const CARD_ACTIONS = ['start', 'write', 'save', 'warm_up', 'intro'];
const cardBusy = (h: { isBusy?: (key: string) => boolean }, id: string) =>
  CARD_ACTIONS.some((a) => !!h.isBusy?.(actionKey(id, a)));

const cardShell =
  'group/card relative bg-canvas border rounded-[16px] fade-up flex items-stretch h-full min-h-[236px] transition-shadow hover:shadow-[0_8px_24px_rgba(0,0,0,0.07)] min-w-0';
/** The words beside the photo: who, the one fact, the scores, and the action at the foot, level across a row. */
const cardBody = 'min-w-0 flex-1 flex flex-col p-4';
/** The photo fills the card's left edge. It rounds its own corners: the card cannot clip, its menu opens over it. */
const cardPhoto = 'w-[34%] max-w-[138px] shrink-0 rounded-l-[15px]';
/** Quiet until the card is pointed at or reached by the keyboard; always there on a touch screen. */
const onHover =
  'opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100 open:opacity-100 pointer-coarse:opacity-100';
const cardRole = 'mt-0.5 [&>span>span:last-child]:line-clamp-2';

/** The one thing the card says about them; everything else on record is its hover text. */
function Fact({
  card,
  room,
  testId,
  className,
}: {
  card: DiscoverCard;
  room?: number;
  testId: string;
  className?: string;
}) {
  const fact = discoverFact(card, room);
  if (!fact) return null;
  return (
    <p
      className={cx('text-[15px] leading-[1.42] text-ink text-pretty line-clamp-3', className)}
      title={discoverLines(card).join('\n')}
      data-testid={testId}
    >
      {fact}
    </p>
  );
}

export interface FoundHandlers {
  onAct: (card: FoundCard, action: FoundAction) => void;
  onDismiss: (card: FoundCard, reason: RecommendationDismissReason, label: string) => void;
  /** whether this action (an actionKey) is being worked on */
  isBusy?: (key: string) => boolean;
}

/** A new person from LinkedIn: not in Orbit until the student acts. */
export function FoundCardView({ card, h }: { card: FoundCard; h: FoundHandlers }) {
  const e = card.entry;
  const first = firstName(card.name);
  const busy = cardBusy(h, card.id);
  const loading = (a: FoundAction) => !!h.isBusy?.(actionKey(card.id, a));
  const headId = `found-${e.memberId}`;
  return (
    <article className={cx(cardShell, 'border-line')} data-testid="found-card" aria-labelledby={headId}>
      <CardPhoto src={card.photoUrl ?? e.pictureUrl} id={e.memberId} className={cardPhoto} />
      <div className={cardBody}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <LinkedInName
                url={e.profileUrl}
                name={card.name}
                id={headId}
                className="text-[15px] font-medium truncate"
              />
              {e.schoolEvidence && card.scored.parts.school > 0 && (
                <span className="sr-only">Went to your school</span>
              )}
            </div>
            <div className={cardRole}>
              <RoleLine title={card.role} company={e.company} />
            </div>
          </div>
          {card.action !== 'save' && (
            <button
              type="button"
              className="shrink-0 -mr-1 -mt-1 w-8 h-8 rounded-full inline-flex items-center justify-center text-ink-3 hover:text-ink hover:bg-canvas-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
              aria-label={`Save ${first}`}
              title="Add them to To contact, to write to later. Nothing is sent"
              disabled={busy}
              aria-busy={loading('save') || undefined}
              onClick={() => h.onAct(card, 'save')}
              data-testid="found-save"
            >
              {loading('save') ? <Working /> : <Bookmark size={16} />}
            </button>
          )}
        </div>
        <Fact card={card} testId="found-reason" className="mt-3" />
        {/* the scores and the actions sit at the foot, so across a row every card's scores are level */}
        <div className="mt-auto pt-4">
          <ScoreBars
            fit={card.metrics.match}
            reach={card.metrics.reach}
            odds={card.metrics.odds}
            testId="found-scores"
          />
        </div>
        <div className="pt-4 flex items-center gap-1 min-w-0">
          <Button
            variant="glass"
            size="sm"
            className="min-w-0 max-w-full truncate"
            disabled={busy}
            loading={loading(card.action)}
            onClick={() => h.onAct(card, card.action)}
            data-testid="found-primary"
          >
            {foundActionLabel(card)}
          </Button>
          {card.action !== 'write' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              loading={loading('write')}
              onClick={() => h.onAct(card, 'write')}
              data-testid="found-write"
              title="Add them and write the first message now"
              aria-label="Write now"
              className="shrink-0 !px-2"
            >
              {card.action === 'intro' ? <PenLine size={16} /> : 'Write now'}
            </Button>
          )}
          <DismissMenu
            onPick={(r, l) => h.onDismiss(card, r, l)}
            testId="found-dismiss"
            className={onHover}
          />
        </div>
      </div>
    </article>
  );
}

export interface NetworkHandlers {
  onStart: (personId: string, opts?: { skipWarmUp?: boolean }) => void;
  onToggleSave: (card: NetworkCard) => void;
  onDismiss: (card: NetworkCard, reason: RecommendationDismissReason, label: string) => void;
  /** "Ask X for an intro": write the request to X here, in place (without it the button opens the route on the Map) */
  onIntro?: (card: NetworkCard) => void;
  /** whether this start is being worked on: actionKey(personId, 'start' or 'write') */
  isBusy?: (key: string) => boolean;
  /** their warm-up was started a moment ago and Orbit is planning it */
  isWarming?: (personId: string) => boolean;
}

/** The name of someone in the network opens their page in Orbit; the mark beside it opens their LinkedIn. */
function PersonLinkedIn({ card }: { card: NetworkCard }) {
  const p = card.person;
  const url = linkedInProfileUrl(
    p.linkedinUrl ?? (p.linkedinSlug ? `https://www.linkedin.com/in/${p.linkedinSlug}` : undefined),
    p.linkedinMemberId,
  );
  return url ? <LinkedInMark url={url} name={card.name} testId="card-linkedin" /> : null;
}

/** Someone already in the student's network, worth reaching now. */
export function NetworkCardView({ card, h }: { card: NetworkCard; h: NetworkHandlers }) {
  const { rec: r, person: p, introducer } = card;
  // known from LinkedIn only: a warm-up or an intro first, and Write now for a student who knows them anyway
  const cold = isColdRecommendation(p, r);
  const busy = cardBusy(h, p.id) || !!h.isWarming?.(p.id);
  return (
    <div
      // every card has the same skeleton, so a row of them lines up: who, why, how strong, how to reach them, and
      // one row of actions pinned to the bottom
      className={cx(cardShell, r.status === 'saved' ? 'border-accent/40' : 'border-line')}
      data-testid="rec-card"
    >
      {/* the name beside it is the link to read and tab to: the photo is the same link, so it is not a second stop */}
      <Link to={`/people/${p.id}`} className={cx(cardPhoto, 'flex')} aria-hidden tabIndex={-1}>
        <CardPhoto src={p.photoUrl} id={p.id} className="w-full rounded-l-[15px]" />
      </Link>
      <div className={cardBody}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <Link
                to={`/people/${p.id}`}
                className="text-[15px] font-medium hover:underline truncate"
                data-testid="rec-name"
              >
                {card.name}
              </Link>
              <PersonLinkedIn card={card} />
            </div>
            <div className={cardRole}>
              <RoleLine title={displayTitle(p)} company={p.currentOrganizationRaw} person={p} />
            </div>
          </div>
          <button
            type="button"
            className={cx(
              'shrink-0 -mr-1 -mt-1 w-8 h-8 rounded-full inline-flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
              r.status === 'saved' ? 'text-accent' : 'text-ink-3 hover:text-ink hover:bg-canvas-2',
            )}
            aria-label={r.status === 'saved' ? `Unsave ${p.firstName}` : 'Save'}
            aria-pressed={r.status === 'saved'}
            title={
              r.status === 'saved'
                ? 'Saved: stays at the top of Discover. Click to unsave.'
                : 'Save: add them to To contact. Nothing is sent'
            }
            onClick={() => h.onToggleSave(card)}
            data-testid="rec-save"
          >
            <Bookmark size={16} fill={r.status === 'saved' ? 'currentColor' : 'none'} />
          </button>
        </div>
        <Fact card={card} testId="rec-why" className="mt-3" />
        <div className="mt-auto pt-4">
          <ScoreBars
            fit={card.metrics.match}
            reach={card.metrics.reach}
            odds={card.metrics.odds}
            testId="rec-scores"
          />
        </div>
        <div className="pt-4 flex items-center gap-1 min-w-0">
          {card.action === 'intro' && introducer ? (
            // the card names who would introduce them, and the button says the same: ask that person
            <Link
              to={`/map?reach=${p.id}`}
              data-testid="rec-intro"
              className={cx(buttonLook('glass', 'sm'), 'min-w-0 max-w-full truncate')}
              onClick={(e) => {
                if (!h.onIntro || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                h.onIntro(card);
              }}
            >
              Ask {introducer.firstName} for an intro
            </Link>
          ) : (
            <Button
              variant="glass"
              size="sm"
              disabled={busy}
              loading={!!h.isBusy?.(actionKey(p.id, 'start'))}
              onClick={() => h.onStart(p.id)}
              data-testid="rec-start"
              data-channel={outreachChannelFor(p)}
            >
              {h.isWarming?.(p.id)
                ? 'Warming up'
                : card.action === 'warm_up'
                  ? 'Warm up'
                  : writeLabel(card.person)}
            </Button>
          )}
          {cold && (
            // the same choice Today and the person page give: a student who already knows them writes now
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              loading={!!h.isBusy?.(actionKey(p.id, 'write'))}
              onClick={() => h.onStart(p.id, { skipWarmUp: true })}
              data-testid="rec-write-now"
              title="Skip the warm-up and write the first message now"
              aria-label="Write now"
              className="shrink-0 !px-2"
            >
              {card.action === 'intro' ? <PenLine size={16} /> : 'Write now'}
            </Button>
          )}
          <DismissMenu onPick={(reason, label) => h.onDismiss(card, reason, label)} className={onHover} />
        </div>
      </div>
    </div>
  );
}

/** The most characters a pick's fact has: one row under its photo. */
const PICK_ROOM = 36;
/** What the whole of a pick is pressed for lies over it; the name, LinkedIn's mark and the X sit above that. */
const pickPress =
  'absolute inset-0 z-[1] rounded-[16px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/40 focus-visible:ring-offset-2';

/**
 * One proactive pick: their photo with the name and role on it, and one fact. The whole card is the action: it opens
 * a message to them, or to the person who would introduce them. Nothing is sent, and no warm-up starts, by pressing it.
 */
export function SuggestionCard({
  card,
  found,
  network,
}: {
  card: DiscoverCard;
  found: FoundHandlers;
  network: NetworkHandlers;
}) {
  if (card.kind === 'found') {
    const e = card.entry;
    const act: FoundAction = card.action === 'intro' ? 'intro' : 'write';
    const label = act === 'intro' ? foundActionLabel(card, act) : `Write a message to ${card.name}`;
    return (
      <PickShell
        card={card}
        photo={{ src: card.photoUrl ?? e.pictureUrl, id: e.memberId }}
        name={
          <LinkedInName
            url={e.profileUrl}
            name={card.name}
            className="relative z-[2] font-medium"
            testId="suggest-linkedin"
          />
        }
        role={<RoleLine title={card.role} company={e.company} />}
        busy={!!found.isBusy?.(actionKey(card.id, act))}
        dismissLabel={`Not now: hide ${firstName(card.name)}`}
        onDismiss={() => found.onDismiss(card, 'not_now', 'Not now')}
      >
        <button
          type="button"
          className={pickPress}
          aria-label={label}
          title={label}
          disabled={cardBusy(found, card.id)}
          onClick={() => found.onAct(card, act)}
          data-testid="suggest-action"
        />
      </PickShell>
    );
  }
  const { person: p, introducer } = card;
  const intro = card.action === 'intro' && introducer;
  const label = intro ? `Ask ${introducer.firstName} for an intro` : `Write a message to ${card.name}`;
  return (
    <PickShell
      card={card}
      photo={{ src: p.photoUrl, id: p.id }}
      name={
        <>
          <Link to={`/people/${p.id}`} className="relative z-[2] font-medium truncate hover:underline">
            {card.name}
          </Link>
          <span className="relative z-[2] inline-flex">
            <PersonLinkedIn card={card} />
          </span>
        </>
      }
      role={<RoleLine title={displayTitle(p)} company={p.currentOrganizationRaw} person={p} />}
      busy={!!network.isBusy?.(actionKey(p.id, 'start')) || !!network.isBusy?.(actionKey(p.id, 'write'))}
      dismissLabel={`Not now: hide ${p.firstName}`}
      onDismiss={() => network.onDismiss(card, 'not_now', 'Not now')}
    >
      {intro ? (
        <Link
          to={`/map?reach=${p.id}`}
          className={pickPress}
          aria-label={label}
          title={label}
          data-testid="suggest-action"
          onClick={(e) => {
            if (!network.onIntro || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            network.onIntro(card);
          }}
        />
      ) : (
        <button
          type="button"
          className={pickPress}
          aria-label={label}
          title={label}
          disabled={cardBusy(network, p.id)}
          onClick={() =>
            card.action === 'warm_up' ? network.onStart(p.id, { skipWarmUp: true }) : network.onStart(p.id)
          }
          data-testid="suggest-action"
        />
      )}
    </PickShell>
  );
}

function PickShell({
  card,
  photo,
  name,
  role,
  busy,
  dismissLabel,
  onDismiss,
  children,
}: {
  card: DiscoverCard;
  photo: { src?: string; id: string };
  name: ReactNode;
  role: ReactNode;
  busy: boolean;
  dismissLabel: string;
  onDismiss: () => void;
  /** what the card is pressed for (pickPress) */
  children: ReactNode;
}) {
  return (
    <li className="snap-start shrink-0 w-[min(280px,82vw)] @4xl:w-auto min-w-0" data-testid="suggest-card">
      <div className="relative h-full bg-canvas border border-line rounded-[16px] flex flex-col transition-shadow hover:shadow-[0_8px_24px_rgba(0,0,0,0.08)]">
        <div className="relative">
          <CardPhoto src={photo.src} id={photo.id} large className="w-full aspect-[5/4] rounded-t-[15px]" />
          <div className="absolute inset-0 rounded-t-[15px] flex flex-col justify-end p-4 text-white bg-[linear-gradient(to_top,rgba(0,0,0,0.78),rgba(0,0,0,0.5)_24%,transparent_54%)]">
            <div className="flex items-center gap-1.5 min-w-0 text-[15px]">{name}</div>
            <div className="mt-0.5 min-w-0 [&>span]:text-white [&>span>span:last-child]:line-clamp-1 [&_img]:rounded-[3px] [&_img]:bg-white">
              {role}
            </div>
          </div>
        </div>
        <Fact card={card} room={PICK_ROOM} testId="suggest-reason" className="px-4 pt-3.5 pb-4" />
        {children}
        <button
          type="button"
          className="absolute z-[2] top-2.5 right-2.5 w-8 h-8 rounded-full inline-flex items-center justify-center bg-white/90 text-ink hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25"
          aria-label={dismissLabel}
          title="Not now"
          disabled={busy}
          onClick={onDismiss}
          data-testid="suggest-dismiss"
        >
          {busy ? <Working /> : <X size={15} />}
        </button>
      </div>
    </li>
  );
}

/** The row of proactive picks at the top of Discover: a swipe on a phone, a grid on a wide screen. */
export function SuggestedRow({
  cards,
  found,
  network,
}: {
  cards: DiscoverCard[];
  found: FoundHandlers;
  network: NetworkHandlers;
}) {
  // a row that runs past the edge fades there, so the next card reads as "swipe" and not as a cut card (audit F-16)
  const fade = useScrollFade<HTMLUListElement>([cards.length]);
  if (!cards.length) return null;
  return (
    <section className="mb-6" aria-labelledby="discover-suggested" data-testid="discover-suggestions">
      <h2 id="discover-suggested" className="text-[15px] font-medium tracking-[-0.01em] mb-2.5">
        Suggested for you
      </h2>
      <ul
        className="flex gap-4 overflow-x-auto snap-x snap-mandatory scroll-px-4 pb-2 -mx-4 px-4 scroll-thin @4xl:mx-0 @4xl:px-0 @4xl:scroll-px-0 @4xl:grid @4xl:grid-cols-4 @4xl:overflow-visible"
        {...fade.props}
      >
        {cards.map((c) => (
          <SuggestionCard key={c.id} card={c} found={found} network={network} />
        ))}
      </ul>
    </section>
  );
}
