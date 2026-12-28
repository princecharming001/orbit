import type { CalendarEvent, ChatStage, CoffeeChat, Person, Suggestion, TargetCompany } from '@orbit/core';
import {
  ACTIVE_STAGES,
  CLOSED_STAGES,
  isKnownContact,
  isRecruiter,
  keptOutOfSuggestions,
  normalizeCompany,
  STAGE_HELP,
  STAGE_LABELS,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, EyeOff, Info, MessagesSquare, RefreshCw, Search, SearchX, Trash2, Users } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AddPersonButton, AddPersonDialog } from '../components/AddPerson';
import { StepDrawers, useWriteHere } from '../components/DraftDrawer';
import { LinkedInImportButton } from '../components/LinkedInImport';
import { boardColumns, columnOf } from '../components/people/boardColumns';
import { CompaniesView, type CompanySort, companiesSummary } from '../components/people/CompaniesView';
import { ListFilters } from '../components/people/ListFilters';
import { PeopleList, SelectionBar } from '../components/people/PeopleList';
import { BoardSkeleton, type ChatRow, PipelineBoard } from '../components/people/PipelineBoard';
import { QUIET_DAYS, STAGE_COLOR, useNarrow, wentQuiet } from '../components/people/shared';
import { useChatMove } from '../components/people/useChatMove';
import { useMarquee } from '../components/people/useMarquee';
import { type PeopleFilter, type PeopleView, peopleFilterOf, peopleViewOf } from '../components/people/view';
import { CheckNowButton, RepliesChecked, useReplyCheck } from '../components/RepliesChecked';
import { loadSchoolIndex } from '../data/schoolMatch';
import { eventsFrom, pendingSuggestions } from '../db/reads';
import { usePeople } from '../db/rows';
import { db } from '../db/schema';
import { schoolLink } from '../engine/alumni';
import { batchReach, createBatch, leftOutLine, linkedInBatchReady } from '../engine/batch';
import { generateBrief } from '../engine/brief';
import { contactsFrom, talkedSets } from '../engine/contact';
import {
  applyTableFilters,
  FIRST_SORT,
  TABLE_DIMS,
  type TableFacts,
  type TableFilters,
  type TableSort,
  tableFacts,
  tableOrder,
} from '../engine/peopleTable';
import { oneCardEach } from '../engine/pipelineAdd';
import { filterCounts, filterPeople, matchesQuery } from '../engine/search';
import { waitingOnYou } from '../engine/waitingOn';
import { useSession } from '../state/session';
import { useViewState } from '../state/viewState';
import {
  Button,
  ButtonLink,
  cx,
  EmptyState,
  Select,
  Skeleton,
  SkeletonRows,
  StateCard,
  useToast,
} from '../ui';
import { IconButton } from '../ui/IconButton';
import { RowMenu, type RowMenuItem } from '../ui/RowMenu';
import { useSteady } from '../ui/useSteady';

const STAGE_ORDER = [...ACTIVE_STAGES, ...CLOSED_STAGES];
/** How many people the list draws at once; "Show more" adds as many again. */
const PAGE = 100;

/** The filter's numbers as each student's page last showed them, for the moment the next visit is still reading. */
const lastCounts = new Map<string, Record<PeopleFilter, number>>();

const NOBODY: Person[] = [];
const NOBODY_BY_ID: ReadonlyMap<string, Person> = new Map();
const NO_CHATS: CoffeeChat[] = [];
const NO_CARDS: Suggestion[] = [];
const NO_MEETINGS: CalendarEvent[] = [];
const NO_TARGETS: TargetCompany[] = [];

const VIEWS: { value: PeopleView; label: string }[] = [
  { value: 'board', label: 'Board' },
  { value: 'list', label: 'List' },
  { value: 'companies', label: 'Companies' },
];

/**
 * Everyone in the student's orbit and where each chat stands, on one page: the board (a column per stage), the list
 * (everyone, with or without a chat) and the companies. One search and one filter serve all three, and the address
 * keeps the view and the filter (`?view=list&f=quiet`), so the chat and old links can open the page on either.
 */
export function People() {
  const { userId, user } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  // The router hands a functional update the params of the last render, so a filter picked right after a tab click
  // would write the old view back. Changes build on the newest params: the ones last written, until the address moves.
  const seenParams = useRef(params);
  const latestParams = useRef(params);
  if (seenParams.current !== params) seenParams.current = latestParams.current = params;
  const filter = peopleFilterOf(params);
  // the school list, so "UC Berkeley" in a headline and the student's "University of California, Berkeley" match. Only
  // "Your school" reads it: asked for on every visit, it was a large download on the first one and the whole page
  // drawn a second time on each
  const bySchool = filter === 'alumni';
  const [schoolsReady, setSchoolsReady] = useState(false);
  useEffect(() => {
    if (!bySchool) return;
    let live = true;
    void loadSchoolIndex()
      .catch(() => undefined)
      .then(() => live && setSchoolsReady(true));
    return () => {
      live = false;
    };
  }, [bySchool]);
  // what the student typed and chose here is kept while they are away (state/viewState): opening someone and coming
  // back shows the same search, the same order and the same length of list
  const [q, setQ] = useViewState(`people:q:${userId ?? ''}`, '');
  const [showClosed, setShowClosed] = useViewState(`people:closed:${userId ?? ''}`, false);
  // the list: which column it is in order of (what needs the student first), and what its five filters keep
  const [sort, setSort] = useViewState<TableSort>(`people:order:${userId ?? ''}`, FIRST_SORT);
  const [dims, setDims] = useViewState<TableFilters>(`people:dims:${userId ?? ''}`, {});
  const [companySort, setCompanySort] = useViewState<CompanySort>(
    `people:companies:${userId ?? ''}`,
    'people',
  );
  const [limit, setLimit] = useViewState(`people:limit:${userId ?? ''}`, PAGE);
  // "Add a person" is in the header or in the empty page, and the page changes from one to the other the moment it knows
  // there is no one yet: the dialog is the page's own, so one opened just before that stays open
  const [adding, setAdding] = useState(false);
  const openAdd = () => setAdding(true);
  // the legend of the stages, open on the student's say (it is a block under the controls, not part of their row)
  const [stagesOpen, setStagesOpen] = useState(false);
  // from memory (db/rows.ts): coming back to the page reads nothing, and a photo arriving draws no list again
  const everyone = usePeople(userId ?? undefined);
  const byId = everyone?.byId ?? NOBODY_BY_ID;
  const chatRows = useLiveQuery(
    () => (userId ? db.chats.where('userId').equals(userId).toArray() : []),
    [userId],
  );
  const chats = chatRows ?? NO_CHATS;
  // still reading: the page shows its shape (rows or the board), never "No one here yet"
  const loading = everyone === undefined || chatRows === undefined;
  // nobody is counted or put in order until the chats are read too: the people come from memory at once and the chats
  // a moment later, and everything worked out from both was worked out twice on every visit
  const people = (loading ? undefined : everyone?.list) ?? NOBODY;
  // the board opens by default, but with no chat yet it would be empty: a plain /people then shows the list of
  // everyone, so a student who just imported their connections sees them. Derived, never written to the address, so
  // adding a first person (which moves on to their page) is never pulled back here.
  const view: PeopleView = params.get('view')
    ? peopleViewOf(params)
    : chatRows && people.length > 0 && !chats.some((c) => !c.archivedAt)
      ? 'list'
      : 'board';
  const cards = useLiveQuery(() => (userId ? pendingSuggestions(userId) : []), [userId]);
  const suggestions = cards ?? NO_CARDS;
  // who wrote last and has no answer yet: the one rule the chat and the greeting go by too (engine/waitingOn)
  const waitingRows = useLiveQuery(
    async () =>
      userId ? (await waitingOnYou(userId, new Date(), { limit: 1000 })).map((w) => w.personId) : [],
    [userId],
  );
  const waiting = useMemo(() => new Set(waitingRows), [waitingRows]);
  // booked chats still ahead, so a Scheduled card says when, not how long it has sat there
  const meetingRows = useLiveQuery(async () => {
    if (!userId) return [];
    const now = Date.now();
    // one under way may have begun a while ago: nothing that started two months back is still ahead
    return (await eventsFrom(userId, new Date(now - 60 * 86_400_000))).filter(
      (e) => e.status !== 'cancelled' && new Date(e.endAt).getTime() > now,
    );
  }, [userId]);
  const meetings = meetingRows ?? NO_MEETINGS;
  const tcs =
    useLiveQuery(
      () => (userId ? db.targetCompanies.where('userId').equals(userId).toArray() : []),
      [userId],
    ) ?? NO_TARGETS;
  const meetingFor = (chat: CoffeeChat) =>
    meetings
      .filter((e) => e.chatId === chat.id || e.attendeePersonIds.includes(chat.personId))
      .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  // matched on the normalized name: a target typed as "McKinsey" covers "McKinsey & Company"
  const targetNames = useMemo(
    () => new Set(tcs.flatMap((t) => [normalizeCompany(t.nameRaw), t.nameRaw.toLowerCase()])),
    [tcs],
  );
  const isTarget = (p: Person) =>
    targetNames.has(normalizeCompany(p.currentOrganizationRaw)) ||
    targetNames.has((p.currentOrganizationRaw ?? '').toLowerCase());
  // a person's chat: the one touched last, when there is more than one
  const chatByPerson = useMemo(() => {
    const m = new Map<string, CoffeeChat>();
    for (const c of chats) {
      const cur = m.get(c.personId);
      if (!cur || c.updatedAt > cur.updatedAt) m.set(c.personId, c);
    }
    return m;
  }, [chats]);
  const { move, moveMany, remove, removeMany, setTime, dialogs } = useChatMove({ byId, meetingFor });
  // the rows are drawn again only when their own person, chat or card changes, so what they are given stays the same
  const moveRow = useSteady(move);
  const chatFor = useCallback((id: string) => chatByPerson.get(id), [chatByPerson]);
  const [narrow, rootRef] = useNarrow();
  // a chat's next step: the first card about the chat, or about its person with no chat named
  const nextSteps = useMemo(() => {
    const byChat = new Map<string, number>();
    const byPerson = new Map<string, number>();
    suggestions.forEach((s, i) => {
      if (s.chatId) {
        if (!byChat.has(s.chatId)) byChat.set(s.chatId, i);
      } else if (s.personId && !byPerson.has(s.personId)) byPerson.set(s.personId, i);
    });
    return (chatId: string, personId: string) => {
      const i = Math.min(byChat.get(chatId) ?? Infinity, byPerson.get(personId) ?? Infinity);
      return Number.isFinite(i) ? suggestions[i] : undefined;
    };
  }, [suggestions]);
  const nextFor = nextSteps;
  // who the student has talked to, from rows this page already holds (plan 48)
  const { talked, notTalked } = useMemo(() => talkedSets(contactsFrom(people, chats)), [people, chats]);
  // typing stays instant: the box shows every key at once, and the board and the list catch up when React has a moment
  const searched = useDeferredValue(q);
  const s = searched.trim().toLowerCase();
  // the board and the companies: one row per chat, the newest activity first
  const rows: ChatRow[] = useMemo(
    () =>
      oneCardEach(chats)
        .map((c) => ({ chat: c, person: byId.get(c.personId) }))
        .filter(
          (r): r is ChatRow =>
            !!r.person &&
            r.person.isHuman &&
            (filter === 'hidden' ? !!r.person.hiddenAt : !keptOutOfSuggestions(r.person)),
        )
        .filter((r) => matchesQuery(r.person, searched))
        .filter((r) =>
          filter === 'alumni'
            ? !!schoolLink(r.person, user)
            : filter === 'strong'
              ? r.person.strength >= 0.6
              : filter === 'targets'
                ? isTarget(r.person)
                : filter === 'recruiters'
                  ? r.person.relationshipType === 'recruiter' ||
                    isRecruiter(r.person.currentTitle ?? r.person.headline ?? undefined)
                  : filter === 'quiet'
                    ? wentQuiet(r.chat)
                    : filter === 'talked'
                      ? talked.has(r.person.id)
                      : filter === 'not_talked'
                        ? notTalked.has(r.person.id)
                        : true,
        )
        .sort((a, b) => b.chat.updatedAt.localeCompare(a.chat.updatedAt)),
    [chats, byId, filter, searched, user, targetNames, schoolsReady, talked, notTalked],
  );
  // a cold pitch's card stays off the board (core text/coldPitch.ts)
  const visibleChats = chats.filter(
    (c) => byId.get(c.personId) && !keptOutOfSuggestions(byId.get(c.personId)),
  );
  const hiddenCount = useMemo(() => people.reduce((n, p) => n + (p.hiddenAt ? 1 : 0), 0), [people]);
  // the list holds people the student really knows: named, with history both ways or a chat; a brand's account, a
  // newsletter or someone who only ever wrote in is left out
  const chatted = useMemo(() => new Set(chats.map((c) => c.personId)), [chats]);
  const known = useMemo(
    () => people.filter((p) => isKnownContact(p, { hasChat: chatted.has(p.id) })),
    [people, chatted],
  );
  const total = known.length;
  // nobody yet (and nobody hidden): the page is the empty state alone, with no views, filters or sort to pick from
  const nobody = !loading && total === 0 && hiddenCount === 0;
  // the list: everyone, with or without a chat; "With a chat" leaves out closed chats unless they are shown. Only the
  // list view reads it: the board and the companies do not put everyone in order to show none of them. It waits for
  // the cards, the meetings and the messages too: its order is by what needs the student, and must not jump
  const listed = view === 'list';
  const listReading = listed && (!cards || !meetingRows || !waitingRows);
  const pool = !listed || listReading ? NOBODY : filter === 'hidden' ? people : known;
  const facts = useMemo(() => {
    const now = new Date();
    // the first meeting ahead with each person
    const meets = new Map<string, string>();
    const chatPerson = new Map(chats.map((c) => [c.id, c.personId]));
    for (const e of meetings)
      for (const id of new Set([...e.attendeePersonIds, chatPerson.get(e.chatId ?? '')]))
        if (id && !(meets.get(id)! <= e.startAt)) meets.set(id, e.startAt);
    return new Map<string, TableFacts>(
      pool.map((p) => {
        const chat = chatByPerson.get(p.id);
        return [
          p.id,
          tableFacts(p, {
            chat,
            next: nextSteps(chat?.id ?? '', p.id),
            meetingAt: meets.get(p.id),
            waiting: waiting.has(p.id),
            now,
          }),
        ];
      }),
    );
  }, [pool, chats, chatByPerson, meetings, nextSteps, waiting]);
  const matched = useMemo(() => {
    if (!pool.length) return NOBODY;
    return filterPeople(pool, {
      query: searched,
      filter,
      activeChat: new Set(
        chats.filter((c) => (showClosed ? true : !CLOSED_STAGES.includes(c.stage))).map((c) => c.personId),
      ),
      targetNames,
      quiet: new Set(chats.filter((c) => wentQuiet(c)).map((c) => c.personId)),
      talked,
      notTalked,
      by: tableOrder(facts, sort),
      // a column the student chose is the order, whatever they typed
      bestFirst: sort.key === FIRST_SORT.key && !sort.flip,
    });
  }, [pool, facts, chats, searched, filter, sort, showClosed, targetNames, talked, notTalked]);
  const { rows: list, options } = useMemo(
    () => applyTableFilters(matched, facts, dims),
    [matched, facts, dims],
  );
  const narrowed = TABLE_DIMS.some((d) => dims[d]?.length);
  const clearAll = () => {
    setDims({});
    setQ('');
    setLimit(PAGE);
    if (filter !== 'all') setFilter('all');
  };
  // every choice of the filter says how many people it holds (audit PL-37)
  const counted = useMemo(
    () =>
      filterCounts(known, people, {
        activeChat: new Set(
          chats.filter((c) => (showClosed ? true : !CLOSED_STAGES.includes(c.stage))).map((c) => c.personId),
        ),
        targetNames,
        quiet: new Set(chats.filter((c) => wentQuiet(c)).map((c) => c.personId)),
        talked,
        notTalked,
      }),
    [people, known, chats, showClosed, targetNames, talked, notTalked],
  );
  // while the page is still reading, the numbers it showed last (none on the first visit), never a row of zeros
  if (!loading && userId) lastCounts.set(userId, counted);
  const counts = loading ? lastCounts.get(userId ?? '') : counted;
  const howMany = (f: PeopleFilter) => (counts ? ` (${counts[f]})` : '');
  // plan 38: pick many people and write to them all from Send to many
  // kept while the student is away (state/viewState): a profile opened part way through costs no picks
  const [selecting, setSelecting] = useViewState(`people:selecting:${userId ?? ''}`, false);
  const [selected, setSelected] = useViewState<Set<string>>(`people:selected:${userId ?? ''}`, new Set());
  // "Start a chat" on a row: the first message opens over the list
  const { write: writeHere } = useWriteHere(user);
  const startChat = useSteady((id: string) => void writeHere(id));
  // the people shown first, in the list's order, then the picks a search or a filter is hiding: every pick is counted
  const shownIds = useMemo(() => new Set(list.map((p) => p.id)), [list]);
  const pickedIds = () => [
    ...list.map((p) => p.id).filter((id) => selected.has(id)),
    ...[...selected].filter((id) => !shownIds.has(id)),
  ];
  const shownList = useMemo(() => list.slice(0, limit), [list, limit]);
  const hiddenPicks = [...selected].filter((id) => !shownIds.has(id)).length;
  // the board: cards picked by dragging a box over them, or with Shift and a click (kept while a person is open)
  const [boardPicks, setBoardPicks] = useViewState<ReadonlySet<string>>(
    `people:board-picked:${userId ?? ''}`,
    new Set(),
  );
  const onBoard = view === 'board';
  const boardPicked = useMemo(
    () =>
      onBoard
        ? rows.filter(
            (r) => boardPicks.has(r.chat.id) && (showClosed || !CLOSED_STAGES.includes(r.chat.stage)),
          )
        : [],
    [onBoard, rows, boardPicks, showClosed],
  );
  // only what is on the board counts: a card a filter or another device took away is not picked unseen
  const boardPickIds = useMemo(() => new Set(boardPicked.map((r) => r.chat.id)), [boardPicked]);
  useMarquee({ root: rootRef, on: onBoard && !loading, selected: boardPickIds, onChange: setBoardPicks });
  // who among the picks can get a message from Send to many, and why the rest cannot: said here before the page opens
  const [reach, setReach] = useState<{ ready: number; line?: string }>();
  const linkedInReady = useRef<Promise<boolean>>(undefined);
  const chatsKey = chats.map((c) => `${c.id}:${c.stage}:${c.updatedAt}`).join('|');
  const askFor = !onBoard && selecting ? [...selected] : [];
  const pickKey = [...askFor].sort().join(',');
  useEffect(() => {
    if (!user || !askFor.length) return setReach(undefined);
    let live = true;
    const t = setTimeout(() => {
      linkedInReady.current ??= linkedInBatchReady(user).catch(() => false);
      void linkedInReady.current
        .then((linkedIn) => batchReach(user, askFor, new Date(), { linkedIn }))
        .then((r) => live && setReach({ ready: r.ready, line: leftOutLine([...r.states.values()]) }))
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pickKey, userId, chatsKey]);
  const reachNote =
    reach?.ready === 0 ? `Nobody here can get a message now. ${reach.line ?? ''}`.trim() : reach?.line;
  const writeToSelected = async (ids = pickedIds()) => {
    if (!user || !ids.length) return;
    linkedInReady.current ??= linkedInBatchReady(user).catch(() => false);
    const r = await batchReach(user, ids, new Date(), { linkedIn: await linkedInReady.current });
    // nobody can get a message: stay here, and the bar says who is left out and why
    if (!r.ready) return setReach({ ready: 0, line: leftOutLine([...r.states.values()]) });
    const b = await createBatch(user, ids);
    // the picks became the batch: the list is back to a plain list for the next visit
    setSelecting(false);
    setSelected(new Set());
    setBoardPicks(new Set());
    nav(`/send?batch=${b.id}`);
  };
  // a new filter is a new list: the picks of the last one do not carry over unseen
  const lastFilter = useRef(filter);
  useEffect(() => {
    if (lastFilter.current === filter) return;
    lastFilter.current = filter;
    setSelected(new Set());
    setBoardPicks(new Set());
  }, [filter]);
  const updateParams = (change: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(latestParams.current);
    change(next);
    latestParams.current = next;
    setParams(next, { replace: true });
  };
  const setView = (v: PeopleView) => updateParams((p) => p.set('view', v));
  const setFilter = (f: PeopleFilter) =>
    updateParams((p) => {
      p.delete('quiet');
      if (f === 'all') p.delete('f');
      else p.set('f', f);
    });
  const stages = showClosed ? STAGE_ORDER : ACTIVE_STAGES;
  // Check now builds today's cards again from what it read (the cards show in Drafts, so the toast says it is done)
  const rebuildToday = async () => {
    if (!user) return;
    await generateBrief(user, 'daily')
      .then(() => toast.push({ text: 'Updated from your latest email, calendar and notes.' }))
      .catch(() => undefined);
  };
  const filtering = !!s || filter !== 'all';
  const listFiltering = filtering || narrowed;
  const boardRows = rows.filter((r) => stages.includes(r.chat.stage));
  // the board folds a few stages into the column beside them (Warming up into To contact, and so on)
  const legendStages = boardColumns(STAGE_ORDER);
  // Companies follows Show closed like the board: a chat that ended is out of it until the switch is on
  const companyRows = showClosed ? rows : rows.filter((r) => !CLOSED_STAGES.includes(r.chat.stage));
  const count = (n: number, one: string, many: string) =>
    `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
  const subtitle =
    view === 'list' ? (
      filter === 'hidden' ? (
        list.length ? (
          `${list.length.toLocaleString('en-US')} hidden`
        ) : (
          'Nobody is hidden'
        )
      ) : listFiltering ? (
        count(list.length, 'person', 'people')
      ) : (
        total.toLocaleString('en-US')
      )
    ) : view === 'companies' ? (
      companiesSummary(companyRows)
    ) : (
      // with Gmail or LinkedIn connected Orbit reads replies and meetings itself, every few minutes while the
      // app is open; without them the student moves chats along
      // when Orbit looked, and Check now, are here and nowhere else (PL-36); Check now also builds today's cards
      // again from the latest email, calendar and notes, which Drafts shows
      <RepliesChecked
        checkNow={false}
        onChecked={rebuildToday}
        fallback="Orbit cannot see your inbox: move a card when someone replies."
      />
    );
  const reading = loading || listReading;
  const canSelect = view === 'list' && (reading ? !!everyone?.list.length : total > 0);
  return (
    <div ref={rootRef}>
      <header className="mb-5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <h1 className="text-[26px] sm:text-[30px] font-medium tracking-[-0.025em] leading-[1.2]">People</h1>
        {!nobody && (
          // beside the title; on a phone under it and the buttons, one line high in every view
          <span
            className="flex min-h-6 items-center text-[14px] text-ink-3 max-sm:order-last max-sm:w-full sm:mt-1.5 sm:text-[17px]"
            data-testid="people-count"
          >
            {reading ? <Skeleton className="h-3 w-16" /> : subtitle}
          </span>
        )}
        {!nobody && (
          <span className="ml-auto flex items-center gap-2">
            {/* while the chats are still read nobody is counted yet: the button is there if anyone is */}
            {canSelect && selecting && (
              <Button
                variant="glass"
                className="h-10! text-[15px]!"
                onClick={() => {
                  setSelecting(false);
                  setSelected(new Set());
                }}
                data-testid="people-select"
              >
                Done
              </Button>
            )}
            <AddPersonButton variant="glass" className="h-10! px-[18px]! text-[15px]!" onPress={openAdd} />
            {/* reads Gmail, the calendar and LinkedIn again, then builds today's cards again (Drafts shows them) */}
            {view === 'board' ? (
              <CheckNowButton onChecked={rebuildToday} />
            ) : (
              <PeopleMore
                onChecked={rebuildToday}
                items={[
                  ...(canSelect && !selecting
                    ? [
                        {
                          label: 'Select people',
                          testId: 'people-select',
                          onSelect: () => {
                            setSelecting(true);
                            setSelected(new Set());
                          },
                        },
                      ]
                    : []),
                  // only where it changes something: the companies' chats, and the list of people with a chat
                  // (Everyone lists a closed chat's person either way)
                  ...(view === 'companies' || filter === 'chats'
                    ? [
                        {
                          label: 'Show closed chats',
                          testId: 'show-closed',
                          checked: showClosed,
                          onSelect: () => setShowClosed(!showClosed),
                        },
                      ]
                    : []),
                ]}
              />
            )}
          </span>
        )}
      </header>
      <div className={cx('mb-[18px] flex flex-wrap items-center gap-x-4 gap-y-2', nobody && 'hidden')}>
        <div
          className="inline-flex items-center rounded-full bg-[#f1f0ee] p-[3px]"
          role="tablist"
          aria-label="How to show your people"
        >
          {VIEWS.map((v) => (
            <button
              key={v.value}
              type="button"
              role="tab"
              aria-selected={view === v.value}
              onClick={() => setView(v.value)}
              className={cx(
                'h-9 px-[17px] rounded-full text-[15px] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                view === v.value
                  ? 'bg-canvas font-medium text-ink shadow-[0_0_0_1px_rgba(0,0,0,0.05),0_1px_3px_rgba(0,0,0,0.08)]'
                  : 'text-ink-2 hover:text-ink',
              )}
              data-testid={`people-view-${v.value}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        {view === 'board' && (
          // beside the view switch; what it opens is a block under the whole row, so opening it never moves the
          // search and the filters onto another row (audit PP-26)
          <button
            type="button"
            aria-expanded={stagesOpen}
            aria-controls="stage-legend"
            aria-label="What these mean"
            title="What these mean"
            onClick={() => setStagesOpen((v) => !v)}
            className={cx(
              'cursor-pointer h-9 w-9 rounded-full inline-flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
              stagesOpen ? 'bg-canvas-2 text-ink' : 'text-ink-3 hover:text-ink hover:bg-canvas-2',
            )}
            data-testid="stage-legend-toggle"
          >
            <Info size={16} aria-hidden />
          </button>
        )}
        {/* views, then search and filters on the same line: one row of controls above the people */}
        <div
          className="flex min-h-[42px] flex-wrap items-center gap-2 max-sm:w-full @[44rem]:ml-auto"
          data-testid="people-filters"
        >
          {view !== 'list' && (
            <SearchToggle
              value={q}
              onChange={(v) => {
                setQ(v);
                setLimit(PAGE);
              }}
            />
          )}
          <Select
            className={PLAIN_SELECT}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value as PeopleFilter);
              setLimit(PAGE);
            }}
            aria-label="Filter people"
            data-testid="people-filter"
          >
            <option value="all">Everyone{howMany('all')}</option>
            <option value="alumni">Your school{howMany('alumni')}</option>
            <option value="strong">Close ties{howMany('strong')}</option>
            <option value="chats">With a chat{howMany('chats')}</option>
            <option value="targets">At target companies{howMany('targets')}</option>
            <option value="recruiters">Recruiters{howMany('recruiters')}</option>
            <option
              value="quiet"
              data-testid="filter-quiet"
              title={`You wrote last, ${QUIET_DAYS} or more days ago, and they have not answered`}
            >
              Went quiet{howMany('quiet')}
            </option>
            <option value="talked">Talked to{howMany('talked')}</option>
            <option value="not_talked" title="No message between you, either way">
              Haven’t talked to{howMany('not_talked')}
            </option>
            <option value="hidden">Hidden{howMany('hidden')}</option>
          </Select>
          {view === 'companies' && (
            <Select
              className={PLAIN_SELECT}
              value={companySort}
              onChange={(e) => setCompanySort(e.target.value as CompanySort)}
              aria-label="Sort companies"
              data-testid="companies-sort"
            >
              <option value="people">Most people first</option>
              <option value="recent">Most recent</option>
              <option value="name">A to Z</option>
            </Select>
          )}
          {view === 'list' && (
            <label
              className="flex h-10 min-w-0 flex-1 items-center gap-[9px] rounded-full bg-canvas px-3.5 text-ink-3 shadow-[0_0_0_1px_var(--color-line)] focus-within:shadow-[0_0_0_2px_var(--color-accent)] sm:w-[250px] sm:flex-none"
              data-testid="people-search"
            >
              <Search size={17} className="shrink-0" aria-hidden />
              <input
                type="search"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setLimit(PAGE);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && q) {
                    e.stopPropagation();
                    setQ('');
                  }
                }}
                placeholder="Search"
                aria-label="Search people"
                className="h-full w-full min-w-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
              />
            </label>
          )}
          {/* the board's own switch, the same height as the fields beside it */}
          {view === 'board' && (
            <button
              type="button"
              role="switch"
              aria-checked={showClosed}
              onClick={() => setShowClosed(!showClosed)}
              className={cx(
                'inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-[15px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20',
                showClosed ? 'font-medium text-ink' : 'text-ink-2 hover:text-ink',
              )}
              data-testid="show-closed"
            >
              {showClosed && <Check size={15} aria-hidden />}
              Show closed
            </button>
          )}
        </div>
      </div>
      {listed && !reading && !nobody && total > 0 && (
        <ListFilters
          filters={dims}
          options={options}
          onFilters={(next) => {
            setDims(next);
            setLimit(PAGE);
          }}
          sort={sort}
          onSort={(next) => {
            setSort(next);
            setLimit(PAGE);
          }}
          onClear={listFiltering ? clearAll : undefined}
        />
      )}
      {stagesOpen && view === 'board' && !nobody && (
        // the stages in the order a chat moves through them, down the first column then the second: one aligned
        // row each (dot, name, what it means), on the page itself, no grey box. The dot sits on the name's line; the
        // names share one width, so every description starts at the same place. On a phone the description goes
        // under its name.
        <div id="stage-legend" className="-mt-3 mb-5" data-testid="stage-legend">
          <dl
            className="grid gap-x-8 gap-y-2 border-y border-line-2 px-3 py-3 text-[13px] @[40rem]:grid-flow-col @[40rem]:grid-cols-2 @[40rem]:gap-y-1.5"
            style={{ gridTemplateRows: `repeat(${Math.ceil(legendStages.length / 2)}, auto)` }}
            data-testid="stage-legend-list"
          >
            {legendStages.map((st) => (
              <div
                key={st}
                className="grid grid-cols-[8px_minmax(0,1fr)] gap-x-2.5 leading-snug @[40rem]:grid-cols-[8px_8.5rem_minmax(0,1fr)]"
                data-testid="stage-legend-row"
              >
                {/* as tall as one line, so the dot is centred on the first line whatever wraps */}
                <span className="flex h-[1.375em] items-center" aria-hidden>
                  <span className="h-2 w-2 rounded-full" style={{ background: STAGE_COLOR[st] }} />
                </span>
                <dt className="font-medium whitespace-nowrap">{STAGE_LABELS[st]}</dt>
                <dd className="col-start-2 min-w-0 text-ink-2 @[40rem]:col-start-auto @[40rem]:whitespace-nowrap">
                  {STAGE_HELP[st]}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {/* the few "same person?" questions Orbit could not decide: one quiet line, never a card in Today */}
      {reading ? (
        // the shape of the view that is coming: rows for the list and the companies, columns for the board
        view !== 'board' ? (
          <SkeletonRows rows={8} divided testId="people-loading" />
        ) : (
          <BoardSkeleton />
        )
      ) : total === 0 && filter !== 'hidden' ? (
        <div data-testid="people-empty-network">
          {/* one calm line and one way on: add someone, or bring everyone in from LinkedIn as the quiet second */}
          <EmptyState
            icon={Users}
            title="No one here yet"
            body="Add the people you want to talk to, or import your LinkedIn connections."
            action={
              <>
                <AddPersonButton variant="primary" onPress={openAdd} />
                <LinkedInImportButton variant="ghost" label="Import from LinkedIn" />
              </>
            }
          />
        </div>
      ) : view === 'list' ? (
        list.length ? (
          <>
            <PeopleList
              people={shownList}
              facts={facts}
              sort={sort}
              onSort={(next) => {
                setSort(next);
                setLimit(PAGE);
              }}
              chatFor={chatFor}
              nextFor={nextFor}
              move={moveRow}
              onStartChat={startChat}
              selection={
                selecting
                  ? {
                      selected,
                      all: list.map((p) => p.id),
                      onChange: setSelected,
                    }
                  : undefined
              }
            />
            {selecting && selected.size > 0 && (
              <SelectionBar
                count={selected.size}
                hidden={hiddenPicks}
                note={reachNote}
                blocked={reach?.ready === 0}
                onClear={() => setSelected(new Set())}
                onWrite={() => void writeToSelected()}
              />
            )}
            {list.length > limit && (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button onClick={() => setLimit((n) => n + PAGE)} data-testid="people-show-more">
                  Show more
                </Button>
                <span className="text-[14px] text-ink-3">
                  Showing {limit} of {list.length}
                </span>
              </div>
            )}
          </>
        ) : (
          // nothing in the list: say which list is empty, and for a search or a filter, the one press that undoes it
          <StateCard
            tone="empty"
            size="page"
            icon={s ? SearchX : filter === 'hidden' ? EyeOff : Users}
            title={
              s
                ? `Nobody matches "${searched.trim()}"`
                : filter === 'hidden'
                  ? 'Nobody is hidden'
                  : filter === 'quiet'
                    ? 'Nobody has gone quiet'
                    : 'Nobody matches'
            }
            body={
              s
                ? 'Try a shorter name, or a company.'
                : filter === 'hidden'
                  ? 'People you hide from the list wait here.'
                  : filter === 'quiet'
                    ? `No one has been waiting more than ${QUIET_DAYS} days for a reply to your last message.`
                    : 'No one fits this filter yet.'
            }
            action={
              narrowed
                ? { label: 'Clear all', onClick: clearAll, look: 'secondary', testId: 'people-clear-all' }
                : s
                  ? {
                      label: 'Clear search',
                      onClick: () => setQ(''),
                      look: 'secondary',
                      testId: 'people-clear-search',
                    }
                  : filter !== 'all'
                    ? {
                        label: 'Show everyone',
                        onClick: () => setFilter('all'),
                        look: 'secondary',
                        testId: 'people-clear-filter',
                      }
                    : undefined
            }
            testId="people-list-empty"
          />
        )
      ) : visibleChats.length === 0 && filter !== 'hidden' ? (
        <EmptyState
          icon={MessagesSquare}
          title="No chats yet"
          body="A chat starts when you send someone a first message or start a warm-up. Add the people you want to talk to, or pick someone Orbit recommends."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <AddPersonButton variant="primary" onPress={openAdd} />
              <ButtonLink to="/discover">Find people to meet</ButtonLink>
            </div>
          }
        />
      ) : view === 'companies' ? (
        <CompaniesView
          rows={companyRows}
          targetNames={targetNames}
          sort={companySort}
          closedHidden={rows.length - companyRows.length}
          onShowClosed={() => setShowClosed(true)}
        />
      ) : boardRows.length ? (
        <>
          <PipelineBoard
            rows={boardRows}
            stages={boardColumns(stages)}
            filtering={filtering}
            narrow={narrow}
            nextFor={nextFor}
            meetingFor={meetingFor}
            waiting={waiting}
            onWrite={startChat}
            move={move}
            moveMany={(chats, to) => void moveMany(chats, to)}
            remove={remove}
            setTime={setTime}
            picked={boardPickIds}
            onPick={setBoardPicks}
          />
          {/* the board's bar works on the cards: a press on any empty spot lets them go, so there is no Clear */}
          <SelectionBar held count={boardPicked.length}>
            <Button
              size="sm"
              variant="ghost"
              className="text-bad! hover:bg-bad-soft!"
              onClick={() => {
                const chats = boardPicked.map((r) => r.chat);
                setBoardPicks(new Set());
                void removeMany(chats);
              }}
              data-testid="board-remove-picked"
            >
              <Trash2 size={13} aria-hidden /> Remove
            </Button>
            <Select
              value=""
              onChange={(e) => {
                const to = e.target.value as ChatStage | '';
                // a card already in that column stays as it is (a warm-up moved to To contact keeps warming up)
                if (to)
                  void moveMany(
                    boardPicked.filter((r) => columnOf(r.chat.stage) !== to).map((r) => r.chat),
                    to,
                  );
              }}
              aria-label="Move the picked people to another stage"
              className="h-8 w-[132px] text-[13px] border-black/8! bg-white/55!"
              data-testid="board-move-picked"
            >
              <option value="" disabled>
                Move to…
              </option>
              {boardColumns(STAGE_ORDER)
                .filter((st) => st !== 'archived' && boardPicked.some((r) => columnOf(r.chat.stage) !== st))
                .map((st) => (
                  <option key={st} value={st}>
                    {STAGE_LABELS[st]}
                  </option>
                ))}
            </Select>
          </SelectionBar>
        </>
      ) : (
        <StateCard
          tone="empty"
          size="page"
          icon={s ? SearchX : MessagesSquare}
          title={filter === 'quiet' ? 'Nobody has gone quiet' : 'No chats match these filters'}
          body={
            filter === 'quiet'
              ? `No one has been waiting more than ${QUIET_DAYS} days for a reply to your last message.`
              : undefined
          }
          action={
            s
              ? {
                  label: 'Clear search',
                  onClick: () => setQ(''),
                  look: 'secondary',
                  testId: 'people-clear-search',
                }
              : filter !== 'all'
                ? {
                    label: 'Show everyone',
                    onClick: () => setFilter('all'),
                    look: 'secondary',
                    testId: 'people-clear-filter',
                  }
                : undefined
          }
          testId="people-board-empty"
        />
      )}
      {dialogs}
      {adding && <AddPersonDialog onClose={() => setAdding(false)} />}
      {/* a next step's pill (on a board card or a list row) opens here, over the page, not in Drafts */}
      <StepDrawers />
    </div>
  );
}

/** A choice in the row of controls: its words and a chevron, with no box round them. */
const PLAIN_SELECT =
  'h-9 rounded-full! border-transparent! bg-transparent! text-[15px] text-ink-2 hover:text-ink [&>button>span:first-child]:flex-none [&>select]:pr-8! [&>select]:[field-sizing:content]';

/** The three dots beside Add a person: what is done now and then. While a check runs, it turns in their place. */
function PeopleMore({ items, onChecked }: { items: RowMenuItem[]; onChecked: () => Promise<void> }) {
  const { user, sources, checking, after, check, update } = useReplyCheck(onChecked);
  const none = !sources || (!sources.gmail && !sources.linkedin && !sources.demo);
  const busy = none ? after : checking;
  if (busy) return <IconButton icon={RefreshCw} label="Checking" spinning disabled className="h-9 w-9" />;
  return (
    <RowMenu
      label="More"
      testId="people-more"
      items={[
        ...items,
        ...(user && sources
          ? [
              {
                label: none ? 'Update' : 'Check for replies',
                testId: 'replies-check-now',
                onSelect: () => void (none ? update() : check()),
              },
            ]
          : []),
      ]}
    />
  );
}

/**
 * Search as one round button that opens into the field when pressed: the width eases out, the field fades in and takes
 * focus. It closes again when it loses focus with nothing typed, or on Escape (which also clears it); with a search
 * typed it stays open.
 */
function SearchToggle({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(!!value);
  const field = useRef<HTMLInputElement>(null);
  const shown = open || !!value;
  return (
    <div
      className={cx(
        'relative h-9 shrink-0 overflow-hidden rounded-full transition-[width,background-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] focus-within:ring-2 focus-within:ring-ink/10 motion-reduce:transition-none',
        shown
          ? 'w-full bg-canvas shadow-[0_0_0_1px_var(--color-line)] @[40rem]:w-60'
          : 'w-9 hover:bg-canvas-2',
      )}
      data-open={shown ? 'true' : 'false'}
      data-testid="people-search"
    >
      <button
        type="button"
        aria-label="Open search"
        aria-expanded={shown}
        tabIndex={shown ? -1 : 0}
        onClick={() => {
          setOpen(true);
          requestAnimationFrame(() => field.current?.focus());
        }}
        className={cx(
          'absolute inset-y-0 left-0 inline-flex w-[34px] items-center justify-center text-ink-3 focus-visible:outline-none',
          shown ? 'pointer-events-none' : 'hover:text-ink',
        )}
        data-testid="people-search-open"
      >
        <Search size={17} aria-hidden />
      </button>
      <input
        ref={field}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          if (!value) setOpen(false);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          onChange('');
          setOpen(false);
          field.current?.blur();
        }}
        tabIndex={shown ? 0 : -1}
        placeholder="Search name, company, title"
        aria-label="Search people"
        className={cx(
          'h-full w-full min-w-0 bg-transparent pl-[34px] pr-3 text-[15px] text-ink placeholder:text-ink-3 outline-none transition-opacity duration-200 [&::-webkit-search-cancel-button]:appearance-none',
          shown ? 'opacity-100 delay-75' : 'pointer-events-none opacity-0',
        )}
      />
    </div>
  );
}
