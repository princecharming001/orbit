/**
 * The people at a company the student has no warm path into, found on LinkedIn by Orbit without being asked
 * (state/companyPeople.ts): the default wherever a company has nobody in the network, shown in place. Each row has a
 * photo, the name (it opens their LinkedIn profile), the role, how far out they are, Alum when so, a quiet "In People"
 * once they are in Orbit, and one button, the best next move for them (`bestNextMove`): Ask {mutual} when LinkedIn
 * names a connection the two share, Warm up when Orbit can run warm-ups, else Write. Someone already in People keeps
 * the same button, and a mail mark that opens Orbit's own email to them over the list.
 *
 * Everything else is the pick menu every list of people has (search/actOnPicked.tsx, the one Find people uses): a
 * circle on each row, one at the top for everyone shown, and "Act on 3" with Add to pipeline, Message on LinkedIn,
 * Email, Warm up and Save to People. Each row answers on its own, at once, and the other rows stay in use meanwhile.
 * Nobody joins Orbit until one of those.
 */
import type { Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { db } from '../db/schema';
import { addCompanyFind, type CompanyFind, startFromCompanyFind } from '../engine/companyFinds';
import { FROM_FILE_LINE } from '../engine/linkedinFile';
import { findEmail } from '../engine/sourcing';
import { taglineOf } from '../engine/tagline';
import { startWarmUpOneClick } from '../engine/warmupOneClick';
import { isServerUser } from '../integrations/orbitApi';
import { type CompanyPeople, useCompanyPeople } from '../state/companyPeople';
import { useLinkedInFile } from '../state/linkedinFile';
import { useSession } from '../state/session';
import { Avatar, Button, ButtonLink, cx, PickCircle, SkeletonRows, useToast, useWorking } from '../ui';
import { useAskIntro } from './askIntro';
import { DraftPanel } from './DraftDrawer';
import { useStartWarmUp } from './StartWarmUp';
import {
  ActOnPicked,
  pickRange,
  type Saved,
  useActOnPicked,
  useEscapeClears,
  writeEmailTo,
} from './search/actOnPicked';
import { MailMark } from './search/ResultsTable';

/** Rows shown before "Show all". */
const SHOWN = 6;

const DEGREE: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd' };

/** What a row's one button does: ask the connection the two share, start a warm-up, or write to them. */
export interface NextMove {
  move: 'ask' | 'warm_up' | 'write';
  /** the words on the button */
  label: string;
  /** the first of those words, shown alone where the list is narrow (a phone, a side panel) so the row stays one line */
  short?: string;
}

/**
 * The best next move for one person on the list, and so the one button their row shows. The only place this is
 * decided: a shared connection Orbit knows is asked for the intro; someone the student is not connected to is warmed
 * up first when Orbit runs warm-ups (`warmUp`); everyone else is written to (a connection can be messaged now, so
 * there is nothing to warm up).
 */
export function bestNextMove(find: CompanyFind, can: { warmUp: boolean }): NextMove {
  if (find.through?.personId) return { move: 'ask', label: `Ask ${find.through.firstName}` };
  if (can.warmUp && find.distance !== 1) return { move: 'warm_up', label: 'Warm up' };
  // only "Write" for someone in People or a connection, where it may not be the first message
  if (find.personId || find.distance === 1) return { move: 'write', label: 'Write' };
  // as every other list says it
  return { move: 'write', label: 'Write first message', short: 'Write' };
}

/** At most `n` of the tasks handed to it run at once; the rest wait their turn. */
function limiter(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T,>(task: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((go) => waiting.push(go));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export function CompanyPeopleFound({
  company,
  enabled = true,
  search = true,
  againTestId = 'company-people-again',
  longShots,
  weak,
  className,
  testId = 'company-people-found',
}: {
  /** there are ways in, all faint (said by `longShots` too): the list says it leads because of that */
  weak?: boolean;
  company: string;
  /**
   * the faint ways in, when there are some (engine/companyFinds longShots): the list leads, and each is said once under
   * it ("You know all five only slightly.", "A long shot: Anika knows Blaise a little.")
   */
  longShots?: string[];
  /** false while the company has a warm path (or that is not known yet): nothing is looked up */
  enabled?: boolean;
  /** false: show only what Orbit already found (a chat answer looked already), never search by itself */
  search?: boolean;
  /** the test id of Search again (the plan card keeps its own) */
  againTestId?: string;
  className?: string;
  testId?: string;
}) {
  const found = useCompanyPeople(company, { enabled, search });
  if (found.status === 'idle') return null;
  return (
    <section className={cx('min-w-0', className)} data-testid={testId} data-status={found.status}>
      <CompanyPeopleBody found={found} againTestId={againTestId} weak={weak ?? !!longShots?.length} />
      {longShots?.map((l) => (
        <p key={l} className="mt-2 text-[12.5px] text-ink-3" data-testid="company-people-longshot">
          {l}.
        </p>
      ))}
    </section>
  );
}

/** The list for a lookup already in hand (a page that holds the hook itself). */
export function CompanyPeopleBody({
  found,
  againTestId,
  weak,
}: {
  found: CompanyPeople;
  againTestId?: string;
  /** there are ways in, all faint: the list says it leads because of that */
  weak?: boolean;
}) {
  const name = found.company;
  // the LinkedIn file is in: its people are what is shown, and connecting adds search beyond it (never "not connected")
  const { user } = useSession();
  const fromFile = useLinkedInFile(user?.id);
  const again = found.canSearchAgain ? (
    <Button
      size="sm"
      variant="ghost"
      className="pointer-coarse:min-h-11"
      onClick={() => void found.searchAgain()}
      data-testid={againTestId}
    >
      Search again
    </Button>
  ) : undefined;
  switch (found.status) {
    case 'idle':
      return null;
    case 'not_connected':
      return (
        <Quiet
          testId="company-people-connect"
          action={
            <ButtonLink
              to="/settings/integrations"
              size="sm"
              variant="secondary"
              data-testid="company-people-connect-action"
            >
              Connect
            </ButtonLink>
          }
        >
          {fromFile ? FROM_FILE_LINE : `Connect LinkedIn and Orbit finds people at ${name}.`}
        </Quiet>
      );
    case 'budget':
      return found.people.length ? (
        <Rows found={found} weak={weak} />
      ) : (
        <Quiet testId="company-people-budget">
          Orbit has used today's LinkedIn searches. It looks for people at {name} tomorrow.
        </Quiet>
      );
    case 'error':
      return found.people.length ? (
        <Rows found={found} weak={weak} />
      ) : (
        <Quiet testId="company-people-error" action={again}>
          LinkedIn could not be searched just now.
        </Quiet>
      );
    case 'not_looked':
      return (
        <Quiet
          testId="company-people-not-looked"
          action={
            found.canSearchAgain ? (
              <Button
                size="sm"
                variant="secondary"
                className="pointer-coarse:min-h-11"
                onClick={() => void found.searchAgain()}
                data-testid={againTestId}
              >
                Find people
              </Button>
            ) : undefined
          }
        >
          Orbit has not looked for people at {name} on LinkedIn yet.
        </Quiet>
      );
    case 'none':
      return (
        <Quiet testId="company-people-none" action={again}>
          Orbit found nobody at {name} on LinkedIn yet. It looks again next week.
        </Quiet>
      );
    default:
      // looking, or the answer is in and its rows are still being read: never an empty box
      return found.status === 'searching' || !found.people.length ? (
        <div aria-busy="true" data-testid="company-people-searching">
          <p className="text-[13px] text-ink-3 mb-1">Finding people at {name}…</p>
          <SkeletonRows rows={3} avatar={34} divided />
        </div>
      ) : (
        <Rows found={found} weak={weak} />
      );
  }
}

/**
 * One calm line and at most one quiet action: flat on the page, no box. Kept small and local so the shared empty and
 * error state can replace it.
 */
function Quiet({ children, action, testId }: { children: ReactNode; action?: ReactNode; testId: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid={testId}>
      <p className="text-[13.5px] text-ink-2">{children}</p>
      {action}
    </div>
  );
}

function Rows({ found, weak }: { found: CompanyPeople; weak?: boolean }) {
  const { user } = useSession();
  if (!user) return null;
  return <RowsFor user={user} found={found} weak={weak} />;
}

/** The circle that picks a row, with room around it for a thumb on a phone (the row's own layout does not move). */
function Pick({
  checked,
  mixed,
  label,
  testId,
  onPick,
}: {
  checked: boolean;
  mixed?: boolean;
  label: string;
  testId: string;
  onPick: (on: boolean, shift: boolean) => void;
}) {
  return (
    // quiet until the row is hovered or focused, or while anything on the list is picked (a phone shows it always)
    <label className="flex h-[34px] shrink-0 cursor-pointer items-center justify-center transition-opacity pointer-coarse:-mx-[13px] pointer-coarse:-my-[5px] pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:opacity-100 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 group-data-[selecting]/list:opacity-100 has-[:checked]:opacity-100">
      <PickCircle
        checked={checked}
        mixed={mixed}
        // the whole pick is read from the click, where Shift is known (a range pick)
        onChange={() => {}}
        onClick={(e) => {
          onPick(!checked, e.shiftKey);
          // Shift-click also extends the page's text selection: not wanted here
          if (e.shiftKey) window.getSelection()?.removeAllRanges();
        }}
        label={label}
        size={18}
        testId={testId}
      />
    </label>
  );
}

/** An address Orbit has for someone in People, and how sure it is of it. */
interface Address {
  email: string;
  confidence?: Exclude<Person['emailConfidence'], 'invalid'>;
}

function RowsFor({ user, found, weak }: { user: User; found: CompanyPeople; weak?: boolean }) {
  const nav = useNavigate();
  const toast = useToast();
  const working = useWorking();
  const { ask } = useAskIntro(user, working);
  const { start: startWarmUp } = useStartWarmUp();
  const [all, setAll] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const shown = all ? found.people : found.people.slice(0, SHOWN);
  const first = (f: CompanyFind) => f.name.trim().split(/\s+/)[0] ?? f.name;
  // each row runs on its own: a press answers in that row at once, and the other rows stay pressable meanwhile.
  // `quiet`: one of several started together (the pick menu), which says how they all went in one line at the end
  const run = async <T,>(key: string, fn: () => Promise<T>, quiet = false): Promise<T | undefined> => {
    if (inFlight.current.has(key)) return undefined;
    inFlight.current.add(key);
    setPending((s) => new Set(s).add(key));
    try {
      return await fn();
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      if (!quiet)
        toast.push({ text: m && m.length < 160 ? m : 'That did not work. Try again.', tone: 'bad' });
      return undefined;
    } finally {
      inFlight.current.delete(key);
      setPending((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
    }
  };
  const start = (f: CompanyFind, step: 'warm_up' | 'write') =>
    run(`cf:${f.memberId}`, async () => {
      const r = await startFromCompanyFind(user, f, step);
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad' });
        return;
      }
      if (r.oneClick) {
        await startWarmUp(r.personId, 'reach');
        return;
      }
      if (r.draftId) nav(`/people/${r.personId}?open=${r.draftId}`);
      else
        toast.push({
          text: `Warm-up started for ${first(f)}. The first step is in Drafts.`,
          tone: 'good',
        });
    });
  const askThrough = async (f: CompanyFind) => {
    const via = f.through?.personId;
    if (!via) return;
    // asking for the intro is the step: only now do they join People (no pipeline card; the ask is in Drafts)
    const r = await addCompanyFind(user, f, { pipeline: false });
    if (!r.ok) {
      toast.push({ text: r.message, tone: 'bad' });
      return;
    }
    await ask(via, r.personId, 0.5);
  };

  // ---- picking several, and the menu that acts on them (the one Find people has) --------------------------------
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  // the row a range pick starts from: the last one picked or unpicked by a plain click
  const anchor = useRef<string | undefined>(undefined);
  const pickedRows = shown.filter((f) => picked.has(f.memberId));
  const pick = (key: string, on: boolean, range: boolean) => {
    const from = range ? anchor.current : undefined;
    setPicked((p) =>
      pickRange(
        shown.map((f) => f.memberId),
        p,
        key,
        on,
        from,
      ),
    );
    anchor.current = key;
  };
  const allOn = shown.length > 0 && pickedRows.length === shown.length;
  useEscapeClears(pickedRows.length > 0, () => {
    setPicked(new Set());
    anchor.current = undefined;
  });
  // the address of everyone on the list who is in People: the mail mark is in colour for them, and Email takes them
  const inPeople = shown
    .map((f) => f.personId)
    .filter((x): x is string => !!x)
    .join(',');
  const addresses = useLiveQuery(
    async () => {
      const people = await db.people.bulkGet(inPeople ? inPeople.split(',') : []);
      const out = new Map<string, Address>();
      // an address that failed a check is not one to write to
      for (const p of people)
        if (p?.primaryEmail && p.emailConfidence !== 'invalid')
          out.set(p.id, { email: p.primaryEmail, confidence: p.emailConfidence });
      return out;
    },
    [inPeople],
    new Map<string, Address>(),
  );
  // an address Orbit does not have yet can be looked up for an account, for someone already in People
  const server = isServerUser(user.id);
  const [emailStatus, setEmailStatus] = useState<Record<string, 'not found' | 'could not check'>>({});
  /**
   * Saving the picked who are new, for the pick menu: a few at a time, each row waiting on its own save. Someone who
   * could not be saved is missing from what it hands back, and the menu says so in one line.
   */
  const saveMany = async (finds: CompanyFind[], pipeline: boolean): Promise<Saved | undefined> => {
    const made: Saved['made'] = {};
    const people: Saved['people'] = [];
    const gate = limiter(3);
    await Promise.all(
      finds.map((f) =>
        run(
          `cfs:${f.memberId}`,
          () =>
            gate(async () => {
              const r = await addCompanyFind(user, f, { pipeline });
              if (!r.ok) return;
              made[f.memberId] = r.personId;
              people.push({ id: r.personId, displayName: f.name, chatId: r.chatId });
            }),
          true,
        ),
      ),
    );
    return finds.length && !people.length ? undefined : { made, people };
  };
  // the rows a warm-up from the pick menu is starting for: they say so, whatever their own button reads
  const [warming, setWarming] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * Warm up from the pick menu: the same start as a row's own button (`start`), for each one picked, a few at a time.
   * Every row says it is starting at once; nothing opens, and one line at the end says how many started, who got a
   * message written instead (someone Orbit does not warm up to, a connection say), and how many could not start.
   */
  const warmUpMany = (picks: CompanyFind[]) => {
    // a row already starting from its own button goes on as it is
    const finds = picks.filter((f) => !inFlight.current.has(`cf:${f.memberId}`));
    if (!finds.length) return;
    const keys = finds.map((f) => f.memberId);
    setWarming((w) => new Set([...w, ...keys]));
    const gate = limiter(3);
    void Promise.all(
      finds.map((f) =>
        run(
          `cf:${f.memberId}`,
          () =>
            gate(async (): Promise<'warm' | 'draft' | undefined> => {
              const r = await startFromCompanyFind(user, f, 'warm_up');
              if (!r.ok) return undefined;
              if (!r.oneClick) return r.draftId ? 'draft' : 'warm';
              return (await startWarmUpOneClick(user, r.personId, 'reach')).kind === 'refused'
                ? undefined
                : 'warm';
            }),
          true,
        ),
      ),
    )
      .then((got) => {
        const warm = got.filter((g) => g === 'warm').length;
        const drafts = got.filter((g) => g === 'draft').length;
        const missed = finds.length - warm - drafts;
        const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);
        const said = [
          warm ? `Warm-up started for ${finds.length === 1 ? first(finds[0]!) : people(warm)}.` : '',
          drafts ? `Orbit wrote to ${people(drafts)} instead. It is in Drafts, not sent.` : '',
          missed
            ? warm || drafts
              ? `${missed} could not start.`
              : 'No warm-up could start. Try again.'
            : '',
        ].filter(Boolean);
        toast.push({ text: said.join(' '), tone: missed ? 'bad' : 'good', ttl: 8000 });
      })
      .finally(() =>
        setWarming((w) => {
          const next = new Set(w);
          for (const k of keys) next.delete(k);
          return next;
        }),
      );
  };
  const { menu } = useActOnPicked<CompanyFind>({
    ids: 'company-people',
    user,
    picked: pickedRows.map((f) => ({
      key: f.memberId,
      name: f.name,
      personId: f.personId,
      isNew: !f.personId,
      // everyone here was found on LinkedIn
      onLinkedIn: true,
      email: f.personId ? addresses.get(f.personId)?.email : undefined,
      canFindEmail: server && !!f.personId && emailStatus[f.personId] !== 'not found',
      src: f,
    })),
    server,
    save: saveMany,
    unpick: (finds) =>
      setPicked((p) => {
        const next = new Set(p);
        for (const f of finds) next.delete(f.memberId);
        return next;
      }),
    isBusy: (f) => inFlight.current.has(`cfs:${f.memberId}`) || inFlight.current.has(`cf:${f.memberId}`),
    lookUpEmail: (f) => (f.personId ? findEmail(user, { personId: f.personId }) : undefined),
    warmUp: warmUpMany,
  });

  // the draft the mail mark opened, in a panel over the list; it closes when the student goes anywhere else
  const [draftId, setDraftId] = useState<string>();
  const at = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is the trigger; nothing of it is read
  useEffect(() => {
    setDraftId(undefined);
  }, [at.pathname, at.search]);
  /**
   * The mail mark on someone in People: Orbit's own email to them opens here, over the list. With no address yet it
   * is looked up first, and the row says so when none is found. Only that mark waits.
   */
  const email = (f: CompanyFind) =>
    run(`cfe:${f.memberId}`, async () => {
      const personId = f.personId;
      if (!personId) return;
      if (!addresses.get(personId)) {
        const r = await findEmail(user, { personId });
        if (!r.ok) {
          toast.push({ text: r.message, tone: 'bad' });
          return;
        }
        if (!r.value.email) {
          const status = r.value.emailStatus === 'could not check' ? 'could not check' : 'not found';
          setEmailStatus((s) => ({ ...s, [personId]: status }));
          if (status === 'not found') toast.push({ text: `No email found for ${f.name} yet.`, ttl: 6000 });
          return;
        }
      }
      const draft = await writeEmailTo(user, personId, f.name, toast);
      if (draft) setDraftId(draft);
    });

  return (
    // a container: the rows fit themselves to the list's own width (a page, a chat card, a side panel)
    <div
      className="@container group/list"
      data-testid="company-people-list"
      data-selecting={pickedRows.length > 0 || undefined}
    >
      <div className="mb-2 flex min-h-8 flex-wrap items-start gap-x-3 gap-y-1">
        <Pick
          checked={allOn}
          mixed={pickedRows.length > 0 && !allOn}
          label="Pick everyone on this list"
          testId="company-people-pick-all"
          onPick={(on) => {
            setPicked(on ? new Set(shown.map((f) => f.memberId)) : new Set());
            anchor.current = undefined;
          }}
        />
        <div className="min-w-0 flex-1 basis-40">
          <h3 className="text-[14px] font-medium leading-[20px]">People at {found.company}</h3>
          <p className="text-[12.5px] leading-[18px] text-ink-3" data-testid="company-people-why">
            {weak
              ? 'No strong way in, so these are the best people to write to directly'
              : 'On LinkedIn, best fit for your goals first'}
          </p>
        </div>
        <div className="ml-auto">
          <ActOnPicked count={pickedRows.length} menu={menu} testId="company-people-act" />
        </div>
      </div>
      <ul className="divide-y divide-line-2">
        {shown.map((f) => {
          const starting = pending.has(`cf:${f.memberId}`);
          const saving = pending.has(`cfs:${f.memberId}`);
          const viaFirst = f.through?.firstName;
          const next = bestNextMove(f, { warmUp: found.warmUp });
          const on = picked.has(f.memberId);
          const address = f.personId ? addresses.get(f.personId) : undefined;
          return (
            <li
              key={f.memberId}
              className="group/row py-3 flex flex-wrap items-center gap-x-3 gap-y-2"
              data-testid="company-people-row"
              data-member-id={f.memberId}
              data-picked={on || undefined}
            >
              <div className="flex items-start gap-3 min-w-0 flex-1 basis-44">
                <Pick
                  checked={on}
                  label={`Pick ${f.name}`}
                  testId="company-people-pick"
                  onPick={(to, shift) => pick(f.memberId, to, shift)}
                />
                <Avatar name={f.name} src={f.pictureUrl} id={f.personId} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {f.profileUrl ? (
                      <a
                        href={f.profileUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="font-medium text-[14px] hover:underline truncate"
                        data-testid="company-people-name"
                      >
                        {f.name}
                      </a>
                    ) : (
                      <span className="font-medium text-[14px] truncate" data-testid="company-people-name">
                        {f.name}
                      </span>
                    )}
                  </div>
                  {/* who they say they are: the whole headline, not only the role read from it */}
                  <div className="text-[12.5px] text-ink-3 truncate" data-testid="company-people-line">
                    {taglineOf({ headline: f.headline, title: f.title })}
                  </div>
                  {/* one quiet line of facts about them, dotted: how close, alum, already in People */}
                  {(f.distance && DEGREE[f.distance]) || f.alum || f.personId ? (
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] leading-[16px] text-ink-3">
                      {[
                        f.distance && DEGREE[f.distance] ? (
                          <span key="d" className="tabular" data-testid="company-people-degree">
                            {DEGREE[f.distance]}
                          </span>
                        ) : null,
                        f.alum ? (
                          <span key="a" className="text-ink-2" data-testid="company-people-alum">
                            Alum
                          </span>
                        ) : null,
                        f.personId ? (
                          // already in Orbit: it opens their page. The row keeps its button, so they can still be
                          // warmed up or written to from here
                          <Link
                            key="p"
                            to={`/people/${f.personId}`}
                            className="relative text-ink-2 underline decoration-[#cfcdc9] underline-offset-[3px] hover:decoration-ink pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:content-['']"
                            data-testid="company-people-open"
                          >
                            In People
                          </Link>
                        ) : null,
                      ]
                        .filter(Boolean)
                        .flatMap((el, n) =>
                          n
                            ? [
                                <span key={`s${n}`} aria-hidden>
                                  ·
                                </span>,
                                el,
                              ]
                            : [el],
                        )}
                    </div>
                  ) : null}
                  {f.through && (
                    <div className="text-[12.5px] text-ink-2 mt-0.5" data-testid="company-people-through">
                      Through {viaFirst}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 ml-auto">
                {f.personId && (address || server) && !starting && !saving && (
                  <MailMark
                    name={f.name}
                    email={address?.email}
                    emailConfidence={address?.confidence}
                    emailStatus={emailStatus[f.personId]}
                    canFind={server}
                    busy={pending.has(`cfe:${f.memberId}`)}
                    onPress={() => void email(f)}
                    ids="company-people"
                    className="pointer-coarse:h-11 pointer-coarse:w-11"
                  />
                )}
                {starting || saving ? (
                  <span
                    className="text-[13px] text-ink-3 shimmer pointer-coarse:min-h-11 inline-flex items-center"
                    role="status"
                    data-testid="company-people-starting"
                  >
                    {saving
                      ? 'Saving…'
                      : next.move === 'warm_up' || warming.has(f.memberId)
                        ? 'Starting warm-up…'
                        : 'Writing…'}
                  </span>
                ) : (
                  <Button
                    size="sm"
                    className="pointer-coarse:min-h-11"
                    onClick={() => void (next.move === 'ask' ? askThrough(f) : start(f, next.move))}
                    data-testid={next.move === 'ask' ? 'company-people-ask' : 'company-people-action'}
                    data-move={next.move}
                    aria-label={next.short ? next.label : undefined}
                  >
                    {next.short ? (
                      // the whole of it where there is room; on a narrow list the first word, beside the name
                      <span>
                        {next.short}
                        <span className="hidden @md:inline">{next.label.slice(next.short.length)}</span>
                      </span>
                    ) : (
                      next.label
                    )}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {found.people.length > SHOWN && !all && (
        <button
          type="button"
          className="mt-1 inline-flex items-center gap-1 text-[12.5px] text-ink-2 hover:text-ink pointer-coarse:min-h-11"
          onClick={() => setAll(true)}
          data-testid="company-people-more"
        >
          Show all {found.people.length}
          <ChevronDown size={13} className="text-ink-3" aria-hidden />
        </button>
      )}
      <DraftPanel id={draftId} onClose={() => setDraftId(undefined)} />
    </div>
  );
}
