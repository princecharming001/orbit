import type { User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Search, SearchX, SlidersHorizontal, Sparkles, Square } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { type BatchVia, createBatch, linkedInBatchReady } from '../../engine/batch';
import { emailDraftFor } from '../../engine/emailDraft';
import { hidePerson, unhidePerson } from '../../engine/people';
import {
  type CriterionForm,
  countFilters,
  extraWords,
  type FilterForm,
  interpretAsk,
  isReadSoFarNote,
  type PeopleSearchResult,
  type ResultRow,
  resultsCsv,
  runPeopleSearch,
  type SearchForm,
} from '../../engine/peopleSearch';
import { addToPipeline, removeFromPipeline } from '../../engine/pipelineAdd';
import type { ConnectResult } from '../../engine/connectRequest';
import { addSourced, canConnectOnLinkedIn, findEmail, requestsWaiting } from '../../engine/sourcing';
import { autoWarmUpMode, previewAutoWarmUp, startAutoWarmUp } from '../../engine/warmupAuto';
import { isServerUser } from '../../integrations/orbitApi';
import { useSession } from '../../state/session';
import { readView, useViewState, writeView } from '../../state/viewState';
import { Button, cx, EmptyState, Spinner, useToast } from '../../ui';
import { CometEdge, CometLoader } from '../../ui/CometLoader';
import { RowMenu, type RowMenuItem } from '../../ui/RowMenu';
import { ConnectComposer } from '../ConnectComposer';
import { DraftPanel } from '../DraftDrawer';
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

/** What a save made: row key -> the person they became, and the people with the card each got. */
interface Saved {
  made: Record<string, string>;
  people: { id: string; displayName: string; chatId?: string }[];
}

/** "Saved Maya Chen to People.", "Saved Maya Chen and Leo Grant to People.", "Saved 4 people to People." */
function savedWords(people: { displayName?: string }[]): string {
  const n = people.length;
  const names = people.map((p) => p.displayName).filter(Boolean);
  return names.length === n && n === 1
    ? `Saved ${names[0]} to People.`
    : names.length === n && n === 2
      ? `Saved ${names[0]} and ${names[1]} to People.`
      : `Saved ${n} ${n === 1 ? 'person' : 'people'} to People.`;
}

/**
 * The one place the pick menu starts warm-ups: each person's plan is read and started as it is, with no comment (a
 * profile view and a like; nothing is written to them). Three at a time: each plan reads the person's posts, and one
 * after another kept the last person waiting for everyone before them. A one-click start built elsewhere can take this
 * call's place.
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
    const preview = await previewAutoWarmUp(user, id);
    if (!preview.ok) {
      refused.push(preview.message);
      return;
    }
    const r = await startAutoWarmUp(user, preview.preview, null);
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
 * People and sends the request, and the row reads "Request sent, open". Otherwise Save: they are saved to People and
 * nothing is sent, and the row reads "Saved, open".
 *
 * Picking several shows one button, "Act on 6", with what can be done with them: add them to the pipeline, write to
 * them on LinkedIn or by email (Send to many, where each message is read before anything goes), warm them up when
 * Orbit runs warm-ups, save the new ones to People (only when someone picked is new), or export them. The menu says how
 * many each one takes when that is not everyone ("Email, 4 of 6"); nothing is sent from it. Every item answers at once
 * (the toast, or Send to many opening) and the slow part (saving someone new, looking up an address, reading their
 * posts for a warm-up) goes on behind it, with one quiet line if it fails. Unticking a row, or Escape, clears the picks.
 */
export function FindPeople({
  userId,
  storeKey,
  seed,
  embedded,
}: {
  userId: string;
  /** where this table keeps its search (the chat gives each card its own); Discover's own by default */
  storeKey?: string;
  /** a search that already ran: shown as it is, no second search */
  seed?: FindSeed;
  /** inside a chat card: the sentence was said in the chat, so there is no search box, only the table and its tools */
  embedded?: boolean;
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
  const [adding, setAdding] = useState<string>();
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
      const r = await runPeopleSearch(who, next, { signal: ctl.signal });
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

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const ask = query.replace(/\s+/g, ' ').trim();
    if (!ask || busy) return;
    const mine = now().run + 1;
    change({ run: mine, phase: 'reading', error: undefined, stopped: false });
    const { form: read } = await interpretAsk(ask);
    if (mine !== now().run) return;
    await search(read);
  };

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
   * the pipeline), so the picks stay and the caller says what happened.
   */
  const add = async (rows: ResultRow[], quiet = false, pipeline = quiet): Promise<Saved | undefined> => {
    const todo = rows.filter((r) => r.recommendationId && !now().added[r.key]);
    const ids = todo.map((r) => r.recommendationId!);
    if (!ids.length) return { made: {}, people: [] };
    setError(undefined);
    // Save is only a save: nobody goes on the pipeline for it. On the way to something else (`quiet`: the pipeline,
    // writing to them, a warm-up) each keeps the chat the send page works from
    const r = await addSourced({ id: userId }, ids, { pipeline });
    if (!r.ok) {
      setError(r.message);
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
    void db.people
      .bulkGet(r.people.map((p) => p.id))
      .then((back) => Promise.all(back.filter((x) => !!x?.hiddenAt).map((x) => unhidePerson(x!.id))))
      .catch(() => undefined);
    if (!quiet)
      toast.push({
        text: savedWords(r.people),
        tone: 'good',
        ttl: 8000,
        action: { label: 'Undo', onClick: () => void unsave(todo, r.people) },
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
            ? `Not saved. ${people[0]!.displayName} is out of People.`
            : `Not saved. ${people.length} people are out of People.`,
      });
  };

  /**
   * Connect on one row opens the composer beside its button: the note and the follow-up are filled in, and its one
   * button sends (engine/connectRequest). Whatever LinkedIn says, someone saved on the way is saved, and the row says
   * what happened.
   */
  const [composing, setComposing] = useState<{ row: ResultRow; at?: HTMLElement }>();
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
    savedRow(row, r.personId, r.requested);
    toast.push({ text: r.text, tone: 'good', ttl: 8000 });
  };

  /** A press of the button on a row: one at a time per row, however fast the clicks come. */
  const acting = useRef(new Set<string>());
  const act = async (row: ResultRow, action: RowAction, at?: HTMLElement) => {
    if (action === 'connect') {
      if (row.recommendationId) setComposing((c) => (c?.row.key === row.key ? c : { row, at }));
      return;
    }
    if (acting.current.has(row.key)) return;
    acting.current.add(row.key);
    setAdding(row.key);
    try {
      await add([row]);
    } finally {
      acting.current.delete(row.key);
      setAdding((k) => (k === row.key ? undefined : k));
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
      const r = await emailDraftFor(user as User, personId);
      if (r.kind === 'draft') setDraftId(r.draft.id);
      else if (r.kind === 'warmup_started')
        toast.push({ text: `Warm-up started for ${row.name}. The first step is in Drafts.`, tone: 'good' });
      else toast.push({ text: `Orbit could not start an email to ${row.name}.`, tone: 'bad' });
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
  const hasNew = rows.some((r) => r.recommendationId);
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
    const from = range && anchor.current ? rows.findIndex((r) => r.key === anchor.current) : -1;
    const to = rows.findIndex((r) => r.key === key);
    setPicked((p) => {
      const next = new Set(p);
      const span =
        from >= 0 && to >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1) : [rows[to]!];
      for (const r of span) {
        if (!r) continue;
        if (on) next.add(r.key);
        else next.delete(r.key);
      }
      return next;
    });
    anchor.current = key;
  };
  const nav = useNavigate();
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
  const saveLater = async (rows: ResultRow[], pipeline: boolean): Promise<Saved | undefined> => {
    if (!rows.length) return { made: {}, people: [] };
    const fresh = rows.filter((r) => !inFlight.current.has(r.key));
    const waits = [...new Set(rows.map((r) => inFlight.current.get(r.key)).filter((w) => !!w))];
    if (fresh.length) {
      markSaving(fresh, true);
      const run = add(fresh, true, pipeline)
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
  // who of the picked has a card on the pipeline already (an open one, at any stage)
  const pickedPeople = pickedAll
    .map(personOf)
    .filter((x): x is string => !!x)
    .join(',');
  const carded = useLiveQuery(
    async () => {
      const ids = pickedPeople ? pickedPeople.split(',') : [];
      if (!ids.length) return new Set<string>();
      const chats = await db.chats
        .where('personId')
        .anyOf(ids)
        .filter((c) => c.stage !== 'archived')
        .toArray();
      return new Set(chats.map((c) => c.personId));
    },
    [pickedPeople],
    new Set<string>(),
  );
  // whether Orbit can send on the student's LinkedIn, and run warm-ups, asked once something is picked
  const anyPicked = pickedAll.length > 0;
  const [linkedInReady, setLinkedInReady] = useState(false);
  const [warmMode, setWarmMode] = useState(false);
  useEffect(() => {
    if (!anyPicked || !user) return;
    let live = true;
    void linkedInBatchReady(user)
      .catch(() => false)
      .then((ok) => live && setLinkedInReady(ok));
    void autoWarmUpMode(user)
      .catch(() => undefined)
      .then((m) => live && setWarmMode(!!m));
    return () => {
      live = false;
    };
  }, [anyPicked, user?.id]);
  const server = isServerUser(userId);
  // the rows on their way to the pipeline now: the menu counts them as on it already
  const [queued, setQueued] = useState<ReadonlySet<string>>(new Set());
  const queue = (rows: ResultRow[], on: boolean) =>
    setQueued((q) => {
      const next = new Set(q);
      for (const r of rows) {
        if (on) next.add(r.key);
        else next.delete(r.key);
      }
      return next;
    });
  // the rows each action takes: a card for anyone not on the pipeline yet (someone new gets one as they are saved),
  // LinkedIn for those with a profile, email for those with an address or one Orbit can look up (an account's)
  const pipelineRows = pickedAll.filter((r) => {
    if (queued.has(r.key)) return false;
    const id = personOf(r);
    return id ? !carded.has(id) : !!r.recommendationId;
  });
  const linkedInRows = pickedAll.filter((r) => !!r.linkedinUrl);
  const emailRows = pickedAll.filter(
    (r) => !!r.email || (server && !!(r.personId || r.recommendationId) && r.emailStatus !== 'not found'),
  );
  const saveRows = pickedAll.filter((r) => r.recommendationId && !added[r.key]);
  // how many of those have an address now, and how many Orbit would look up first
  const withAddress = emailRows.filter((r) => !!r.email).length;
  const toFind = emailRows.length - withAddress;

  /**
   * Save the new ones picked to People. The toast says so at once, with Undo, and each row waits on its save; a save
   * that fails says so in one line.
   */
  const saveToPeople = () => {
    const rows = saveRows.filter((r) => !acting.current.has(r.key));
    if (!rows.length) return;
    unpick(rows);
    const done = saveLater(rows, false);
    toast.push({
      text: savedWords(rows.map((r) => ({ displayName: r.name }))),
      tone: 'good',
      ttl: 8000,
      action: {
        label: 'Undo',
        onClick: () =>
          void done.then((saved) =>
            saved
              ? unsave(
                  rows.filter((r) => saved.made[r.key]),
                  saved.people,
                )
              : undefined,
          ),
      },
    });
    void done.then((saved) => {
      if (!saved) toast.push({ text: `Could not save ${nameOf(rows)}. Try again.`, tone: 'bad', ttl: 9000 });
    });
  };

  /**
   * Put everyone picked who is not on the pipeline at To contact. The toast says so at once, with Undo: someone the
   * student has gets a card here, and someone new is saved (with a card) behind it.
   */
  const toPipeline = () => {
    if (!user) return;
    const rows = pipelineRows;
    if (!rows.length) {
      toast.push({ text: 'Everyone picked is on your pipeline already.' });
      return;
    }
    const already = pickedAll.length - rows.length;
    const fresh = rows.filter((r) => !personOf(r));
    const work = (async () => {
      const chatIds: string[] = [];
      for (const r of rows) {
        const id = personOf(r);
        if (!id) continue;
        const got = await addToPipeline(user, id);
        if (got?.added) chatIds.push(got.chat.id);
      }
      const saved = await saveLater(fresh, true);
      if (!saved) return { chatIds, saved, failed: true };
      chatIds.push(...saved.people.map((p) => p.chatId).filter((x): x is string => !!x));
      // someone new the save brought no card for gets one here
      for (const r of fresh) {
        const id = saved.made[r.key];
        if (!id) continue;
        const got = await addToPipeline(user, id);
        if (got?.added) chatIds.push(got.chat.id);
      }
      return { chatIds, saved, failed: false };
    })()
      .catch(() => ({ chatIds: [] as string[], saved: undefined, failed: true }))
      .finally(() => queue(rows, false));
    queue(rows, true);
    toast.push({
      text: `Added ${nameOf(rows)} to your pipeline, under To contact.${
        already ? ` ${already} ${already === 1 ? 'was' : 'were'} on it already.` : ''
      }`,
      tone: 'good',
      ttl: 8000,
      action: {
        label: 'Undo',
        onClick: async () => {
          const { chatIds, saved } = await work;
          const back = await removeFromPipeline(chatIds);
          if (saved?.people.length)
            await unsave(
              fresh.filter((r) => saved.made[r.key]),
              saved.people,
              false,
            );
          toast.push({
            text:
              back || saved?.people.length
                ? 'Taken off your pipeline.'
                : 'Those cards moved on already, so they stay.',
          });
        },
      },
    });
    void work.then(({ failed, saved }) => {
      if (failed)
        toast.push({
          text:
            fresh.length && !saved
              ? `Could not save ${nameOf(fresh)}, so they are not on your pipeline. Try again.`
              : `Could not add ${nameOf(rows)} to your pipeline. Try again.`,
          tone: 'bad',
          ttl: 9000,
        });
    });
  };

  /**
   * Write to the picked who can be reached this way, in Send to many, where each message is written and read before
   * anything goes. It opens at once with the people the student has; someone new joins it once saved, and someone
   * with no address joins once Orbit found one (Send to many adds them as they arrive).
   */
  const writeTo = async (via: BatchVia) => {
    if (!user) return;
    const rows = via === 'linkedin' ? linkedInRows : emailRows;
    if (!rows.length) return;
    const ids = rows.map(personOf).filter((x): x is string => !!x);
    const fresh = rows.filter((r) => !personOf(r));
    const b = await createBatch(user, ids);
    nav(`/send?batch=${b.id}&via=${via}`);
    const joining = saveLater(fresh, true).then(async (saved) => {
      if (!saved) {
        toast.push({
          text: `Could not save ${nameOf(fresh)}, so Orbit cannot write to them yet. Try again.`,
          tone: 'bad',
          ttl: 9000,
        });
        return;
      }
      const more = fresh.map((r) => saved.made[r.key]).filter((x): x is string => !!x);
      if (!more.length) return;
      const cur = await db.batches.get(b.id);
      if (cur) await db.batches.update(b.id, { personIds: [...new Set([...cur.personIds, ...more])] });
    });
    // an address to look up does not hold the page: each is looked up at once, side by side
    const lookups =
      via === 'email' && server
        ? rows
            .filter((r) => !r.email && r.personId && r.emailStatus !== 'not found')
            .map((r) => lookUp(r).catch(() => undefined))
        : [];
    await Promise.all([joining, ...lookups]);
  };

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
      text: `Warming up ${nameOf(rows)}. Orbit views ${n === 1 ? 'their profile' : 'each profile'} and likes a recent post over the next few days. No comment is posted.`,
      tone: 'good',
      ttl: 9000,
    });
    void (async () => {
      const fresh = rows.filter((r) => !personOf(r));
      const saved = await saveLater(fresh, true);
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

  const ofN = (k: number) => (k < pickedAll.length ? `${k} of ${pickedAll.length}` : undefined);
  const menu: RowMenuItem[] = [
    {
      label: 'Add to pipeline',
      detail: pipelineRows.length ? ofN(pipelineRows.length) : 'On it',
      disabled: !pipelineRows.length,
      title: pipelineRows.length
        ? 'Put them at To contact. Nothing is sent'
        : 'Everyone picked is on your pipeline already',
      testId: 'find-act-pipeline',
      onSelect: toPipeline,
    },
    {
      label: 'Message on LinkedIn',
      detail: !linkedInReady
        ? 'Not connected'
        : linkedInRows.length
          ? ofN(linkedInRows.length)
          : 'No profiles',
      disabled: !linkedInReady || !linkedInRows.length,
      title: !linkedInReady
        ? 'Connect LinkedIn in Settings to send from Orbit'
        : 'Orbit writes each one, and you read them before anything is sent',
      testId: 'find-write-picked',
      onSelect: () => void writeTo('linkedin'),
    },
    {
      label: 'Email',
      detail: !emailRows.length
        ? 'No addresses'
        : toFind
          ? withAddress
            ? `${withAddress} of ${pickedAll.length}, ${toFind} to look up`
            : `${toFind} to look up`
          : ofN(withAddress),
      disabled: !emailRows.length,
      title: 'Orbit writes each one, and you read them before anything is sent',
      testId: 'find-email-picked',
      onSelect: () => void writeTo('email'),
    },
    ...(warmMode
      ? [
          {
            label: 'Warm up',
            detail: linkedInRows.length ? ofN(linkedInRows.length) : 'No profiles',
            disabled: !linkedInRows.length,
            title: 'Orbit views their profile and likes a recent post, over a few days. No comment is posted',
            testId: 'find-act-warmup',
            onSelect: warmUpPicked,
          },
        ]
      : []),
    // only when someone picked is new: everyone else is in People already, so there is nothing to save
    ...(saveRows.length
      ? [
          {
            label: 'Save to People',
            detail: ofN(saveRows.length),
            title: 'Save them to People. Nothing is sent',
            testId: 'find-add-picked',
            onSelect: saveToPeople,
          },
        ]
      : []),
    {
      label: 'Export CSV',
      title: 'Download the picked as a spreadsheet',
      testId: 'find-download',
      onSelect: () => download(pickedAll),
    },
  ];
  // Escape clears the picks (as unticking each row does), unless a menu, a dialog or a box has it
  useEffect(() => {
    if (!anyPicked) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]'))
        return;
      if (document.querySelector('[role="menu"], [role="dialog"]')) return;
      setPicked(new Set());
      anchor.current = undefined;
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [anyPicked]);
  const nFilters = form ? countFilters(form.filters) : 0;
  const extras = form ? extraWords(form) : [];
  const toolButton =
    'inline-flex h-9 items-center gap-1.5 rounded-[8px] px-2 text-ink-2 hover:bg-canvas-2 hover:text-ink disabled:opacity-50';

  return (
    <div data-testid="find-people">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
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
        {form && (
          <div className="flex items-center gap-1" data-testid="find-tools">
            <button
              type="button"
              className={toolButton}
              onClick={() => setDialog('filters')}
              disabled={busy}
              title="Edit filters"
              aria-label={`Edit filters, ${nFilters} set`}
              data-testid="find-filters"
            >
              <SlidersHorizontal size={16} />
              <span className="min-w-5 rounded-full bg-canvas-2 px-1.5 text-center text-[12px] tabular-nums text-ink">
                {nFilters}
              </span>
            </button>
            <button
              type="button"
              className={toolButton}
              onClick={() => setDialog('criteria')}
              disabled={busy}
              title="Edit criteria"
              aria-label={`Edit criteria, ${form.criteria.length} set`}
              data-testid="find-criteria"
            >
              <Sparkles size={16} />
              <span className="min-w-5 rounded-full bg-canvas-2 px-1.5 text-center text-[12px] tabular-nums text-ink">
                {form.criteria.length}
              </span>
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
              <span className="ml-2 text-[14px] text-ink-3" data-testid="find-count" aria-live="polite">
                {/* a card in the chat lists the first rows only: the header says how many there are in all
                    ("40 of 60 matches") */}
                {total > rows.length
                  ? `${rows.length} of ${total} matches`
                  : `${rows.length} ${rows.length === 1 ? 'match' : 'matches'}`}
              </span>
            )}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {pickedAll.length > 0 && (
            <RowMenu
              trigger={<>Act on {pickedAll.length}</>}
              // the name a screen reader hears is the words on the button
              label={`Act on ${pickedAll.length}`}
              items={menu}
              testId="find-act"
            />
          )}
        </div>
      </div>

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
              (nFilters + (form?.criteria.length ?? 0) > 1
                ? 'Open the filters or the criteria and switch one to nice to have, or remove it.'
                : 'Try fewer words, or a broader role or place.')
            }
          />
        </div>
      ) : null}
      {rows.length > 0 ? (
        // while a search runs the rows already here stay, a little dimmed, and a comet crosses the table's top edge
        <div className={cx('relative mt-4', busy && '[&>div]:opacity-70')}>
          {busy && <CometEdge testId="find-comet-edge" />}
          <ResultsTable
            rows={rows}
            criteria={form?.criteria ?? []}
            unchecked={result?.unchecked}
            picked={picked}
            onPick={pick}
            onPickAll={(on) => {
              setPicked(on ? new Set(rows.map((r) => r.key)) : new Set());
              anchor.current = undefined;
            }}
            added={added}
            adding={saving.size ? new Set([...saving, ...(adding ? [adding] : [])]) : adding}
            onAdd={(row, action, at) => void act(row, action, at)}
            canConnect={canConnect}
            requested={requested}
            notes={notes}
            waiting={waiting}
            finding={finding}
            onEmail={(row) => void email(row)}
            compact={embedded}
          />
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
            />
          )}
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
