/**
 * PACING (off): Send to many as it was with pacing on, kept whole so it can come back (PACING_ENABLED in core,
 * docs/pacing.md). SendMany.tsx renders this page only while the switch is on; with it off the page there sends on
 * the press, or at one time the student picks.
 *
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
 * approve. The pace for the emails waits under More, where the default is right for most; the start is now, one person
 * per company a day, and an interested reply gets three times offered (the group's funnel, kept with the batch).
 * People Orbit cannot reach are one quiet line at the bottom.
 *
 * Opened from Find people's pick menu (`?batch=id&via=linkedin|email`), People (Select), a company page, the chat's
 * drafts card, or Drafts: `?people=a,b`, `?drafts=x,y`, `?batch=id`.
 */
import type { OutboundMessage, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { usePlaceBefore } from '../components/BackLink';
import { FitTextarea } from '../components/FitTextarea';
import { PacedProgress } from '../components/PacedProgress';
import { PacedSendDialog } from '../components/PacedSendDialog';
import { previewText } from '../components/previewText';
import { type BatchRow, db } from '../db/schema';
import { addressUnconfirmed } from '../engine/addressNote';
import {
  applyTemplate,
  type BatchOutcome,
  type BatchVia,
  batchCanSend,
  createBatch,
  dailyEmailCap,
  discardBatch,
  draftForBatch,
  FIRST_KINDS,
  keepDraft,
  keptWords,
  leftOutLine,
  linkedInBatchReady,
  type PlannedSend,
  planForBatch,
  type RecipientState,
  recipientState,
  scheduleBatch,
  stateWords,
  templateMayWrite,
  undoDiscard,
} from '../engine/batch';
import {
  FIELD_LABELS,
  fieldsIn,
  PLAIN_WORDS,
  TEMPLATE_FIELDS,
  type TemplateField,
} from '../engine/batchText';
import { BATCH_PACES, type BatchPace, perDayFor, planDays, weeksSpanned } from '../engine/batchTime';
import { discardDraft, setDraftText } from '../engine/drafts';
import { saveFunnel } from '../engine/funnels';
import { DRAFTS_AT_ONCE } from '../engine/instant';
import { type PacedPlanItem, paceLinkedIn, planLinkedInFor, studentZone } from '../engine/linkedinPace';
import { mailAddress } from '../engine/mailAddress';
import { isServerUser } from '../integrations/orbitApi';
import { useSession } from '../state/session';
import {
  Avatar,
  Button,
  ButtonLink,
  ChannelMark,
  cx,
  Input,
  Modal,
  PageHeader,
  Skeleton,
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
  /** its words so far, while they are being written */
  soFar?: string;
  error?: string;
  /** fields the student's message could not fill for them */
  missing?: TemplateField[];
  /** the student changed this one by hand: the shared message no longer writes over it */
  edited?: boolean;
  /** the draft was there before the batch asked for it: it keeps its own words and subject */
  kept?: boolean;
}

/**
 * What one press did for one message: an email planned for its time, a LinkedIn message sent on the tap, or one paced
 * for its time by the one click (`paced`).
 */
type Outcome = BatchOutcome & { channel: 'gmail' | 'linkedin'; paced?: true };

/**
 * How a press goes when it is not all of it at the usual pace: only the first few (the rest stay drafts), or the emails
 * spread at the student's own goal for the week. Either way it is the student's press; nothing goes on its own.
 */
type PressWay = { first?: number; perWeek?: number };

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

export function SendManyPacedPage() {
  const { user } = useSession();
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
  const [plan, setPlan] = useState<PlannedSend[]>([]);
  const [cap, setCap] = useState(15);
  const [canSend, setCanSend] = useState<boolean>();
  const [more, setMore] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [sending, setSending] = useState(false);
  // Discard was pressed: a big batch takes a moment, so the button says so and cannot be pressed twice (V-12)
  const [discarding, setDiscarding] = useState(false);
  // what the press did: the emails planned, and the LinkedIn messages sent or paced
  const [outcomes, setOutcomes] = useState<Outcome[]>();
  // the pop-up before the one click on LinkedIn, with the plan it shows
  const [asking, setAsking] = useState<{ plan: PacedPlanItem[]; at: Date }>();
  const [done, setDone] = useState(false);
  // the people whose message is being written right now: a few at a time (DRAFTS_AT_ONCE)
  const writingRef = useRef(new Set<string>());
  // bumped when one message is written, so the next one starts (the row update can land before the flag is down)
  const [pump, setPump] = useState(0);
  const userId = user?.id ?? '';
  const nav = useNavigate();
  // the student's own goal for first messages in a week (Settings > Goals): a batch above it asks before it goes
  const settings = useLiveQuery(() => (userId ? db.settings.get(userId) : undefined), [userId]);
  const weeklyGoal = settings?.weeklyOutreachTarget ?? 4;
  // the press waits on one plain confirm when the batch is bigger than the goal or the day's limit
  const [confirming, setConfirming] = useState(false);
  // how many weeks the emails take at the student's goal, worked out when the confirm opens
  const [spreadWeeks, setSpreadWeeks] = useState<number>();
  // what the end screen says besides the count: the rest still waiting, or how long the emails take
  const [afterNote, setAfterNote] = useState<string>();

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
      const own = new Set(b.draftIds);
      const kept = new Set(b.keptDraftIds ?? []);
      const out: Row[] = [];
      for (const p of people) {
        const d = drafts.find(
          (x) =>
            x.personId === p.id &&
            x.status === 'draft' &&
            (x.channel === 'gmail' || (x.channel === 'linkedin' && linkedIn)),
        );
        // who they are to the student now: someone already talking, with a draft of another kind, or with a message
        // on its way is left out, whatever was written for them before
        const now = await recipientState(user, p, new Date(), { linkedIn, via, ownDraftIds: own });
        // a draft already written goes the way it was written; a draft to an address Orbit built says so
        const goes = !!d && ['ready', 'wait', 'no_email', 'bad_email'].includes(now.state);
        const state: RecipientState = goes
          ? d.channel === 'linkedin'
            ? { state: 'ready', channel: 'linkedin' }
            : { state: 'ready', ...(addressUnconfirmed(p) ? { unconfirmed: true } : {}) }
          : now;
        // a message the batch wrote for someone now left out does not wait in Drafts for a cold note to go out
        if (d && !goes && !kept.has(d.id)) await discardDraft(d.id);
        out.push({
          person: p,
          state,
          channel: state.state === 'ready' && state.channel === 'linkedin' ? 'linkedin' : 'gmail',
          draftId: goes ? d.id : undefined,
          kept: goes && kept.has(d.id),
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

  // a few messages written side by side, so the first ones can be read while the rest arrive
  useEffect(() => {
    if (!user || !rows || !batch || writingRef.current.size >= DRAFTS_AT_ONCE) return;
    const next = rows.find(
      (r) =>
        r.state.state === 'ready' &&
        !r.draftId &&
        !r.writing &&
        !r.error &&
        !writingRef.current.has(r.person.id),
    );
    if (!next) return;
    // marking the row runs this again, which starts the one after it until enough are being written
    writingRef.current.add(next.person.id);
    patch(next.person.id, { writing: true });
    void (async () => {
      try {
        const r = await draftForBatch(user, next.person.id, new Date(), next.channel, undefined, (soFar) =>
          patch(next.person.id, { soFar }),
        );
        if (r.draft) {
          // a draft that was there before the batch asked keeps its own words and subject
          patch(next.person.id, { writing: false, draftId: r.draft.id, kept: !!r.reused });
          if (r.reused) await keepDraft(batch.id, r.draft.id);
          const draftId = r.draft.id;
          // read and written in one step: another message may land in the same moment
          await db.batches
            .where('id')
            .equals(batch.id)
            .modify((b) => {
              if (!b.draftIds.includes(draftId)) b.draftIds = [...b.draftIds, draftId];
            });
        } else patch(next.person.id, { writing: false, error: r.why ?? 'Orbit could not write this one' });
      } catch {
        patch(next.person.id, { writing: false, error: 'Orbit could not write this one' });
      } finally {
        writingRef.current.delete(next.person.id);
        setPump((n) => n + 1);
      }
    })();
  }, [rows, batch, userId, pump]);

  // the student's own message, written into each draft they have not changed by hand
  useEffect(() => {
    if (!user || mode !== 'own' || !rows) return;
    const keptDraftIds = rows.filter((r) => r.kept && r.draftId).map((r) => r.draftId!);
    const t = setTimeout(() => {
      void (async () => {
        for (const r of rows) {
          if (!r.draftId || r.edited || r.kept) continue;
          const d = await db.outbound.get(r.draftId);
          if (d?.status !== 'draft') continue;
          // only a first message the batch wrote itself: a follow-up, a reply or a draft that was there before keeps
          // its own words and its own subject
          const { missing, kept } = await applyTemplate(user, d, r.person, template, { keptDraftIds });
          patch(r.person.id, kept ? { kept: true } : { missing: missing as TemplateField[] });
        }
      })();
    }, 350);
    return () => clearTimeout(t);
  }, [mode, template, rows?.map((r) => `${r.draftId}:${r.edited}:${r.kept}`).join(','), userId]);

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
      void planForBatch(user, goEmails, pace, { oneCompanyADay: true }).then((p) => live && setPlan(p));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [goKey, pace, userId, !!outcomes]);

  // "Spread them to match my goal": the weeks it would take, from the plan that would run (only when the confirm opens)
  useEffect(() => {
    if (!user || !confirming || !goEmails.length) return;
    let live = true;
    setSpreadWeeks(undefined);
    void planForBatch(user, goEmails, pace, { oneCompanyADay: true, perWeek: weeklyGoal }).then(
      (p) => live && setSpreadWeeks(weeksSpanned(p.map((x) => x.at))),
    );
    return () => {
      live = false;
    };
  }, [confirming]);

  const days = useMemo(() => planDays(plan.map((p) => p.at)), [plan]);
  const stillWriting = ready.some((r) => r.writing || (!r.draftId && !r.error));
  const needsLine = ready.filter((r) => r.draftId && byId.get(r.draftId) && gapIn(byId.get(r.draftId)!));
  // the ones the shared message leaves alone: a follow-up, a reply, or a draft that was there before the batch
  const keptIds = ready.filter((r) => r.kept && r.draftId).map((r) => r.draftId!);
  const keepsOwn = ready.filter((r) => {
    const d = r.draftId ? byId.get(r.draftId) : undefined;
    return !!d && !templateMayWrite(d, { keptDraftIds: keptIds });
  });
  const canWrite = ready.length - keepsOwn.length;
  // the first messages that go with this press against the student's goal for the week, and the emails against the day
  const first = [...goEmails, ...goLinkedIn].filter((d) => FIRST_KINDS.includes(d.kind)).length;
  const overGoal = first > weeklyGoal;
  const overDay = goEmails.length > cap;

  if (!user) return null;

  /**
   * The messages a press takes: all of them, or the first few in the order listed (the rest stay drafts in the batch,
   * with the student, until the student sends them).
   */
  const pick = (first?: number) => {
    const take = first ? goable.slice(0, first) : goable;
    const ids = new Set(take.map((d) => d.id));
    return {
      emails: goEmails.filter((d) => ids.has(d.id)),
      linkedIn: goLinkedIn.filter((d) => ids.has(d.id)),
      partial: take.length < goable.length,
    };
  };

  /**
   * The first press: the reply settings kept, the emails planned (at the pace, or at the student's goal for the
   * week), and the first LinkedIn message sent.
   */
  const firstPress = async (way: PressWay = {}): Promise<Outcome[]> => {
    if (!batch) return [];
    const { emails, linkedIn, partial } = pick(way.first);
    // the group's funnel goes first, so a fast reply already finds it: three times offered to an interested reply,
    // and the follow-up left for Orbit to write (the people an earlier press took stay in it)
    const had =
      (await db.settings.get(user.id))?.replyFunnels?.find((f) => f.id === batch.id)?.personIds ?? [];
    await saveFunnel(user.id, {
      id: batch.id,
      name: batch.name,
      personIds: [...new Set([...had, ...[...emails, ...linkedIn].map((d) => d.personId)])],
      interested: 'slots',
      createdAt: batch.createdAt,
    });
    // a name that only counted who was picked now counts who the batch holds to go (a press of only the first few
    // leaves the rest in it, so the name still counts all of them)
    const n = goable.length;
    const name = /^\d+ (people|person), /.test(batch.name)
      ? batch.name.replace(/^\d+ (people|person)/, `${n} ${n === 1 ? 'person' : 'people'}`)
      : batch.name;
    await db.batches.update(batch.id, { name, pace, ...(mode === 'own' ? { template } : {}) });
    // the end screen reads the batch by this name: the same count the button had
    setBatch({ ...batch, name, pace });
    // the times shown are worked out a beat after the list settles: a press before then (or after the list changed)
    // works them out now, so an email is never left out of the plan for being quick
    const planned = new Set(plan.map((p) => p.draftId));
    const current = emails.length === planned.size && emails.every((d) => planned.has(d.id));
    const times =
      current && !way.perWeek
        ? plan
        : await planForBatch(user, emails, pace, { oneCompanyADay: true, perWeek: way.perWeek });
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

  /** Throw the batch away: its messages are set aside, with Undo; the student goes back to where they came from. */
  const discard = async () => {
    if (!batch || sending || discarding) return;
    setDiscarding(true);
    let gone: Awaited<ReturnType<typeof discardBatch>>;
    try {
      gone = await discardBatch(batch.id);
    } catch {
      // nothing changed: the button is back, and the student is told rather than left looking at a page that did nothing
      setDiscarding(false);
      toast.push({ text: 'Could not discard the batch. Try again.', ttl: 6000 });
      return;
    }
    const n = gone?.cancelled.length ?? 0;
    toast.push({
      text: n ? `Discarded ${n} ${n === 1 ? 'message' : 'messages'}.` : 'Batch discarded.',
      action: {
        label: 'Undo',
        onClick: async () => {
          if (gone) await undoDiscard(gone);
          nav(`/send?batch=${batch.id}`);
        },
      },
      ttl: 8000,
    });
    if (before) before.go();
    else nav('/people?view=list');
  };

  /** The press: a batch above the goal or the day's limit waits for one plain yes first. */
  const press = async () => {
    if (goLinkedIn.length <= 1 && (overGoal || overDay)) return setConfirming(true);
    return go();
  };

  const go = async (way: PressWay = {}) => {
    if (goLinkedIn.length > 1) return askPaced();
    setSending(true);
    setEditing(undefined);
    try {
      const picked = pick(way.first);
      const rest = goable.length - picked.emails.length - picked.linkedIn.length;
      const partial = picked.partial;
      let out = await firstPress(way);
      // one LinkedIn message is its own tap, on this press
      const one = picked.linkedIn[0];
      if (one) out = [...out, await sendOnLinkedIn(one)];
      const when = out.flatMap((o) => (o.ok && o.channel === 'gmail' ? [new Date(o.at)] : []));
      setAfterNote(
        partial && rest > 0
          ? `The other ${rest} are still in this batch. Nothing goes until you send them.`
          : way.perWeek && when.length > 1
            ? `They go out over about ${weeksSpanned(when)} weeks, ${weeklyGoal} a week.`
            : undefined,
      );
      setOutcomes(out);
      setDone(true);
      scheduledToast(out);
    } finally {
      setSending(false);
    }
  };

  if (done && batch)
    return (
      <Done
        user={user}
        batch={batch}
        out={outcomes ?? []}
        rows={rows ?? []}
        before={before}
        note={afterNote}
      />
    );

  const perDay = perDayFor(pace, cap);
  const total = goEmails.length + goLinkedIn.length;
  const started = !!outcomes;
  // while the messages are still being written the button already carries the number it is for, so it never counts up
  const shown = stillWriting ? ready.length : total;
  const label = shown <= 1 ? 'Send' : `Send all ${shown}`;
  const goalWords = `more than your goal of ${weeklyGoal} first ${weeklyGoal === 1 ? 'message' : 'messages'} a week`;
  // the two ways out of the confirm besides all of it: the emails spread at the student's goal, or only the first few
  const canSpread = overGoal && goEmails.length > weeklyGoal;
  const firstN = Math.min(overGoal ? weeklyGoal : cap, total);
  const canFirst = firstN >= 1 && firstN < total;
  // one quiet line under the button: the goal when the batch is above it, how the emails spread under the student's
  // own daily limit, and that LinkedIn goes one at a time
  const paceLine = [
    overGoal ? `That is ${goalWords}.` : '',
    days.length > 1
      ? `Goes out over ${days.length} days, up to ${perDay} a day, ${perDay >= cap ? 'your limit' : `under your limit of ${cap}`}.`
      : '',
    goLinkedIn.length > 1 ? 'LinkedIn messages go one at a time, a minute or two apart.' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const count = rows ? ready.length : undefined;
  // nobody can get a message: the page says so and shows who is left out and why, open
  const nobody = !!rows?.length && ready.length === 0;
  // everyone left out, grouped by reason; the numbers add up to the total
  const leftOutWords = leftOutLine(aside.map((r) => r.state));
  return (
    <div className="max-w-[760px] pb-6" data-testid="send-many">
      {before && (
        // the page before this one (People, a company, Find people): the shell's own back link would point at this page
        <button
          type="button"
          onClick={before.go}
          className="mb-3 -ml-1 inline-flex h-8 items-center gap-1.5 rounded-md px-1 text-[13px] text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 pointer-coarse:min-h-11"
          data-testid="back-link"
        >
          <ArrowLeft size={14} aria-hidden />
          {before.label}
        </button>
      )}
      <PageHeader
        title={
          count === undefined
            ? 'Messages'
            : nobody
              ? 'Nobody here can get a message now'
              : count === 1
                ? 'Message to 1 person'
                : `Messages to ${count} people`
        }
        actions={
          rows &&
          batch &&
          !started && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void discard()}
              disabled={discarding}
              data-testid="send-many-discard"
            >
              {discarding ? 'Discarding...' : 'Discard'}
            </Button>
          )
        }
      />
      {rows && !nobody && keptIds.length > 0 && ready.length > keptIds.length && (
        // a draft the student already had is one of the messages, said apart so the title, the Drafts line and
        // "Send all" are one number (V-13)
        <p className="-mt-1 mb-3 text-[13px] text-ink-3" data-testid="send-many-parts">
          {keptWords(ready.length - keptIds.length, keptIds.length)}.
        </p>
      )}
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
          {aside.length > 0 && (
            // who is left out and why, in one line first: the reasons add up to the number; the names are under it
            <details className="mb-4 group" open={nobody || undefined} data-testid="send-many-aside">
              <summary className="cursor-pointer list-none inline-flex items-start gap-1.5 text-[13px] text-ink-2 hover:text-ink">
                <ChevronRight
                  size={13}
                  className="mt-[3px] shrink-0 group-open:rotate-90 transition-transform"
                  aria-hidden
                />
                <span>{leftOutWords}</span>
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
          {nobody ? null : mode === 'own' ? (
            // one message for all: the list gives way to one editor, and how it reads for the first person
            <>
              <TemplateEditor template={template} onChange={setTemplate} school={user.school} />
              <OwnPreview rows={ready} byId={byId} keptIds={keptIds} />
              {keepsOwn.length > 0 && (
                <p className="mt-2 text-[12.5px] text-ink-3" data-testid="send-many-keeps-own">
                  {namesOf(keepsOwn.map((r) => r.person.firstName))}{' '}
                  {keepsOwn.length === 1 ? 'keeps' : 'keep'} the message already written, not this one.
                </p>
              )}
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
          <div
            className={cx(
              'mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3',
              nobody && 'hidden',
            )}
          >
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
            {mode === 'orbit' && canWrite > 1 && !started && (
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
          {more && !started && <MorePanel pace={pace} setPace={setPace} cap={cap} />}
        </>
      )}

      {rows && rows.length > 0 && !nobody && (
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
        note={overGoal ? `That is ${goalWords}.` : undefined}
        onConfirm={() => void sendPaced()}
        onClose={() => {
          if (!sending) setAsking(undefined);
        }}
      />
      <Modal open={confirming} onClose={() => setConfirming(false)} title={`Send all ${total}?`} width={440}>
        <div className="space-y-3 text-[13.5px] leading-relaxed text-ink-2" data-testid="send-many-confirm">
          <p>
            {overGoal ? `That is ${goalWords}.` : `That is more than the ${cap} emails a day you allow.`}
            {days.length > 1 && ` The emails go out over ${days.length} days, up to ${perDay} a day.`}
            {canSpread &&
              spreadWeeks &&
              spreadWeeks > 1 &&
              ` Spread to match your goal, they take about ${spreadWeeks} weeks.`}
          </p>
          <div className="flex flex-col gap-2 pt-1">
            <Button
              variant="primary"
              className="w-full"
              onClick={() => {
                setConfirming(false);
                void go();
              }}
              data-testid="send-many-confirm-send"
            >
              Send all {total}
            </Button>
            {canSpread && (
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => {
                  setConfirming(false);
                  void go({ perWeek: weeklyGoal });
                }}
                data-testid="send-many-confirm-spread"
              >
                Spread them to match my goal
              </Button>
            )}
            {canFirst && (
              <Button
                variant="secondary"
                className="w-full"
                onClick={() => {
                  setConfirming(false);
                  void go({ first: firstN });
                }}
                data-testid="send-many-confirm-first"
              >
                Send the first {firstN}
              </Button>
            )}
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => setConfirming(false)}
              data-testid="send-many-confirm-not-now"
            >
              Not now
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** "Daniel, Ravi and Li": first names for a short line. */
function namesOf(names: string[]): string {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}

/** The rarely needed: the pace for the emails. */
function MorePanel(p: { pace: BatchPace; setPace: (p: BatchPace) => void; cap: number }) {
  return (
    <div className="mt-3 rounded-[10px] bg-canvas-2/60 p-4 text-[13px]" data-testid="send-many-when">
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
    </div>
  );
}

/** How the one message reads for the first person, and who it cannot fill in for. */
function OwnPreview({
  rows,
  byId,
  keptIds,
}: {
  rows: Row[];
  byId: Map<string, OutboundMessage>;
  /** drafts that were there before the batch: they keep their own words, so the preview is never theirs */
  keptIds: string[];
}) {
  const first = rows.find(
    (r) =>
      r.draftId && byId.get(r.draftId) && templateMayWrite(byId.get(r.draftId)!, { keptDraftIds: keptIds }),
  );
  const d = first?.draftId ? byId.get(first.draftId) : undefined;
  const short = rows.filter((r) => r.missing?.length);
  if (!first || !d) return null;
  return (
    <div className="mt-4 rounded-[10px] bg-canvas-2/60 p-3.5 text-[13.5px]" data-testid="send-many-preview">
      <div className="mb-1 text-[12.5px] text-ink-3">For {first.person.firstName}, it reads</div>
      {d.channel === 'gmail' && d.subject && <div className="font-medium">{d.subject}</div>}
      <p className="whitespace-pre-line text-ink-2" data-testid="send-many-preview-body">
        {d.bodyFinal ?? d.bodyDraft}
      </p>
      {short.length > 0 && (
        <p className="mt-2 text-[12.5px] text-warn">
          Orbit does not know every detail for {short.map((r) => r.person.firstName).join(', ')}, so those
          messages say it in general words.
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
      <FitTextarea
        ref={body}
        minRows={8}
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
    channel === 'linkedin' ? 'on LinkedIn' : `to ${draft?.toEmail ?? mailAddress(p) ?? 'their email'}`;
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
              // 44 px square on a phone, where a thumb has to land on it (the row does not grow: the margin gives it back)
              className="ml-auto -mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-canvas-2 hover:text-ink max-sm:-my-2 max-sm:h-11 max-sm:w-11 pointer-coarse:-my-2 pointer-coarse:h-11 pointer-coarse:w-11"
              aria-label={`Leave ${p.firstName} out`}
              title={`Leave ${p.firstName} out`}
              onClick={onRemove}
              data-testid="send-many-remove"
            >
              <X size={14} aria-hidden />
            </button>
          )}
        </div>
        {row.writing && row.soFar ? (
          <p
            className="mt-0.5 line-clamp-2 whitespace-pre-line text-[13.5px] leading-relaxed text-ink-3"
            data-testid="send-many-so-far"
          >
            {previewText(row.soFar, 220)}
          </p>
        ) : row.writing || (!draft && !row.error) ? (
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
            <FitTextarea
              minRows={4}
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
                {p.firstName}, so it wrote{' '}
                {row.missing
                  .filter((m) => PLAIN_WORDS[m])
                  .map((m) => `"${PLAIN_WORDS[m]}"`)
                  .join(' and ') || 'the message without it'}
                .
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
            <span className="line-clamp-4 whitespace-pre-line">{previewText(body, 220)}</span>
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
  note,
}: {
  user: User;
  batch: BatchRow;
  out: Outcome[];
  rows: Row[];
  /** the page this was opened from, when there is one */
  before?: { label: string; go: () => void };
  /** one more line: the rest of the batch still waiting, or how many weeks the emails take */
  note?: string;
}) {
  const planned = out.filter((o): o is Extract<Outcome, { ok: true }> => o.ok && o.channel === 'gmail');
  const sentLi = out.filter((o) => o.ok && o.channel === 'linkedin' && !o.paced);
  const pacedLi = out.filter((o) => o.ok && o.channel === 'linkedin' && o.paced);
  const bad = out.filter((o): o is Extract<Outcome, { ok: false }> => !o.ok);
  const name = (draftId: string) => rows.find((r) => r.draftId === draftId)?.person;
  const first = [...planned].sort((a, b) => a.at.localeCompare(b.at))[0];
  const firstWho = first ? name(first.draftId) : undefined;
  // the people the page left out, apart from the ones that went: the same words the page had at the top
  const leftOutWords = leftOutLine(rows.filter((r) => r.state.state !== 'ready').map((r) => r.state));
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
      {note && (
        <p className="mt-2 text-[13.5px] text-ink-2" data-testid="send-many-done-note">
          {note}
        </p>
      )}
      {leftOutWords && (
        <p className="mt-2 text-[13px] text-ink-3" data-testid="send-many-done-left-out">
          {leftOutWords}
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
          <ButtonLink to="/inbox?tab=scheduled" variant="primary" data-testid="send-many-see-queue">
            See the queue
          </ButtonLink>
        ) : (
          <ButtonLink to="/inbox" variant="primary" data-testid="send-many-see-queue">
            Open Drafts
          </ButtonLink>
        )}
        {before ? (
          <Button variant="secondary" onClick={before.go} data-testid="send-many-back">
            {before.label}
          </Button>
        ) : (
          <ButtonLink to="/people?view=list" variant="secondary" data-testid="send-many-back">
            Back to People
          </ButtonLink>
        )}
      </div>
    </div>
  );
}
