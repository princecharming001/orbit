/**
 * Step four: exactly who gets it, and the one press that sends (docs/plan/47-outreach-commands.md §7). Today's safe
 * amount is picked to start with; going past it is the student's to choose, and the line says what it risks.
 */
import { type Person, SEND_CAPS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Square } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { BatchGroup } from '../../../../db/schema';
import { dailyEmailCap } from '../../../../engine/batch';
import { lookUpAddresses, rewriteOne } from '../../../../engine/outreachBatch';
import { mayRewrite } from '../../../../engine/outreachGroups';
import {
  defaultSendPick,
  mayHaveGone,
  outreachRoom,
  type PerKind,
  type SendKind,
} from '../../../../engine/outreachSend';
import { useSession } from '../../../../state/session';
import { Avatar, Button, cx, PickCircle, SendVia, Spinner } from '../../../../ui';
import { Letter, wordsOf } from './Letter';
import { Act, Foot, firstName, Shell, type StepName } from './parts';
import { membersOf, type OutreachView } from './useOutreach';
import { type Job, send, sendKey, stopSending, useJob, useWriting, writeRest } from './work';

const SHOWN = 2;
const WENT = new Set(['sent', 'requested', 'replied']);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "Send 15", "Send 6 messages, 8 requests": what the press does, by kind when there are two of them. */
export function sendLabel(n: PerKind, channel: 'email' | 'linkedin'): string {
  if (channel === 'email') return n.email ? `Send ${n.email}` : 'Send';
  const parts = [n.message && plural(n.message, 'message'), n.request && plural(n.request, 'request')].filter(
    Boolean,
  );
  return parts.length ? `Send ${parts.join(', ')}` : 'Send';
}

/** The line beside the button: how many a day is safe, or how far past it this pick goes. */
export function safeLine(
  picked: PerKind,
  room: PerKind,
  cap: PerKind,
  channel: 'email' | 'linkedin',
): { note?: string; tone?: 'warn' } {
  const kinds: SendKind[] = channel === 'email' ? ['email'] : ['message', 'request'];
  const over = kinds.filter((k) => picked[k] > room[k]);
  if (over.length) {
    const n = over.reduce((sum, k) => sum + picked[k] - Math.max(0, room[k]), 0);
    const one = over.length === 1 ? over[0]! : undefined;
    // counted against what is left today once some went already
    const safe = one && room[one] === cap[one] ? `the safe ${cap[one]}` : 'what is safe today';
    return {
      tone: 'warn',
      note: `${n} over ${safe}. ${channel === 'email' ? 'Some may land in spam.' : 'LinkedIn may limit your account.'}`,
    };
  }
  if (channel === 'linkedin') return {};
  return {
    note:
      room.email < cap.email
        ? `${room.email} more today is safe for Gmail`
        : `${cap.email} a day is safe for Gmail`,
  };
}

/** "9 did not send. Connect Gmail first.": the reason once when it is the same for all of them; else each row says its own. */
function didNotSend(failed: ReadonlyMap<string, string>): string | undefined {
  if (!failed.size) return undefined;
  const why = new Set(failed.values());
  return `${failed.size} did not send.${why.size === 1 ? ` ${[...why][0]}` : ''}`;
}

export function SendStep({
  view,
  onSent,
  onStep,
}: {
  view: OutreachView;
  onSent: () => void;
  onStep: (s: StepName) => void;
}) {
  const { user } = useSession();
  const { batch } = view;
  const { channel } = batch.outreach;
  const groups = view.groups.filter((g) => membersOf(view, g.id).length);
  const job = useJob(sendKey(batch.id));
  const writing = useWriting(
    batch.id,
    groups.map((g) => g.id),
  );
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  // read again whenever someone becomes ready or goes: the safe amount fills up as the messages are written
  const stand = [...view.standing].map(([id, s]) => `${id}${s}`).join();
  const live = useLiveQuery(async () => {
    const [room, pick, email] = await Promise.all([
      outreachRoom(batch.userId, channel),
      defaultSendPick(batch.id),
      dailyEmailCap(batch.userId),
    ]);
    return {
      room,
      pick: new Set(pick),
      cap: { email, message: SEND_CAPS.linkedinPerDay, request: SEND_CAPS.linkedinInvitesPerDay },
    };
  }, [batch.id, stand]);

  // whoever has no message yet gets one: the student approved the sample, or wrote it. Asked once each visit
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the step opens
  useEffect(() => {
    for (const g of groups) if (g.mode === 'mine' || g.sample?.approvedAt) void writeRest(batch.id, g.id);
    if (user && channel === 'email') void lookUpAddresses(user, batch.id);
  }, []);

  const can = useMemo(() => {
    const out = new Set<string>();
    for (const [id, s] of view.standing) if (['ready', 'accepted', 'failed'].includes(s)) out.add(id);
    return out;
  }, [view.standing]);
  const picked = new Set([...(chosen ?? live?.pick ?? [])].filter((id) => can.has(id)));
  const count: PerKind = { email: 0, message: 0, request: 0 };
  for (const id of picked) count[view.kind.get(id) ?? 'email']++;
  const set = (ids: string[], on: boolean) => {
    const n = new Set(picked);
    for (const id of ids) if (can.has(id)) on ? n.add(id) : n.delete(id);
    setChosen(n);
  };
  const safe = live ? safeLine(count, live.room, live.cap, channel) : {};
  const sending = !!job?.running;
  const limit = [...writing.values()].flatMap((w) =>
    w.wrote && !w.wrote.ok ? [w.wrote.error] : w.wrote?.ok && w.wrote.limitText ? [w.wrote.limitText] : [],
  )[0];
  // the number on the button never changes under the pointer: it waits until everyone's message is written
  const left = [...writing.values()].filter((w) => w.running);
  const wrote = left.reduce((n, w) => n + w.done, 0);
  const toWrite = left.reduce((n, w) => n + w.total, 0);
  const press = async () => {
    const r = await send(batch.id, [...picked], safe.tone === 'warn');
    setChosen(undefined);
    if (!r.error && !r.failed.length && !r.limitText) onSent();
  };
  const failed = new Map((!sending && job?.sent?.failed.map((f) => [f.personId, f.error] as const)) || []);
  const after = !sending ? (job?.sent?.error ?? job?.sent?.limitText ?? didNotSend(failed)) : undefined;
  return (
    <Shell at="send" onStep={sending ? undefined : onStep}>
      <div className="border-t border-line-2 pb-1">
        {groups.map((g) => (
          <Section
            key={g.id}
            g={g}
            view={view}
            job={writing.get(g.id)}
            can={can}
            picked={picked}
            sending={sending}
            failed={failed}
            onPick={set}
          />
        ))}
      </div>
      <div className="border-t border-line-2">
        {sending ? (
          <Foot note={<span className="tabular-nums" role="status">{`${job.done} of ${job.total}`}</span>}>
            <Button onClick={() => stopSending(batch.id)} disabled={job.stopping} data-testid="outreach-stop">
              <Square size={11} fill="currentColor" aria-hidden /> {job.stopping ? 'Stopping' : 'Stop'}
            </Button>
          </Foot>
        ) : (
          <Foot
            note={
              left.length ? (
                <span className="shimmer tabular-nums" role="status">
                  {toWrite ? `Writing ${wrote} of ${toWrite}` : 'Writing'}
                </span>
              ) : (
                (after ?? limit ?? safe.note)
              )
            }
            tone={!left.length && (after || limit) ? 'warn' : safe.tone}
          >
            <Button
              variant="primary"
              disabled={!picked.size || !live || left.length > 0}
              onClick={() => void press()}
              data-testid="outreach-send"
            >
              <SendVia channel={channel === 'linkedin' ? 'linkedin' : 'gmail'} /> {sendLabel(count, channel)}
            </Button>
          </Foot>
        )}
      </div>
    </Shell>
  );
}

function Section({
  g,
  view,
  job,
  can,
  picked,
  sending,
  failed,
  onPick,
}: {
  g: BatchGroup;
  view: OutreachView;
  failed: ReadonlyMap<string, string>;
  job?: Job;
  can: ReadonlySet<string>;
  picked: ReadonlySet<string>;
  sending: boolean;
  onPick: (ids: string[], on: boolean) => void;
}) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string>();
  const members = membersOf(view, g.id);
  // one that may have gone is picked on its own row or not at all
  const ids = members.filter((p) => can.has(p.id) && !mayHaveGone(view.drafts.get(p.id))).map((p) => p.id);
  const on = ids.filter((id) => picked.has(id)).length;
  return (
    <section className="px-4 pt-3" data-testid="outreach-send-group" data-group={g.name}>
      <div className="flex h-7 items-center gap-2.5 text-[13px]">
        {!sending && ids.length > 0 && (
          <PickCircle
            checked={on === ids.length}
            mixed={on > 0 && on < ids.length}
            onChange={(v) => onPick(ids, v)}
            label={`Pick everyone in ${g.name}`}
            size={18}
            testId="outreach-pick-group"
          />
        )}
        <span className="font-semibold">{g.name}</span>
        <span className="tabular-nums text-ink-3">
          {sending || on === members.length ? members.length : `${on} of ${members.length}`}
        </span>
        {members.length > SHOWN && (
          <span className="ml-auto flex">
            <Act quiet onClick={() => setAll((v) => !v)} testId="outreach-show-group">
              {all ? 'Show fewer' : 'Show all'}
            </Act>
          </span>
        )}
      </div>
      <ul className="divide-y divide-line-2">
        {(all ? members : members.slice(0, SHOWN)).map((p) => (
          <Row
            key={p.id}
            p={p}
            g={g}
            view={view}
            writing={!!job?.running}
            why={job?.wrote?.ok ? job.wrote.skipped.find((s) => s.personId === p.id)?.why : undefined}
            can={can.has(p.id)}
            picked={picked.has(p.id)}
            sending={sending}
            failed={failed.get(p.id)}
            sameWhy={new Set(failed.values()).size === 1}
            open={open === p.id && !sending}
            onOpen={() => setOpen((o) => (o === p.id ? undefined : p.id))}
            onPick={(v) => onPick([p.id], v)}
          />
        ))}
      </ul>
    </section>
  );
}

function Row({
  p,
  g,
  view,
  writing,
  why,
  can,
  picked,
  sending,
  failed,
  sameWhy,
  open,
  onOpen,
  onPick,
}: {
  p: Person;
  g: BatchGroup;
  view: OutreachView;
  writing: boolean;
  why?: string;
  can: boolean;
  picked: boolean;
  sending: boolean;
  /** why the last press did not reach them; the line by the button says it when it is the same for everyone */
  failed?: string;
  sameWhy: boolean;
  open: boolean;
  onOpen: () => void;
  onPick: (on: boolean) => void;
}) {
  const [again, setAgain] = useState(false);
  const [trouble, setTrouble] = useState<string>();
  const draft = view.drafts.get(p.id);
  const s = view.standing.get(p.id);
  const went = !!s && WENT.has(s);
  const line = mayHaveGone(draft)
    ? `May have gone. Check ${draft!.channel === 'linkedin' ? 'LinkedIn' : 'your Sent mail'} first`
    : failed && !sameWhy
      ? failed
      : draft && s !== 'to_write'
        ? s === 'needs_line'
          ? 'Needs a line from you'
          : draft.channel === 'linkedin' || !draft.subject
            ? wordsOf(draft).replace(/\s+/g, ' ')
            : draft.subject
        : s === 'no_address'
          ? 'No address found'
          : s === 'needs_address'
            ? 'Looking for an address'
            : (why ?? (writing ? 'Writing' : draft ? 'Not updated yet' : 'No message yet'));
  const waits =
    (!draft || s === 'to_write') && !why && (s === 'needs_address' || (writing && s === 'to_write'));
  return (
    <li data-testid="outreach-row" data-standing={s}>
      <div className="flex h-[54px] items-center gap-2.5">
        {!sending &&
          (can ? (
            <PickCircle
              checked={picked}
              onChange={onPick}
              label={`Send to ${p.displayName}`}
              size={18}
              testId="outreach-pick"
            />
          ) : (
            <span className="w-[18px] shrink-0" aria-hidden />
          ))}
        <Avatar name={p.displayName} src={p.photoUrl} id={p.id} size={32} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[14px] font-medium">{p.displayName}</span>
          <span className={cx('block truncate text-[12.5px]', waits ? 'shimmer' : 'text-ink-3')}>{line}</span>
        </span>
        {went ? (
          <span className="fade-up inline-flex items-center gap-1 text-[12.5px] text-ink-3">
            <Check size={13} aria-hidden /> {s === 'requested' ? 'Requested' : 'Sent'}
          </span>
        ) : failed || s === 'failed' ? (
          <span className="text-[12.5px] text-warn">Did not send</span>
        ) : null}
        {draft && !went && !sending && (
          <Act
            onClick={onOpen}
            label={`${open ? 'Close' : 'Open'} the message to ${p.displayName}`}
            testId="outreach-open"
          >
            {open ? 'Close' : 'Open'}
          </Act>
        )}
      </div>
      {open && draft && !went && (
        <div className="fade-up pb-4 pl-[42px] @[560px]:pl-[70px]" data-testid="outreach-open-message">
          <Letter
            key={draft.id}
            batchId={view.batch.id}
            draft={draft}
            name={firstName(p.displayName)}
            busy={again}
          />
          {(g.mode === 'each' && mayRewrite(view.batch, draft)) || trouble ? (
            <div className="mt-3 flex items-center gap-3">
              <Act
                disabled={again}
                onClick={async () => {
                  setAgain(true);
                  setTrouble(undefined);
                  const r = await rewriteOne(view.batch.id, p.id);
                  if (!r.ok) setTrouble(r.error);
                  setAgain(false);
                }}
                testId="outreach-again"
              >
                Write it again
              </Act>
              {again && <Spinner />}
              {trouble && <span className="text-[13px] text-warn">{trouble}</span>}
            </div>
          ) : null}
        </div>
      )}
    </li>
  );
}
