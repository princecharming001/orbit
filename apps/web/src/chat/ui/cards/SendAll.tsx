/**
 * "Send all" for a list of drafts in the chat: the emails go at Send to many's own pace (plan 38: a few a day in each
 * person's morning and early afternoon, 6 to 20 minutes apart, one person per company a day, under the day's limit),
 * on one press. The press first shows the plan as days ("Today · 3, from 2:10 pm"), then one Schedule button approves
 * every email listed, as written, for its time: the same approval Send to many gives (engine/batch.ts scheduleBatch).
 * The batch is kept, so the queue under Drafts, Scheduled shows it with its progress and Cancel.
 *
 * Only email goes this way. LinkedIn messages go on their own Send, or together through Send to many, which paces them
 * under LinkedIn's daily limits after its own pop-up (a list of LinkedIn messages alone gets "Send all N" as a link
 * there). A draft that still needs a line from the student waits for it. Both are said in one line under the plan.
 */
import type { OutboundMessage, User } from '@orbit/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { db } from '../../../db/schema';
import { createBatch, type PlannedSend, planForBatch, scheduleBatch } from '../../../engine/batch';
import { clockTime, planDays, studentDay } from '../../../engine/batchTime';
import { saveFunnel } from '../../../engine/funnels';
import { Button, ButtonLink, cx } from '../../../ui';

/** A draft that should not go without the student's eye: a line only they can give, or a field left in braces. */
export function needsALine(
  d: Pick<OutboundMessage, 'bodyDraft' | 'bodyFinal' | 'subject' | 'needsInput' | 'attachments'>,
): boolean {
  const text = `${d.subject ?? ''}\n${d.bodyFinal ?? d.bodyDraft}`;
  const needs = (d.needsInput ?? []).filter((n) => !(n === 'resume' && d.attachments?.length));
  return (
    needs.length > 0 || /\[ASK USER/i.test(text) || /\{(first|last|name|company|title|school)\}/i.test(text)
  );
}

/** What one press takes: the emails that can be planned, and what stays on its own Send and why. */
export function splitForSendAll(drafts: OutboundMessage[]): {
  emails: OutboundMessage[];
  linkedIn: OutboundMessage[];
  needLine: OutboundMessage[];
} {
  const open = drafts.filter((d) => d.status === 'draft' || d.status === 'failed');
  const needLine = open.filter(needsALine);
  const ready = open.filter((d) => !needsALine(d));
  return {
    emails: ready.filter((d) => d.channel === 'gmail'),
    linkedIn: ready.filter((d) => d.channel !== 'gmail'),
    needLine,
  };
}

/** "Today", "Tomorrow" or "Wed, Oct 7", for a day of the plan. */
export function dayWord(d: Date, now = new Date()): string {
  const day = studentDay(d);
  if (day === studentDay(now)) return 'Today';
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (day === studentDay(tomorrow)) return 'Tomorrow';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

/** The plan in a line or a few: when the emails go, by day. */
export function planLines(plan: Pick<PlannedSend, 'at'>[], now = new Date()): string[] {
  return planDays(plan.map((p) => p.at)).map((day) => {
    const when = day.count === 1 ? clockTime(day.first) : `${clockTime(day.first)} to ${clockTime(day.last)}`;
    return `${dayWord(day.first, now)} · ${day.count} ${day.count === 1 ? 'email' : 'emails'}, ${when}`;
  });
}

const firstName = (name: string | undefined) => (name ?? 'them').split(' ')[0];

/** Who and when the first one goes: "Chloe, today 2:10 pm". */
function firstLine(at: Date, name: string | undefined, now = new Date()): string {
  const day = dayWord(at, now);
  return `${firstName(name)}, ${day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : day} ${clockTime(at)}`;
}

export function SendAll({
  user,
  drafts,
  autoOpen,
  flush,
}: {
  user: User;
  /** the drafts the list shows now (live) */
  drafts: OutboundMessage[];
  /** open on the plan at once: the student asked to send them all in words */
  autoOpen?: boolean;
  /** saves what the student typed in the list before the drafts are approved as written */
  flush: () => Promise<void>;
}) {
  const { emails, linkedIn, needLine } = splitForSendAll(drafts);
  const [plan, setPlan] = useState<PlannedSend[]>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ok: number; first?: { at: Date; name?: string }; failed: string[] }>();
  const key = emails.map((d) => d.id).join(',');
  const enough = emails.length >= 2;
  const showPlan = async () => {
    setOpen(true);
    setPlan(await planForBatch(user, emails, 'steady', { oneCompanyADay: true }));
  };
  // asked in words ("send them all"): the plan is shown at once, still waiting on the one press
  useEffect(() => {
    if (autoOpen && enough && !open && !done) void showPlan();
  }, [autoOpen, enough]);
  // the list changed while the plan was open (one removed, one sent alone): the plan follows it
  useEffect(() => {
    if (open && !busy && !done) {
      if (!enough) setOpen(false);
      else void planForBatch(user, emails, 'steady', { oneCompanyADay: true }).then(setPlan);
    }
  }, [key]);

  const schedule = async () => {
    if (!plan?.length) return;
    setBusy(true);
    try {
      await flush();
      const picked = (await db.outbound.bulkGet(plan.map((p) => p.draftId))).filter(
        (d): d is OutboundMessage => !!d && (d.status === 'draft' || d.status === 'failed'),
      );
      const personIds = [...new Set(picked.map((d) => d.personId))];
      const batch = await createBatch(user, personIds, { draftIds: picked.map((d) => d.id) });
      // as Send to many does: an interested reply gets three times offered, in this group's own words
      await saveFunnel(user.id, {
        id: batch.id,
        name: batch.name,
        personIds,
        interested: 'slots',
        createdAt: batch.createdAt,
      }).catch(() => undefined);
      const out = await scheduleBatch(
        user,
        batch.id,
        plan.filter((p) => picked.some((d) => d.id === p.draftId)),
      );
      const ok = out.filter((o): o is Extract<typeof o, { ok: true }> => o.ok);
      const first = ok
        .map((o) => ({ at: new Date(o.at), draftId: o.draftId }))
        .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      const firstPerson = first
        ? await db.people.get(picked.find((d) => d.id === first.draftId)?.personId ?? '')
        : undefined;
      setDone({
        ok: ok.length,
        first: first ? { at: first.at, name: firstPerson?.displayName } : undefined,
        failed: out.filter((o): o is Extract<typeof o, { ok: false }> => !o.ok).map((o) => o.error),
      });
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  // LinkedIn messages together: Send to many paces them under LinkedIn's limits, after its own pop-up
  const pacedHref = `/send?drafts=${linkedIn.map((d) => d.id).join(',')}`;
  const linkedInLine =
    linkedIn.length === 1 ? (
      'The LinkedIn message goes on its own Send.'
    ) : linkedIn.length > 1 ? (
      <>
        The {linkedIn.length} LinkedIn messages go on their own Send, or paced in{' '}
        <Link
          to={pacedHref}
          className="underline underline-offset-2 hover:text-ink"
          data-testid="send-all-linkedin"
        >
          Send to many
        </Link>
        .
      </>
    ) : null;
  const needLineWords = needLine.length
    ? `${needLine.length === 1 ? 'One needs' : `${needLine.length} need`} a line from you first.`
    : '';

  if (done)
    return (
      <p
        className={cx('mt-3 text-[13px]', done.failed.length ? 'text-ink-2' : 'text-good')}
        data-testid="send-all-done"
        aria-live="polite"
      >
        {done.ok
          ? `Scheduled ${done.ok}.${done.first ? ` First: ${firstLine(done.first.at, done.first.name)}.` : ''} `
          : 'Nothing was scheduled. '}
        {done.failed.length ? `${done.failed.length} not scheduled: ${done.failed[0]} ` : ''}
        <Link
          to="/inbox?tab=scheduled"
          className="underline underline-offset-2 text-ink-2 hover:text-ink"
          data-testid="send-all-queue"
        >
          Scheduled
        </Link>
      </p>
    );
  if (!enough)
    return linkedIn.length >= 2 ? (
      <div className="mt-3">
        <ButtonLink
          to={pacedHref}
          variant="primary"
          size="md"
          className="max-sm:min-h-11"
          data-testid="send-list-send-all"
        >
          Send all {linkedIn.length}
        </ButtonLink>
      </div>
    ) : null;
  if (!open)
    return (
      <div className="mt-3">
        <Button
          variant="primary"
          size="md"
          onClick={() => void showPlan()}
          className="max-sm:min-h-11"
          data-testid="send-list-send-all"
        >
          Send all {emails.length}
        </Button>
      </div>
    );
  const lines = plan ? planLines(plan) : [];
  return (
    <div
      className="mt-3 rounded-[8px] border border-line bg-canvas-2/60 px-3 py-2.5"
      data-testid="send-all-plan"
    >
      <p className="text-[13px] text-ink-2">
        {lines.length > 1
          ? `Spread over ${lines.length} days, so each reads like you wrote it then.`
          : 'A few minutes apart, so each reads like you wrote it then.'}
      </p>
      <ul className="mt-1.5 space-y-0.5 text-[13px] text-ink" data-testid="send-all-days">
        {plan
          ? lines.map((l) => <li key={l}>{l}</li>)
          : [0].map((i) => <li key={i} className="h-4 w-48 rounded bg-line-2 animate-pulse" aria-hidden />)}
      </ul>
      {(linkedInLine || needLineWords) && (
        <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="send-all-aside">
          {linkedInLine}
          {linkedInLine && needLineWords ? ' ' : ''}
          {needLineWords}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="md"
          onClick={() => void schedule()}
          loading={busy}
          disabled={!plan?.length}
          className="max-sm:min-h-11"
          data-testid="send-all-schedule"
        >
          Schedule {plan?.length ?? emails.length}
        </Button>
        <Button
          variant="ghost"
          size="md"
          onClick={() => setOpen(false)}
          disabled={busy}
          className="max-sm:min-h-11"
          data-testid="send-all-cancel"
        >
          Not now
        </Button>
      </div>
    </div>
  );
}
