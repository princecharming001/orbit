/**
 * Send to many (plan 38 §B): the messages, ready, and one button. Each person is a row with their photo, their name,
 * where the message goes (LinkedIn or email, picked for them) and the message itself, changed in place with a click;
 * x leaves someone out. Orbit writes each one; "Write one message for all" swaps the list for one message with their
 * name and company filled in.
 *
 * "Send all" sends everything that can go on one press: the emails at the steady pace (a few a day in each person's
 * morning and early afternoon, under the daily limit, every one through the same approval as a single send), and the
 * LinkedIn messages paced like a person writes them (core safety/linkedinPace.ts): one at a time, a random minute or
 * two apart, a longer pause after a run, in the student's daytime, under LinkedIn's daily limits, the rest the next
 * morning. With more than one LinkedIn message a small pop-up says so first, with when the first and the last go; its
 * "Send them" is the student's approval of every one listed. An account's messages wait on the server, so the tab can
 * close; a line after the press says how many went and when the next goes. Nothing goes that the student did not
 * approve. The pace, the start day and what happens when they reply wait under More, where the defaults are right for
 * most. People Orbit cannot reach are one quiet line at the bottom.
 *
 * Opened from Find people's pick menu (`?batch=id&via=linkedin|email`), People (Select), a company page, the chat's
 * drafts card, or Drafts: `?people=a,b`, `?drafts=x,y`, `?batch=id`.
 */
import type { FunnelInterested, OutboundMessage, Person, User } from '@orbit/core';
import { LINK_REPLY } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronRight, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { usePlaceBefore } from '../components/BackLink';
import { PacedProgress } from '../components/PacedProgress';
import { PacedSendDialog } from '../components/PacedSendDialog';
import { SchedulingLinkField } from '../components/SchedulingLinkField';
import { type BatchRow, db } from '../db/schema';
import { addressUnconfirmed } from '../engine/addressNote';
import {
  applyTemplate,
  type BatchOutcome,
  type BatchVia,
  batchCanSend,
  createBatch,
  dailyEmailCap,
  draftForBatch,
  linkedInBatchReady,
  type PlannedSend,
  planForBatch,
  type RecipientState,
  recipientState,
  scheduleBatch,
  stateWords,
} from '../engine/batch';
import { FIELD_LABELS, fieldsIn, nearTwins, TEMPLATE_FIELDS, type TemplateField } from '../engine/batchText';
import { BATCH_PACES, type BatchPace, clockTime, perDayFor, planDays } from '../engine/batchTime';
import { setDraftText } from '../engine/drafts';
import { saveFunnel } from '../engine/funnels';
import { type PacedPlanItem, paceLinkedIn, planLinkedInFor, studentZone } from '../engine/linkedinPace';
import { setSchedulingLink } from '../engine/settings';
import { isServerUser } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import {
  Avatar,
  Button,
  ChannelMark,
  cx,
  Input,
  PageHeader,
  Skeleton,
  Switch,
  Textarea,
  useToast,
  Working,
} from '../ui';

const TAP = 'pointer-coarse:min-h-11';

const DEFAULT_TEMPLATE = {
  subject: 'Quick question about {company}',
  body: "Hi {first},\n\nI'm a student at {school} and I'm interested in internships at {company}. Would you have 15 minutes in the next couple of weeks to tell me how you think about candidates for your team?\n\nThank you,",
};

interface Row {
  person: Person;
  state: RecipientState;
  /** where the message goes, picked for them: LinkedIn when Orbit can send there, else email */
  channel: 'gmail' | 'linkedin';
  draftId?: string;
  writing?: boolean;
  error?: string;
  /** fields the student's message could not fill for them */
  missing?: TemplateField[];
  /** the student changed this one by hand: the shared message no longer writes over it */
  edited?: boolean;
}

/**
 * What one press did for one message: an email planned for its time, a LinkedIn message sent on the tap, or one paced
 * for its time by the one click (`paced`).
 */
type Outcome = BatchOutcome & { channel: 'gmail' | 'linkedin'; paced?: true };

/** A message that is not ready to go: a gap Orbit marked, or a field left in braces. */
function gapIn(d: Pick<OutboundMessage, 'bodyDraft' | 'bodyFinal' | 'subject' | 'needsInput'>): boolean {
  const text = `${d.subject ?? ''}\n${d.bodyFinal ?? d.bodyDraft}`;
  return (
    !!d.needsInput?.length ||
    /\[ASK USER/i.test(text) ||
    /\{(first|last|name|company|title|school)\}/i.test(text)
  );
}

/** A small pill among a few, for the choices under More. */
function Pill({
  on,
  onClick,
  children,
  testId,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        'h-8 rounded-full border px-3 text-[13px] transition-colors',
        on ? 'border-ink bg-ink text-canvas' : 'border-line bg-canvas text-ink-2 hover:bg-canvas-2',
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

export function SendManyPage() {
  const { user, settings } = useSession();
  const toast = useToast();
  const [params] = useSearchParams();
  const via: BatchVia = params.get('via') === 'email' ? 'email' : 'linkedin';
  // where the student came from (the People list, the chat, a company's page): the end screen offers the way back
  const before = usePlaceBefore();
  const [batch, setBatch] = useState<BatchRow>();
  const [rows, setRows] = useState<Row[]>();
  const [mode, setMode] = useState<'orbit' | 'own'>('orbit');
  const [template, setTemplate] = useState(DEFAULT_TEMPLATE);
  const [pace, setPace] = useState<BatchPace>('steady');
  const [startDate, setStartDate] = useState('');
  const [spread, setSpread] = useState(true);
  const [plan, setPlan] = useState<PlannedSend[]>([]);
  const [cap, setCap] = useState(15);
  const [canSend, setCanSend] = useState<boolean>();
  const [interested, setInterested] = useState<FunnelInterested>('slots');
  const [ownReply, setOwnReply] = useState('');
  const [followUp, setFollowUp] = useState('');
  const [more, setMore] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [sending, setSending] = useState(false);
  // what the press did: the emails planned, and the LinkedIn messages sent or paced
  const [outcomes, setOutcomes] = useState<Outcome[]>();
  // the pop-up before the one click on LinkedIn, with the plan it shows
  const [asking, setAsking] = useState<{ plan: PacedPlanItem[]; at: Date }>();
  const [done, setDone] = useState(false);
  const writingRef = useRef(false);
  // bumped when one message is written, so the next one starts (the row update can land before the flag is down)
  const [pump, setPump] = useState(0);
  const userId = user?.id ?? '';

  // the people (or drafts, or a batch) asked for, once
  useEffect(() => {
    if (!user) return;
    let live = true;
    void (async () => {
      const id = params.get('batch');
      let b = id ? await db.batches.get(id) : undefined;
      if (!b) {
        const draftIds = params.get('drafts')?.split(',').filter(Boolean) ?? [];
        const fromDrafts = (await db.outbound.bulkGet(draftIds)).filter((d): d is OutboundMessage => !!d);
        const personIds = [
          ...new Set([
            ...(params.get('people')?.split(',').filter(Boolean) ?? []),
            ...fromDrafts.map((d) => d.personId),
          ]),
        ];
        b = await createBatch(user, personIds, { draftIds: fromDrafts.map((d) => d.id) });
      }
      const linkedIn = await linkedInBatchReady(user).catch(() => false);
      const people = (await db.people.bulkGet(b.personIds)).filter((p): p is Person => !!p);
      const drafts = (await db.outbound.bulkGet(b.draftIds)).filter((d): d is OutboundMessage => !!d);
      const out: Row[] = [];
      for (const p of people) {
        const d = drafts.find(
          (x) =>
            x.personId === p.id &&
            x.status === 'draft' &&
            (x.channel === 'gmail' || (x.channel === 'linkedin' && linkedIn)),
        );
        // a draft already written goes the way it was written; a draft to an address Orbit built says so
        const state: RecipientState = d
          ? d.channel === 'linkedin'
            ? { state: 'ready', channel: 'linkedin' }
            : { state: 'ready', ...(addressUnconfirmed(p) ? { unconfirmed: true } : {}) }
          : await recipientState(user, p, new Date(), { linkedIn, via });
        out.push({
          person: p,
          state,
          channel: state.state === 'ready' && state.channel === 'linkedin' ? 'linkedin' : 'gmail',
          draftId: d?.id,
        });
      }
      if (!live) return;
      setBatch(b);
      setRows(out);
      setCap(await dailyEmailCap(user.id));
      setCanSend(await batchCanSend(user));
    })();
    return () => {
      live = false;
    };
  }, [userId]);

  const ready = rows?.filter((r) => r.state.state === 'ready') ?? [];
  const aside = rows?.filter((r) => r.state.state !== 'ready') ?? [];
  const draftIds = ready.map((r) => r.draftId).filter((x): x is string => !!x);
  const drafts = useLiveQuery(
    async () => (await db.outbound.bulkGet(draftIds)).filter((d): d is OutboundMessage => !!d),
    [draftIds.join(',')],
    [] as OutboundMessage[],
  );
  const byId = useMemo(() => new Map(drafts.map((d) => [d.id, d])), [drafts]);
  const patch = (personId: string, change: Partial<Row>) =>
    setRows((rs) => rs?.map((r) => (r.person.id === personId ? { ...r, ...change } : r)));

  // each message written one at a time, so the first ones can be read while the rest arrive
  useEffect(() => {
    if (!user || !rows || !batch || writingRef.current) return;
    const next = rows.find((r) => r.state.state === 'ready' && !r.draftId && !r.writing && !r.error);
    if (!next) return;
    writingRef.current = true;
    patch(next.person.id, { writing: true });
    void (async () => {
      try {
        const r = await draftForBatch(user, next.person.id, new Date(), next.channel);
        if (r.draft) {
          patch(next.person.id, { writing: false, draftId: r.draft.id });
          const b = await db.batches.get(batch.id);
          if (b && !b.draftIds.includes(r.draft.id))
            await db.batches.update(batch.id, { draftIds: [...b.draftIds, r.draft.id] });
        } else patch(next.person.id, { writing: false, error: r.why ?? 'Orbit could not write this one' });
      } catch {
        patch(next.person.id, { writing: false, error: 'Orbit could not write this one' });
      } finally {
        writingRef.current = false;
        setPump((n) => n + 1);
      }
    })();
  }, [rows, batch, userId, pump]);

  // the student's own message, written into each draft they have not changed by hand
  useEffect(() => {
    if (!user || mode !== 'own' || !rows) return;
    const t = setTimeout(() => {
      void (async () => {
        for (const r of rows) {
          if (!r.draftId || r.edited) continue;
          const d = await db.outbound.get(r.draftId);
          if (d?.status !== 'draft') continue;
          const { missing } = await applyTemplate(user, d, r.person, template);
          patch(r.person.id, { missing: missing as TemplateField[] });
        }
      })();
    }, 350);
    return () => clearTimeout(t);
  }, [mode, template, rows?.map((r) => `${r.draftId}:${r.edited}`).join(','), userId]);

  // the messages that can go, by email on the plan and on LinkedIn at the pace, in the order listed; one a press
  // already took is not offered again while its new status is on its way
  const tried = new Set(outcomes?.map((o) => o.draftId));
  const goable = ready
    .map((r) => (r.draftId ? byId.get(r.draftId) : undefined))
    .filter((d): d is OutboundMessage => !!d && d.status === 'draft' && !gapIn(d) && !tried.has(d.id));
  const emails = goable.filter((d) => d.channel === 'gmail');
  // email goes only from Orbit (Gmail's send permission); without it the emails wait and the page says so
  const goEmails = canSend === false ? [] : emails;
  const goLinkedIn = goable.filter((d) => d.channel === 'linkedin');
  const goKey = goEmails.map((d) => d.id).join(',');
  useEffect(() => {
    if (!user || outcomes) return;
    let live = true;
    const t = setTimeout(() => {
      const start = startDate ? new Date(`${startDate}T00:00:00`) : undefined;
      void planForBatch(user, goEmails, pace, { start, oneCompanyADay: spread }).then(
        (p) => live && setPlan(p),
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [goKey, pace, startDate, spread, userId, !!outcomes]);

  const days = useMemo(() => planDays(plan.map((p) => p.at)), [plan]);
  const twins = useMemo(
    () =>
      nearTwins(
        goable.map((d) => {
          const p = rows?.find((r) => r.draftId === d.id)?.person;
          return {
            body: d.bodyFinal ?? d.bodyDraft,
            names: [p?.firstName ?? '', p?.lastName ?? '', p?.currentOrganizationRaw ?? ''],
          };
        }),
      ),
    [goable.map((d) => `${d.id}:${(d.bodyFinal ?? d.bodyDraft).length}`).join(',')],
  );
  const stillWriting = ready.some((r) => r.writing || (!r.draftId && !r.error));
  const needsLine = ready.filter((r) => r.draftId && byId.get(r.draftId) && gapIn(byId.get(r.draftId)!));

  if (!user) return null;

  /** The first press: the reply settings kept, the emails planned, and the first LinkedIn message sent. */
  const firstPress = async (): Promise<Outcome[]> => {
    if (!batch) return [];
    // the group's funnel and the reply switch go first, so a fast reply already finds them
    await saveFunnel(user.id, {
      id: batch.id,
      name: batch.name,
      personIds: [...new Set(goable.map((d) => d.personId))],
      interested,
      reply: interested === 'own' ? ownReply : interested === 'link' ? ownReply || undefined : undefined,
      followUp: followUp.trim() || undefined,
      createdAt: batch.createdAt,
    });
    // a name that only counted who was picked now counts who it goes to
    const n = goEmails.length + goLinkedIn.length;
    const name = /^\d+ (people|person), /.test(batch.name)
      ? batch.name.replace(/^\d+ (people|person)/, `${n} ${n === 1 ? 'person' : 'people'}`)
      : batch.name;
    await db.batches.update(batch.id, { name, pace, ...(mode === 'own' ? { template } : {}) });
    // the times shown are worked out a beat after the list settles: a press before then (or after the list changed)
    // works them out now, so an email is never left out of the plan for being quick
    const planned = new Set(plan.map((p) => p.draftId));
    const current = goEmails.length === planned.size && goEmails.every((d) => planned.has(d.id));
    const times = current
      ? plan
      : await planForBatch(user, goEmails, pace, {
          start: startDate ? new Date(`${startDate}T00:00:00`) : undefined,
          oneCompanyADay: spread,
        });
    if (!times.length) return [];
    return (await scheduleBatch(user, batch.id, times)).map((o) => ({ ...o, channel: 'gmail' as const }));
  };

  /** One LinkedIn message alone, sent on this tap through the same approval as a single send. */
  const sendOnLinkedIn = async (d: OutboundMessage): Promise<Outcome> => {
    const p = rows?.find((r) => r.draftId === d.id)?.person;
    const error = await runApproval(user, d, d.bodyFinal ?? d.bodyDraft, undefined, toast, p?.firstName);
    if (batch) {
      const b = await db.batches.get(batch.id);
      if (b && !b.draftIds.includes(d.id))
        await db.batches.update(batch.id, { draftIds: [...b.draftIds, d.id] });
    }
    return error
      ? { draftId: d.id, ok: false, error, channel: 'linkedin' }
      : { draftId: d.id, ok: true, at: new Date().toISOString(), channel: 'linkedin' };
  };

  const scheduledToast = (out: Outcome[]) => {
    const planned = out.filter((o) => o.ok && o.channel === 'gmail').length;
    if (planned)
      toast.push({ text: `${planned} ${planned === 1 ? 'email' : 'emails'} scheduled.`, tone: 'good' });
  };

  /** More than one LinkedIn message: the pop-up first, with the plan as it stands now. */
  const askPaced = async () => {
    setSending(true);
    setEditing(undefined);
    try {
      const at = new Date();
      setAsking({ plan: await planLinkedInFor(user, goLinkedIn, at), at });
    } finally {
      setSending(false);
    }
  };

  /** "Send them": the emails planned as ever, and every LinkedIn message approved for its paced time. */
  const sendPaced = async () => {
    const clickedAt = new Date();
    setSending(true);
    try {
      const emails = await firstPress();
      // worked out again from the click (the same seed): the times shown, moved by however long the pop-up was read
      const plan = await planLinkedInFor(user, goLinkedIn, clickedAt);
      const paced = (await paceLinkedIn(user, batch?.id, plan, clickedAt)).map((o) => ({
        ...o,
        channel: 'linkedin' as const,
        paced: true as const,
      }));
      const out = [...emails, ...paced];
      setAsking(undefined);
      setOutcomes(out);
      setDone(true);
      scheduledToast(out);
    } finally {
      setSending(false);
    }
  };

  const press = async () => {
    if (goLinkedIn.length > 1) return askPaced();
    setSending(true);
    setEditing(undefined);
    try {
      let out = await firstPress();
      // one LinkedIn message is its own tap, on this press
      const one = goLinkedIn[0];
      if (one) out = [...out, await sendOnLinkedIn(one)];
      setOutcomes(out);
      setDone(true);
      scheduledToast(out);
    } finally {
      setSending(false);
    }
  };

  if (done && batch)
    return <Done user={user} batch={batch} out={outcomes ?? []} rows={rows ?? []} before={before} />;

  const perDay = perDayFor(pace, cap);
  const last = days[days.length - 1];
  const total = goEmails.length + goLinkedIn.length;
  const started = !!outcomes;
  const label = total <= 1 ? 'Send' : `Send all ${total}`;
  // one quiet line under the button: how the emails spread, and that LinkedIn goes one at a time
  const paceLine = [
    days.length > 1 ? `Goes out over ${days.length} days, up to ${perDay} a day.` : '',
    goLinkedIn.length > 1 ? 'LinkedIn messages go one at a time, a minute or two apart.' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const count = rows ? ready.length : undefined;
  // the reason, when everyone left out shares it ("no LinkedIn or email")
  const reasons = new Set(aside.map((r) => stateWords(r.state, r.person.firstName)));
  const shared = reasons.size === 1 ? [...reasons][0] : undefined;
  return (
    <div className="max-w-[760px] pb-6" data-testid="send-many">
      <PageHeader
        title={
          count === undefined
            ? 'Messages'
            : count === 1
              ? 'Message to 1 person'
              : `Messages to ${count} people`
        }
      />
      {canSend === false && emails.length > 0 && (
        <p className="mb-4 text-[13px] text-ink-2" data-testid="send-many-no-gmail">
          {emails.length === 1 ? 'The email waits' : `The ${emails.length} emails wait`} until Gmail can send
          for you.{' '}
          <Link to="/settings/integrations" className="font-medium text-accent hover:underline">
            Connect Gmail
          </Link>
        </p>
      )}

      {!rows ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
      ) : !rows.length ? (
        <p className="text-[13.5px] text-ink-3">
          Nobody picked yet. Select people on{' '}
          <Link to="/people?view=list" className="underline underline-offset-2">
            People
          </Link>{' '}
          and choose Write to them.
        </p>
      ) : (
        <>
          {mode === 'own' ? (
            // one message for all: the list gives way to one editor, and how it reads for the first person
            <>
              <TemplateEditor template={template} onChange={setTemplate} school={user.school} />
              <OwnPreview rows={ready} byId={byId} />
            </>
          ) : (
            <ul className="divide-y divide-line-2 border-y border-line-2" data-testid="send-many-messages">
              {ready.map((r) => (
                <MessageRow
                  key={r.person.id}
                  row={r}
                  draft={r.draftId ? byId.get(r.draftId) : undefined}
                  editing={editing === r.person.id}
                  onEdit={() => setEditing(r.person.id)}
                  onDone={() => setEditing((e) => (e === r.person.id ? undefined : e))}
                  onEdited={() => patch(r.person.id, { edited: true })}
                  onRemove={() => setRows((rs) => rs?.filter((x) => x.person.id !== r.person.id))}
                  sent={!!outcomes?.some((o) => o.draftId === r.draftId)}
                />
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
            {stillWriting ? (
              <span className="inline-flex items-center gap-1.5" data-testid="send-many-writing">
                <Working /> Writing {ready.filter((r) => r.draftId).length + 1} of {ready.length}
              </span>
            ) : needsLine.length ? (
              <span className="text-warn">
                {needsLine.length === 1 ? '1 needs a line' : `${needsLine.length} need a line`} before it can
                go
              </span>
            ) : null}
            {mode === 'orbit' && ready.length > 1 && !started && (
              <button
                type="button"
                className="underline-offset-2 hover:text-ink hover:underline"
                onClick={() => setMode('own')}
                data-testid="send-many-mode-own"
              >
                Write one message for all
              </button>
            )}
            {mode === 'own' && !started && (
              // each message as it now reads, to change one by hand
              <button
                type="button"
                className="underline-offset-2 hover:text-ink hover:underline"
                onClick={() => {
                  setMode('orbit');
                  setRows((rs) => rs?.map((r) => ({ ...r, missing: undefined })));
                }}
                data-testid="send-many-mode-orbit"
              >
                Show each message
              </button>
            )}
            {!started && (
              <button
                type="button"
                className="inline-flex items-center gap-1 underline-offset-2 hover:text-ink hover:underline"
                aria-expanded={more}
                onClick={() => setMore((v) => !v)}
                data-testid="send-many-more"
              >
                <ChevronRight
                  size={13}
                  aria-hidden
                  className={cx('transition-transform', more && 'rotate-90')}
                />
                More
              </button>
            )}
          </div>
          {twins >= 3 && twins >= goable.length * 0.3 && (
            <p className="mt-2 text-[12.5px] text-warn" data-testid="send-many-similar">
              {twins} of these read nearly the same. A line about each person keeps them out of spam.
            </p>
          )}
          {more && !started && (
            <MorePanel
              user={user}
              settings={settings}
              pace={pace}
              setPace={setPace}
              cap={cap}
              startDate={startDate}
              setStartDate={setStartDate}
              spread={spread}
              setSpread={setSpread}
              plan={plan}
              days={days}
              perDay={perDay}
              lastLabel={last?.label}
              interested={interested}
              setInterested={setInterested}
              ownReply={ownReply}
              setOwnReply={setOwnReply}
              followUp={followUp}
              setFollowUp={setFollowUp}
            />
          )}
          {aside.length > 0 && (
            <details className="mt-5 group" data-testid="send-many-aside">
              <summary className="cursor-pointer list-none inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 hover:text-ink">
                <ChevronRight size={13} className="group-open:rotate-90 transition-transform" aria-hidden />
                {aside.length} could not be reached
                {shared ? `: ${shared.charAt(0).toLowerCase()}${shared.slice(1)}` : ''}
              </summary>
              <ul className="mt-2 divide-y divide-line-2">
                {aside.map((r) => (
                  <li key={r.person.id} className="flex items-center gap-3 py-2 text-[13px]">
                    <Avatar name={r.person.displayName} src={r.person.photoUrl} id={r.person.id} size={24} />
                    <Link to={`/people/${r.person.id}`} className="font-medium hover:underline">
                      {r.person.displayName}
                    </Link>
                    <span className="text-ink-3 text-[12.5px]" data-testid="send-many-aside-why">
                      {stateWords(r.state, r.person.firstName)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {rows && rows.length > 0 && (
        <div
          // the page fades out under the button, so the line beside it never sits on a message scrolling past
          className="sticky bottom-0 z-20 -mx-1 mt-4 flex flex-col items-stretch gap-1.5 px-1 pt-6 pb-3 sm:flex-row sm:items-center sm:justify-end sm:gap-3"
          style={{ background: 'linear-gradient(to top, var(--color-page) 70%, transparent)' }}
          data-testid="send-many-bar"
        >
          {paceLine && (
            <span
              className="order-2 text-center text-[12.5px] text-ink-3 sm:order-1 sm:text-right"
              data-testid="send-many-pace-line"
            >
              {paceLine}
            </span>
          )}
          <Button
            variant="primary"
            size="lg"
            className={cx(TAP, 'order-1 w-full shadow-[0_8px_24px_rgba(0,0,0,0.12)] sm:order-2 sm:w-auto')}
            disabled={!total || stillWriting || !batch}
            loading={sending}
            onClick={() => void press()}
            data-testid="send-many-schedule"
          >
            {label}
          </Button>
        </div>
      )}
      <PacedSendDialog
        open={!!asking}
        plan={asking?.plan ?? []}
        now={asking?.at ?? new Date()}
        zone={studentZone(user)}
        server={isServerUser(user.id)}
        busy={sending}
        onConfirm={() => void sendPaced()}
        onClose={() => {
          if (!sending) setAsking(undefined);
        }}
      />
    </div>
  );
}

/** The rarely needed: the pace, the start day, the day plan, and what happens when they reply. */
function MorePanel(p: {
  user: { id: string; timezone?: string };
  settings?: { schedulingLink?: string } | null;
  pace: BatchPace;
  setPace: (p: BatchPace) => void;
  cap: number;
  startDate: string;
  setStartDate: (d: string) => void;
  spread: boolean;
  setSpread: (v: boolean) => void;
  plan: PlannedSend[];
  days: ReturnType<typeof planDays>;
  perDay: number;
  lastLabel?: string;
  interested: FunnelInterested;
  setInterested: (i: FunnelInterested) => void;
  ownReply: string;
  setOwnReply: (t: string) => void;
  followUp: string;
  setFollowUp: (t: string) => void;
}) {
  return (
    <div
      className="mt-3 space-y-5 rounded-[10px] bg-canvas-2/60 p-4 text-[13px]"
      data-testid="send-many-when"
    >
      <div>
        <div className="mb-2 font-medium">Pace for the emails</div>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(BATCH_PACES) as BatchPace[]).map((k) => (
            <Pill key={k} on={p.pace === k} onClick={() => p.setPace(k)} testId={`send-many-pace-${k}`}>
              {k === 'faster'
                ? `Faster, up to ${p.cap} a day`
                : `${BATCH_PACES[k].title}, ${BATCH_PACES[k].line.charAt(0).toLowerCase()}${BATCH_PACES[k].line.slice(1)}`}
            </Pill>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <label className="inline-flex items-center gap-2">
            <span className="text-ink-2">Start</span>
            <Input
              type="date"
              value={p.startDate}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(e) => p.setStartDate(e.target.value)}
              className="h-8 w-[10.5rem]"
              aria-label="Start on"
              data-testid="send-many-start"
            />
          </label>
          <label className="inline-flex items-center gap-2">
            <Switch checked={p.spread} onChange={p.setSpread} label="One person per company a day" />
            <span className="text-ink-2">One person per company a day</span>
          </label>
        </div>
        {p.plan.length > 0 && (
          <div className="mt-3" data-testid="send-many-plan">
            <ul className="space-y-1">
              {p.days.map((d) => (
                <li key={d.key} className="flex items-center gap-3 text-[12.5px]" data-testid="send-many-day">
                  <span className="w-[6.5rem] shrink-0 font-medium">{d.label}</span>
                  <span className="tabular text-ink-2">
                    {d.count} {d.count === 1 ? 'email' : 'emails'}
                  </span>
                  <span className="tabular text-ink-3">
                    {clockTime(d.first)}
                    {d.count > 1 ? ` to ${clockTime(d.last)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[12.5px] text-ink-3" data-testid="send-many-summary">
              {p.plan.length} {p.plan.length === 1 ? 'email' : 'emails'} over {p.days.length}{' '}
              {p.days.length === 1 ? 'day' : 'days'}, at most {p.perDay} a day. The last one goes{' '}
              {p.lastLabel}. Each goes in the person's own morning or early afternoon, never on a holiday.
              {!isServerUser(p.user.id) && ' Orbit sends from this browser, so keep it open at those times.'}
            </p>
          </div>
        )}
      </div>
      <div data-testid="send-many-replies">
        <div className="mb-2 font-medium">When someone is interested</div>
        <div className="flex flex-wrap gap-1.5">
          <Pill
            on={p.interested === 'slots'}
            onClick={() => p.setInterested('slots')}
            testId="send-many-interested-slots"
          >
            Offer three times
          </Pill>
          <Pill
            on={p.interested === 'link'}
            onClick={() => p.setInterested('link')}
            testId="send-many-interested-link"
          >
            Send my booking link
          </Pill>
          <Pill
            on={p.interested === 'own'}
            onClick={() => p.setInterested('own')}
            testId="send-many-interested-own"
          >
            My own reply
          </Pill>
        </div>
        {p.interested === 'link' && (
          <div className="mt-3 max-w-xl space-y-3">
            {!p.settings?.schedulingLink && (
              <SchedulingLinkField
                user={p.user}
                value={p.settings?.schedulingLink}
                onChange={(link) => void setSchedulingLink(p.user.id, link)}
              />
            )}
            <Textarea
              rows={5}
              value={p.ownReply || LINK_REPLY}
              onChange={(e) => p.setOwnReply(e.target.value)}
              aria-label="The reply with your booking link"
              data-testid="send-many-link-reply"
            />
          </div>
        )}
        {p.interested === 'own' && (
          <Textarea
            rows={4}
            className="mt-3 max-w-xl"
            value={p.ownReply}
            onChange={(e) => p.setOwnReply(e.target.value)}
            placeholder="Hi {first}, thank you so much. Could I send you my resume for the {company} role first?"
            aria-label="Your reply when someone is interested"
            data-testid="send-many-own-reply"
          />
        )}
        <div className="mt-4 mb-1 font-medium">When they do not answer</div>
        <Textarea
          rows={2}
          className="max-w-xl"
          value={p.followUp}
          onChange={(e) => p.setFollowUp(e.target.value)}
          placeholder="Orbit drafts one follow-up a few days later. Write your own here, or leave it to Orbit."
          aria-label="Your follow-up"
          data-testid="send-many-follow-up"
        />
      </div>
    </div>
  );
}

/** How the one message reads for the first person, and who it cannot fill in for. */
function OwnPreview({ rows, byId }: { rows: Row[]; byId: Map<string, OutboundMessage> }) {
  const first = rows.find((r) => r.draftId && byId.get(r.draftId));
  const d = first?.draftId ? byId.get(first.draftId) : undefined;
  const short = rows.filter((r) => r.missing?.length);
  if (!first || !d) return null;
  return (
    <div className="mt-4 rounded-[10px] bg-canvas-2/60 p-3.5 text-[13.5px]" data-testid="send-many-preview">
      <div className="mb-1 text-[12.5px] text-ink-3">For {first.person.firstName}, it reads</div>
      {d.channel === 'gmail' && d.subject && <div className="font-medium">{d.subject}</div>}
      <p className="whitespace-pre-line text-ink-2 line-clamp-6">{d.bodyFinal ?? d.bodyDraft}</p>
      {short.length > 0 && (
        <p className="mt-2 text-[12.5px] text-warn">
          Orbit cannot fill in everything for {short.map((r) => r.person.firstName).join(', ')}. Show each
          message to write it in where the braces are.
        </p>
      )}
    </div>
  );
}

function TemplateEditor({
  template,
  onChange,
  school,
}: {
  template: { subject: string; body: string };
  onChange: (t: { subject: string; body: string }) => void;
  school?: string;
}) {
  const body = useRef<HTMLTextAreaElement>(null);
  const used = fieldsIn(`${template.subject}\n${template.body}`);
  const insert = (f: TemplateField) => {
    const el = body.current;
    const token = `{${f}}`;
    if (!el) return onChange({ ...template, body: `${template.body}${token}` });
    const at = el.selectionStart ?? template.body.length;
    const next = `${template.body.slice(0, at)}${token}${template.body.slice(el.selectionEnd ?? at)}`;
    onChange({ ...template, body: next });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <div className="space-y-2" data-testid="send-many-template">
      <Input
        value={template.subject}
        onChange={(e) => onChange({ ...template, subject: e.target.value })}
        aria-label="Subject"
        placeholder="Subject, for the emails"
        data-testid="send-many-template-subject"
      />
      <Textarea
        ref={body}
        rows={8}
        value={template.body}
        onChange={(e) => onChange({ ...template, body: e.target.value })}
        aria-label="Your message"
        data-testid="send-many-template-body"
      />
      <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
        <span className="text-ink-3 mr-1">Insert</span>
        {TEMPLATE_FIELDS.filter((f) => f !== 'name').map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => insert(f)}
            className={cx(
              'h-7 px-2.5 rounded-full border text-[12px] transition-colors',
              used.includes(f)
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-line hover:bg-canvas-2',
            )}
            data-testid={`send-many-insert-${f}`}
          >
            {f === 'school' ? `Your school${school ? ` (${school})` : ''}` : FIELD_LABELS[f]}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * One person and their message, ready. A click on the message opens it in place to change (the email's subject
 * too); it is kept when the box loses focus. x leaves them out of this batch.
 */
function MessageRow({
  row,
  draft,
  editing,
  onEdit,
  onDone,
  onEdited,
  onRemove,
  sent,
}: {
  row: Row;
  draft?: OutboundMessage;
  editing: boolean;
  onEdit: () => void;
  onDone: () => void;
  onEdited: () => void;
  onRemove: () => void;
  /** it went (or was planned) on an earlier press: no more changes or leaving out */
  sent: boolean;
}) {
  const p = row.person;
  const channel =
    draft?.channel === 'linkedin' || (!draft && row.channel === 'linkedin') ? 'linkedin' : 'gmail';
  const body = draft ? (draft.bodyFinal ?? draft.bodyDraft) : '';
  const [text, setText] = useState(body);
  const [subject, setSubject] = useState(draft?.subject ?? '');
  useEffect(() => {
    if (!editing) {
      setText(body);
      setSubject(draft?.subject ?? '');
    }
  }, [body, draft?.subject, editing]);
  const gap = draft ? gapIn(draft) : false;
  const save = async () => {
    if (!draft) return;
    if (text === body && subject === (draft.subject ?? '')) return;
    await setDraftText(draft.id, { body: text, subject });
    onEdited();
  };
  const where =
    channel === 'linkedin' ? 'on LinkedIn' : `to ${draft?.toEmail ?? p.primaryEmail ?? 'their email'}`;
  return (
    <li
      className="flex items-start gap-3 py-3.5"
      data-testid="send-many-row"
      data-person-id={p.id}
      data-channel={channel}
    >
      <Link to={`/people/${p.id}`} className="shrink-0" tabIndex={-1} aria-hidden>
        <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={32} />
      </Link>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <Link to={`/people/${p.id}`} className="min-w-0 truncate text-[14px] font-medium hover:underline">
            {p.displayName}
          </Link>
          <ChannelMark channel={channel} size={14} />
          {gap && (
            <span className="shrink-0 text-[12px] font-medium text-warn" data-testid="send-many-needs-line">
              Needs a line
            </span>
          )}
          {!sent && (
            <button
              type="button"
              className="ml-auto -mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-canvas-2 hover:text-ink"
              aria-label={`Leave ${p.firstName} out`}
              title={`Leave ${p.firstName} out`}
              onClick={onRemove}
              data-testid="send-many-remove"
            >
              <X size={14} aria-hidden />
            </button>
          )}
        </div>
        {row.writing || (!draft && !row.error) ? (
          <span className="mt-1 inline-flex items-center gap-1.5 text-[13px] text-ink-3">
            <Working /> Writing
          </span>
        ) : row.error ? (
          <p className="mt-1 text-[13px] text-bad">{row.error}</p>
        ) : editing && draft ? (
          <div className="mt-1.5 space-y-1.5" data-testid="send-many-editor">
            {channel === 'gmail' && (
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                onBlur={() => void save()}
                aria-label={`Subject to ${p.firstName}`}
                className="h-8 text-[13.5px]"
              />
            )}
            <Textarea
              rows={Math.min(10, Math.max(4, text.split('\n').length + 1))}
              value={text}
              autoFocus
              onChange={(e) => setText(e.target.value)}
              onBlur={() => void save()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  void save().then(onDone);
                }
              }}
              aria-label={`Message to ${p.firstName}`}
              className="text-[13.5px]"
              data-testid="send-many-editor-body"
            />
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-3">
              <span className="truncate">Goes {where}</span>
              <button
                type="button"
                className="shrink-0 font-medium text-ink-2 hover:text-ink"
                onClick={() => void save().then(onDone)}
              >
                Done
              </button>
            </div>
            {row.missing?.length ? (
              <p className="text-[12.5px] text-warn">
                Orbit has no {row.missing.map((m) => FIELD_LABELS[m].toLowerCase()).join(' or ')} for{' '}
                {p.firstName}: write it in where the braces are.
              </p>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            className="mt-0.5 block w-full rounded-[6px] text-left text-[13.5px] leading-relaxed text-ink-2 hover:bg-canvas-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 disabled:hover:bg-transparent"
            onClick={onEdit}
            disabled={sent}
            aria-label={`Change the message to ${p.firstName}`}
          >
            {channel === 'gmail' && draft?.subject && (
              <span className="block font-medium text-ink">{draft.subject}</span>
            )}
            <span className="line-clamp-4 whitespace-pre-line">{body}</span>
          </button>
        )}
      </div>
    </li>
  );
}

function Done({
  user,
  batch,
  out,
  rows,
  before,
}: {
  user: User;
  batch: BatchRow;
  out: Outcome[];
  rows: Row[];
  /** the page this was opened from, when there is one */
  before?: { label: string; go: () => void };
}) {
  const planned = out.filter((o): o is Extract<Outcome, { ok: true }> => o.ok && o.channel === 'gmail');
  const sentLi = out.filter((o) => o.ok && o.channel === 'linkedin' && !o.paced);
  const pacedLi = out.filter((o) => o.ok && o.channel === 'linkedin' && o.paced);
  const bad = out.filter((o): o is Extract<Outcome, { ok: false }> => !o.ok);
  const name = (draftId: string) => rows.find((r) => r.draftId === draftId)?.person;
  const first = [...planned].sort((a, b) => a.at.localeCompare(b.at))[0];
  const firstWho = first ? name(first.draftId) : undefined;
  const title = [
    planned.length ? `${planned.length} ${planned.length === 1 ? 'email' : 'emails'} scheduled` : '',
    sentLi.length ? `${sentLi.length} sent on LinkedIn` : '',
    pacedLi.length
      ? `${pacedLi.length} LinkedIn ${pacedLi.length === 1 ? 'message' : 'messages'} on ${pacedLi.length === 1 ? 'its' : 'their'} way`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className="max-w-[760px]" data-testid="send-many-done">
      <PageHeader title={title || 'Nothing went'} subtitle={batch.name} />
      {pacedLi.length > 0 && (
        <div className="mb-3 space-y-1" data-testid="send-many-done-paced">
          <PacedProgress user={user} ids={pacedLi.map((o) => o.draftId)} />
          <p className="text-[12.5px] text-ink-3">
            One at a time, a minute or two apart. You can leave this page
            {isServerUser(user.id) ? ' or close the tab' : ''}.
          </p>
        </div>
      )}
      {first && (
        <p className="text-[14px] text-ink-2" data-testid="send-many-done-first">
          The first email goes to {firstWho?.displayName ?? 'them'}{' '}
          {new Date(first.at).toLocaleString('en-US', {
            weekday: 'long',
            hour: 'numeric',
            minute: '2-digit',
          })}
          . You can move or cancel any of them until then.
        </p>
      )}
      {bad.length > 0 && (
        <div className="mt-6">
          <div className="text-[13.5px] font-medium mb-2">
            {bad.length} {bad.length === 1 ? 'stayed a draft' : 'stayed drafts'}
          </div>
          <ul className="divide-y divide-line-2 border-y border-line-2" data-testid="send-many-done-held">
            {bad.map((b) => {
              const p = name(b.draftId);
              return (
                <li key={b.draftId} className="py-2.5 text-[13.5px]">
                  <span className="font-medium">{p?.displayName ?? 'Someone'}</span>
                  <span className="text-ink-3"> · {b.error}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="mt-8 flex flex-wrap gap-2">
        {planned.length > 0 || pacedLi.length > 0 ? (
          <Link to="/inbox?tab=scheduled">
            <Button variant="primary" data-testid="send-many-see-queue">
              See the queue
            </Button>
          </Link>
        ) : (
          <Link to="/inbox">
            <Button variant="primary" data-testid="send-many-see-queue">
              Open Drafts
            </Button>
          </Link>
        )}
        {before ? (
          <Button variant="secondary" onClick={before.go} data-testid="send-many-back">
            {before.label}
          </Button>
        ) : (
          <Link to="/people?view=list">
            <Button variant="secondary" data-testid="send-many-back">
              Back to People
            </Button>
          </Link>
        )}
      </div>
    </div>
  );
}
