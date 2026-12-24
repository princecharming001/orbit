import type { User } from '@orbit/core';
import { Download, ListFilter, Search, SearchX, SlidersHorizontal, Square } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { db } from '../../db/schema';
import type { ConnectResult } from '../../engine/connectRequest';
import { sendConnectRequestSoon } from '../../engine/connectRequest';
import { hidePerson, unhidePerson } from '../../engine/people';
import {
  type CriterionForm,
  countFilters,
  extraWords,
  type FilterForm,
  interpretAsk,
  isReadSoFarNote,
  onlyWidensContact,
  ownPeopleOnly,
  type PeopleSearchResult,
  type ResultRow,
  resultsCsv,
  runPeopleSearch,
  type SearchForm,
  widenContact,
} from '../../engine/peopleSearch';
import { removeFromPipeline } from '../../engine/pipelineAdd';
import { addSourced, canConnectOnLinkedIn, findEmail, requestsWaiting } from '../../engine/sourcing';
import { goAutoWarmUp } from '../../engine/warmupAuto';
import { isServerUser } from '../../integrations/orbitApi';
import { useSession } from '../../state/session';
import { readView, useViewState, writeView } from '../../state/viewState';
import { Button, cx, EmptyState, Spinner, useToast } from '../../ui';
import { CometLoader } from '../../ui/CometLoader';
import { ConnectComposer } from '../ConnectComposer';
import { DraftPanel } from '../DraftDrawer';
import {
  ActOnPicked,
  addedWords,
  pickRange,
  type Saved,
  useActOnPicked,
  useEscapeClears,
  writeEmailTo,
} from '../search/actOnPicked';
import { CompactResults } from '../search/CompactResults';
import { ContactChip, ContactNotes, pickable } from '../search/ContactBits';
import { CriteriaDialog } from '../search/CriteriaDialog';
import { FiltersDialog } from '../search/FiltersDialog';
import { ResultsTable, type RowAction } from '../search/ResultsTable';
import { WaitGame } from '../waitGame/WaitGame';

/**
 * One search in Find people: what was asked, what Orbit read it as, where the work stands and what came back. It is
 * kept outside the component (state/viewState), so it is still there when the student comes back to the tab, by the
 * tab itself or by the back button after opening someone, and a search that was still running goes on meanwhile and
 * lands here.
 */
interface FindSession {
  query: string;
  form?: SearchForm;
  phase: 'idle' | 'reading' | 'searching';
  error?: string;
  result?: PeopleSearchResult;
  picked: Set<string>;
  /** row key -> the person it was saved as (by Save, or by Connect, which saves first) */
  added: Record<string, string>;
  /** row keys a LinkedIn connection request went out for, or was already waiting for */
  requested?: Record<string, boolean>;
  /** row key -> why a request did not go, as the server said it; the person was saved instead */
  notes?: Record<string, string>;
  /** counts the searches started: a slower one that finishes after a newer one began is dropped */
  run: number;
  /** the student stopped the last search: one quiet line says so, until the next search */
  stopped?: boolean;
}
const NO_SESSION: FindSession = { query: '', phase: 'idle', picked: new Set(), added: {}, run: 0 };
/** The search running for each table (by its key), so Stop can cancel it, also after the student came back. */
const runningSearches = new Map<string, AbortController>();

/** Where Discover's own Find people keeps its search. */
export const findPeopleKey = (userId: string) => `find-people:${userId}`;
const findKey = findPeopleKey;

/**
 * The one place the pick menu starts warm-ups: the one press for each person (`goAutoWarmUp`), so Orbit views the
 * profile, likes a recent post and sends the connection request with its note and follow-up. Three at a time: each
 * plan reads the person's posts, and one after another kept the last person waiting for everyone before them.
 */
async function startWarmUps(
  user: User,
  personIds: string[],
  together = 3,
): Promise<{ started: string[]; refused: string[] }> {
  const started: string[] = [];
  const refused: string[] = [];
  const queue = [...personIds];
  const one = async (id: string) => {
    const r = await goAutoWarmUp(user, id);
    if (r.ok) started.push(id);
    else refused.push(r.message);
  };
  await Promise.all(
    Array.from({ length: Math.min(together, queue.length) }, async () => {
      for (let id = queue.shift(); id; id = queue.shift())
        await one(id).catch(() => refused.push('Could not start it. Try again.'));
    }),
  );
  return { started, refused };
}

/** A search that already ran somewhere else (the chat ran it): the sentence and what came back. */
export interface FindSeed {
  query: string;
  result: PeopleSearchResult;
}
const seeded = (seed: FindSeed): FindSession => ({
  ...NO_SESSION,
  query: seed.query,
  form: seed.result.form,
  result: seed.result,
});

/**
 * Show a search in Discover's Find people as it stands somewhere else: the table in a chat card, opened in Discover,
 * is the same search with the same picks, not a new one.
 */
export function carryFindPeople(fromKey: string, userId: string, fallback?: FindSeed): void {
  const from = readView<FindSession>(fromKey) ?? (fallback ? seeded(fallback) : undefined);
  if (from) writeView<FindSession>(findKey(userId), { ...from, phase: 'idle' }, NO_SESSION);
}

/**
 * Discover's "Find people" tab: one sentence says who, Orbit reads it into filters and criteria the student can open
 * and change, searches the student's own network and (with an Orbit account) people outside it, and lists everyone
 * in one table: the warm path to each, how well they match, and an answer for every criterion.
 *
 * The button on someone new says what it does. Connect, when the student's own LinkedIn is connected and active on
 * their Orbit account and the row has a LinkedIn profile: it opens the connection request composer beside the button
 * (ConnectComposer), with the note and the follow-up for when they accept filled in; its one button saves them to
 * People and sends the request, and the row reads "Request sent, open". Otherwise Save: they are in People at To
 * contact (saving and putting on the pipeline are one thing), nothing is sent, and the row reads "Saved, open".
 *
 * Picking several shows one button, "Act on 6", with what can be done with them: add them to To contact, write to
 * them on LinkedIn or by email (Send to many, where each message is read before anything goes), warm them up when
 * Orbit runs warm-ups, or export them. The menu says how
 * many each one takes when that is not everyone ("Email, 4 of 6"); nothing is sent from it. Every item answers at once
 * (the toast, or Send to many opening) and the slow part (saving someone new, looking up an address, reading their
 * posts for a warm-up) goes on behind it, with one quiet line if it fails. Unticking a row, or Escape, clears the picks.
 */
export function FindPeople({
  userId,
  storeKey,
  seed,
  embedded,
  heading,
  aside,
  ask: linkedAsk,
}: {
  userId: string;
  /** where this table keeps its search (the chat gives each card its own); Discover's own by default */
  storeKey?: string;
  /** a search that already ran: shown as it is, no second search */
  seed?: FindSeed;
  /** inside a chat card: the sentence was said in the chat, so there is no search box, only the table and its tools */
  embedded?: boolean;
  /** in a chat card: what was asked, as the card's title, and the link beside the tools */
  heading?: string;
  aside?: ReactNode;
  /**
   * a sentence a link brought ("Find Berkeley math majors" on the Map): it goes in the box and runs once, unless the
   * table already shows that search
   */
  ask?: string;
}) {
  const { user } = useSession();
  const key = storeKey ?? findKey(userId);
  const [session] = useViewState<FindSession>(key, () => (seed ? seeded(seed) : NO_SESSION));
  // the work below outlives this component, so it reads and writes the session by its key, never through a closure
  const now = () => readView<FindSession>(key) ?? NO_SESSION;
  const change = (part: Partial<FindSession> | ((s: FindSession) => Partial<FindSession>)) =>
    writeView<FindSession>(
      key,
      (s) => ({ ...s, ...(typeof part === 'function' ? part(s) : part) }),
      NO_SESSION,
    );
  const { query, form, phase, error, result, picked, added } = session;
  const requested = session.requested ?? {};
  const notes = session.notes ?? {};
  const toast = useToast();
  const setQuery = (q: string) => change({ query: q });
  const setError = (e: string | undefined) => change({ error: e });
  const setPicked = (next: Set<string> | ((p: Set<string>) => Set<string>)) =>
    change((s) => ({ picked: typeof next === 'function' ? next(s.picked) : next }));
  const [dialog, setDialog] = useState<'filters' | 'criteria'>();
  // rows whose Save was pressed and is still on its way: they read "Saved" at once
  const [adding, setAdding] = useState<ReadonlySet<string>>(() => new Set());
  const [finding, setFinding] = useState<string>();
  const busy = phase !== 'idle';
  const who = { id: userId, school: user?.school ?? '' };

  const search = async (next: SearchForm, more = false) => {
    const mine = now().run + 1;
    // the same search read further (Show more) keeps what is picked: the rows are the same people
    change({
      run: mine,
      phase: 'searching',
      error: undefined,
      ...(more ? {} : { picked: new Set<string>() }),
      stopped: false,
    });
    runningSearches.get(key)?.abort();
    const ctl = new AbortController();
    runningSearches.set(key, ctl);
    try {
      const before = now().result;
      const r =
        before && onlyWidensContact(before.form.filters, next.filters) && !more
          ? await widenContact(who, before, next.filters, { signal: ctl.signal })
          : await runPeopleSearch(who, next, { signal: ctl.signal });
      if (mine !== now().run || ctl.signal.aborted) return;
      change({ form: r.form, result: r });
    } catch (e) {
      if (mine === now().run)
        change({ error: e instanceof Error ? e.message : 'The search did not finish. Try again.' });
    } finally {
      if (runningSearches.get(key) === ctl) runningSearches.delete(key);
      if (mine === now().run) change({ phase: 'idle' });
    }
  };

  /**
   * Stop: the search in flight is cancelled and its answer dropped; what the table showed before stays, and the
   * student can search again at once. Also Escape in the search box.
   */
  const stop = () => {
    if (!busy) return;
    runningSearches.get(key)?.abort();
    runningSearches.delete(key);
    change((s) => ({ run: s.run + 1, phase: 'idle', stopped: true }));
  };

  const submit = async (e?: FormEvent, said = query) => {
    e?.preventDefault();
    const ask = said.replace(/\s+/g, ' ').trim();
    if (!ask || now().phase !== 'idle') return;
    const mine = now().run + 1;
    change({ run: mine, phase: 'reading', error: undefined, stopped: false });
    const { form: read } = await interpretAsk(ask);
    if (mine !== now().run) return;
    await search(read);
  };

  // a search a link brought runs once; coming back to the tab with the same link shows it as it was
  const linked = useRef('');
  useEffect(() => {
    const ask = linkedAsk?.replace(/\s+/g, ' ').trim() ?? '';
    if (!ask || linked.current === ask) return;
    linked.current = ask;
    const s = now();
    if (s.query.replace(/\s+/g, ' ').trim() === ask && (s.result || s.phase !== 'idle')) return;
    change({ query: ask });
    void submit(undefined, ask);
  }, [linkedAsk]);

  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  const patch = (rowKey: string, part: Partial<ResultRow>) =>
    change((s) =>
      s.result
        ? {
            result: {
              ...s.result,
              rows: s.result.rows.map((x) => (x.key === rowKey ? { ...x, ...part } : x)),
            },
          }
        : {},
    );

  /**
   * Saves people found outside to the student's People (nothing is sent; each gets a card at To contact). Returns row
   * key -> the person they became, and the people made. `quiet`: a step on the way to something else (Send to many,
   * the pick menu), so the picks stay and the caller says what happened.
   */
  const add = async (rows: ResultRow[], quiet = false): Promise<Saved | undefined> => {
    const todo = rows.filter((r) => r.recommendationId && !now().added[r.key]);
    const ids = todo.map((r) => r.recommendationId!);
    if (!ids.length) return { made: {}, people: [] };
    setError(undefined);
    // a save puts them in People at To contact: the card the send page and the warm-ups work from
    const r = await (quiet
      ? addSourced({ id: userId }, ids)
      : addSourced({ id: userId }, ids, { soon: true }));
    if (!r.ok) {
      setError(r.message);
      // the row already read "Saved": a student who has moved on is told too
      if (!onPage.current)
        toast.push({
          text: `${todo.length === 1 ? `${todo[0]!.name} was` : `${todo.length} people were`} not saved. ${r.message}`,
          tone: 'bad',
          ttl: 9000,
        });
      return undefined;
    }
    // the server answers in the order asked
    const made: Record<string, string> = {};
    todo.forEach((row, i) => {
      const p = r.people[i];
      if (p) made[row.key] = p.id;
    });
    change((s) => {
      const nextPicked = new Set(s.picked);
      if (!quiet) for (const row of todo) nextPicked.delete(row.key);
      return { added: { ...s.added, ...made }, picked: nextPicked };
    });
    // someone saved, taken back with Undo and saved again, comes back into view
    void r.here
      .then(() => db.people.bulkGet(r.people.map((p) => p.id)))
      .then((back) => Promise.all(back.filter((x) => !!x?.hiddenAt).map((x) => unhidePerson(x!.id))))
      .catch(() => undefined);
    if (!quiet)
      toast.push({
        text: addedWords(r.people),
        tone: 'good',
        ttl: 8000,
        action: { label: 'Undo', onClick: () => void r.here.then(() => unsave(todo, r.people)) },
      });
    return { made, people: r.people };
  };

  /** Undo a save: the cards it made go, the people are hidden again, and the rows read as they did. */
  const unsave = async (rows: ResultRow[], people: Saved['people'], say = true) => {
    await removeFromPipeline(people.map((p) => p.chatId).filter((x): x is string => !!x));
    for (const p of people) await hidePerson(p.id);
    change((s) => {
      const next = { ...s.added };
      for (const r of rows) delete next[r.key];
      return { added: next };
    });
    if (say)
      toast.push({
        text:
          people.length === 1
            ? `Undone. ${people[0]!.displayName} is out of To contact.`
            : `Undone. ${people.length} people are out of To contact.`,
      });
  };

  /**
   * Connect on one row opens the composer beside its button: the note and the follow-up are filled in, and its one
   * button sends (engine/connectRequest). Whatever LinkedIn says, someone saved on the way is saved, and the row says
   * what happened.
   */
  const [composing, setComposing] = useState<{ row: ResultRow; at?: HTMLElement }>();
  // rows whose Send request was pressed and whose request is still on its way: they read "Request sent" at once
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  const sendingAs = (key: string, on: boolean) =>
    setSending((s) => {
      if (s.has(key) === on) return s;
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const savedRow = (row: ResultRow, personId: string, requestedNow: boolean) =>
    change((s) => {
      const nextPicked = new Set(s.picked);
      nextPicked.delete(row.key);
      return {
        added: { ...s.added, [row.key]: personId },
        requested: { ...(s.requested ?? {}), ...(requestedNow ? { [row.key]: true } : {}) },
        picked: nextPicked,
      };
    });
  const connected = (row: ResultRow, r: Extract<ConnectResult, { ok: true }>) => {
    // the composer already said it went, the moment Send request was pressed
    savedRow(row, r.personId, r.requested);
  };

  /** A press of the button on a row: one at a time per row, however fast the clicks come. */
  const acting = useRef(new Set<string>());
  /**
   * Connect in a chat card is one press: a request with no note and nothing to follow it, so nothing the student has
   * not seen is ever sent. The row ticks at once; a refusal puts the button back and says why.
   */
  const quickConnect = (row: ResultRow) => {
    if (!user) return;
    const personId = now().added[row.key] ?? row.personId;
    const who = personId
      ? { personId }
      : {
          recommendationId: row.recommendationId!,
          name: row.name,
          title: row.title,
          company: row.company,
          headline: row.headline,
          linkedinUrl: row.linkedinUrl,
        };
    const first = row.name.split(/\s+/)[0] || row.name;
    const shown = sendConnectRequestSoon(
      user as User,
      who,
      { note: '', followUp: '' },
      { first, outOfNotes: false },
      (r) => {
        sendingAs(row.key, false);
        if (r.ok) return savedRow(row, r.personId, true);
        if (r.personId && !personId) savedRow(row, r.personId, false);
        toast.push({ text: `The request to ${first} did not go. ${r.error}`, tone: 'bad', ttl: 12000 });
      },
    );
    if (shown) sendingAs(row.key, true);
  };

  const act = async (row: ResultRow, action: RowAction, at?: HTMLElement) => {
    if (action === 'connect' && embedded) return quickConnect(row);
    if (action === 'connect') {
      if (row.recommendationId) setComposing((c) => (c?.row.key === row.key ? c : { row, at }));
      return;
    }
    if (acting.current.has(row.key)) return;
    acting.current.add(row.key);
    setAdding((s) => new Set([...s, row.key]));
    try {
      await add([row]);
    } finally {
      acting.current.delete(row.key);
      setAdding((s) => new Set([...s].filter((k) => k !== row.key)));
    }
  };

  /** Looks one row's address up and puts it on the row. True when the row has an address afterwards. */
  const lookUp = async (row: ResultRow): Promise<boolean> => {
    const who = row.recommendationId
      ? { recommendationId: row.recommendationId }
      : row.personId
        ? { personId: row.personId }
        : undefined;
    if (!who) return false;
    setFinding(row.key);
    setError(undefined);
    try {
      const r = await findEmail({ id: userId }, who);
      if (!r.ok) setError(r.message);
      else if (r.value.email) {
        patch(row.key, {
          email: r.value.email,
          emailConfidence: r.value.emailConfidence,
          emailStatus: undefined,
        });
        return true;
      }
      // a lookup that could not ask its sources just now is not "no email": the row says so and can be tried again
      else
        patch(row.key, {
          emailStatus: r.value.emailStatus === 'could not check' ? 'could not check' : 'not found',
        });
      return false;
    } finally {
      setFinding((k) => (k === row.key ? undefined : k));
    }
  };

  // the draft the mail mark opened, in a panel over the table; it closes when the student goes anywhere else
  const [draftId, setDraftId] = useState<string>();
  const at = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is the trigger; nothing of it is read
  useEffect(() => {
    setDraftId(undefined);
  }, [at.pathname, at.search]);
  /**
   * The mail mark on a row: Orbit's own email draft to them opens here, in a panel over the table (never the
   * computer's mail app). With no address yet it is looked up first, and the row says so when none is found. Someone
   * new is saved to People on the way, since a draft is written to a person. Only that mark waits; the rest of the
   * table stays in use.
   */
  const emailing = useRef(new Set<string>());
  const email = async (row: ResultRow) => {
    if (!user || emailing.current.has(row.key)) return;
    emailing.current.add(row.key);
    try {
      if (!row.email && !(await lookUp(row))) {
        const after = now().result?.rows.find((x) => x.key === row.key);
        if (after?.emailStatus === 'not found')
          toast.push({ text: `No email found for ${row.name} yet.`, ttl: 6000 });
        return;
      }
      setFinding(row.key);
      setError(undefined);
      let personId = now().added[row.key] ?? row.personId;
      if (!personId) {
        const saved = await add([row], true);
        personId = saved?.made[row.key];
        if (!personId) return;
      }
      const draft = await writeEmailTo(user as User, personId, row.name, toast);
      if (draft) setDraftId(draft);
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      toast.push({ text: m && m.length < 160 ? m : 'That did not work. Try again.', tone: 'bad' });
    } finally {
      emailing.current.delete(row.key);
      setFinding((k) => (k === row.key ? undefined : k));
    }
  };

  const download = (rows: ResultRow[]) => {
    if (!result) return;
    const url = URL.createObjectURL(
      new Blob([resultsCsv({ ...result, rows })], { type: 'text/csv;charset=utf-8' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'orbit-search.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const saveFilters = (filters: FilterForm) => {
    setDialog(undefined);
    if (!form) return;
    void search({ ...form, filters });
  };
  // the contact filter (plan 48), changed from its chip or from a line under the table
  const setContact = (part: Pick<FilterForm, 'contact' | 'contactGroup'>) => {
    if (!form || busy) return;
    const { contact: was, contactGroup: _g, ...rest } = form.filters;
    // "talked to" keeps the search to people they know; taken off, it is everyone again
    const reach = ownPeopleOnly(was) && !ownPeopleOnly(part.contact) ? 'everyone' : rest.reach;
    void search({ ...form, filters: { ...rest, reach, ...part } });
  };
  /** Off the list without a second search: the people who have not answered are the ones marked so. */
  const hideWrote = () =>
    change((s) => {
      if (!s.result || !s.form) return {};
      const form = { ...s.form, filters: { ...s.form.filters, contact: 'not_contacted' as const } };
      const rows = s.result.rows.filter((r) => !r.wrote);
      const gone = s.result.rows.length - rows.length;
      const own = s.result.rows.filter((r) => r.wrote && r.personId && !r.recommendationId).length;
      return {
        form,
        picked: new Set([...s.picked].filter((k) => rows.some((r) => r.key === k))),
        result: {
          ...s.result,
          form,
          rows,
          counts: {
            network: Math.max(0, s.result.counts.network - own),
            outside: Math.max(0, s.result.counts.outside - (gone - own)),
          },
          leftOut: {
            group: s.result.leftOut?.group ?? 0,
            talked: (s.result.leftOut?.talked ?? 0) + gone,
          },
        },
      };
    });
  const saveCriteria = (criteria: CriterionForm[]) => {
    setDialog(undefined);
    if (!form) return;
    void search({ ...form, criteria });
  };

  const rows = result?.rows ?? [];
  // what is said under the table: how far the reading got is not (the button under the table reads more)
  const quietNotes = (result?.notes ?? []).filter((n) => !isReadSoFarNote(n));
  // people who pass the filters and are still to be read against the criteria: "Show more" reads on
  const more = !!form && ((result?.unread ?? 0) > 0 || (result?.notes ?? []).some(isReadSoFarNote));
  const showMore = async () => {
    if (form && !busy) await search(form, true);
  };
  // everyone the search found, people the student knows and new ones together
  const total = result ? result.counts.network + result.counts.outside : 0;
  // Connect is offered only when Orbit can send a request from the student's own LinkedIn; until that is known,
  // and whenever it cannot, the button is Save
  const [canConnect, setCanConnect] = useState(false);
  // in a chat card someone the student already has can be connected with too
  const hasNew = rows.some((r) => r.recommendationId || (embedded && r.linkedinUrl));
  useEffect(() => {
    if (!hasNew) return;
    let live = true;
    void canConnectOnLinkedIn({ id: userId })
      .catch(() => false)
      .then((ok) => {
        if (live) setCanConnect(ok);
      });
    return () => {
      live = false;
    };
  }, [userId, hasNew]);
  // people the student already has whose connection request is still waiting: their row says so
  const ownIds = rows
    .map((r) => r.personId)
    .filter((x): x is string => !!x)
    .join(',');
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!ownIds) return;
    let live = true;
    void requestsWaiting(ownIds.split(','))
      .catch(() => new Set<string>())
      .then((w) => {
        if (live) setWaiting(w);
      });
    return () => {
      live = false;
    };
  }, [ownIds]);
  const pickedAll = rows.filter((r) => picked.has(r.key));
  // the row a range pick starts from: the last one picked or unpicked by a plain click
  const anchor = useRef<string | undefined>(undefined);
  const pick = (key: string, on: boolean, range: boolean) => {
    const from = range ? anchor.current : undefined;
    setPicked((p) =>
      pickRange(
        rows.map((r) => r.key),
        p,
        key,
        on,
        from,
      ),
    );
    anchor.current = key;
  };
  // the new people whose save is under way: their row's button waits, and a second save of them is not started
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const markSaving = (rows: ResultRow[], on: boolean) => {
    for (const r of rows) {
      if (on) acting.current.add(r.key);
      else acting.current.delete(r.key);
    }
    setSaving((s) => {
      const next = new Set(s);
      for (const r of rows) {
        if (on) next.add(r.key);
        else next.delete(r.key);
      }
      return next;
    });
  };
  // the saves under way, by row: a second action on someone still being saved waits on that save, never a second one
  const inFlight = useRef(new Map<string, Promise<Saved | undefined>>());
  /** Save someone new in the background, their rows waiting meanwhile. Undefined when the save failed. */
  const saveLater = async (rows: ResultRow[]): Promise<Saved | undefined> => {
    if (!rows.length) return { made: {}, people: [] };
    const fresh = rows.filter((r) => !inFlight.current.has(r.key));
    const waits = [...new Set(rows.map((r) => inFlight.current.get(r.key)).filter((w) => !!w))];
    if (fresh.length) {
      markSaving(fresh, true);
      const run = add(fresh, true)
        .catch(() => undefined)
        .finally(() => {
          markSaving(fresh, false);
          for (const r of fresh) inFlight.current.delete(r.key);
        });
      for (const r of fresh) inFlight.current.set(r.key, run);
      waits.push(run);
    }
    const got = await Promise.all(waits);
    if (got.some((g) => !g)) return undefined;
    return {
      made: Object.assign({}, ...got.map((g) => g!.made)),
      people: got.flatMap((g) => g!.people),
    };
  };
  const nameOf = (rows: ResultRow[]) => (rows.length === 1 ? rows[0]!.name : `${rows.length} people`);
  const unpick = (rows: ResultRow[]) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const r of rows) next.delete(r.key);
      return next;
    });
  // the person a row is in Orbit, if it is: someone the student had, or someone saved from here
  const personOf = (r: ResultRow) => added[r.key] ?? r.personId;
  // an address Orbit does not have yet can be looked up for an account
  const server = isServerUser(userId);
  // the pick menu ("Act on 6") is the one every list of people shares (search/actOnPicked.tsx): this table says who
  // each row is, how someone new is saved, and how its warm-ups start
  const { menu, linkedInRows } = useActOnPicked<ResultRow>({
    ids: 'find',
    user,
    picked: pickedAll.map((r) => ({
      key: r.key,
      name: r.name,
      personId: personOf(r),
      isNew: !!r.recommendationId && !added[r.key],
      onLinkedIn: !!r.linkedinUrl,
      email: r.email,
      canFindEmail: server && !!(r.personId || r.recommendationId) && r.emailStatus !== 'not found',
      src: r,
    })),
    server,
    save: saveLater,
    unsave,
    unpick,
    lookUpEmail: (r) => (r.personId && r.emailStatus !== 'not found' ? lookUp(r) : undefined),
    warmUp: () => warmUpPicked(),
    extra: [
      {
        label: 'Export CSV',
        title: 'Download the picked as a spreadsheet',
        testId: 'find-download',
        onSelect: () => download(pickedAll),
      },
    ],
  });

  /**
   * Warm up the picked who are on LinkedIn. The toast says so at once; someone new is saved first and the plans are
   * read and started behind it, a few at a time, and anyone it could not start for is said in one line.
   */
  const warmUpPicked = () => {
    if (!user) return;
    const rows = linkedInRows;
    if (!rows.length) return;
    const n = rows.length;
    toast.push({
      text: `Warming up ${nameOf(rows)}. Orbit views ${n === 1 ? 'their profile' : 'each profile'} and likes a recent post, then sends the connection request. Two days at most.`,
      tone: 'good',
      ttl: 9000,
    });
    void (async () => {
      const fresh = rows.filter((r) => !personOf(r));
      const saved = await saveLater(fresh);
      const ids = rows
        .map((r) => saved?.made[r.key] ?? now().added[r.key] ?? r.personId)
        .filter((x): x is string => !!x);
      const r = await startWarmUps(user as User, ids);
      const missed = r.refused.length + (saved ? 0 : fresh.length);
      if (missed)
        toast.push({
          text: r.started.length
            ? `${missed} could not start${r.refused[0] ? `: ${r.refused[0]}` : '.'}`
            : (r.refused[0] ?? 'No warm-up could start.'),
          tone: 'bad',
          ttl: 9000,
        });
    })().catch(() => toast.push({ text: 'The warm-ups did not start. Try again.', tone: 'bad', ttl: 9000 }));
  };

  // Escape clears the picks (as unticking each row does), unless a menu, a dialog or a box has it
  useEscapeClears(pickedAll.length > 0, () => {
    setPicked(new Set());
    anchor.current = undefined;
  });
  const nFilters = form ? countFilters(form.filters) : 0;
  const extras = form ? extraWords(form) : [];
  const toolButton =
    'inline-flex h-9 items-center gap-1.5 rounded-[8px] px-2 text-ink-2 hover:bg-canvas-2 hover:text-ink disabled:opacity-50';

  return (
    <div data-testid="find-people">
      <div className={cx('flex flex-wrap items-center gap-y-2', heading ? 'gap-x-1' : 'gap-x-3')}>
        <form
          onSubmit={submit}
          className={cx(
            'min-w-[260px] flex-1 items-center gap-2 sm:max-w-[640px]',
            embedded ? 'hidden' : 'flex',
          )}
        >
          <label className="relative block min-w-0 flex-1">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && busy) {
                  e.preventDefault();
                  stop();
                }
              }}
              placeholder="Investors at VC firms in London"
              aria-label="Who are you looking for"
              className="h-10 w-full rounded-[10px] border border-line bg-canvas pl-10 pr-3 text-[14.5px] outline-none transition-colors focus:border-ink placeholder:text-[#a59f97]"
              data-testid="find-query"
            />
          </label>
          {busy ? (
            // while it runs, the same place stops it: the answer is dropped, and nothing found is added
            <Button
              type="button"
              variant="secondary"
              onClick={stop}
              title="Stop searching (Esc)"
              data-testid="find-stop"
            >
              <Square size={11} fill="currentColor" aria-hidden /> Stop
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={!query.trim()} data-testid="find-search">
              Search
            </Button>
          )}
        </form>
        {heading && (
          <span className="min-w-0 truncate text-[15px] font-semibold first-letter:uppercase" title={heading}>
            {heading}
          </span>
        )}
        {form && (
          <div className={heading ? 'contents' : 'flex items-center gap-1'} data-testid="find-tools">
            <button
              type="button"
              className={cx(toolButton, heading && 'order-3 !h-auto !px-0 ml-auto text-ink-3')}
              onClick={() => setDialog('filters')}
              disabled={busy}
              title="Edit filters"
              aria-label={`Edit filters, ${nFilters} set`}
              data-testid="find-filters"
            >
              <SlidersHorizontal size={heading ? 13 : 16} />
              {(!heading || nFilters > 0) && (
                <span className="min-w-5 rounded-full bg-canvas-2 px-1.5 text-center text-[12px] tabular-nums text-ink">
                  {nFilters}
                </span>
              )}
            </button>
            <button
              type="button"
              className={cx(toolButton, heading && 'order-4 !h-auto !px-0 ml-1 text-ink-3')}
              onClick={() => setDialog('criteria')}
              disabled={busy}
              title="Edit criteria"
              aria-label={`Edit criteria, ${form.criteria.length} set`}
              data-testid="find-criteria"
            >
              <ListFilter size={heading ? 13 : 16} />
              {(!heading || form.criteria.length > 0) && (
                <span className="min-w-5 rounded-full bg-canvas-2 px-1.5 text-center text-[12px] tabular-nums text-ink">
                  {form.criteria.length}
                </span>
              )}
            </button>
            {busy && rows.length > 0 ? (
              // a search over rows already here says so where the count is, so the table does not move down
              <span
                className="ml-2 flex items-center gap-2 text-[14px] text-ink-3"
                aria-busy="true"
                data-testid="find-busy"
              >
                <CometLoader testId="find-comet" />
                {phase === 'reading' ? 'Reading…' : 'Searching…'}
              </span>
            ) : null}
            {result && !(busy && rows.length > 0) && (
              <span
                className={cx('text-ink-3', heading ? 'order-1 ml-1 text-[13px]' : 'ml-2 text-[14px]')}
                data-testid="find-count"
                aria-live="polite"
              >
                {/* a card in the chat lists the first rows only: the header says how many there are in all
                    ("40 of 60 matches") */}
                {total > rows.length
                  ? `${rows.length} of ${total} matches`
                  : `${rows.length} ${rows.length === 1 ? 'match' : 'matches'}`}
              </span>
            )}
          </div>
        )}
        {aside && <span className="order-5 ml-2 flex">{aside}</span>}
        <div className={cx('flex items-center gap-2', heading ? 'hidden' : 'ml-auto')}>
          {!embedded && <ActOnPicked count={pickedAll.length} menu={menu} testId="find-act" />}
        </div>
      </div>

      {form?.filters.contact && (result || busy) ? (
        <div className={cx('flex flex-wrap gap-1.5', heading ? 'mt-2' : 'mt-3')}>
          <ContactChip
            filter={form.filters.contact}
            disabled={busy}
            onRemove={() => setContact({ contact: undefined, contactGroup: undefined })}
          />
        </div>
      ) : null}
      {busy && rows.length === 0 && (
        <p
          className="mt-4 flex items-center gap-2 text-[13px] text-ink-3"
          aria-busy="true"
          data-testid="find-busy"
        >
          <CometLoader testId="find-comet" />
          {phase === 'reading'
            ? 'Reading what you asked for…'
            : isServerUser(userId) && form?.filters.reach !== 'mine'
              ? 'Searching your network and beyond…'
              : 'Searching your network…'}
        </p>
      )}
      {busy && rows.length === 0 && (
        <div className="mt-3">
          {/* as big as the chat's: the page's width and most of the window's height */}
          <WaitGame fill hold={false} />
        </div>
      )}
      {session.stopped && !busy ? (
        <p className="mt-4 text-[13px] text-ink-3" data-testid="find-stopped">
          Search stopped.
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 text-[13px] text-bad" role="alert">
          {error}
        </p>
      ) : null}

      {result && !busy && rows.length === 0 ? (
        <div className="mt-5" data-testid="find-empty">
          <EmptyState
            icon={SearchX}
            title="No one found yet"
            body={
              quietNotes[0] ??
              (form?.filters.contact && result.leftOut?.talked
                ? 'Everyone who fits is someone you have been in touch with.'
                : undefined) ??
              (nFilters + (form?.criteria.length ?? 0) > 1
                ? 'Open the filters or the criteria and switch one to nice to have, or remove it.'
                : 'Try fewer words, or a broader role or place.')
            }
          />
        </div>
      ) : null}
      {rows.length > 0 ? (
        // while a search runs the rows already here stay, a little dimmed
        <div className={cx('relative', heading ? 'mt-3' : 'mt-4', busy && '[&>div]:opacity-70')}>
          {embedded ? (
            <CompactResults
              rows={rows}
              criteria={form?.criteria ?? []}
              unchecked={result?.unchecked}
              picked={picked}
              onPick={pick}
              onPickAll={(on) => {
                setPicked(on ? new Set(pickable(rows).map((r) => r.key)) : new Set());
                anchor.current = undefined;
              }}
              added={added}
              adding={saving.size ? new Set([...saving, ...adding]) : adding}
              onAdd={(row, action, at) => void act(row, action, at)}
              canConnect={canConnect}
              requested={requested}
              sending={sending}
              notes={notes}
              waiting={waiting}
              finding={finding}
              onEmail={(row) => void email(row)}
            />
          ) : (
            <ResultsTable
              rows={rows}
              criteria={form?.criteria ?? []}
              unchecked={result?.unchecked}
              picked={picked}
              onPick={pick}
              onPickAll={(on) => {
                setPicked(on ? new Set(pickable(rows).map((r) => r.key)) : new Set());
                anchor.current = undefined;
              }}
              added={added}
              adding={saving.size ? new Set([...saving, ...adding]) : adding}
              onAdd={(row, action, at) => void act(row, action, at)}
              canConnect={canConnect}
              requested={requested}
              sending={sending}
              notes={notes}
              waiting={waiting}
              finding={finding}
              onEmail={(row) => void email(row)}
            />
          )}
          {composing?.row.recommendationId && (
            <ConnectComposer
              key={composing.row.key}
              who={{
                recommendationId: composing.row.recommendationId,
                name: composing.row.name,
                title: composing.row.title,
                company: composing.row.company,
                headline: composing.row.headline,
                linkedinUrl: composing.row.linkedinUrl,
              }}
              first={composing.row.name.split(/\s+/)[0] || composing.row.name}
              anchor={composing.at}
              onClose={() => setComposing(undefined)}
              onSaved={(personId) => savedRow(composing.row, personId, false)}
              onSent={(r) => connected(composing.row, r)}
              onSending={() => sendingAs(composing.row.key, true)}
              onDone={() => sendingAs(composing.row.key, false)}
            />
          )}
        </div>
      ) : null}
      {embedded && pickedAll.length > 0 ? (
        // it stays in view while the list is longer than the window: picks made at the top are acted on there
        <div
          className="sticky bottom-[var(--composer-room,12px)] z-10 mt-3 flex flex-wrap items-center gap-2 rounded-[10px] bg-canvas-2 px-3 py-2"
          data-testid="find-bar"
        >
          <span className="mr-auto text-[13px] font-medium">{pickedAll.length} picked</span>
          {menu.map((m, i) => {
            const file = m.label.startsWith('Export');
            return (
              <Button
                key={m.label}
                size="sm"
                variant={i === 0 ? 'primary' : file ? 'ghost' : 'secondary'}
                onClick={m.onSelect}
                disabled={m.disabled}
                // how many of the picked it takes is said on hover, so the bar keeps to one line
                title={
                  [file ? m.label : undefined, m.detail, m.title].filter(Boolean).join('. ') || undefined
                }
                aria-label={file ? m.label : undefined}
                data-testid={m.testId}
              >
                {file ? <Download size={14} aria-hidden /> : m.label}
              </Button>
            );
          })}
        </div>
      ) : null}
      {more && !busy ? (
        // Orbit has not read everyone who passes the filters yet: the same search again reads more of them
        <div className="mt-3">
          <Button size="sm" variant="secondary" onClick={() => void showMore()} data-testid="find-more">
            Show more
          </Button>
        </div>
      ) : null}
      {result && !busy ? (
        <div className="mt-3 space-y-1 text-[12.5px] text-ink-3 empty:hidden" data-testid="find-quiet">
          {result.unchecked && (form?.criteria.length ?? 0) > 0 && (
            <p data-testid="find-unchecked">
              Orbit could not read each person against the criteria just now, so those columns show what is
              not known.
            </p>
          )}
          {form?.filters.contact && (
            <ContactNotes
              filter={form.filters.contact}
              withGroup={form.filters.contactGroup}
              result={result}
              onHideWrote={hideWrote}
              onShowGroup={() => setContact({ contact: form.filters.contact, contactGroup: true })}
              onShowTalked={() => setContact({ contact: 'talked' })}
            />
          )}
          {extras.length > 0 && <p data-testid="find-extra">Also asked: {extras.join('; ')}.</p>}
          {quietNotes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          {result.outsideMessage && <p data-testid="find-outside-error">{result.outsideMessage}</p>}
        </div>
      ) : null}

      <DraftPanel id={draftId} onClose={() => setDraftId(undefined)} />
      {form && (
        <>
          <FiltersDialog
            open={dialog === 'filters'}
            filters={form.filters}
            onClose={() => setDialog(undefined)}
            onSave={saveFilters}
            canSearchOutside={isServerUser(userId)}
            userId={userId}
          />
          <CriteriaDialog
            open={dialog === 'criteria'}
            criteria={form.criteria}
            onClose={() => setDialog(undefined)}
            onSave={saveCriteria}
          />
        </>
      )}
    </div>
  );
}
