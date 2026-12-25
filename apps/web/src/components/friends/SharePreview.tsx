/**
 * "See exactly what Ana sees" (plan 29 §A1): the student's own projection, row for row, as a friend's Map would show
 * it. Name, title, company, school, alum, a closeness word. Never an address or a note. The 0 to 100 score behind the
 * word is the student's own: it narrows the list (the closeness range under the search box, on its own or with a
 * search) and shows on the rows while it does. No friend is sent it.
 * The rows come a page at a time, the people the student is closest to first, under a search box that says how many
 * people the friend sees and searches all of them on the server. Each row is a name with its LinkedIn mark, a grey line
 * of title, company and school, and how well the student knows them as bars.
 *
 * It is also where one person is kept out: Hide on a row marks them private (`markPrivate`), which takes them out of
 * what every friend sees at once; the people hidden so far are listed under the rows, each with Show.
 */
import type { Friend, FriendPreviewShare, FriendShare, FriendShareMode, User } from '@orbit/core';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { allPeople } from '../../db/rows';
import { db } from '../../db/schema';
import { CLOSENESS_WORDS, markSharedPrivate, previewShares } from '../../engine/friends';
import { keepAnswer, lastAnswer } from '../../lib/lastAnswer';
import { useLastAnswer } from '../../lib/useLastAnswer';
import { Avatar, Button, Chip, Input, LinkedInMark } from '../../ui';
import { Bars } from '../../ui/table';
import { ANY_CLOSENESS, type Closeness, ClosenessRange, isNarrowed, rangeText } from './ClosenessRange';

const TAP = 'pointer-coarse:min-h-11';

/** A row whose person this browser has not pulled yet cannot be hidden from here. */
const NOT_HERE = 'Orbit is still bringing that person to this device. Try again in a moment.';

/** How many rows the panel reads at a time. */
export const PREVIEW_PAGE = 50;

/** How long the panel waits after the last key, or the last move of the range, before it asks the server. */
const SEARCH_WAIT_MS = 250;

/** What the panel says about the rows: who sees how many people, and what of each (read out, not drawn). */
export function previewSummary(who: string, mode: FriendShareMode, total: number): string {
  if (mode === 'none' || total === 0) return `${who} sees none of your people.`;
  return `${who} sees ${total} ${total === 1 ? 'person' : 'people'}: name, title, company, school and how well you know them. Nothing else.`;
}

/** The search box's filler: how many people the friend sees, the number written as people read it. */
export function previewPlaceholder(who: string, total: number): string {
  return `Search the ${total.toLocaleString('en-US')} ${total === 1 ? 'person' : 'people'} ${who} sees`;
}

/** What the server is asked for: the words, and the range when it is not all of 0 to 100. */
const askFor = (q: string, range: Closeness) => ({
  ...(q ? { q } : {}),
  ...(isNarrowed(range) ? { minScore: range[0], maxScore: range[1] } : {}),
});

/** Nobody matches: the words, the range, or both, said back. */
export function previewNone(who: string, q: string, range: Closeness): string {
  const at = isNarrowed(range) ? `closeness ${rangeText(range)}` : '';
  if (!q) return `No one ${who} sees has ${at}.`;
  return `No one ${who} sees matches “${q}”${at ? ` with ${at}` : ''}.`;
}

/** Closeness 1 to 3 as bars out of four: knows is two, knows well three, close all four. */
const BAR_LEVEL: Record<FriendShare['closeness'], number> = { 1: 2, 2: 3, 3: 4 };

export function SharePreview({
  mode,
  shares,
  total,
  friendFirst,
  scores,
  onHide,
}: {
  mode: FriendShareMode;
  shares: FriendPreviewShare[];
  total: number;
  friendFirst?: string;
  /** each row's 0 to 100 score beside its bars, while the closeness range is what is being narrowed */
  scores?: boolean;
  /** keep one person out of what friends see */
  onHide?: (s: FriendShare) => void;
}) {
  return (
    <div data-testid="share-preview">
      {/* the count and what of each person a friend sees: the search box says the count, so this is read out only */}
      <p className="sr-only" data-testid="share-preview-summary" aria-live="polite">
        {previewSummary(friendFirst ?? 'A friend', mode, total)}
      </p>
      {shares.length > 0 && (
        <ul className="divide-y divide-line-2">
          {shares.map((s) => {
            const line = [s.title, s.company, s.school].filter(Boolean).join(' · ');
            const word = CLOSENESS_WORDS[s.closeness];
            return (
              <li
                key={s.personId}
                className="py-2.5 flex items-center gap-3 min-w-0"
                data-testid="share-preview-row"
              >
                <Avatar name={s.displayName} id={s.personId} size={32} />
                <div className="min-w-0 flex-1">
                  {/* the name, and the LinkedIn mark a clear gap after it, both centred on one line */}
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate text-[13.5px] font-medium text-ink">{s.displayName}</span>
                    {s.linkedinSlug && (
                      <LinkedInMark
                        url={`https://www.linkedin.com/in/${s.linkedinSlug}`}
                        name={s.displayName}
                        testId="share-preview-linkedin"
                      />
                    )}
                  </div>
                  {line && (
                    <div className="truncate text-[12.5px] text-ink-3" title={line}>
                      {line}
                    </div>
                  )}
                </div>
                {s.isAlumni && <Chip>Alum</Chip>}
                {scores && s.score !== undefined && (
                  <span
                    className="shrink-0 text-[12.5px] tabular-nums text-ink-3"
                    data-testid="share-preview-score"
                  >
                    {s.score}
                  </span>
                )}
                <Bars
                  level={BAR_LEVEL[s.closeness]}
                  label={`How well you know them: ${word}`}
                  testId="share-preview-closeness"
                />
                {onHide && (
                  <button
                    type="button"
                    className={`shrink-0 w-10 text-right text-[12.5px] text-ink-3 hover:text-ink hover:underline underline-offset-2 ${TAP}`}
                    onClick={() => onHide(s)}
                    aria-label={`Hide ${s.displayName} from friends`}
                    data-testid="share-preview-hide"
                  >
                    Hide
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** What the panel shows: a page of the people, how many match, where the next page starts, and how many in all. */
type Seen = {
  mode: FriendShareMode;
  shares: FriendPreviewShare[];
  total: number;
  next: string | null;
  all: number;
};

/** The list without one person, who was just hidden from friends. */
const without = (cur: Seen, personId: string): Seen => ({
  ...cur,
  shares: cur.shares.filter((x) => x.personId !== personId),
  total: Math.max(0, cur.total - 1),
  all: Math.max(0, cur.all - 1),
});

/**
 * The preview for one friend, read from the server a page at a time: what the student shares with that friend alone
 * (their own setting for that friendship).
 */
export function FriendSharePreview({ user, friend }: { user: User; friend: Friend }) {
  // what is typed, and what the server was last asked for (a moment after the last key)
  const [typed, setTyped] = useState('');
  const [range, setRange] = useState<Closeness>(ANY_CLOSENESS);
  const [asked, setAsked] = useState<{ q: string; range: Closeness }>({ q: '', range: ANY_CLOSENESS });
  // The panel opens with what it showed last time (the student's own people, as this friend sees them) and reads it
  // again behind. Only the whole list is kept: an answer to typed words or a narrowed range is not. `all` is everyone
  // the friend sees, whatever the search: the number the search box says.
  const mine = `${user.id}:${friend.friendshipId}`;
  const whole = !asked.q && !isNarrowed(asked.range);
  const wholeKey = `friends:sees:${mine}`;
  const [kept, setKept, fresh] = useLastAnswer<Seen>(whole ? wholeKey : undefined, { within: mine });
  const state = kept;
  const all = kept?.all ?? 0;
  const [failed, setFailed] = useState<string>();
  const [more, setMore] = useState(false);
  const ask = useRef(0);
  // the people kept out of what friends see: read once when the panel opens, then kept in step with Hide and Show
  const [hidden, setHidden] = useState<{ id: string; name: string }[]>([]);
  const first = friend.name.split(' ')[0]!;
  useEffect(() => {
    const t = setTimeout(() => {
      const q = typed.trim();
      // the same question again (a space typed, a handle put back) is not asked twice
      setAsked((cur) =>
        cur.q === q && cur.range[0] === range[0] && cur.range[1] === range[1] ? cur : { q, range },
      );
    }, SEARCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [typed, range]);
  useEffect(() => {
    let live = true;
    const n = ++ask.current;
    setFailed(undefined);
    void previewShares(user, friend.friendshipId, {
      limit: PREVIEW_PAGE,
      ...askFor(asked.q, asked.range),
    }).then((r) => {
      // only the answer to the latest question lands: an earlier one that comes back late is dropped
      if (!live || n !== ask.current) return;
      if (!r.ok) return setFailed(r.message);
      setKept({
        mode: r.value.mode,
        shares: r.value.shares,
        total: r.value.total,
        next: r.value.nextCursor ?? null,
        all: whole ? r.value.total : all,
      });
    });
    return () => {
      live = false;
    };
  }, [user.id, friend.friendshipId, asked]);
  useEffect(() => {
    let live = true;
    setTyped('');
    setRange(ANY_CLOSENESS);
    // the same empty question is not a new one: the list is not asked for a second time as the panel opens
    setAsked((cur) => (!cur.q && !isNarrowed(cur.range) ? cur : { q: '', range: ANY_CLOSENESS }));
    void allPeople(user.id)
      .then((all) => all.filter((p) => !!p.private))
      .then((rows) => {
        if (live) setHidden(rows.map((p) => ({ id: p.id, name: p.displayName })));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [user.id, friend.friendshipId]);
  if (failed && !state)
    return (
      <p className="text-[13px] text-bad" data-testid="share-preview-failed">
        {failed}
      </p>
    );
  if (!state)
    return (
      <p className="text-[13px] text-ink-3" data-testid="share-preview-loading">
        Reading what {first} sees…
      </p>
    );
  const loadMore = async () => {
    // the next page is asked for from the server's own answer, never from the one kept from last time
    if (!state.next || more || !fresh) return;
    setMore(true);
    const n = ask.current;
    const r = await previewShares(user, friend.friendshipId, {
      limit: PREVIEW_PAGE,
      cursor: state.next,
      ...askFor(asked.q, asked.range),
    });
    setMore(false);
    if (n !== ask.current) return;
    if (!r.ok) return setFailed(r.message);
    setKept((cur) =>
      cur
        ? {
            ...cur,
            shares: [
              ...cur.shares,
              ...r.value.shares.filter((s) => !cur.shares.some((x) => x.personId === s.personId)),
            ],
            next: r.value.nextCursor ?? null,
          }
        : cur,
    );
  };
  const hide = async (s: FriendShare) => {
    // the row goes at once; the server drops it from every friend's view when the change lands
    if (!(await markSharedPrivate(user, s.personId, true))) return setFailed(NOT_HERE);
    setKept((cur) => cur && without(cur, s.personId));
    // hidden from inside a search: the whole list kept for when the search is cleared loses them too
    const last = whole ? undefined : lastAnswer<Seen>(wholeKey);
    if (last) keepAnswer(wholeKey, without(last, s.personId));
    setHidden((h) => [...h.filter((x) => x.id !== s.personId), { id: s.personId, name: s.displayName }]);
  };
  const show = async (id: string) => {
    if (!(await markSharedPrivate(user, id, false))) return;
    setHidden((h) => h.filter((x) => x.id !== id));
  };
  const narrowed = isNarrowed(asked.range);
  const searching = !!asked.q || narrowed;
  return (
    <div className="space-y-3">
      {state.mode !== 'none' && all > 0 && (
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
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={previewPlaceholder(first, all)}
            aria-label={`Search the people ${first} sees`}
            className="pl-9"
            data-testid="share-preview-search"
          />
        </div>
      )}
      {state.mode !== 'none' && all > 0 && <ClosenessRange value={range} onChange={setRange} />}
      {(narrowed || (searching && state.shares.length > 0)) && (
        <div className="flex items-center justify-between gap-3 text-[12.5px] text-ink-3">
          <span aria-live="polite" data-testid="share-preview-count">
            {state.total > 0 &&
              `${state.total.toLocaleString('en-US')} ${state.total === 1 ? 'person' : 'people'}`}
          </span>
          {narrowed && (
            <button
              type="button"
              className={`shrink-0 text-ink-2 hover:text-ink hover:underline underline-offset-2 ${TAP}`}
              onClick={() => setRange(ANY_CLOSENESS)}
              data-testid="closeness-reset"
            >
              Any closeness
            </button>
          )}
        </div>
      )}
      {failed && (
        <p className="text-[13px] text-bad" data-testid="share-preview-failed">
          {failed}
        </p>
      )}
      {(state.mode === 'none' || all === 0) && (
        <p className="text-[13px] text-ink-2">{previewSummary(first, state.mode, 0)}</p>
      )}
      {searching && state.shares.length === 0 && (
        <p className="text-[13px] text-ink-3 py-2" data-testid="share-preview-none">
          {previewNone(first, asked.q, asked.range)}
        </p>
      )}
      <SharePreview
        mode={state.mode}
        shares={state.shares}
        total={state.total}
        friendFirst={first}
        scores={narrowed}
        onHide={(s) => void hide(s)}
      />
      {state.next && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void loadMore()}
          loading={more}
          data-testid="share-preview-more"
        >
          Show more
        </Button>
      )}
      {hidden.length > 0 && !searching && (
        <div className="pt-3 border-t border-line-2" data-testid="share-preview-hidden">
          <div className="text-[12.5px] text-ink-3 mb-1">Hidden from friends</div>
          <ul className="text-[13px]">
            {hidden.map((p) => (
              <li key={p.id} className="py-1 flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <button
                  type="button"
                  className={`shrink-0 text-[12.5px] text-ink-2 hover:text-ink hover:underline underline-offset-2 ${TAP}`}
                  onClick={() => void show(p.id)}
                  aria-label={`Show ${p.name} to friends again`}
                  data-testid="share-preview-show"
                >
                  Show
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
