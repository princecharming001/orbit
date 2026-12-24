/**
 * The Prep deck (docs/plan/22-prep-deck.md): everything for a call, one card at a time, opened from About's Prep
 * button (or the header just before a chat) as `?prep=1` on the person's page. The cards come from buildPrepDeck; this
 * gathers what it needs from rows Orbit already has (it never reads LinkedIn, starts research or spends anything),
 * draws each card, keeps the questions the student picks on the chat, and holds the After the call card: who they
 * suggested, and Log this chat. The card the student was on is kept for this tab's session.
 */
import type { ActionItem, CalendarEvent, CoffeeChat, FactType, Person, ResumeFacet } from '@orbit/core';
import { withoutRetiredTies } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Mic, Video, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../db/schema';
import { readRecord } from '../../engine/enrichment/store';
import { togglePrepQuestion } from '../../engine/facts';
import { buildReachGraph, mutualStandings } from '../../engine/graph';
import {
  knownOrganisations,
  readSuggestedNames,
  type SuggestedName,
  saveSuggestedContacts,
} from '../../engine/introductions';
import { moveChatGuarded } from '../../engine/pipeline';
import { buildPrep } from '../../engine/prep';
import { buildPrepDeck, type PrepCard, type PrepCardKind, type PrepLine } from '../../engine/prepDeck';
import { dossierView } from '../../engine/research';
import { uniqueAffiliations } from '../../engine/roleDates';
import { useSession } from '../../state/session';
import { Avatar, Button, cx, LinkedInGlyph, useToast, useWorking } from '../../ui';
import { DeckLayer, DeckProgress, useDeckFocus, useDeckKeys, useDeckSwipe } from '../../ui/Deck';
import { CompanyLogo } from '../CompanyLogo';

// the card the student is on, by its kind: cards that arrive later (the mutuals) never move them to another card
const POSITION_KEY = (personId: string) => `orbit.prep.${personId}`;
const readPosition = (personId: string): PrepCardKind | undefined => {
  try {
    return (sessionStorage.getItem(POSITION_KEY(personId)) as PrepCardKind | null) ?? undefined;
  } catch {
    return undefined;
  }
};
const writePosition = (personId: string, kind: PrepCardKind) => {
  try {
    sessionStorage.setItem(POSITION_KEY(personId), kind);
  } catch {}
};

/** "Oct 12", or "Oct 12, 2024" from another year. */
const shortDate = (iso: string, tz?: string) => {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: tz,
  });
};

export function PrepDeck({
  person,
  chat,
  chats,
  event,
  facts,
  timeline,
  messages,
  items,
  resumeFacets,
  step,
  onStep,
  onClose,
}: {
  person: Person;
  chat?: CoffeeChat;
  chats: CoffeeChat[];
  /** the next chat on the calendar, or the one that just ended */
  event?: CalendarEvent;
  facts: { type: string; text: string }[];
  timeline: { at: string; text: string }[];
  /** the messages between them, theirs and the student's */
  messages?: { at: string; mine: boolean; text: string }[];
  items: Pick<ActionItem, 'text' | 'status'>[];
  resumeFacets: ResumeFacet[];
  /** the card the address names (`&step=questions`): a link, a reload or Back puts the deck there */
  step?: PrepCardKind;
  /** a card was turned to or opened on: the address says which (audit F-13) */
  onStep?: (kind: PrepCardKind) => void;
  onClose: () => void;
}) {
  const { user, goals } = useSession();
  const userId = user?.id ?? '';
  const affs = useLiveQuery(() => db.affiliations.where('personId').equals(person.id).toArray(), [person.id]);
  const dossier = useLiveQuery(
    async () =>
      (await db.dossiers.where('personId').equals(person.id).toArray())
        .filter((x) => x.status === 'ready' || x.status === 'partial')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null,
    [person.id],
  );
  const rec = useLiveQuery(() => readRecord(person.id), [person.id]);
  // their posts as the map's route check already read them: the deck reads nothing new
  const engagement = useLiveQuery(
    async () =>
      userId && person.linkedinMemberId
        ? ((await db.engagement.get(`${userId}:${person.linkedinMemberId}`)) ?? null)
        : null,
    [userId, person.linkedinMemberId],
  );
  // the mutuals who know them best, weighed the way the map weighs a route's hops
  const [mutuals, setMutuals] = useState<{ personId: string; name: string; phrase: string }[]>();
  useEffect(() => {
    if (!userId) return;
    let live = true;
    void (async () => {
      const edges = await db.edges
        .where('personAId')
        .equals(person.id)
        .or('personBId')
        .equals(person.id)
        .filter((e) => e.userId === userId)
        .toArray()
        .then(withoutRetiredTies);
      const ids = [...new Set(edges.map((e) => (e.personAId === person.id ? e.personBId : e.personAId)))];
      if (!ids.length) return live && setMutuals([]);
      const { g, people } = await buildReachGraph(userId);
      const standing = mutualStandings(g, person.id, ids);
      const best = [...standing.entries()]
        .filter(([, s]) => !s.blocked && s.band !== 'unclear')
        .sort(([, a], [, b]) => b.know * b.ask - a.know * a.ask)
        .slice(0, 3)
        .map(([id, s]) => ({
          personId: id,
          name: people.get(id)?.displayName ?? 'Someone',
          phrase: s.phrase,
        }));
      if (live) setMutuals(best);
    })().catch(() => live && setMutuals([]));
    return () => {
      live = false;
    };
  }, [userId, person.id]);

  const deck = useMemo(() => {
    if (!user || affs === undefined || dossier === undefined) return undefined;
    const plan = buildPrep({
      user,
      goals,
      person,
      facts: facts as { type: FactType; text: string }[],
      chats,
      event,
      resumeFacets,
      now: new Date(),
    });
    const linkedin = affs.filter((a) => a.source === 'linkedin_profile');
    return buildPrepDeck({
      person,
      user: { school: user.school, timezone: user.timezone || undefined },
      plan,
      now: new Date(),
      event,
      chat,
      affiliations: uniqueAffiliations(linkedin.length ? linkedin : affs),
      brief: dossier ? dossierView(dossier) : undefined,
      posts: engagement?.posts,
      jobChange: rec?.jobChange,
      mutuals,
      mine: {
        orgs: resumeFacets
          .filter((f) => f.kind === 'experience' && f.organizationName)
          .map((f) => f.organizationName!),
      },
      timeline,
      messages,
      openItems: items.filter((i) => i.status === 'open'),
      facts,
      when: (iso) => shortDate(iso, user.timezone || undefined),
    });
  }, [
    user,
    goals,
    person,
    facts,
    chats,
    event,
    resumeFacets,
    affs,
    dossier,
    engagement,
    rec,
    mutuals,
    chat,
    timeline,
    messages,
    items,
  ]);

  const count = deck?.cards.length ?? 0;
  const [kind, setKind] = useState<PrepCardKind>();
  const stepped = useRef(onStep);
  stepped.current = onStep;
  // a card the student turned to, until the address says it too: the address a moment behind never turns the deck back
  const pending = useRef<PrepCardKind | undefined>(undefined);
  // where the deck opens: the card the address names, else the card the student left it on this session, else the
  // deck's own start. The address always ends up naming the card, so a copied link or a reload lands on it.
  useEffect(() => {
    if (!deck) return;
    const named = step && deck.cards.some((c) => c.kind === step) ? step : undefined;
    if (named) {
      if (pending.current) {
        if (named === pending.current) pending.current = undefined;
        return;
      }
      if (named !== kind) setKind(named);
      return;
    }
    if (kind !== undefined) return;
    const saved = readPosition(person.id);
    const first = saved && deck.cards.some((c) => c.kind === saved) ? saved : deck.cards[deck.start]?.kind;
    setKind(first);
    if (first && stepped.current) {
      pending.current = first;
      stepped.current(first);
    }
  }, [deck, kind, person.id, step]);
  const found = deck && kind ? deck.cards.findIndex((c) => c.kind === kind) : -1;
  const at = found >= 0 ? found : (deck?.start ?? 0);
  const go = useCallback(
    (to: number) => {
      const next = deck?.cards[Math.max(0, Math.min(count - 1, to))];
      if (!next) return;
      setKind(next.kind);
      writePosition(person.id, next.kind);
      if (stepped.current) {
        pending.current = next.kind;
        stepped.current(next.kind);
      }
    },
    [deck, count, person.id],
  );
  const ref = useRef<HTMLElement>(null);
  useDeckKeys(ref, { open: true, i: at, go, onEscape: onClose });
  useDeckFocus(ref, true, at);
  const swipe = useDeckSwipe(at, go);

  const card = deck?.cards[at];
  const isLast = at === count - 1;
  const nextCard = deck?.cards[at + 1];
  const first = person.firstName || person.displayName;
  const story = deck?.cards.find((c): c is Story => c.kind === 'who');
  const call = deck?.cards.find((c): c is Call => c.kind === 'call');
  return (
    <DeckLayer
      deckRef={ref}
      label={`Prep for your chat with ${person.firstName || person.displayName}`}
      testId="prep-deck"
      step={card?.kind}
      onBackdrop={onClose}
      swipe={swipe}
      fit
      className="!bg-white !border-black/[0.06] h-[min(720px,calc(100dvh-28px))] md:h-[min(620px,calc(100dvh-48px))]"
    >
      <header className="relative px-4 md:px-6 pt-2.5 md:pt-4 pb-2 flex items-center gap-2">
        <DeckProgress count={Math.max(count, 1)} i={at} label="Prep progress" testId="prep-progress" />
        <span className="text-[12px] text-ink-2 tabular shrink-0" data-testid="prep-counter">
          {count ? `${at + 1} of ${count}` : ''}
        </span>
        <button
          onClick={onClose}
          className="w-8 h-8 rounded-full inline-flex items-center justify-center text-ink-2 hover:bg-black/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="Close prep"
          title="Close (Esc)"
          data-testid="prep-close"
        >
          <X size={16} />
        </button>
      </header>
      <div
        className="relative px-4 md:px-6 pb-4 flex-1 min-h-0 overflow-y-auto scroll-thin flex flex-col"
        key={card?.kind}
      >
        {!deck || !card ? (
          <p className="text-[13px] text-ink-3 pt-6">Getting your prep ready…</p>
        ) : (
          <div className="fade-up flex-1 flex flex-col">
            {card.kind === 'call' ? (
              <Cover card={card} person={person} story={story} />
            ) : (
              <>
                <h2
                  className={cx(
                    'mt-2 mb-3.5 text-[22px] leading-tight font-semibold tracking-[-0.02em] shrink-0',
                    card.kind === 'after' && !card.happened && 'sr-only',
                  )}
                  data-testid="prep-card-title"
                >
                  {card.title}
                </h2>
                {card.kind === 'who' && (
                  <StorySlide card={card} first={first} sources={deck.sources} onLeave={onClose} />
                )}
                {card.kind === 'left_off' && <Thread card={card} person={person} call={call} />}
                {card.kind === 'intro' && <Intro card={card} story={story} first={first} />}
                {card.kind === 'questions' && (
                  <Plan
                    card={card}
                    chat={chat}
                    minutes={call?.minutes}
                    ask={call?.ask}
                    sources={deck.sources}
                  />
                )}
                {card.kind === 'after' &&
                  (card.happened ? (
                    <After person={person} chat={chat} userId={userId} followUps={card.followUps} />
                  ) : (
                    <Ready person={person} call={call} />
                  ))}
              </>
            )}
          </div>
        )}
      </div>
      <footer className="relative px-3 md:px-5 py-3 border-t border-black/[0.07] bg-white flex items-center gap-2 min-h-[62px] md:rounded-b-[24px]">
        <button
          onClick={() => go(at - 1)}
          disabled={at === 0}
          className="w-9 h-9 shrink-0 rounded-full inline-flex items-center justify-center text-ink-2 hover:bg-black/[0.04] disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          aria-label="Back"
          title="Back (←)"
          data-testid="prep-back"
        >
          <ChevronLeft size={17} />
        </button>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3 hidden md:block" aria-hidden>
          {nextCard ? `Next: ${shortTitle(nextCard)}` : 'Esc to close'}
        </span>
        <span className="flex-1 md:hidden" />
        <Button
          size="sm"
          variant="primary"
          className="shrink-0"
          onClick={() => (isLast ? onClose() : go(at + 1))}
          data-primary="true"
          data-testid="prep-next"
          title={isLast ? 'Done' : 'Next (→)'}
        >
          {isLast ? 'Done' : 'Next'}
          {!isLast && <ChevronRight size={14} />}
        </Button>
      </footer>
    </DeckLayer>
  );
}

const shortTitle = (c: PrepCard) =>
  c.kind === 'call'
    ? 'The call'
    : c.kind === 'who'
      ? 'Their story'
      : c.title.replace(/^Your 30-second /, 'Your ');

type Story = Extract<PrepCard, { kind: 'who' }>;
type Call = Extract<PrepCard, { kind: 'call' }>;

/** "Mar 2024 to now" → "2024 to now" */
const years = (d?: string) => d?.replace(/\b[A-Z][a-z]{2,8}\.? (\d{4})/g, '$1').replace(/\bPresent\b/, 'now');
/** "Wednesday, Oct 7" → "Wed, Oct 7" */
const shortDay = (d?: string) => d?.replace(/^(\w{3})\w*/, '$1');
const HAIR = 'border-t border-black/[0.07]';

function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('text-[12px] text-ink-3', className)}>{children}</div>;
}

function TextLink({ href, children, testId }: { href: string; children: ReactNode; testId?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1.5 whitespace-nowrap text-accent font-medium underline decoration-accent/30 underline-offset-[3px] hover:decoration-accent"
      data-testid={testId}
    >
      {children}
    </a>
  );
}

/** A few plain sentences about them, from what the deck already holds: the brief's own line when there is one. */
function coverBrief(story: Story | undefined, first: string): string | undefined {
  if (!story) return undefined;
  if (story.summary?.text) return story.summary.text;
  const now = story.roles.find((r) => r.now);
  const prev = story.roles.find((r) => !r.now && r.org !== now?.org);
  const out: string[] = [];
  if (now)
    out.push(
      `${first} has been at ${now.org}${now.length ? ` for ${now.length}` : ''}${
        prev ? `, after ${prev.length ? `${prev.length} at ` : ''}${prev.org}` : ''
      }.`,
    );
  const school = story.schools.find((s) => s.mine);
  if (school) out.push(`You both went to ${school.name}.`);
  const m = story.mutuals[0];
  if (m) out.push(`${m.name} ${m.phrase}.`);
  return out.join(' ') || undefined;
}

/** Card 1: their photo on the left edge with the name and links beside it, when, a short read on them, what to read. */
function Cover({ card, person, story }: { card: Call; person: Person; story?: Story }) {
  const first = person.firstName || person.displayName;
  const linkedin = card.links.find((l) => l.label === 'LinkedIn');
  const reads = card.links.filter((l) => l.label !== 'LinkedIn');
  const prev = story?.roles.find((r) => !r.now && r.org !== card.org?.name);
  const school = story?.schools[0];
  const second = [prev && `ex-${prev.org}`, school?.name].filter(Boolean).join(' · ');
  const brief = coverBrief(story, first);
  const warn = card.chips.filter((c) => c.tone === 'warn');
  return (
    <div className="flex-1 flex flex-col" data-testid="prep-cover">
      <div className="-mx-4 md:-mx-6 -mt-1 grid grid-cols-[124px_1fr] md:grid-cols-[200px_1fr] h-[124px] md:h-[200px] border-b border-black/[0.07]">
        {person.photoUrl ? (
          <img src={person.photoUrl} alt="" className="w-full h-full object-cover" />
        ) : (
          <span className="w-full h-full bg-[#eef0ec] inline-flex items-center justify-center text-[40px] md:text-[56px] font-semibold text-ink-3">
            {person.displayName
              .split(/\s+/)
              .map((w) => w[0])
              .slice(0, 2)
              .join('')}
          </span>
        )}
        <div className="min-w-0 px-4 md:px-6 flex flex-col justify-center">
          <h2
            className="text-[22px] md:text-[28px] leading-[1.05] font-semibold tracking-[-0.03em] truncate"
            data-testid="prep-card-title"
          >
            {card.title}
          </h2>
          {(card.role || card.org) && (
            <p className="mt-1.5 text-[13px] md:text-[14px] leading-snug text-ink-2 line-clamp-2">
              {[card.role, card.org?.name].filter(Boolean).join(' at ')}
              {second && <span className="block truncate">{second}</span>}
            </p>
          )}
          {linkedin && (
            <div className="mt-2.5 md:mt-3.5 text-[13.5px]">
              <TextLink href={linkedin.href} testId="prep-link">
                <LinkedInGlyph size={14} /> LinkedIn
              </TextLink>
            </div>
          )}
        </div>
      </div>
      <div className="pt-4 flex flex-wrap items-baseline gap-x-2.5 gap-y-1" data-testid="prep-when">
        {card.time ? (
          <>
            <span className="text-[24px] md:text-[26px] leading-none font-semibold tracking-[-0.03em] tabular whitespace-nowrap">
              {card.time}
            </span>
            <span className="text-[13.5px] md:text-[14px] text-ink-2">
              {[shortDay(card.day), card.theirTime, card.minutes && `${card.minutes} min`]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </>
        ) : (
          <span className="text-[15px] text-ink-2">Not on your calendar yet</span>
        )}
        {card.countdown && (
          <span
            className={cx(
              'ml-auto text-[14px] font-semibold whitespace-nowrap',
              card.countdown === 'ended' ? 'text-ink-3' : 'text-accent',
            )}
            data-testid="prep-countdown"
          >
            {card.countdown}
          </span>
        )}
      </div>
      {card.theirTime && <span hidden data-testid="prep-their-time" />}
      <div className={cx(HAIR, 'mt-3.5')} />
      {brief && <p className="pt-3.5 text-[16px] md:text-[17px] leading-[1.65] text-ink">{brief}</p>}
      {warn.map((w) => (
        <p
          key={w.text}
          className="mt-2 text-[14px] text-[#9a3412] flex items-center gap-1.5"
          data-tone="warn"
        >
          <AlertTriangle size={14} aria-hidden /> {w.text}
        </p>
      ))}
      {reads.length > 0 && (
        <div className="mt-auto pt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13.5px]">
          <span className="text-ink-3">Read first</span>
          {reads.map((l) => (
            <TextLink key={l.href} href={l.href} testId="prep-link">
              {card.org?.name && l.label !== 'News' ? `${card.org.name} ${l.label.toLowerCase()}` : l.label}
            </TextLink>
          ))}
        </div>
      )}
    </div>
  );
}

/** Source marks after a line: [2] links to the page it came from. */
function Marks({
  line,
  sources,
}: {
  line: PrepLine;
  sources: { n: number; url?: string; demo?: boolean }[];
}) {
  return (
    <>
      {line.sources?.map((n) => {
        const s = sources.find((x) => x.n === n);
        return s?.url && !s.demo ? (
          <a
            key={n}
            href={s.url}
            target="_blank"
            rel="noreferrer noopener"
            className="ml-0.5 align-super text-[10px] text-ink-3 hover:text-ink"
          >
            [{n}]
          </a>
        ) : (
          <span key={n} className="ml-0.5 align-super text-[10px] text-ink-3">
            [{n}]
          </span>
        );
      })}
    </>
  );
}

/** Card 2: their path as LinkedIn's experience list, what is new, and who knows them. */
function StorySlide({
  card,
  first,
  sources,
  onLeave,
}: {
  card: Story;
  first: string;
  sources: { n: number; url?: string; demo?: boolean }[];
  onLeave: () => void;
}) {
  const rows = [
    ...card.roles.map((r) => ({
      key: `${r.org}-${r.dates}`,
      logo: <CompanyLogo name={r.org} orgId={r.orgId} size={36} decorative />,
      main: r.title ?? r.org,
      sub: [r.title ? r.org : undefined, years(r.dates), r.length].filter(Boolean).join(' · '),
      tag: r.now ? 'Now' : r.mine ? 'You too' : undefined,
    })),
    ...card.schools.map((sc) => ({
      key: sc.name,
      logo: <CompanyLogo name={sc.name} orgId={sc.orgId} size={36} decorative />,
      main: sc.name,
      sub: sc.detail,
      tag: sc.mine ? 'You too' : undefined,
    })),
  ];
  const lately = [...card.lately, ...card.inCommon];
  return (
    <div className="flex-1 flex flex-col" data-testid="prep-story">
      {rows.length > 0 && (
        <>
          <Label>Path</Label>
          <ol className="flex-[1.2] flex flex-col" data-testid="prep-path">
            {rows.map((row, k) => (
              <li
                key={row.key}
                className={cx('flex-1 min-h-[54px] flex items-center gap-3.5 py-2.5', k > 0 && HAIR)}
                data-testid="prep-path-row"
              >
                <span className="shrink-0">{row.logo}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold text-ink truncate">{row.main}</span>
                  {row.sub && <span className="block text-[13px] text-ink-3 truncate">{row.sub}</span>}
                </span>
                {row.tag && <span className="shrink-0 text-[13px] font-semibold text-accent">{row.tag}</span>}
              </li>
            ))}
          </ol>
        </>
      )}
      {(lately.length > 0 || card.posts.length > 0) && (
        <div className="mt-3" data-testid="prep-lately">
          <Label>Lately</Label>
          {lately.map((l, k) => (
            <p key={l.text} className={cx('py-2 text-[14px] leading-snug', k > 0 && HAIR)}>
              {l.label && <span className="text-ink-3 mr-2">{l.label}</span>}
              {l.text}
              <Marks line={l} sources={sources} />
            </p>
          ))}
          {card.posts.length > 0 && (
            <div className="pt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13.5px]">
              {card.posts.map((p) =>
                p.href ? (
                  <TextLink key={p.text} href={p.href}>
                    <LinkedInGlyph size={13} /> {p.text}
                  </TextLink>
                ) : (
                  <span key={p.text}>{p.text}</span>
                ),
              )}
            </div>
          )}
        </div>
      )}
      {card.mutuals.length > 0 && (
        <div className="mt-3 flex-1 flex flex-col" data-testid="prep-mutuals">
          <Label>Who knows {first}</Label>
          {card.mutuals.map((m, k) => (
            <Link
              key={m.personId}
              to={`/people/${m.personId}`}
              onClick={onLeave}
              className={cx(
                'flex-1 min-h-[46px] flex items-center gap-3 py-2 hover:bg-black/[0.02]',
                k > 0 && HAIR,
              )}
            >
              <Avatar name={m.name} id={m.personId} size={30} />
              <span className="min-w-0 text-[14px] leading-snug">
                <span className="font-semibold text-ink">{m.name}</span>{' '}
                <span className="text-ink-3">{m.phrase}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** Card 3: the thread as message bubbles, with one line on top saying where it stands. */
function Thread({
  card,
  person,
  call,
}: {
  card: Extract<PrepCard, { kind: 'left_off' }>;
  person: Person;
  call?: Call;
}) {
  const booked =
    call?.time && call.countdown !== 'ended'
      ? `Booked for ${shortDay(call.day)?.split(',')[0]} ${call.time}`
      : undefined;
  return (
    <div className="flex-1 flex flex-col" data-testid="prep-thread">
      {(booked || card.lastHeard) && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
          {booked && <span className="text-[14px] font-semibold text-accent">{booked}</span>}
          {card.lastHeard && (
            <span className="text-ink-3">
              {booked ? '· ' : ''}last heard {card.lastHeard}
            </span>
          )}
        </p>
      )}
      {card.thread.length > 0 && (
        <ol className="flex-1 flex flex-col justify-end gap-2.5 pt-3">
          {card.thread.map((m) => (
            <li
              key={`${m.at}-${m.text.slice(0, 20)}`}
              className={cx('flex flex-col', m.mine && 'items-end')}
              data-testid="prep-message"
              data-mine={m.mine}
            >
              <div
                className={cx(
                  'max-w-[84%] px-3 py-2 text-[14px] leading-[1.42]',
                  m.mine
                    ? 'rounded-[16px] rounded-br-[5px] bg-[#15181a] text-[#fdfcfc]'
                    : 'rounded-[16px] rounded-bl-[5px] bg-[#eef0ec] text-ink',
                )}
              >
                {m.text}
              </div>
              <div className="mt-[3px] mx-1.5 text-[11px] text-ink-3">
                {m.mine ? 'You' : person.firstName}, {m.day}
              </div>
            </li>
          ))}
        </ol>
      )}
      {(card.owe.length > 0 || card.told.length > 0) && (
        <div className={cx('mt-3', card.thread.length > 0 && HAIR)}>
          {card.owe.map((o) => (
            <p key={o} className="pt-2.5 text-[14px] leading-snug" data-testid="prep-owe">
              <span className="block text-[12px] text-[#b45309]">You owe them</span>
              {o}
            </p>
          ))}
          {card.told.map((t) => (
            <p key={t.text} className="pt-2.5 text-[14px] leading-snug">
              <span className="block text-[12px] text-ink-3">{t.label}</span>
              {t.text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** The intro cut into the beats you say it in, each with the second it starts at (150 words a minute). */
function introBeats(text: string): { label: string; text: string; at: number }[] {
  const parts = (text.match(/[^.!?]+[.!?]+["')]*|[^.!?]+$/g) ?? [text])
    // the hand-off is its own beat even when it rides on the last sentence ("..., and I'd love to hear how")
    .flatMap((p) => p.split(/,\s*(?=and I(?:'d| would) love\b)/i))
    .map((p) => p.trim())
    .filter(Boolean);
  let words = 0;
  return parts.map((p, k) => {
    const at = Math.round((words / 150) * 60);
    words += p.split(/\s+/).filter(Boolean).length;
    const label =
      k === 0
        ? 'Who you are'
        : k === parts.length - 1 && /\?|love to|curious|hear/i.test(p)
          ? 'Hand it to them'
          : /\b(recruiting|looking|hoping|interested in|want to|applying)\b/i.test(p)
            ? 'What you want'
            : 'What you have done';
    return { label, text: p, at };
  });
}

/** A sentence of the intro as short notes: "I interned at Brex ..., and I built ..." → two bullets, no "I". */
export function introNotes(sentence: string): string[] {
  return sentence
    .replace(/[.!]+["')]*$/, '')
    .split(/,\s*and\s+|;\s*|\s+and\s+(?=I\b)/)
    .map((p) =>
      p
        .trim()
        .replace(/^and\s+/i, '')
        .replace(/^I(?:'m|’m| am) [A-Z][\w-]*[.,]?\s*/, '')
        .replace(/^I(?:'m|’m| am) (?:an?\s+)?/i, '')
        .replace(/^I\s+/, '')
        .replace(/^(?:an?)\s+(?=\w)/i, ''),
    )
    .filter((p) => p.split(/\s+/).length > 1)
    .map((p) => `${p.charAt(0).toUpperCase()}${p.slice(1)}`);
}

/** Card 4: the intro as grouped notes in the order you say them, and a 30-second practice timer. */
function Intro({
  card,
  story,
  first,
}: {
  card: Extract<PrepCard, { kind: 'intro' }>;
  story?: Story;
  first: string;
}) {
  const [left, setLeft] = useState<number>();
  useEffect(() => {
    if (left === undefined || left <= 0) return;
    const t = setTimeout(() => setLeft((s) => (s ?? 0) - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  const fits = card.seconds <= 32;
  const running = !!left && left > 0;
  const elapsed = left === undefined ? 0 : 30 - left;
  const beats = card.text ? introBeats(card.text) : [];
  const hand = beats.find((b) => b.label === 'Hand it to them');
  const now = story?.roles.find((r) => r.now);
  const prev = story?.roles.find((r) => !r.now && r.org !== now?.org);
  const school = story?.schools.find((s) => s.mine);
  const why = [
    now && prev ? `Went from ${prev.org} to ${now.org}` : undefined,
    school ? `You both went to ${school.name}` : undefined,
  ].filter((x): x is string => !!x);
  const groups: { label: string; notes: string[] }[] = [
    { label: 'Open', notes: ['Thanks for making the time'] },
    { label: 'About you', notes: beats.filter((b) => b !== hand).flatMap((b) => introNotes(b.text)) },
    { label: `Why ${first}`, notes: why },
    {
      label: 'Hand it off',
      notes: hand ? [`"${hand.text.replace(/^and\s+/i, '').replace(/^\w/, (c) => c.toUpperCase())}"`] : [],
    },
  ].filter((g) => g.notes.length > 0);
  return (
    <div className="flex-1 flex flex-col" data-testid="prep-intro">
      {card.text && (
        <div className="flex-1 flex flex-col justify-between gap-3 pb-3" data-testid="prep-intro-text">
          {groups.map((g) => (
            <div key={g.label}>
              <Label className="text-[12.5px] mb-1">{g.label}</Label>
              <ul>
                {g.notes.map((n) => (
                  <li key={n} className="flex gap-2.5 text-[15.5px] md:text-[16px] leading-normal text-ink">
                    <span className="mt-[0.62em] w-[5px] h-[5px] shrink-0 rounded-full bg-ink" aria-hidden />
                    <span className="min-w-0">{n}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {card.missing && <p className="text-[13px] text-ink-3 pb-3">{card.missing}</p>}
      {card.text && (
        <div className={cx(HAIR, 'pt-3.5 flex items-center gap-3.5')}>
          <span className="min-w-0 flex-1 leading-snug">
            <span className="block text-[14.5px] font-semibold text-ink">
              {left === 0
                ? 'Time. How did it feel?'
                : running
                  ? 'Say it out loud now'
                  : 'Practice once out loud'}
            </span>
            <span className={cx('block text-[13px]', fits ? 'text-ink-3' : 'text-[#b45309]')}>
              {fits
                ? 'Aim for about 30 seconds. Use your own words.'
                : `About ${card.seconds} seconds now. Trim a line.`}
            </span>
          </span>
          <span className="text-[16px] tabular text-ink shrink-0">0:{String(elapsed).padStart(2, '0')}</span>
          <button
            type="button"
            onClick={() => setLeft(running ? undefined : 30)}
            className={cx(
              'w-11 h-11 shrink-0 rounded-full inline-flex items-center justify-center text-[#fdfcfc] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
              running ? 'bg-[#b42318]' : 'bg-[#15181a] hover:bg-ink/90',
            )}
            aria-label={running ? 'Stop the timer' : 'Practice it: a 30-second timer'}
            data-testid="prep-practice"
          >
            {running ? (
              <span className="w-3.5 h-3.5 rounded-[3px] bg-[#fdfcfc]" />
            ) : (
              <Mic size={18} aria-hidden />
            )}
          </button>
        </div>
      )}
    </div>
  );
}

function AgendaRow({
  name,
  when,
  grow,
  children,
  testId,
}: {
  name: string;
  when?: string;
  grow?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className={cx(
        'grid grid-cols-[72px_1fr] md:grid-cols-[96px_1fr] gap-3 md:gap-3.5 py-2.5 first:pt-0.5',
        HAIR,
        'first:border-t-0',
        grow && 'flex-1',
      )}
      data-testid={testId}
    >
      <div>
        <div className="text-[15px] font-semibold text-ink">{name}</div>
        {when && (
          <div className="mt-0.5 text-[11.5px] md:text-[12.5px] text-ink-3 tabular whitespace-nowrap">
            {when}
          </div>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Card 5: the call as an agenda: open, ask (tick three, kept on the chat), close, and anything to steer clear of. */
function Plan({
  card,
  chat,
  minutes = 30,
  ask,
  sources,
}: {
  card: Extract<PrepCard, { kind: 'questions' }>;
  chat?: CoffeeChat;
  minutes?: number;
  ask?: string;
  sources: { n: number; url?: string; demo?: boolean }[];
}) {
  const picked = chat?.prepQuestions ?? [];
  const openEnd = minutes >= 20 ? 3 : 2;
  const closeAt = minutes - (minutes >= 20 ? 5 : 3);
  return (
    <div className="flex-1 flex flex-col" data-testid="prep-plan">
      {card.openers.length > 0 && (
        <AgendaRow name="Open" when={`0 to ${openEnd} min`} testId="prep-openers">
          {card.openers.map((o) => (
            <p key={o.text} className="text-[15px] leading-snug text-ink">
              {o.text}
              <Marks line={o} sources={sources} />
            </p>
          ))}
        </AgendaRow>
      )}
      <AgendaRow name="Ask" when={`${card.openers.length ? openEnd : 0} to ${closeAt} min`} grow>
        <ol className="flex flex-col" data-testid="prep-questions">
          {card.questions.map((q, k) => {
            const on = picked.includes(q);
            const full = !on && picked.length >= 3;
            return (
              <li key={q} className={cx(k > 0 && 'border-t border-black/[0.06]')}>
                <label
                  className={cx(
                    'flex items-start gap-2.5 py-[7px] text-[14.5px] leading-[1.4]',
                    chat && !full && 'cursor-pointer',
                    full && 'opacity-50',
                  )}
                >
                  {chat ? (
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={on}
                      // three is the point: more than that and nothing gets asked properly
                      disabled={full}
                      onChange={() => void togglePrepQuestion(chat.id, q)}
                      aria-label={`Pick question ${k + 1}`}
                    />
                  ) : null}
                  <span
                    className={cx(
                      'mt-px w-5 h-5 shrink-0 rounded-full inline-flex items-center justify-center peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40',
                      on ? 'bg-accent text-[#fdfcfc]' : 'border-[1.5px] border-black/[0.22]',
                    )}
                    aria-hidden
                  >
                    {on && <Check size={12} strokeWidth={3} />}
                  </span>
                  <span className="min-w-0">{q}</span>
                </label>
              </li>
            );
          })}
        </ol>
        {chat && (
          <div className="mt-1 text-[12.5px] font-semibold text-accent tabular" data-testid="prep-picked">
            {picked.length} of 3 picked
          </div>
        )}
      </AgendaRow>
      <AgendaRow name="Close" when={`${closeAt} to ${minutes} min`}>
        <p className="text-[15px] leading-snug text-ink">{card.close}</p>
        {ask && !/^A pointer to one more person/.test(ask) && (
          <p className="mt-1 text-[13.5px] leading-snug text-ink-3" data-testid="prep-ask">
            Your one ask: {ask}
          </p>
        )}
      </AgendaRow>
      {card.avoid.length > 0 && (
        <AgendaRow name="Steer clear" testId="prep-avoid">
          {card.avoid.map((a) => (
            <p key={a.text} className="text-[14.5px] leading-snug text-[#9a3412]">
              {a.text}
              <Marks line={a} sources={sources} />
            </p>
          ))}
        </AgendaRow>
      )}
    </div>
  );
}

/** Card 6, before the chat: just them, the time and Join, in the middle of the card. After it, After the call. */
function Ready({ person, call }: { person: Person; call?: Call }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center text-center" data-testid="prep-ready">
      <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={104} />
      <div className="mt-4 text-[28px] md:text-[30px] leading-none font-semibold tracking-[-0.03em]">
        {person.displayName}
      </div>
      <div className="mt-2 text-[16px] text-ink-2">
        {call?.time ? `${shortDay(call.day)} · ${call.time}` : 'No time on your calendar yet'}
      </div>
      {call?.countdown && (
        <div
          className={cx(
            'mt-1 text-[15px] font-semibold',
            call.countdown === 'ended' ? 'text-ink-3' : 'text-accent',
          )}
        >
          {call.countdown}
        </div>
      )}
      {call?.join ? (
        <a
          href={call.join}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-7 w-full h-[50px] rounded-[12px] bg-[#15181a] text-[#fdfcfc] flex items-center justify-center gap-2.5 text-[15.5px] font-semibold hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          data-testid="prep-join"
        >
          <Video size={18} aria-hidden /> Join the call
        </a>
      ) : (
        call?.time && (
          <p className="mt-6 text-[13.5px] text-ink-3">The join link is in your calendar invite.</p>
        )
      )}
    </div>
  );
}

/**
 * After the call: Log this chat (it moves to Completed and Orbit drafts the thank-you), and who they suggested you talk
 * to. Clear names are saved; names Orbit is not sure are people wait for a yes; what is not a name stays in the field.
 */
function After({
  person,
  chat,
  userId,
  followUps,
}: {
  person: Person;
  chat?: CoffeeChat;
  userId: string;
  /** what they offered or a hook to follow up on, from the facts Orbit kept */
  followUps: string[];
}) {
  const { user } = useSession();
  const toast = useToast();
  // logging waits on Claude writing the thank-you: the button spins and a working toast says so meanwhile
  const { busy, run } = useWorking();
  const [suggested, setSuggested] = useState('');
  const [added, setAdded] = useState<string[]>([]);
  const [notSaved, setNotSaved] = useState<string[]>([]);
  const [unsure, setUnsure] = useState<SuggestedName[]>([]);
  const keep = async (list: SuggestedName[]) => {
    const people = await saveSuggestedContacts(userId, person.id, list);
    if (people.length) setAdded((a) => [...a, ...people.map((p) => p.displayName)]);
  };
  const label = (s: SuggestedName) => (s.org ? `${s.name} at ${s.org}` : s.name);
  const done = !!chat?.completedAt || ['completed', 'followed_up', 'nurturing'].includes(chat?.stage ?? '');
  return (
    <div className="flex-1 flex flex-col text-[13.5px]">
      {chat && !done && (
        <div
          className="flex-1 py-5 flex flex-col items-center justify-center text-center gap-3"
          data-testid="prep-log"
        >
          <span className="w-12 h-12 rounded-full bg-accent/10 inline-flex items-center justify-center text-accent">
            <Check size={22} aria-hidden />
          </span>
          <span className="leading-snug">
            <span className="block text-[17px] text-ink">Had the chat?</span>
            <span className="block text-[13px] text-ink-3 mt-0.5">
              Log it and Orbit writes your thank-you to {person.firstName}.
            </span>
          </span>
          <Button
            size="sm"
            variant="primary"
            className="shrink-0"
            data-testid="prep-log-chat"
            loading={busy === 'log'}
            onClick={() => {
              if (!user) return;
              void run('log', `Writing your thank-you to ${person.firstName}…`, async () => {
                const r = await moveChatGuarded(user, chat, 'completed', 'user:prep');
                if (r.outcome === 'meeting_ahead')
                  toast.push({
                    text: 'Your chat is still ahead on your calendar. Log it once it has happened.',
                  });
                else toast.push({ text: 'Logged. Your thank-you is waiting in Drafts.', tone: 'good' });
              });
            }}
          >
            Log this chat
          </Button>
        </div>
      )}
      {followUps.length > 0 && (
        <div className="py-3 border-t border-black/[0.07] first:border-t-0" data-testid="prep-followups">
          <div className="text-[12px] text-ink-2 mb-1">Follow up on</div>
          {followUps.map((f) => (
            <p key={f} className="text-[14px] leading-snug flex gap-2">
              <span className="mt-[7px] w-1.5 h-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
              {f}
            </p>
          ))}
        </div>
      )}
      <div className={cx('py-3 border-t border-black/[0.07] first:border-t-0', (!chat || done) && 'flex-1')}>
        <label className="block text-[14px] text-ink" htmlFor="prep-suggested">
          Who did {person.firstName} suggest you talk to?
        </label>
        <input
          id="prep-suggested"
          data-testid="prep-suggested"
          value={suggested}
          onChange={(e) => setSuggested(e.target.value)}
          placeholder="Priya Shah at Stripe, Tom Lee"
          className="mt-2 w-full h-10 rounded-[10px] border border-black/[0.12] px-3 text-[14px] bg-white focus:outline-none focus:ring-2 focus:ring-accent/30"
          onKeyDown={async (e) => {
            if (e.key !== 'Enter' || !suggested.trim()) return;
            e.preventDefault();
            // an organisation the student already has ("Wilson Sonsini") is a company, never a person
            const knownOrgs = await knownOrganisations(userId);
            const { names, confirm, skipped } = readSuggestedNames(suggested, { knownOrgs });
            await keep(names);
            setUnsure((u) => [
              ...u,
              ...confirm.filter((c) => !u.some((x) => x.name.toLowerCase() === c.name.toLowerCase())),
            ]);
            setNotSaved(skipped);
            setSuggested(skipped.join(', '));
          }}
        />
        <p className="mt-1 text-[12px] text-ink-3">Press Enter to add them to To contact.</p>
      </div>
      {unsure.length > 0 && (
        <div className="py-3 border-t border-black/[0.07]" data-testid="prep-suggested-confirm">
          <p className="text-ink-2">
            Are these people {person.firstName} suggested? Nothing is saved until you say yes.
          </p>
          <ul className="mt-1.5 space-y-1.5">
            {unsure.map((s) => (
              <li key={label(s)} className="flex flex-wrap items-center gap-2" data-testid="prep-confirm-row">
                <span className="flex-1 min-w-0 font-medium">{label(s)}</span>
                <Button
                  size="sm"
                  data-testid="prep-confirm-save"
                  onClick={async () => {
                    setUnsure((u) => u.filter((x) => x !== s));
                    await keep([s]);
                  }}
                >
                  Save
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="prep-confirm-skip"
                  onClick={() => setUnsure((u) => u.filter((x) => x !== s))}
                >
                  Not a person
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {notSaved.length > 0 && (
        <p className="text-ink-2" data-testid="prep-suggested-skipped">
          Not saved: {notSaved.join(', ')}. Write each as a full name, like Priya Shah at Stripe or Tom Lee.
        </p>
      )}
      {added.length > 0 && (
        <p className="text-ink-3">
          Added to To contact, as suggested by {person.firstName}: {added.join(', ')}
        </p>
      )}
    </div>
  );
}
