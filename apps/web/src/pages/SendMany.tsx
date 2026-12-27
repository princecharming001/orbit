/**
 * Send to many (plan 38 §B): the messages, ready, and one button. Each person is a row with their photo, their name,
 * where the message goes (LinkedIn or email, picked for them) and the message itself, changed in place with a click;
 * x leaves someone out. Orbit writes each one; "Write one message for all" swaps the list for one message with their
 * name and company filled in.
 *
 * "Send all" sends every message listed now, on that one press, one after the other through the same approval as a
 * single send; the page says they went the moment it is pressed, and the sends finish behind (one refused comes back
 * as a draft with its reason). Nothing is scheduled, paced or spread over days: Orbit sends only when
 * the student presses Send. A press that would go over Gmail's or LinkedIn's daily limit asks once, sends what fits
 * and says how many stay drafts. People Orbit cannot reach are one quiet line at the top.
 *
 * Opened from Find people's pick menu (`?batch=id&via=linkedin|email`), People (Select), a company page, the chat's
 * drafts card, or Drafts: `?people=a,b`, `?drafts=x,y`, `?batch=id`.
 */
import {
  dateText,
  type OutboundMessage,
  PACING_ENABLED,
  type Person,
  SEND_CAPS,
  type User,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, Check, ChevronRight, X } from 'lucide-react';
import { Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { runApproval } from '../components/approve';
import { usePlaceBefore } from '../components/BackLink';
import { KeptFollowUpBox } from '../components/ConnectComposer';
import { FitTextarea } from '../components/FitTextarea';
import { previewText } from '../components/previewText';
import { ScheduleButton, useCanSchedule } from '../components/ScheduleSend';
import { type BatchRow, db } from '../db/schema';
import { addressUnconfirmed } from '../engine/addressNote';
import { followUpFacts } from '../engine/afterAccept';
import {
  applyTemplate,
  type BatchVia,
  batchCanSend,
  batchRoom,
  createBatch,
  discardBatch,
  draftForBatch,
  keepDraft,
  leftOutLine,
  linkedInBatchReady,
  type RecipientState,
  recipientState,
  type SendNowOutcome,
  sendBatchNow,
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
import { discardDraft, setDraftText } from '../engine/drafts';
import { saveFunnel } from '../engine/funnels';
import { DRAFTS_AT_ONCE } from '../engine/instant';
import { mailAddress } from '../engine/mailAddress';
import { whenWords } from '../engine/pickTime';
import { LINKEDIN_NOW_ONLY, scheduleAt } from '../engine/scheduledSends';
import { connectionNoteFor } from '../engine/send';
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
import { SendManyPacedPage } from './SendManyPaced';
import { useLateRecipients } from './sendManyLate';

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

/** What one press did for one message: sent, or kept as a draft with the reason. */
type Outcome = SendNowOutcome;

/** A message that is not ready to go: a gap Orbit marked, or a field left in braces. */
function gapIn(d: Pick<OutboundMessage, 'bodyDraft' | 'bodyFinal' | 'subject' | 'needsInput'>): boolean {
  const text = `${d.subject ?? ''}\n${d.bodyFinal ?? d.bodyDraft}`;
  return (
    !!d.needsInput?.length ||
    /\[ASK USER/i.test(text) ||
    /\{(first|last|name|company|title|school)\}/i.test(text)
  );
}

/** A message that already went: sent, or approved and on its way (so a reload shows it as sent, not as a draft). */
const WENT = new Set<OutboundMessage['status']>(['sent', 'approved', 'queued', 'sending']);
const wentAlready = (d: Pick<OutboundMessage, 'status'> | undefined): boolean => !!d && WENT.has(d.status);

/** Longer than this from now and a message Orbit holds was set for a time, not sent now. */
const SOON_MS = 2 * 60_000;

/**
 * What a row that went says: "Sent", or "Scheduled for 3:40 pm" (with the day when it is not today) for an email held
 * for a time. Undefined while it is still a draft.
 */
export function wentWords(
  d: Pick<OutboundMessage, 'status' | 'sendAt' | 'pickedTime'> | undefined,
  now = new Date(),
): string | undefined {
  if (!wentAlready(d)) return undefined;
  const at = d!.sendAt ? new Date(d!.sendAt) : undefined;
  // a time the student picked, or one Orbit holds here for later; a message the server holds for its undo window, or for
  // the moment it goes, was sent on the tap
  const held = d!.pickedTime || d!.status === 'queued';
  if (d!.status !== 'sent' && held && at && at.getTime() - now.getTime() > SOON_MS) {
    const today = at.toDateString() === now.toDateString();
    return `Scheduled for ${today ? clockWords(at) : whenWords(at, now)}`;
  }
  return 'Sent';
}

const clockWords = (d: Date): string =>
  dateText(d, 'en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(/\s?AM$/, ' am')
    .replace(/\s?PM$/, ' pm');

/** What the Send on one row is doing: going now (the row already says Sent), or why it did not go. */
interface OneState {
  state: 'sending' | 'failed';
  error?: string;
}

/** Send to many: with pacing on (core PACING_ENABLED) the paced page as it was, else this one. */
export function SendManyPage() {
  return PACING_ENABLED ? <SendManyPacedPage /> : <SendManyNow />;
}

function SendManyNow() {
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
  // how many fit in today's limits (Gmail's and LinkedIn's own), read again before each press
  const [room, setRoom] = useState<{ gmail: number; linkedin: number }>();
  const [canSend, setCanSend] = useState<boolean>();
  const [editing, setEditing] = useState<string>();
  const [sending, setSending] = useState(false);
  // Discard was pressed: a big batch takes a moment, so the button says so and cannot be pressed twice (V-12)
  const [discarding, setDiscarding] = useState(false);
  // what the press did: each message sent, or kept as a draft with the reason
  const [outcomes, setOutcomes] = useState<Outcome[]>();
  const [done, setDone] = useState(false);
  // the time the student picked for every email (the clock beside Send all), once they were scheduled
  const [pickedAt, setPickedAt] = useState<Date>();
  // the emails that clock held for that time: said apart from the ones that went now (a message sent on its own row)
  const [heldFor, setHeldFor] = useState<Record<string, Date>>({});
  // what the Send on each row is doing, by draft: going now, or the plain reason it did not go. Each row on its own.
  const [one, setOne] = useState<Record<string, OneState>>({});
  // sends go one after another underneath (a day's limit is counted message by message), though each row answers at once
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const inLine = <T,>(run: () => Promise<T>): Promise<T> => {
    const next = line.current.then(run);
    line.current = next.catch(() => undefined);
    return next;
  };
  // the people whose message is being written right now: a few at a time (DRAFTS_AT_ONCE)
  const writingRef = useRef(new Set<string>());
  // bumped when one message is written, so the next one starts (the row update can land before the flag is down)
  const [pump, setPump] = useState(0);
  const userId = user?.id ?? '';
  // someone saved or given an address after the page opened (Find people's pick menu) joins it as they arrive
  useLateRecipients(user, batch?.id, rows, via, setRows, !!outcomes);
  const nav = useNavigate();
  // the press waits on one plain confirm when it would go over today's limit
  const [confirming, setConfirming] = useState(false);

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
        // a message of this batch that already went (an earlier press, or Send on its own row): it stays in the list
        // as sent, whatever the chat says about them now
        const gone = d ? undefined : drafts.find((x) => x.personId === p.id && wentAlready(x));
        if (gone) {
          out.push({
            person: p,
            state: {
              state: 'ready',
              ...(gone.channel === 'linkedin' ? { channel: 'linkedin' as const } : {}),
            },
            channel: gone.channel === 'linkedin' ? 'linkedin' : 'gmail',
            draftId: gone.id,
            kept: kept.has(gone.id),
          });
          continue;
        }
        // who they are to the student now: someone already talking, with a draft of another kind, or with a message
        // on its way is left out, whatever was written for them before
        const now = await recipientState(user, p, new Date(), {
          linkedIn,
          via,
          ownDraftIds: own,
          ...(b.outreach ? { only: b.outreach.channel } : {}),
        });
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
      setRoom(await batchRoom(user.id));
      setCanSend(await batchCanSend(user));
    })();
    return () => {
      live = false;
    };
  }, [userId]);

  const ready = rows?.filter((r) => r.state.state === 'ready') ?? [];
  // the people the student already talks to come after the ones a first message goes to, under a line that says so
  const strangers = ready.filter((r) => r.person.contact?.state !== 'talked');
  const inOrder = [...strangers, ...ready.filter((r) => r.person.contact?.state === 'talked')];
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

  // the messages that can go now, in the order listed; one a press already took is not offered again while its new
  // status is on its way
  const going = Object.keys(one).filter((id) => one[id]?.state === 'sending');
  const tried = new Set([...(outcomes?.map((o) => o.draftId) ?? []), ...going]);
  const goable = ready
    .map((r) => (r.draftId ? byId.get(r.draftId) : undefined))
    .filter((d): d is OutboundMessage => !!d && d.status === 'draft' && !gapIn(d) && !tried.has(d.id));
  const emails = goable.filter((d) => d.channel === 'gmail');
  // email goes only from Orbit (Gmail's send permission); without it the emails wait and the page says so
  const goEmails = canSend === false ? [] : emails;
  const goLinkedIn = goable.filter((d) => d.channel === 'linkedin');
  const canSchedule = useCanSchedule(goEmails[0]);
  const stillWriting = ready.some((r) => r.writing || (!r.draftId && !r.error));
  // who already went, from the drafts' own state (so it holds after leaving the page and coming back) and from this
  // page's own presses, which the drafts catch up with a moment later
  const wentIds = new Set(outcomes?.filter((o) => o.ok).map((o) => o.draftId));
  const hasGone = (r: Row) => !!r.draftId && (wentIds.has(r.draftId) || wentAlready(byId.get(r.draftId)));
  const unsentRows = ready.filter((r) => !hasGone(r));
  const allWent = ready.length > 0 && unsentRows.length === 0;
  const needsLine = ready.filter((r) => r.draftId && byId.get(r.draftId) && gapIn(byId.get(r.draftId)!));
  // the ones the shared message leaves alone: a follow-up, a reply, or a draft that was there before the batch
  const keptIds = ready.filter((r) => r.kept && r.draftId).map((r) => r.draftId!);
  const keepsOwn = unsentRows.filter((r) => {
    const d = r.draftId ? byId.get(r.draftId) : undefined;
    return !!d && !templateMayWrite(d, { keptDraftIds: keptIds });
  });
  const canWrite = unsentRows.length - keepsOwn.length;
  // today's limits: what fits goes on the press, the rest stay drafts (nothing is set up for later)
  const fitEmails = room ? goEmails.slice(0, room.gmail) : goEmails;
  const fitLinkedIn = room ? goLinkedIn.slice(0, room.linkedin) : goLinkedIn;
  const overBy = goEmails.length - fitEmails.length + (goLinkedIn.length - fitLinkedIn.length);

  if (!user) return null;

  /**
   * The group's funnel, with these people in it (the ones an earlier press took stay): it is kept before anything goes,
   * so a fast reply already finds it: three times offered to an interested reply, and the follow-up left for Orbit to
   * write.
   */
  const joinFunnel = async (b: BatchRow, personIds: string[]) => {
    const had = (await db.settings.get(user.id))?.replyFunnels?.find((f) => f.id === b.id)?.personIds ?? [];
    await saveFunnel(user.id, {
      id: b.id,
      name: b.name,
      personIds: [...new Set([...had, ...personIds])],
      interested: 'slots',
      createdAt: b.createdAt,
    });
  };

  /** What a send that answered at once says later when it did not go: "Your message to Ada did not go. <why>" */
  const wentWrong = (failed: Extract<Outcome, { ok: false }>[]) => {
    if (!failed.length) return;
    const first = rows?.find((r) => r.draftId === failed[0]!.draftId)?.person.firstName ?? 'them';
    toast.push({
      text:
        failed.length === 1
          ? `Your message to ${first} did not go. ${failed[0]!.error}`
          : `${failed.length} messages did not go. They stay drafts, each with the reason.`,
      tone: 'bad',
      ttl: 12_000,
      sticky: true,
    });
  };

  /**
   * The press: the reply settings kept with the batch, then every message that fits today sent now, one after the
   * other. What does not fit stays a draft in the batch. Only the people not sent yet are in it. The page answers at
   * once: the end page says they went the moment it is pressed, while the sends go one after another behind (LinkedIn
   * and Gmail can take seconds each). One that is refused comes back on the end page as a draft with its reason, and
   * in a toast (which is there on whatever page the student has moved to).
   */
  const go = async () => {
    if (!batch || sending) return;
    setSending(true);
    setEditing(undefined);
    let take: OutboundMessage[];
    try {
      const fresh = await batchRoom(user.id);
      setRoom(fresh);
      take = [...goEmails.slice(0, fresh.gmail), ...goLinkedIn.slice(0, fresh.linkedin)];
      const order = new Map(goable.map((d, i) => [d.id, i]));
      take.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
      const left = goable.filter((d) => !take.includes(d));
      // a name that only counted who was picked now counts who the batch holds to go (the ones sent on their own row too)
      const n = goable.length + ready.length - unsentRows.length;
      const name = /^\d+ (people|person), /.test(batch.name)
        ? batch.name.replace(/^\d+ (people|person)/, `${n} ${n === 1 ? 'person' : 'people'}`)
        : batch.name;
      await db.batches.update(batch.id, { name, ...(mode === 'own' ? { template } : {}) });
      setBatch({ ...batch, name });
      // what did not fit today: kept as drafts, said on the end screen
      const kept: Outcome[] = left.map((d) => ({
        draftId: d.id,
        ok: false,
        error: "Over today's limit. It stays a draft.",
        channel: d.channel,
        overLimit: true,
      }));
      const going: Outcome[] = take.map((d) => ({ draftId: d.id, ok: true, channel: d.channel }));
      // what went on a row's own Send stays counted: the end screen says all of them
      setOutcomes((before) => [...(before?.filter((o) => o.ok) ?? []), ...going, ...kept]);
      setDone(true);
      if (take.length) toast.push({ text: `Sent ${take.length}.`, tone: 'good' });
    } finally {
      setSending(false);
    }
    if (!take.length) return;
    const b = batch;
    const out = await inLine(async () => {
      await joinFunnel(
        b,
        take.map((d) => d.personId),
      );
      return sendBatchNow(user, b.id, take);
    }).catch((): Outcome[] =>
      take.map((d) => ({
        draftId: d.id,
        ok: false,
        error: 'Orbit could not send this one. Try again.',
        channel: d.channel,
      })),
    );
    const failed = out.filter((o): o is Extract<Outcome, { ok: false }> => !o.ok);
    if (!failed.length) return;
    const why = new Map(failed.map((o) => [o.draftId, o]));
    // the end page, when it is still open, shows them as drafts with the reason
    setOutcomes((before) => (before ?? []).map((o) => why.get(o.draftId) ?? o));
    wentWrong(failed);
  };

  /** Why this message must not go now, in the words the page uses for people it leaves out; undefined when it may. */
  const stoppedFor = async (d: OutboundMessage): Promise<string | undefined> => {
    const person = await db.people.get(d.personId);
    if (!person) return 'That person is gone.';
    const linkedIn = await linkedInBatchReady(user).catch(() => false);
    const now = await recipientState(user, person, new Date(), {
      linkedIn,
      via,
      ownDraftIds: new Set([...(batch?.draftIds ?? []), d.id]),
    });
    // a draft already written goes the way it was written, whatever the way for someone new would be
    if (['ready', 'wait', 'no_email', 'bad_email'].includes(now.state)) return undefined;
    const words = stateWords(now, person.firstName);
    return words ? `${words}.` : 'This one cannot go now.';
  };

  /**
   * Send on one row: that person's message, now, as the student's own tap. The same send and the same checks as the
   * press (a daily limit, Stop all sends, do not contact, a reply since, a gap left in the message). The row answers in
   * place; nothing else on the page changes, and the other rows stay as they were.
   */
  const sendOne = async (r: Row) => {
    const id = r.draftId;
    if (!id || !batch || one[id]?.state === 'sending') return;
    // the row says Sent at once; the send goes behind, and a refusal takes the row's place (and a toast says it, so it
    // is heard on whatever page the student has moved to)
    setOne((m) => ({ ...m, [id]: { state: 'sending' } }));
    const failed = (error: string) => {
      setOne((m) => ({ ...m, [id]: { state: 'failed', error } }));
      wentWrong([{ draftId: id, ok: false, error, channel: r.channel }]);
    };
    try {
      const out = await inLine(async (): Promise<Outcome> => {
        const d = await db.outbound.get(id);
        if (!d) return { draftId: id, ok: false, error: 'That draft is gone.', channel: r.channel };
        // who they are to the student now, read again right before it goes: someone who asked not to be contacted, who
        // wrote back, or who has a message on its way is not sent a cold note on a tap made minutes ago
        const stopped = await stoppedFor(d);
        if (stopped) return { draftId: id, ok: false, error: stopped, channel: d.channel };
        const b = (await db.batches.get(batch.id)) ?? batch;
        await joinFunnel(b, [d.personId]);
        const [o] = await sendBatchNow(user, batch.id, [d]);
        return o ?? { draftId: id, ok: false, error: 'Orbit could not send this one.', channel: d.channel };
      });
      if (out.ok) {
        setOutcomes((before) => [...(before ?? []), out]);
        setOne((m) => {
          const { [id]: _gone, ...rest } = m;
          return rest;
        });
      } else failed(out.error);
    } catch {
      failed('Orbit could not send this one. Try again.');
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

  /**
   * The clock beside Send all: every email listed goes at the one time the student picked, together, each checked again
   * right before it goes. LinkedIn messages stay drafts (they go on a tap).
   */
  const scheduleAll = async (at: Date): Promise<string | undefined> => {
    if (!batch) return undefined;
    setEditing(undefined);
    const emails = goable.filter((d) => d.channel === 'gmail');
    const r = await scheduleAt(user, emails, at);
    if (!r.some((o) => o.ok)) {
      const bad = r.find((o): o is Extract<typeof o, { ok: false }> => !o.ok);
      return bad?.error ?? 'Nothing could be scheduled.';
    }
    await db.batches.update(batch.id, { scheduledAt: new Date().toISOString() });
    const byDraft = new Map(goable.map((d) => [d.id, d]));
    const out: Outcome[] = [
      ...r.map(
        (o): Outcome =>
          o.ok
            ? { draftId: o.id, ok: true, channel: 'gmail' }
            : { draftId: o.id, ok: false, error: o.error, channel: byDraft.get(o.id)?.channel ?? 'gmail' },
      ),
      ...goable
        .filter((d) => d.channel !== 'gmail')
        .map((d): Outcome => ({ draftId: d.id, ok: false, error: LINKEDIN_NOW_ONLY, channel: d.channel })),
    ];
    setOutcomes((before) => [...(before?.filter((o) => o.ok) ?? []), ...out]);
    setHeldFor((m) => ({ ...m, ...Object.fromEntries(r.filter((o) => o.ok).map((o) => [o.id, at])) }));
    setPickedAt(at);
    setDone(true);
    return undefined;
  };

  /** The press: one that would go over today's limit waits for one plain yes first. */
  const press = async () => {
    if (overBy > 0) return setConfirming(true);
    return go();
  };

  // the end page: after a press, or once the last message that was left has gone on its own row. It counts everything
  // that went in this batch, whichever press sent it, from the drafts' own state as well as from this page's presses.
  if ((done || allWent) && batch) {
    const gone = new Set((outcomes ?? []).filter((o) => o.ok).map((o) => o.draftId));
    const durable = ready.flatMap((r): Outcome[] => {
      const d = r.draftId ? byId.get(r.draftId) : undefined;
      return d && wentAlready(d) && !gone.has(d.id) ? [{ draftId: d.id, ok: true, channel: d.channel }] : [];
    });
    const out = [...(outcomes ?? []), ...durable];
    const scheduled = new Map<string, Date>();
    for (const o of out) {
      if (!o.ok) continue;
      const w = wentWords(byId.get(o.draftId));
      const sendAt = byId.get(o.draftId)?.sendAt;
      if (heldFor[o.draftId]) scheduled.set(o.draftId, heldFor[o.draftId]!);
      else if (w?.startsWith('Scheduled') && sendAt) scheduled.set(o.draftId, new Date(sendAt));
    }
    return (
      <Done
        user={user}
        batch={batch}
        out={out}
        rows={rows ?? []}
        before={before}
        at={pickedAt}
        scheduled={scheduled}
      />
    );
  }

  const total = goEmails.length + goLinkedIn.length;
  const fits = fitEmails.length + fitLinkedIn.length;
  const started = !!outcomes;
  // while the messages are still being written the button already carries the number it is for, so it never counts up
  const shown = stillWriting ? unsentRows.length : total;
  const label = shown <= 1 ? 'Send' : `Send all ${shown}`;
  // one quiet line under the button, only when today's limits hold some back
  const limitWords = limitLine(goEmails.length - fitEmails.length, goLinkedIn.length - fitLinkedIn.length);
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
          batch && (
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
              {strangers.length > 0 && inOrder.length > strangers.length && (
                <p className="mt-2 text-[12.5px] text-ink-3" data-testid="send-many-own-talked">
                  You already talk to{' '}
                  {namesOf(inOrder.slice(strangers.length).map((r) => r.person.firstName))}. This one message
                  goes to {inOrder.length - strangers.length === 1 ? 'them' : 'each of them'} too.
                </p>
              )}
              {keepsOwn.length > 0 && (
                <p className="mt-2 text-[12.5px] text-ink-3" data-testid="send-many-keeps-own">
                  {namesOf(keepsOwn.map((r) => r.person.firstName))}{' '}
                  {keepsOwn.length === 1 ? 'keeps' : 'keep'} the message already written, not this one.
                </p>
              )}
            </>
          ) : (
            <ul className="divide-y divide-line-2 border-y border-line-2" data-testid="send-many-messages">
              {inOrder.map((r, i) => (
                <Fragment key={r.person.id}>
                  {i === strangers.length && strangers.length > 0 && (
                    <li className="pt-4 pb-1.5 text-[12.5px] text-ink-3" data-testid="send-many-talked">
                      You already talk to{' '}
                      {inOrder.length - i === 1 ? 'this person' : `these ${inOrder.length - i}`}
                    </li>
                  )}
                  <MessageRow
                    row={r}
                    draft={r.draftId ? byId.get(r.draftId) : undefined}
                    editing={editing === r.person.id}
                    onEdit={() => setEditing(r.person.id)}
                    onDone={() => setEditing((e) => (e === r.person.id ? undefined : e))}
                    onEdited={() => patch(r.person.id, { edited: true })}
                    onRemove={() => setRows((rs) => rs?.filter((x) => x.person.id !== r.person.id))}
                    went={
                      hasGone(r)
                        ? (wentWords(r.draftId ? byId.get(r.draftId) : undefined) ?? 'Sent')
                        : undefined
                    }
                    one={r.draftId ? one[r.draftId] : undefined}
                    onSend={() => void sendOne(r)}
                    // why Send is not there yet: the same words the press uses
                    blocked={
                      sending
                        ? 'One moment'
                        : (r.channel === 'gmail' ||
                              (r.draftId && byId.get(r.draftId)?.channel === 'gmail')) &&
                            canSend === false
                          ? 'The email waits until Gmail can send for you.'
                          : !batch
                            ? 'One moment'
                            : undefined
                    }
                  />
                </Fragment>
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
          </div>
        </>
      )}

      {rows && rows.length > 0 && !nobody && (
        <div
          // the page fades out under the button, so the line beside it never sits on a message scrolling past
          className="sticky bottom-0 z-20 -mx-1 mt-4 flex flex-col items-stretch gap-1.5 px-1 pt-6 pb-3 sm:flex-row sm:items-center sm:justify-end sm:gap-3"
          style={{ background: 'linear-gradient(to top, var(--color-page) 70%, transparent)' }}
          data-testid="send-many-bar"
        >
          {limitWords && !sending && (
            <span
              className="order-2 text-center text-[12.5px] text-ink-3 sm:order-1 sm:text-right"
              data-testid="send-many-limit-line"
            >
              {limitWords}
            </span>
          )}
          <div className="order-1 flex items-center gap-1.5 sm:order-2">
            <Button
              variant="primary"
              size="lg"
              className={cx(TAP, 'flex-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)] sm:flex-none')}
              disabled={!total || stillWriting || !batch}
              loading={sending}
              onClick={() => void press()}
              data-testid="send-many-schedule"
            >
              {label}
            </Button>
            {canSchedule && goEmails.length > 0 && !sending && (
              <ScheduleButton
                size="lg"
                disabled={stillWriting || !batch}
                onPick={scheduleAll}
                testId="send-many-schedule-at"
              />
            )}
          </div>
        </div>
      )}
      <Modal open={confirming} onClose={() => setConfirming(false)} title={`Send ${fits} now?`} width={440}>
        <div className="space-y-3 text-[13.5px] leading-relaxed text-ink-2" data-testid="send-many-confirm">
          <p>{limitWords}</p>
          <div className="flex flex-col gap-2 pt-1">
            <Button
              variant="primary"
              className="w-full"
              disabled={!fits}
              onClick={() => {
                setConfirming(false);
                void go();
              }}
              data-testid="send-many-confirm-send"
            >
              Send {fits}
            </Button>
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

/**
 * The limit line: "Gmail allows 15 emails a day. 3 stay drafts." Undefined when everything fits today. The numbers
 * come from the cap table (Gmail's and LinkedIn's own limits), counted against what already went today.
 */
function limitLine(emailsOver: number, linkedInOver: number): string | undefined {
  const over = emailsOver + linkedInOver;
  if (!over) return undefined;
  const which =
    emailsOver && linkedInOver
      ? `Gmail allows ${SEND_CAPS.gmailPerDay} emails and LinkedIn ${SEND_CAPS.linkedinPerDay} messages a day.`
      : emailsOver
        ? `Gmail allows ${SEND_CAPS.gmailPerDay} emails a day.`
        : `LinkedIn allows ${SEND_CAPS.linkedinPerDay} messages a day.`;
  return `${which} ${over === 1 ? '1 stays a draft' : `${over} stay drafts`} for you to send tomorrow.`;
}

/** "Daniel, Ravi and Li": first names for a short line. */
function namesOf(names: string[]): string {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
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
 * One person and their message, ready. A click on the message opens it in place, all of it, to change (the email's
 * subject too); it is kept when the box loses focus. Send on the row sends just this one, now. x leaves them out of
 * this batch. Once it went the row is calm: where it went, "Sent", and the words as they were sent.
 */
function MessageRow({
  row,
  draft,
  editing,
  onEdit,
  onDone,
  onEdited,
  onRemove,
  went,
  one,
  onSend,
  blocked,
}: {
  row: Row;
  draft?: OutboundMessage;
  editing: boolean;
  onEdit: () => void;
  onDone: () => void;
  onEdited: () => void;
  onRemove: () => void;
  /** it went (or was set for a time), on an earlier press or on this row's own Send: "Sent" or "Scheduled for 3:40 pm" */
  went?: string;
  /** what this row's Send is doing: going now, or why it did not go */
  one?: OneState;
  /** Send on this row: this message only */
  onSend: () => void;
  /** a reason the page gives for Send not being there now (it says so as the button's title) */
  blocked?: string;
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
  const sent = went !== undefined;
  const sending = one?.state === 'sending';
  // what is typed counts while the box is open: a gap filled in is no longer a gap before the box is left
  const dirty = editing && (text !== body || subject !== (draft?.subject ?? ''));
  const gap = draft
    ? dirty
      ? gapIn({ ...draft, bodyFinal: text, subject, needsInput: undefined })
      : gapIn(draft)
    : false;
  // a LinkedIn message to someone who is not a connection goes as a request: it gets the follow-up for when they
  // accept, as every connection request does (the connect composer)
  const asNote = useLiveQuery(
    async () => (draft && channel === 'linkedin' ? connectionNoteFor(draft, p) : false),
    [draft?.id, channel, p.id, p.linkedinConnectedOn],
  );
  const save = async () => {
    if (!draft) return;
    if (text === body && subject === (draft.subject ?? '')) return;
    await setDraftText(draft.id, { body: text, subject });
    onEdited();
  };
  // why Send is not there yet, in the words the press uses; nothing here sends without the student's tap
  const why =
    blocked ?? (gap ? 'Needs a line before it can go' : !text.trim() ? 'The message is empty' : undefined);
  /** What is on the screen is what goes: the open box is kept first, then this one message is sent. */
  const sendThis = async () => {
    if (why || sending || sent) return;
    await save();
    onDone();
    onSend();
  };
  const sendButton = !sent && !sending && draft && !row.writing && !row.error && (
    <Button
      size="sm"
      variant="ghost"
      className={cx(TAP, 'shrink-0')}
      disabled={!!why}
      title={why}
      aria-label={`Send to ${p.firstName}`}
      onClick={() => void sendThis()}
      data-testid="send-many-row-send"
    >
      Send
    </Button>
  );
  // Cmd or Ctrl and Enter in an open box sends that one message
  const sendKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void sendThis();
    }
  };
  // an email names its address under the box; where a message goes is the mark beside the name
  const address = channel === 'gmail' ? (draft?.toEmail ?? mailAddress(p)) : undefined;
  return (
    <li
      className="flex items-start gap-3 py-3.5"
      data-testid="send-many-row"
      data-person-id={p.id}
      data-channel={channel}
      data-sent={sent ? 'true' : undefined}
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
          {gap && !sent && (
            <span className="shrink-0 text-[12px] font-medium text-warn" data-testid="send-many-needs-line">
              Needs a line
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-0.5">
            {sent ? (
              <span
                className="inline-flex items-center gap-1 text-[12.5px] text-ink-3"
                data-testid="send-many-went"
              >
                <Check size={13} aria-hidden />
                {went}
              </span>
            ) : sending ? (
              // pressed: it reads as sent at once, while the send itself finishes behind
              <span
                className="inline-flex items-center gap-1 text-[12.5px] text-ink-3"
                role="status"
                data-testid="send-many-row-sending"
              >
                <Check size={13} aria-hidden />
                {asNote ? 'Request sent' : 'Sent'}
              </span>
            ) : (
              <>
                {!editing && sendButton}
                <button
                  type="button"
                  // 44 px square on a phone, where a thumb has to land on it (the row does not grow: the margin gives it back)
                  className="-mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-canvas-2 hover:text-ink max-sm:-my-2 max-sm:h-11 max-sm:w-11 pointer-coarse:-my-2 pointer-coarse:h-11 pointer-coarse:w-11"
                  aria-label={`Leave ${p.firstName} out`}
                  title={`Leave ${p.firstName} out`}
                  onClick={onRemove}
                  data-testid="send-many-remove"
                >
                  <X size={14} aria-hidden />
                </button>
              </>
            )}
          </span>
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
        ) : sent ? (
          // it went: the words as they were sent, quiet, no more changes
          <div className="mt-0.5 text-[13.5px] leading-relaxed text-ink-3" data-testid="send-many-sent-text">
            {channel === 'gmail' && draft?.subject && (
              <span className="block font-medium">{draft.subject}</span>
            )}
            <span className="line-clamp-2 whitespace-pre-line">{previewText(body, 220)}</span>
          </div>
        ) : editing && draft ? (
          <div className="mt-1.5 space-y-1.5" data-testid="send-many-editor">
            {channel === 'gmail' && (
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                onBlur={() => void save()}
                onKeyDown={sendKey}
                aria-label={`Subject to ${p.firstName}`}
                className="h-8 text-[13.5px]"
              />
            )}
            {/* as tall as the whole message, on open and as it is typed: nothing to scroll to inside the box */}
            <FitTextarea
              value={text}
              minRows={4}
              autoFocus
              onChange={(e) => setText(e.target.value)}
              onBlur={() => void save()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  void save().then(onDone);
                } else sendKey(e);
              }}
              aria-label={`Message to ${p.firstName}`}
              className="text-[13.5px]"
              data-testid="send-many-editor-body"
            />
            {asNote && (
              <KeptFollowUpBox
                draftId={draft.id}
                personId={p.id}
                first={p.firstName || p.displayName}
                company={p.currentOrganizationRaw}
                extras={{ note: text, ...followUpFacts(p) }}
                testId="send-many-follow-up"
              />
            )}
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-3">
              <span className="min-w-0 truncate" data-testid="send-many-editor-to">
                {address ? `To ${address}` : ''}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  className="rounded-[6px] px-2 py-1 font-medium text-ink-2 hover:text-ink pointer-coarse:min-h-11"
                  onClick={() => void save().then(onDone)}
                >
                  Done
                </button>
                {sendButton}
              </span>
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
            disabled={sending}
            aria-label={`Change the message to ${p.firstName}`}
          >
            {channel === 'gmail' && draft?.subject && (
              <span className="block font-medium text-ink">{draft.subject}</span>
            )}
            <span className="line-clamp-4 whitespace-pre-line">{previewText(body, 220)}</span>
            {asNote && (
              <span className="mt-1 block text-[12.5px] text-ink-3" data-testid="send-many-follow-up-line">
                Goes as a connection request. Your follow up waits until {p.firstName || p.displayName}{' '}
                accepts.
              </span>
            )}
          </button>
        )}
        {one?.state === 'failed' && one.error && !sent && (
          <p className="mt-1 text-[12.5px] text-bad" role="alert" data-testid="send-many-row-error">
            {one.error}
          </p>
        )}
      </div>
    </li>
  );
}

function Done({
  batch,
  out,
  rows,
  before,
  at,
  scheduled,
}: {
  user: User;
  batch: BatchRow;
  out: Outcome[];
  rows: Row[];
  /** the page this was opened from, when there is one */
  before?: { label: string; go: () => void };
  /** the emails were scheduled for this time the student picked, not sent */
  at?: Date;
  /** the emails held for a time (by draft), apart from the ones that went now */
  scheduled?: Map<string, Date>;
}) {
  const okEmails = out.filter((o) => o.ok && o.channel === 'gmail');
  // held for a time: said with the time; the rest went now. A split send (some on their own row) says both.
  const held_ = okEmails.filter((o) => scheduled?.has(o.draftId));
  const emails = okEmails.filter((o) => !scheduled?.has(o.draftId));
  const sentLi = out.filter((o) => o.ok && o.channel === 'linkedin');
  const bad = out.filter((o): o is Extract<Outcome, { ok: false }> => !o.ok);
  const overLimit = bad.filter((o) => o.overLimit);
  // scheduled for a time: the LinkedIn ones stayed drafts, said once
  const liStayed = at ? bad.filter((o) => o.error === LINKEDIN_NOW_ONLY) : [];
  const held = bad.filter((o) => !o.overLimit && !liStayed.includes(o));
  const name = (draftId: string) => rows.find((r) => r.draftId === draftId)?.person;
  // the people the page left out, apart from the ones that went: the same words the page had at the top
  const leftOutWords = leftOutLine(rows.filter((r) => r.state.state !== 'ready').map((r) => r.state));
  const times = [...new Set(held_.map((o) => whenWords(scheduled!.get(o.draftId)!)))];
  const title = [
    held_.length
      ? `${held_.length} ${held_.length === 1 ? 'email' : 'emails'} scheduled${times.length === 1 ? ` for ${times[0]}` : ''}`
      : '',
    emails.length ? `${emails.length} ${emails.length === 1 ? 'email' : 'emails'} sent` : '',
    sentLi.length ? `${sentLi.length} sent on LinkedIn` : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className="max-w-[760px]" data-testid="send-many-done">
      <PageHeader title={title || 'Nothing went'} subtitle={batch.name} />
      {overLimit.length > 0 && (
        <p className="text-[13.5px] text-ink-2" data-testid="send-many-done-note">
          {overLimit.length === 1 ? '1 stays a draft' : `${overLimit.length} stay drafts`}: over today's
          limit. Send {overLimit.length === 1 ? 'it' : 'them'} from Drafts tomorrow.
        </p>
      )}
      {liStayed.length > 0 && (
        <p className="text-[13.5px] text-ink-2" data-testid="send-many-done-linkedin">
          {liStayed.length === 1
            ? '1 LinkedIn message stays a draft'
            : `${liStayed.length} LinkedIn messages stay drafts`}
          : only emails can be scheduled.
        </p>
      )}
      {leftOutWords && (
        <p className="mt-2 text-[13px] text-ink-3" data-testid="send-many-done-left-out">
          {leftOutWords}
        </p>
      )}
      {held.length > 0 && (
        <div className="mt-6">
          <div className="text-[13.5px] font-medium mb-2">
            {held.length} {held.length === 1 ? 'stayed a draft' : 'stayed drafts'}
          </div>
          <ul className="divide-y divide-line-2 border-y border-line-2" data-testid="send-many-done-held">
            {held.map((b) => {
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
        {before ? (
          <Button variant="primary" onClick={before.go} data-testid="send-many-back">
            {before.label}
          </Button>
        ) : (
          <ButtonLink to="/people?view=list" variant="primary" data-testid="send-many-back">
            Back to People
          </ButtonLink>
        )}
        {(bad.length > 0 || held_.length > 0) && (
          <ButtonLink
            to={held_.length > 0 ? '/inbox?tab=scheduled' : '/inbox'}
            variant="secondary"
            data-testid="send-many-see-queue"
          >
            Open Drafts
          </ButtonLink>
        )}
      </div>
    </div>
  );
}
