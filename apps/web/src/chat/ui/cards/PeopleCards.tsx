/**
 * The other lists of people a chat answer can show, in the network search card's look (people.tsx): people found
 * outside the network (find_people, on the web or LinkedIn) with their email and how sure Orbit is of it, and
 * people the student already has (search_people and the like).
 */
import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { carryFindPeople, FindPeople, type FindSeed } from '../../../components/account/FindPeople';
import { PersonCompanyLogo } from '../../../components/CompanyLogo';
import { writeEmailTo } from '../../../components/search/actOnPicked';
import { CompactResults } from '../../../components/search/CompactResults';
import { db } from '../../../db/schema';
import { sendConnectRequestSoon } from '../../../engine/connectRequest';
import type { ResultRow } from '../../../engine/peopleSearch';
import { lastTouch } from '../../../engine/search';
import { allOf } from '../../../engine/slightly';
import { addSourced, canConnectOnLinkedIn } from '../../../engine/sourcing';
import { sharedByAll, taglineOf } from '../../../engine/tagline';
import { useSession } from '../../../state/session';
import { Avatar, cx, PickCircle, useToast } from '../../../ui';
import { usePanel } from '../../panel/PanelProvider';
import type { ResultEnvelope } from '../../types';
import type { ToolBlock } from '../threadStore';
import { addPicked, type Picked, routesToEach, writeTo, writeToEach } from './next';
import { GlassCard, type NextStep, OpenInApp } from './parts';
import { PeopleFooter, PeopleShell, usePickSet, useRowFold } from './people';
import { type ListRow, readPeople } from './shapes';
import { useStepGo } from './stepGo';
import { cardSteps } from './steps';

type CardActions = { send: (text: string) => Promise<void> | void };

/** "3 people match "Dan". Check which one ..." -> "3 people match "Dan"". */
export function firstSentence(s: string): string {
  const m = s.match(/^.*?[.?!](?=\s|$)/);
  return (m ? m[0] : s).replace(/\.$/, '');
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Every row of a list card is a person found in a search: draw it as people, not as a plain list. */
export const isPeopleList = (items: ListRow[]) => items.length > 0 && items.every((it) => !!it.person);

/**
 * People the chat found, as the table Discover's Find people draws: the same component over the same search, so the
 * paths, the match, a column for each criterion, Connect or Save, the email lookup and picking a range all work here too, and
 * the filters and criteria can be changed in place. "Discover" opens it there as it stands.
 */
export function FoundTableCard({
  env,
  block,
  table,
}: {
  env: ResultEnvelope;
  block: ToolBlock;
  table: FindSeed;
}) {
  const { userId } = useSession();
  if (!userId) return null;
  const key = `chat-find:${block.toolUseId}`;
  return (
    <GlassCard kind="people-table" className="@container">
      <FindPeople
        userId={userId}
        storeKey={key}
        seed={table}
        embedded
        heading={table.query}
        aside={
          // the search goes with the student: Discover shows this table, picks and all, not an empty box. It is
          // carried when the press starts: the chat column catches the click itself on its way down (to open the
          // page in the side panel) and stops it there, so a click handler here never ran and Discover opened empty
          <span
            onPointerDownCapture={() => carryFindPeople(key, userId, table)}
            onKeyDownCapture={(e) => {
              if (e.key === 'Enter' || e.key === ' ') carryFindPeople(key, userId, table);
            }}
            onClickCapture={() => carryFindPeople(key, userId, table)}
          >
            <OpenInApp
              href={env.href ?? '/discover?tab=find'}
              label="Discover"
              className="shrink-0 !h-auto !px-0 !text-[12.5px]"
            />
          </span>
        }
      />
    </GlassCard>
  );
}

/** People found outside the network: who, how warm, their email and how sure, and why they fit. */
export function FoundPeopleCard({
  env,
  block,
  items,
  actions,
}: {
  env: ResultEnvelope;
  block: ToolBlock;
  items: ListRow[];
  /** the tool's own title ("People for advice"): no longer shown, the card says "outside your network" */
  title?: string;
  actions: CardActions;
}) {
  const picked = usePickSet();
  const fold = useRowFold(items);
  const { user } = useSession();
  const toast = useToast();
  const panel = usePanel();
  const pickable = items.filter((it) => !!it.id);
  const chosen = pickable.filter((it) => picked.has(it.id!));
  // someone found in a search goes by name alone; the id finds them for add_sourced
  const chosenRows: Picked[] = chosen.map((it) =>
    it.known ? { name: it.person!.name, id: it.known } : { name: it.person!.name, rec: it.id },
  );
  const pickedSteps = [
    addPicked(chosenRows, 'routes'),
    addPicked(chosenRows),
    addPicked(chosenRows, 'drafts'),
  ].filter((s): s is NextStep => !!s);
  // how close the student is to the ones they already have: the bars on their row
  const knownIds = items.flatMap((it) => (it.known ? [it.known] : []));
  const held = useLiveQuery(async () => {
    const people = await db.people.bulkGet(knownIds);
    return new Map(people.flatMap((p) => (p ? [[p.id, p] as const] : [])));
  }, [knownIds.join(',')]);
  const [canConnect, setCanConnect] = useState(false);
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    let live = true;
    void canConnectOnLinkedIn({ id: userId })
      .catch(() => false)
      .then((ok) => live && setCanConnect(ok));
    return () => {
      live = false;
    };
  }, [userId]);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [requested, setRequested] = useState<Record<string, boolean>>({});
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  // rows whose save is on its way: they read as saved from the press
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Map<string, Promise<string | undefined>>());
  // a reason every row gives tells none of them apart
  const whyAll = sharedByAll(items.filter((it) => !it.known).map((it) => it.person!.why));
  const keyOf = (it: ListRow, i: number) => it.id ?? it.known ?? `${it.person!.name}-${i}`;
  const rows: ResultRow[] = fold.shown.map((it, i) => {
    const p = it.person!;
    const mine = it.known ? held?.get(it.known) : undefined;
    const score = mine ? closenessOf(mine) : 0;
    const level = score >= 75 ? 4 : score >= 55 ? 3 : score >= 35 ? 2 : score > 0 ? 1 : 0;
    return {
      key: keyOf(it, i),
      personId: it.known,
      recommendationId: it.known ? undefined : it.id,
      name: p.name,
      photoUrl: p.photo ?? mine?.photoUrl,
      linkedinUrl: p.linkedinUrl ?? mine?.linkedinUrl,
      title: p.role,
      email: p.email ?? mine?.primaryEmail,
      emailConfidence: p.emailConfidence,
      url: p.url,
      evidence: p.why,
      match: 0,
      checks: [],
      path: it.known
        ? { kind: 'direct', label: 'You know them', level }
        : p.why && !whyAll
          ? { kind: 'shared', label: p.why, level: 0 }
          : undefined,
    };
  });
  const mark = (key: string, on: boolean) =>
    setSending((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const save = async (row: ResultRow): Promise<string | undefined> => {
    const known = added[row.key] ?? row.personId;
    if (known || !user || !row.recommendationId) return known;
    const already = inFlight.current.get(row.key);
    if (already) return already;
    const recommendationId = row.recommendationId;
    const going = (async () => {
      const r = await addSourced({ id: user.id }, [recommendationId]);
      if (!r.ok) {
        toast.push({ text: `${row.name} was not saved. ${r.message}`, tone: 'bad' });
        return undefined;
      }
      const id = r.people[0]?.id;
      if (id) setAdded((a) => ({ ...a, [row.key]: id }));
      return id;
    })();
    inFlight.current.set(row.key, going);
    setSaving((s) => new Set([...s, row.key]));
    try {
      return await going;
    } finally {
      inFlight.current.delete(row.key);
      setSaving((s) => new Set([...s].filter((k) => k !== row.key)));
    }
  };
  /** one press: a request with no note and nothing to follow it, so nothing unseen is ever sent */
  const connect = (row: ResultRow) => {
    if (!user) return;
    const personId = added[row.key] ?? row.personId;
    const who = personId
      ? { personId }
      : {
          recommendationId: row.recommendationId!,
          name: row.name,
          title: row.title,
          linkedinUrl: row.linkedinUrl,
        };
    const first = row.name.split(/\s+/)[0] || row.name;
    const shown = sendConnectRequestSoon(
      user as User,
      who,
      { note: '', followUp: '' },
      { first, outOfNotes: false },
      (r) => {
        mark(row.key, false);
        if (r.personId && !personId) setAdded((a) => ({ ...a, [row.key]: r.personId! }));
        if (r.ok) setRequested((q) => ({ ...q, [row.key]: true }));
        else toast.push({ text: `The request to ${first} did not go. ${r.error}`, tone: 'bad', ttl: 12000 });
      },
    );
    if (shown) mark(row.key, true);
  };
  const email = async (row: ResultRow) => {
    if (!user) return;
    const personId = await save(row);
    if (!personId) return;
    const draft = await writeEmailTo(user as User, personId, row.name, toast);
    if (draft) panel?.open(`/inbox?draft=${encodeURIComponent(draft)}`, { focus: true });
  };
  const shownPicked = new Set(rows.filter((r) => picked.has(r.key)).map((r) => r.key));
  return (
    <GlassCard kind="list" className="@container">
      {/* one line that tells this card from the network's own: who they are, nothing more */}
      <div className="flex items-center gap-2 mb-3">
        <span className="text-[15px] font-semibold">{plural(items.length, 'person', 'people')}</span>
        <span className="min-w-0 truncate text-[13px] text-ink-3">
          {items.some((it) => it.known)
            ? `${items.filter((it) => it.known).length} you know`
            : 'outside your network'}
        </span>
        <OpenInApp href={env.href} className="ml-auto shrink-0 !h-auto !px-0 !text-[12.5px]" />
      </div>
      <div data-testid="list-rows">
        <CompactResults
          noMatch
          rows={rows}
          criteria={[]}
          picked={shownPicked}
          onPick={(key, on) => picked.set(key, on)}
          onPickAll={(on) => {
            for (const it of pickable) picked.set(it.id!, on);
          }}
          added={added}
          adding={saving}
          onAdd={(row, action) => (action === 'connect' ? connect(row) : void save(row))}
          canConnect={canConnect}
          requested={requested}
          sending={sending}
          onEmail={(row) => void email(row)}
        />
      </div>
      <div className="-mx-2 -mb-2">
        <PeopleFooter
          fold={fold}
          total={items.length}
          picked={chosen.length}
          onClear={picked.clear}
          pickedSteps={pickedSteps}
          steps={cardSteps(block.toolName, env)}
          send={actions.send}
        />
      </div>
    </GlassCard>
  );
}

/** People the student already has: each row opens their page; picked ones get routes or a draft together. */
export function KnownPeopleCard({ env, actions }: { env: ResultEnvelope; actions: CardActions }) {
  const people = readPeople(env.data);
  const picked = usePickSet();
  const fold = useRowFold(people);
  const canPick = people.length > 1;
  const chosenPeople = people.filter((p) => picked.has(p.person.id));
  const names = chosenPeople.map((p) => p.person.displayName);
  const ids = chosenPeople.map((p) => p.person.id);
  const pickedSteps = [routesToEach(names, ids), writeToEach(names, undefined, ids)].filter(
    (s): s is NextStep => !!s,
  );
  // the line under each name: a reason only when the rows give different ones, else who they say they are
  const whyShared = sharedByAll(people.map((p) => p.why));
  // a name that fits several people: the thread's own line above asks which one, so the card only counts them
  const title = firstSentence(env.summary).replace(/, including .*$/, '');
  // everyone the same faint word: said once under the title, not on every tile (audit F-21)
  const same = sameFaintWord(people.map((p) => (p.stage ? undefined : tileTag(p.person).text)));
  return (
    <PeopleShell
      testId="result-people"
      title={title}
      aside={<OpenInApp href={env.href} className="shrink-0 -mr-1.5" />}
    >
      {same && (
        <p className="px-3.5 pb-1 text-[12.5px] text-ink-3" data-testid="known-people-same">
          {sameLine(same, people.length)}.
        </p>
      )}
      {/* two columns (one on a narrow chat): who, where, how close, and one thing to do. One surface: the people sit
          on the card itself, set apart by space, not each in a box of its own */}
      <ul className="grid grid-cols-1 @md:grid-cols-2 gap-1 px-1.5 pb-1.5" data-testid="known-people-grid">
        {fold.shown.map(({ person, why, stage }) => (
          <PersonTile
            key={person.id}
            person={person}
            line={(whyShared ? undefined : why) ?? personLine(person)}
            tag={stage}
            quiet={!!same}
            pick={
              canPick
                ? {
                    picking: picked.size > 0,
                    picked: picked.has(person.id),
                    onPick: (on) => picked.set(person.id, on),
                  }
                : undefined
            }
            write={writeTo(person.displayName, undefined, person.id)}
            send={actions.send}
          />
        ))}
      </ul>
      <PeopleFooter
        fold={fold}
        total={people.length}
        picked={names.length}
        onClear={picked.clear}
        pickedSteps={pickedSteps}
        steps={cardSteps('search_people', env)}
        send={actions.send}
      />
    </PeopleShell>
  );
}

/** A tile's line: their headline, else their title (the company has a line of its own under it). */
function personLine(p: Person): string | undefined {
  return taglineOf({ headline: p.headline, title: p.currentTitle });
}

/** How close the student is to someone, 0 to 100: the tie score, else the strength (0 to 1). Never outside 0 to 100. */
export function closenessOf(p: Pick<Person, 'tieScore' | 'strength'>): number {
  const raw = p.tieScore ?? (p.strength ?? 0) * 100;
  return Math.min(100, Math.max(0, Math.round(raw)));
}

/** The word on the tile's corner: the stage, an alum, or how close. */
function tileTag(p: Person, stage?: string): { text: string; tone: 'good' | 'warn' | 'accent' | 'quiet' } {
  if (stage) return { text: stage, tone: 'accent' };
  const c = closenessOf(p);
  if (c >= 60) return { text: 'Strong', tone: 'good' };
  if (p.isAlumni) return { text: 'Alum', tone: 'accent' };
  if (c >= 35) return { text: 'Possible', tone: 'warn' };
  // a score above zero can come from a LinkedIn connection alone: say that, never "met" (audit NU-13)
  if (c > 0)
    return {
      text: lastTouch(p) ? 'Barely' : p.linkedinConnectedOn ? 'On LinkedIn' : 'Barely',
      tone: 'quiet',
    };
  return { text: 'New', tone: 'quiet' };
}

/** The faint word every tile of a card would carry, when it is the same on all of them (two or more tiles). */
function sameFaintWord(words: (string | undefined)[]): 'Barely' | 'On LinkedIn' | 'New' | undefined {
  const w = words[0];
  if (words.length < 2 || !words.every((x) => x === w)) return undefined;
  return w === 'Barely' || w === 'On LinkedIn' || w === 'New' ? w : undefined;
}

/** The faint word, said once for the whole card. */
function sameLine(word: 'Barely' | 'On LinkedIn' | 'New', n: number): string {
  if (word === 'Barely') return `You know ${allOf(n)} only slightly`;
  if (word === 'On LinkedIn') return `You are connected to ${allOf(n)} on LinkedIn`;
  return n === 2 ? 'You have not been in touch with either' : 'You have not been in touch with any of them';
}

const TONE = {
  good: 'bg-good-soft text-good',
  warn: 'bg-warn-soft text-warn',
  accent: 'bg-accent-soft text-accent',
  quiet: 'bg-canvas-2 text-ink-2',
} as const;

/** How well the student knows someone, as a word (never a score): the same words the tile's corner uses. */
export function knowsWord(value: number): string {
  // "Met once" claimed a meeting a LinkedIn connection or one email never was (audit NU-13)
  return value >= 60 ? 'Close' : value >= 35 ? 'Warm' : value > 0 ? 'Barely' : 'New';
}

/** Signal bars and a word: how well the student knows them (four bars, filled by quarters). */
export function ClosenessSignal({ value, bare }: { value: number; bare?: boolean }) {
  const lit = value >= 75 ? 4 : value >= 50 ? 3 : value >= 25 ? 2 : value > 0 ? 1 : 0;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2"
      title={`How well you know them: ${knowsWord(value).toLowerCase()}`}
      data-testid="closeness-signal"
    >
      <span className="inline-flex items-end gap-[2px]" aria-hidden>
        {[5, 8, 11, 14].map((h, i) => (
          <span
            key={h}
            className={cx('w-[3px] rounded-[1px]', i < lit ? 'bg-accent' : 'bg-line')}
            style={{ height: h }}
          />
        ))}
      </span>
      {!bare && <span className="font-medium text-ink">{knowsWord(value)}</span>}
    </span>
  );
}

export function PersonTile({
  person,
  line,
  tag,
  quiet,
  pick,
  write,
  send,
  href,
}: {
  person: Person;
  line?: string;
  tag?: string;
  /** the card says the faint word once for everyone: this tile carries neither the corner word nor the closeness word */
  quiet?: boolean;
  /** where the tile opens; their page unless given (the company card opens the Map at the warmest way in) */
  href?: string;
  pick?: { picking: boolean; picked: boolean; onPick: (on: boolean) => void };
  /** the tile's one action: a draft to them, opened beside the chat */
  write: NextStep;
  send: (text: string) => Promise<void> | void;
}) {
  const t = tileTag(person, tag);
  const first = person.firstName || person.displayName.split(' ')[0];
  return (
    <li
      className="group/tile relative list-none rounded-[6px] px-2.5 py-3 transition-colors hover:bg-canvas-2/70"
      data-testid="known-person"
    >
      <Link
        to={href ?? `/people/${person.id}`}
        className="absolute inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        aria-label={`Open ${person.displayName}`}
      />
      <div className="flex items-start justify-between gap-2">
        <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={40} />
        <span className="flex items-center gap-2">
          {pick && (
            <PickCircle
              checked={pick.picked}
              onChange={pick.onPick}
              label={`Pick ${person.displayName}`}
              className={cx(
                'z-10 transition-opacity',
                pick.picking
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/tile:opacity-100 focus-within:opacity-100',
              )}
            />
          )}
          {!quiet && (
            <span className={cx('rounded-full px-2.5 py-0.5 text-[12px] font-medium', TONE[t.tone])}>
              {t.text}
            </span>
          )}
        </span>
      </div>
      <div className="mt-3 text-[14.5px] font-medium leading-snug truncate">{person.displayName}</div>
      <div className="text-[13px] text-ink-3 truncate" title={line} data-testid="known-person-line">
        {line ?? person.currentTitle ?? ''}
      </div>
      {person.currentOrganizationRaw && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[13px] text-ink-2 min-w-0">
          <PersonCompanyLogo person={person} size={15} />
          <span className="truncate">{person.currentOrganizationRaw}</span>
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <ClosenessSignal value={closenessOf(person)} bare={quiet} />
        <TileWrite step={write} send={send} first={first ?? person.displayName} />
      </div>
    </li>
  );
}

/** A tile's "Write to Dana": the draft opens beside the chat; once written, the button opens it again. */
function TileWrite({
  step,
  send,
  first,
}: {
  step: NextStep;
  send: (text: string) => Promise<void> | void;
  first: string;
}) {
  const g = useStepGo(step, send);
  const done = g.state === 'done' && g.mode !== 'send';
  return (
    <button
      type="button"
      className="relative z-10 -mr-1.5 inline-flex h-8 items-center gap-1.5 px-2 rounded-[6px] text-[13px] font-medium text-accent hover:bg-canvas hover:text-accent-2 disabled:opacity-60"
      onClick={g.go}
      disabled={g.blocked || g.state === 'running'}
      aria-busy={g.state === 'running'}
      data-testid="known-person-write"
      data-state={g.state}
      data-mode={g.mode}
      title={g.mode === 'panel' ? 'Opens beside the chat' : undefined}
    >
      {g.state === 'running' && <Loader2 size={13} className="animate-spin" aria-hidden />}
      {done ? 'Open draft' : `Write to ${first}`}
    </button>
  );
}
