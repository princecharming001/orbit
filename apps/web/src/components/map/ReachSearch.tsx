import type { Person, User } from '@orbit/core';
import { Search, Users } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ReachCandidate } from '../../engine/graph';
import {
  type FoundView,
  linkedInLookupReady,
  lookUpLinkedInPeople,
  mergeFoundPages,
} from '../../engine/linkedinSearch';
import { taglineOf } from '../../engine/tagline';
import { linkedInProfileLink } from '../../integrations/postings';
import { Avatar, cx, Working } from '../../ui';
import { CometLoader } from '../../ui/CometLoader';
import { CompanyLogo } from '../CompanyLogo';
import { ProfileLinkNote, useProfileLink } from '../ProfileLink';

/** LinkedIn is asked once typing pauses this long, and only from this many letters (LinkedIn limits searches a day). */
const LINKEDIN_PAUSE_MS = 650;
const LINKEDIN_MIN_CHARS = 3;

/** What the list says when LinkedIn could not be searched. */
const LINKEDIN_LIMIT = "That's today's LinkedIn searches. They come back tomorrow.";
const LINKEDIN_DOWN = 'LinkedIn could not be searched just now. Try again in a moment.';

/**
 * LinkedIn people for what the student is typing, once they pause: their photos, names, headlines and degree, anyone
 * on LinkedIn (with an Orbit account the server searches, from the LinkedIn linked there; otherwise the LinkedIn
 * connected in this browser does). The first look is one search, LinkedIn's first page of ten, with the people of
 * that very name first; See more (`more`) reads the next page, one more search, only when pressed. Answers are kept
 * for the visit, so going back over a word asks LinkedIn nothing new.
 */
function useLinkedInResults(userId: string, q: string) {
  // undefined until Orbit knows: the "Connect LinkedIn" line never flashes at someone who has it connected
  const [ready, setReady] = useState<boolean>();
  const [state, setState] = useState<{
    q: string;
    people: FoundView[];
    cursor?: string;
    loading: boolean;
    loadingMore?: boolean;
    error?: string;
  }>({ q: '', people: [], loading: false });
  const cache = useRef(new Map<string, { people: FoundView[]; cursor?: string }>());
  useEffect(() => {
    let live = true;
    setReady(undefined);
    void linkedInLookupReady({ id: userId })
      .catch(() => false)
      .then((r) => live && setReady(r));
    return () => {
      live = false;
    };
  }, [userId]);
  const query = q.trim();
  const fail = (r: { reason: 'not_connected' | 'limit' | 'unavailable' }) => {
    // the server says LinkedIn is not linked after all (signed out by LinkedIn, or disconnected elsewhere)
    if (r.reason === 'not_connected') setReady(false);
    return r.reason === 'limit' ? LINKEDIN_LIMIT : r.reason === 'unavailable' ? LINKEDIN_DOWN : undefined;
  };
  useEffect(() => {
    if (!ready || query.length < LINKEDIN_MIN_CHARS) {
      setState({ q: query, people: [], loading: false });
      return;
    }
    const hit = cache.current.get(query.toLowerCase());
    if (hit) {
      setState({ q: query, ...hit, loading: false });
      return;
    }
    setState((s) => ({ ...s, loading: true, loadingMore: false }));
    let live = true;
    const t = setTimeout(async () => {
      const r = await lookUpLinkedInPeople({ id: userId }, query).catch(
        () => ({ ok: false, reason: 'unavailable' }) as const,
      );
      if (!live) return;
      if (r.ok) {
        const page = { people: r.people, cursor: r.cursor };
        cache.current.set(query.toLowerCase(), page);
        setState({ q: query, ...page, loading: false });
        return;
      }
      setState({ q: query, people: [], loading: false, error: fail(r) });
    }, LINKEDIN_PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [ready, query, userId]);
  /** The next page of the same search, added below what is shown (exact names stay first): one more search. */
  const more = async () => {
    const shown = state;
    if (!shown.cursor || shown.loadingMore || shown.q !== query) return;
    setState((s) => (s.q === shown.q ? { ...s, loadingMore: true, error: undefined } : s));
    const r = await lookUpLinkedInPeople({ id: userId }, shown.q, { cursor: shown.cursor }).catch(
      () => ({ ok: false, reason: 'unavailable' }) as const,
    );
    if (r.ok) {
      const page = { people: mergeFoundPages(shown.q, shown.people, r.people), cursor: r.cursor };
      cache.current.set(shown.q.toLowerCase(), page);
      setState((s) => (s.q === shown.q ? { ...s, ...page, loadingMore: false } : s));
      return;
    }
    const error = fail(r);
    setState((s) => (s.q === shown.q ? { ...s, loadingMore: false, error } : s));
  };
  return { ready, ...state, more };
}

type Row =
  | { kind: 'network'; c: ReachCandidate; person?: Person }
  | { kind: 'linkedin'; f: FoundView }
  | { kind: 'ask'; reading: string };

/** How far out on LinkedIn someone is, as LinkedIn marks it. */
const degree = (d: number | undefined) => (d === 1 ? '1st' : d === 2 ? '2nd' : d === 3 ? '3rd' : undefined);

/**
 * The Reach search, at the top of the side panel: people and companies from the student's network as they type, then
 * people on LinkedIn with their photos once they pause. Picking one shows the routes to them.
 */
export function ReachSearch({
  user,
  query,
  onQuery,
  network,
  byId,
  onPick,
  onPickLinkedIn,
  onSubmit,
  compact,
  shake,
  placeholder = 'Search a person or company',
  hint,
  linkedIn: withLinkedIn = true,
  autoFocus = true,
  adding,
  ask,
  examples,
  className,
}: {
  user: Pick<User, 'id'>;
  query: string;
  onQuery: (q: string) => void;
  network: ReachCandidate[];
  byId: ReadonlyMap<string, Person>;
  onPick: (c: ReachCandidate) => void;
  onPickLinkedIn: (f: FoundView) => void;
  onSubmit: (q: string) => void;
  /** a route or a company is open below: the results only show while the student is typing */
  compact?: boolean;
  /** the last search found no one: the box shakes once, and again for each search after it that finds no one */
  shake?: number;
  placeholder?: string;
  /** the line under the empty box; null for none (the default names who the search reaches) */
  hint?: ReactNode | null;
  /** false: only the student's own network (the introductions view searches its people alone) */
  linkedIn?: boolean;
  /** someone picked from LinkedIn is being added: the list has closed, so the box itself shows the work */
  adding?: boolean;
  /** false: the box waits to be clicked (the map's own page should not open on a phone's keyboard) */
  autoFocus?: boolean;
  /** what the words read as when they ask for people ("engineers at Stripe"): the first row, and Enter lists them */
  ask?: { reading: string };
  /** under the empty box: searches to try; it is handed a way to put the caret in the box */
  examples?: (focusBox: () => void) => ReactNode;
  /** how the box sits where it is shown: the side panel pins it to its top, a phone puts it above the map */
  className?: string;
}) {
  // a pasted LinkedIn profile is the person it names, never a name to search for or a job posting
  const link = linkedInProfileLink(query);
  const profile = useProfileLink(user.id, query, { linkedIn: withLinkedIn });
  const li = useLinkedInResults(
    user.id,
    withLinkedIn && !link && !/^\s*(https?:\/\/|www\.)/i.test(query) ? query : '',
  );
  const [open, setOpen] = useState(!compact);
  // someone is chosen (a route or a company is open below): the list of matches goes and stays gone until the student
  // types again. Coming back to the page (the box is rebuilt with its old words before the choice loads) or to the tab
  // (the box takes focus back) must not bring the picking list up over what they chose.
  useEffect(() => {
    if (compact) setOpen(false);
  }, [compact]);
  const [at, setAt] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // each miss replays the shake without remounting the box, so the caret stays in it
  useEffect(() => {
    const el = form.current;
    if (!el || !shake) return;
    el.classList.remove('shake-x');
    el.getBoundingClientRect();
    el.classList.add('shake-x');
  }, [shake]);
  useEffect(() => {
    const el = input.current;
    if (compact || !autoFocus || !el) return;
    // typing that began in the top bar goes on here: the caret lands after what was typed
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [compact, autoFocus]);
  // someone the student already has is shown once, from their network
  const linkedIn = li.people.filter(
    (f) => !f.knownPersonId || !network.some((c) => c.id === f.knownPersonId),
  );
  const rows: Row[] = useMemo(() => {
    if (link) {
      if (profile.status === 'found') return [{ kind: 'linkedin', f: profile.found }];
      if (profile.status !== 'person') return [];
      const p = profile.person;
      const sub = taglineOf({
        headline: p.headline,
        title: p.currentTitle,
        company: p.currentOrganizationRaw,
      });
      return [
        {
          kind: 'network',
          c: { kind: 'person', id: p.id, label: p.displayName, sub, score: 100 },
          person: p,
        },
      ];
    }
    return [
      ...(ask ? [{ kind: 'ask', reading: ask.reading } as Row] : []),
      ...network.map(
        (c): Row => ({ kind: 'network', c, person: c.kind === 'person' ? byId.get(c.id) : undefined }),
      ),
      ...linkedIn.map((f): Row => ({ kind: 'linkedin', f })),
    ];
  }, [link, profile, network, linkedIn, byId, ask?.reading]);
  const pick = (r: Row) => {
    setOpen(false);
    setAt(-1);
    if (r.kind === 'ask') onSubmit(query.trim());
    else if (r.kind === 'network') onPick(r.c);
    // someone LinkedIn found whom the student already has: the person Orbit has
    else if (r.f.knownPersonId)
      onPick({ kind: 'person', id: r.f.knownPersonId, label: r.f.name, sub: r.f.headline, score: 100 });
    else onPickLinkedIn(r.f);
  };
  const q = query.trim();
  // a pasted job link is read on Enter, not searched for as a name
  const isLink = !link && /^(https?:\/\/|www\.)/i.test(q);
  const showList = open && q.length > 0 && !isLink;
  return (
    // pinned to the top of the panel, so it stays at hand while the routes below scroll
    <div
      className={cx('space-y-3 bg-canvas', className ?? 'sticky -top-4 z-10 -mx-4 -mt-4 px-4 pt-4 pb-2')}
      data-testid="reach-search"
    >
      <form
        ref={form}
        className={cx('relative', !!shake && 'shake-x')}
        data-testid="reach-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          // a pasted profile opens the one person it names
          const r = at >= 0 ? rows[at] : link ? rows[0] : undefined;
          if (r) pick(r);
          else if (q && !link) {
            setOpen(false);
            onSubmit(q);
          }
        }}
      >
        <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden />
        <input
          ref={input}
          value={query}
          onChange={(e) => {
            onQuery(e.target.value);
            setOpen(true);
            setAt(-1);
          }}
          onFocus={() => {
            if (!compact) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!rows.length) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setAt((i) => (i + 1) % rows.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setAt((i) => (i <= 0 ? rows.length - 1 : i - 1));
            }
          }}
          role="combobox"
          aria-expanded={showList}
          aria-controls="map-suggestions"
          aria-autocomplete="list"
          aria-activedescendant={at >= 0 ? `map-suggestion-${at}` : undefined}
          aria-label={placeholder}
          placeholder={placeholder}
          className="h-11 w-full rounded-full border border-line bg-canvas pl-10 pr-4 text-[14.5px] placeholder:text-ink-3 focus:border-[#bdbab5] focus:outline-none focus:ring-4 focus:ring-ink/[0.06]"
          data-testid="reach-input"
        />
        {adding && <Working className="absolute right-4 top-1/2 -translate-y-1/2 text-ink-3" />}
      </form>
      {!q && !compact && hint !== undefined && hint !== null && (
        <p className="px-1 text-[13px] text-ink-3">{hint}</p>
      )}
      {!q && !compact && hint === undefined && li.ready === false && (
        <p className="px-1 text-[13px] text-ink-3">
          <Link to="/settings/integrations" className="underline underline-offset-2 hover:text-ink">
            Connect LinkedIn
          </Link>{' '}
          to search everyone.
        </p>
      )}
      {!q && !compact && examples?.(() => input.current?.focus())}
      {showList && (
        <div id="map-suggestions" role="listbox" aria-label="Results" data-testid="map-suggestions">
          {rows.map((r, i) => {
            const head =
              r.kind === 'linkedin' && (i === 0 || rows[i - 1]!.kind !== 'linkedin') ? (
                <p key="li-head" className="label-mono flex items-center gap-2 px-1 pt-3 pb-1">
                  On LinkedIn, pick to see how to reach them
                </p>
              ) : r.kind === 'network' && (i === 0 || rows[i - 1]!.kind !== 'network') ? (
                <p key="net-head" className="label-mono px-1 pb-1 pt-1">
                  In your network
                </p>
              ) : null;
            const name =
              r.kind === 'ask' ? 'People in your network' : r.kind === 'network' ? r.c.label : r.f.name;
            // who they say they are, as LinkedIn finds below show it; a company keeps its own line
            const sub =
              r.kind === 'ask'
                ? r.reading
                : r.kind === 'network'
                  ? ((r.person ? taglineOf({ headline: r.person.headline }) : undefined) ?? r.c.sub)
                  : r.f.headline;
            return (
              <div key={r.kind === 'ask' ? 'ask' : r.kind === 'network' ? `${r.c.kind}-${r.c.id}` : r.f.id}>
                {head}
                <div
                  role="option"
                  tabIndex={-1}
                  id={`map-suggestion-${i}`}
                  aria-selected={i === at}
                  // mousedown: the pick lands before the box loses focus
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(r);
                  }}
                  // the pointer resting on a row only lights it: Enter picks what the arrow keys chose, never what the
                  // mouse happens to sit over (typing "Priya" with the pointer on Priya Hassan used to open her)
                  className={cx(
                    'flex h-14 cursor-pointer items-center gap-3 rounded-[12px] px-2 transition-colors',
                    i === at ? 'bg-canvas-2' : 'hover:bg-canvas-2',
                  )}
                  data-testid={
                    r.kind === 'ask'
                      ? 'map-ask-row'
                      : r.kind === 'network'
                        ? 'map-suggestion'
                        : 'map-linkedin-result'
                  }
                >
                  {r.kind === 'ask' ? (
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-line bg-canvas-2 text-ink-2">
                      <Users size={16} />
                    </span>
                  ) : r.kind === 'network' && r.c.kind === 'company' ? (
                    // the company's own logo, as everywhere else (a plain building only when it has none)
                    <CompanyLogo name={name} orgId={r.c.id} size={40} className="shrink-0" decorative />
                  ) : (
                    <Avatar
                      name={name}
                      src={r.kind === 'network' ? r.person?.photoUrl : r.f.pictureUrl}
                      id={r.kind === 'network' ? r.c.id : r.f.id}
                      size={40}
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{name}</span>
                    {sub && <span className="block truncate text-[12.5px] text-ink-3">{sub}</span>}
                  </span>
                  <span
                    className="label-mono shrink-0 !text-[10px]"
                    data-testid={r.kind === 'linkedin' ? 'map-linkedin-add' : undefined}
                  >
                    {/* picking someone from LinkedIn shows the routes to them; it adds nobody to the pipeline */}
                    {r.kind === 'ask'
                      ? 'People'
                      : r.kind === 'linkedin'
                        ? (degree(r.f.distance) ?? 'LinkedIn')
                        : r.c.kind === 'person'
                          ? 'Person'
                          : 'Company'}
                  </span>
                </div>
              </div>
            );
          })}
          {!link && li.cursor && li.q === q && !li.loading && (
            // the next page of the same search, one more search, only when pressed; the list stays where it is
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void li.more()}
              disabled={li.loadingMore}
              className="mt-1 flex h-10 w-full items-center justify-center gap-2 rounded-[12px] text-[13px] font-medium text-ink-2 hover:bg-canvas-2 hover:text-ink disabled:cursor-progress"
              data-testid="map-linkedin-more"
            >
              {li.loadingMore ? (
                <>
                  <CometLoader size={18} /> Searching LinkedIn…
                </>
              ) : (
                'See more'
              )}
            </button>
          )}
          {link && <ProfileLinkNote state={profile} className="px-1 pt-3" />}
          {li.loading && q.length >= LINKEDIN_MIN_CHARS && (
            <p
              className="flex items-center gap-2 px-1 pt-3 text-[12.5px] text-ink-3"
              data-testid="map-linkedin-loading"
            >
              <CometLoader size={18} /> Searching LinkedIn…
            </p>
          )}
          {li.error && !li.loading && li.q === q && (
            <p className="px-1 pt-3 text-[12.5px] text-ink-3" data-testid="map-linkedin-note">
              {li.error}
            </p>
          )}
          {/* nothing yet: one short line, and no second instruction (Enter answers with what can be done) */}
          {!rows.length && !link && !li.loading && !(li.error && li.q === q) && (
            <p className="px-1 text-[13px] text-ink-3" data-testid="map-suggestions-empty">
              {li.ready && q.length < LINKEDIN_MIN_CHARS
                ? 'Keep typing to search LinkedIn.'
                : 'No match in your network yet. Press Enter.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
