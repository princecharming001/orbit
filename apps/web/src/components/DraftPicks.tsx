import type { OutboundMessage, Person, User } from '@orbit/core';
import { Send, Star, Trash2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { db } from '../db/schema';
import { batchCanSend, batchRoom, linkedInBatchReady, sendBatchNow } from '../engine/batch';
import {
  type DraftPick,
  deleteDrafts,
  draftIdOf,
  planSend,
  type SendPlan,
  sentWords,
  starDrafts,
  staysWords,
} from '../engine/draftPicks';
import { Avatar, Button, ChannelMark, cx, Modal, PickCircle, useToast, useWorking } from '../ui';
import { type RowPick, setGoing } from './useDraftPicks';

/** Picking drafts: the circle over a row's photo, the star on it, and the bar with what to do with the picked ones. */

/**
 * The photo a row leads with, which is also where it is picked: with a mouse the circle takes the photo's place while
 * the row is under the pointer, a finger taps the photo, and while picking is on every row shows its circle. Sits in
 * a `group/row` that is `relative`.
 */
export function PickFace({
  pick,
  name,
  size = 30,
  children,
}: {
  pick?: RowPick;
  name: string;
  size?: number;
  children: ReactNode;
}) {
  if (!pick) return <>{children}</>;
  return (
    <span className="relative z-[2] inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        className={cx(
          'transition-opacity duration-100',
          pick.picking
            ? 'opacity-0'
            : 'group-hover/row:opacity-0 group-has-[[data-testid=pick-draft]:focus-visible]/row:opacity-0',
        )}
      >
        {children}
      </span>
      <PickCircle
        checked={pick.picked}
        // the press itself is read below, with Shift
        onChange={() => undefined}
        onClick={(e) => {
          e.stopPropagation();
          pick.toggle(e);
        }}
        label={`Select the draft to ${name}`}
        size={20}
        testId="pick-draft"
        className={cx(
          // the circle is small, the place to press is the whole photo and the space around it
          'absolute! top-1/2 left-1/2 -translate-1/2 transition-opacity duration-100 [&>input]:-inset-[12px] [&>input]:h-[44px] [&>input]:w-[44px]',
          pick.picking
            ? 'opacity-100'
            : 'opacity-0 group-hover/row:opacity-100 has-[:focus-visible]:opacity-100',
        )}
      />
    </span>
  );
}

/** The star on a row: there when it has one, and under the pointer to give it one. */
export function StarMark({ pick, name, className }: { pick?: RowPick; name: string; className?: string }) {
  if (!pick?.star) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        pick.star?.();
      }}
      aria-pressed={pick.starred}
      aria-label={pick.starred ? `Unstar the draft to ${name}` : `Star the draft to ${name}`}
      className={cx(
        'inline-flex h-6 w-6 items-center justify-center rounded transition-opacity focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25',
        pick.starred
          ? 'text-star'
          : 'text-ink-3 opacity-0 hover:text-ink group-hover/row:opacity-100 pointer-coarse:hidden',
        className,
      )}
      data-testid="draft-star"
    >
      <Star size={13} fill={pick.starred ? 'currentColor' : 'none'} aria-hidden />
    </button>
  );
}

const iconButton =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] text-ink-2 hover:bg-canvas-2 hover:text-ink disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/25 pointer-coarse:h-11 pointer-coarse:w-11';

/** The bar while drafts are being picked: how many, star, delete, send, and a way out. */
export function DraftPickBar({
  user,
  picks,
  starred,
  byId,
  onClear,
}: {
  user: User;
  picks: DraftPick[];
  /** the messages with a star */
  starred: ReadonlySet<string>;
  byId: ReadonlyMap<string, Person>;
  onClear: () => void;
}) {
  const toast = useToast();
  const working = useWorking();
  const [plan, setPlan] = useState<SendPlan>();
  const none = picks.length === 0;
  const messageIds = picks.map(draftIdOf).filter((x): x is string => !!x);
  const allStarred = messageIds.length > 0 && messageIds.every((id) => starred.has(id));

  const remove = async () => {
    const gone = await deleteDrafts(user.id, picks);
    onClear();
    if (!gone.count) return;
    toast.push({
      text: gone.count === 1 ? 'Draft deleted.' : `${gone.count} drafts deleted.`,
      action: { label: 'Undo', onClick: () => void gone.undo() },
      ttl: 8000,
    });
  };
  /** Work out who gets one now and what stays, then ask once. */
  const ask = () =>
    working.run('plan', 'Checking…', async () => {
      const [rows, gmail, linkedin, room] = await Promise.all([
        db.outbound.bulkGet(messageIds),
        batchCanSend(user),
        linkedInBatchReady(user).catch(() => false),
        batchRoom(user.id),
      ]);
      const byMessage = new Map(rows.filter((m): m is OutboundMessage => !!m).map((m) => [m.id, m]));
      setPlan(planSend(picks, byMessage, { gmail, linkedin, room }));
    });
  const send = async (go: OutboundMessage[]) => {
    setPlan(undefined);
    onClear();
    // sent the moment it is pressed: the rows leave now, and one that cannot go comes back with the reason
    const ids = go.map((m) => m.id);
    setGoing(ids, true);
    const said = toast.push({ text: `Sent ${go.length}.`, tone: 'good', sticky: true, ttl: 4000 });
    const out = await sendBatchNow(user, undefined, go).catch((e: unknown) =>
      go.map((m) => ({
        draftId: m.id,
        ok: false as const,
        error: e instanceof Error ? e.message : 'Try again.',
        channel: m.channel,
      })),
    );
    const back = out.filter((o) => !o.ok).map((o) => o.draftId);
    setGoing(back, false);
    // the ones that went are read as sent by now; a moment longer, so none shows as a draft in between
    setTimeout(() => setGoing(ids, false), 2000);
    if (!back.length) return;
    toast.dismiss(said);
    toast.push({ text: sentWords(out), tone: 'bad', sticky: true, ttl: 12_000 });
  };
  return (
    <>
      <div className="pointer-events-none sticky bottom-4 z-20 mt-3 flex justify-center">
        <div
          // solid: the rows go by right under it, and the count must stay readable over them
          className="pop-in pointer-events-auto flex max-w-full items-center gap-0.5 rounded-[10px] border border-line bg-canvas py-1.5 pr-1.5 pl-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.14)]"
          role="toolbar"
          aria-label="Selected drafts"
          data-testid="drafts-pick-bar"
        >
          <button
            type="button"
            className={iconButton}
            onClick={onClear}
            aria-label="Stop selecting"
            title="Stop selecting"
            data-testid="drafts-pick-clear"
          >
            <X size={15} aria-hidden />
          </button>
          <span
            className="mr-2 whitespace-nowrap text-[13.5px] font-medium tabular"
            aria-live="polite"
            data-testid="drafts-pick-count"
          >
            {picks.length} selected
          </span>
          <button
            type="button"
            className={iconButton}
            disabled={!messageIds.length}
            onClick={() => void starDrafts(messageIds, !allStarred)}
            aria-label={allStarred ? 'Unstar' : 'Star'}
            title={allStarred ? 'Unstar' : 'Star'}
            data-testid="drafts-pick-star"
          >
            <Star
              size={15}
              fill={allStarred ? 'currentColor' : 'none'}
              className={cx(allStarred && 'text-star')}
              aria-hidden
            />
          </button>
          <button
            type="button"
            className={iconButton}
            disabled={none}
            onClick={() => void remove()}
            aria-label="Delete"
            title="Delete"
            data-testid="drafts-pick-delete"
          >
            <Trash2 size={15} aria-hidden />
          </button>
          <Button
            size="sm"
            variant="primary"
            className="ml-1.5 pointer-coarse:h-11"
            disabled={none}
            loading={working.isBusy('plan')}
            onClick={() => void ask()}
            data-testid="drafts-pick-send"
          >
            <Send size={13} aria-hidden /> Send
          </Button>
        </div>
      </div>
      <Modal
        open={!!plan}
        onClose={() => setPlan(undefined)}
        title={
          !plan?.go.length
            ? 'None of these can go now'
            : plan.go.length === 1
              ? 'Send this one now?'
              : `Send ${plan.go.length} now?`
        }
        width={400}
      >
        {plan && (
          <div data-testid="drafts-send-confirm">
            {plan.go.length > 0 && (
              <ul className="-mx-1 max-h-[46vh] overflow-y-auto px-1" data-testid="drafts-send-who">
                {plan.go.map((m) => {
                  const p = byId.get(m.personId);
                  return (
                    <li key={m.id} className="flex items-center gap-2.5 py-1.5 text-[13.5px]">
                      <Avatar name={p?.displayName ?? '?'} src={p?.photoUrl} id={m.personId} size={24} />
                      <span className="min-w-0 truncate">{p?.displayName ?? 'Unknown'}</span>
                      <span className="ml-auto shrink-0">
                        <ChannelMark channel={m.channel} size={14} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {staysWords(plan).length > 0 && (
              <p
                className={cx('text-[13px] text-ink-3', plan.go.length > 0 && 'mt-3')}
                data-testid="drafts-send-stays"
              >
                {plan.go.length > 0 && 'Not sent: '}
                {staysWords(plan).join(', ')}.
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setPlan(undefined)}>
                {plan.go.length ? 'Cancel' : 'Close'}
              </Button>
              {plan.go.length > 0 && (
                <Button
                  variant="primary"
                  onClick={() => void send(plan.go)}
                  data-testid="drafts-send-confirmed"
                >
                  {plan.go.length === 1 ? 'Send' : `Send ${plan.go.length}`}
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
