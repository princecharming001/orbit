import type { CalendarEvent, ChatStage, CoffeeChat, Person } from '@orbit/core';
import { STAGE_LABELS, STAGE_ORDER } from '@orbit/core';
import { type ReactNode, useRef, useState } from 'react';
import { db } from '../../db/schema';
import { moveSettled } from '../../engine/move';
import { allowDetection } from '../../engine/notNetworking';
import { moveChatGuarded, undoStageMove } from '../../engine/pipeline';
import { putBackOnPipeline, takeOffPipeline } from '../../engine/pipelineRemove';
import { useSession } from '../../state/session';
import { useToast } from '../../ui';
import { ConfirmEarlyDone, ScheduleChatDialog } from '../ScheduleChat';
import { columnOf } from './boardColumns';
import { useOpenNextStep } from './NextStep';

/** How many cards of a group are worked on at the same time: a stage that brings a draft takes a few seconds each. */
const AT_ONCE = 6;
const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);

/**
 * Cards in the order the board shows them: column by column, left to right, and newest first within a column (the
 * board sorts by last change). A group move keeps this order, so the cards land together in the order they had.
 */
export function boardOrder(chats: CoffeeChat[]): CoffeeChat[] {
  return [...chats].sort(
    (a, b) =>
      STAGE_ORDER.indexOf(columnOf(a.stage)) - STAGE_ORDER.indexOf(columnOf(b.stage)) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

/**
 * Moving a chat to another stage from the board or the list: the move itself, the toast that says what happened
 * (with Undo), and the two questions a move can raise. A chat moved to Scheduled asks when, unless a calendar already
 * says so; a chat whose meeting is still ahead asks before it is marked done. Render `dialogs` once on the page.
 */
export function useChatMove({
  byId,
  meetingFor,
}: {
  byId: ReadonlyMap<string, Person>;
  meetingFor: (chat: CoffeeChat) => CalendarEvent | undefined;
}): {
  move: (chat: CoffeeChat, to: ChatStage, sure?: boolean) => Promise<void>;
  /** take the card off the pipeline; the person stays in People */
  remove: (chat: CoffeeChat) => Promise<void>;
  /** several cards to one stage, with one toast and one Undo for all of them */
  moveMany: (chats: CoffeeChat[], to: ChatStage) => Promise<void>;
  removeMany: (chats: CoffeeChat[]) => Promise<void>;
  setTime: (chat: CoffeeChat) => void;
  dialogs: ReactNode;
} {
  const { user } = useSession();
  const toast = useToast();
  const openStep = useOpenNextStep();
  const [asking, setAsking] = useState<CoffeeChat>();
  // a chat whose meeting is still ahead, about to be marked done: asked first
  const [early, setEarly] = useState<{ chat: CoffeeChat; at: string }>();
  // chats whose move is still being worked on: a second drop or pick of the same card is ignored, other cards move
  const moving = useRef(new Set<string>());
  const move = async (chat: CoffeeChat, to: ChatStage, sure = false) => {
    if (chat.stage === to || !user || moving.current.has(chat.id)) return;
    moving.current.add(chat.id);
    const first = byId.get(chat.personId)?.firstName;
    // the move stamps the chat; Undo puts this back so the card returns to the same place in its column
    const was = chat.updatedAt;
    try {
      const r = await moveChatGuarded(user, chat, to, 'user:drag', { force: sure, later: true });
      if (r.outcome === 'meeting_ahead') {
        setEarly({ chat, at: r.meetingAt });
        return;
      }
      if (r.outcome !== 'applied') return;
      // a removed card moved back on: its thread and meetings count again
      if (r.from === 'archived') await allowDetection(user.id, chat.personId);
      const from = r.from;
      const name = first ?? 'This chat';
      // booked: ask when, unless a calendar already says so
      if (r.needsTime) {
        const fresh = await db.chats.get(chat.id);
        if (fresh) setAsking(fresh);
      }
      const undo = { label: 'Undo', onClick: () => undoStageMove(chat.id, from, was) };
      const about = `move:${chat.id}`;
      const brings = to === 'completed' || to === 'replied';
      toast.push({
        text: `Moved ${name} to ${STAGE_LABELS[to]}.`,
        action: undo,
        about,
        ttl: brings ? 10_000 : 6000,
      });
      if (!brings) return;
      // the card the new stage calls for is written behind: once it is there, the same line says where it is
      await moveSettled(chat.id);
      if ((await db.chats.get(chat.id))?.stage !== to) return;
      const thanks =
        to === 'completed'
          ? await db.suggestions
              .where('chatId')
              .equals(chat.id)
              .filter((x) => x.kind === 'thank_you' && x.status === 'pending')
              .first()
          : undefined;
      // the draft the move brought (the reply, the thank-you): Open shows it here, in the panel over the board
      const step =
        thanks ??
        (to === 'replied'
          ? (
              await db.suggestions
                .where('chatId')
                .equals(chat.id)
                .filter((x) => x.status === 'pending' && !!x.outboundMessageId)
                .toArray()
            ).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
          : undefined);
      toast.push({
        text: `Moved ${name} to ${STAGE_LABELS[to]}.${
          to === 'completed'
            ? thanks
              ? ' Your thank-you draft is in Drafts.'
              : ' Add a note about the chat and Orbit drafts your thank-you from it.'
            : to === 'replied'
              ? ' Your reply is in Drafts.'
              : ''
        }`,
        action: undo,
        about,
        ...(step ? { also: { label: 'Open', onClick: () => openStep(step.id) } } : {}),
        ttl: 6000,
      });
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      toast.push({ text: m && m.length < 160 ? m : 'That move did not go through. Try again.', tone: 'bad' });
    } finally {
      moving.current.delete(chat.id);
    }
  };
  const remove = async (chat: CoffeeChat) => {
    if (!user || moving.current.has(chat.id)) return;
    moving.current.add(chat.id);
    const name = byId.get(chat.personId)?.firstName ?? 'This chat';
    try {
      const r = await takeOffPipeline(user, chat.id);
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad' });
        return;
      }
      const also = [
        r.stopped && 'The LinkedIn warm-up stopped.',
        r.held > 0 && `${r.held === 1 ? 'The waiting message' : 'Waiting messages'} will not send.`,
      ].filter(Boolean);
      toast.push({
        text: [`Removed ${name} from your pipeline.`, ...also].join(' '),
        action: { label: 'Undo', onClick: () => void putBackOnPipeline(user, chat, r.from, chat.updatedAt) },
        ttl: 8000,
      });
    } catch {
      toast.push({ text: 'That did not go through. Try again.', tone: 'bad' });
    } finally {
      moving.current.delete(chat.id);
    }
  };
  /** Works through the cards a few at a time: they all change column at once, and none is worked on twice. */
  const each = async (chats: CoffeeChat[], work: (chat: CoffeeChat) => Promise<void>) => {
    const queue = chats.filter((c) => !moving.current.has(c.id));
    for (const c of queue) moving.current.add(c.id);
    const worker = async () => {
      for (let c = queue.shift(); c; c = queue.shift())
        try {
          await work(c);
        } finally {
          moving.current.delete(c.id);
        }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  };
  const moveMany = async (chats: CoffeeChat[], to: ChatStage) => {
    const going = boardOrder(chats.filter((c) => c.stage !== to));
    if (!user || !going.length) return;
    if (going.length === 1) return move(going[0]!, to);
    const working = toast.push({
      text: `Moving ${going.length} people to ${STAGE_LABELS[to]}…`,
      working: true,
      sticky: true,
    });
    const moved: { id: string; from: ChatStage; was: string }[] = [];
    let ahead = 0;
    let failed = 0;
    // the cards move a few at a time and finish in any order: each is stamped a millisecond apart, first card newest,
    // so they land at the top of the new column in the order they had, whichever finished first
    const at = Date.now();
    const stamp = new Map(going.map((c, i) => [c.id, new Date(at - i)]));
    try {
      await each(going, async (chat) => {
        const was = chat.updatedAt;
        try {
          const r = await moveChatGuarded(user, chat, to, 'user:drag', { now: stamp.get(chat.id) });
          if (r.outcome === 'meeting_ahead') ahead++;
          if (r.outcome !== 'applied') return;
          moved.push({ id: chat.id, from: r.from, was });
          if (r.from === 'archived') await allowDetection(user.id, chat.personId);
        } catch {
          failed++;
        }
      });
    } finally {
      toast.dismiss(working);
    }
    const said = [
      moved.length > 0 && `Moved ${people(moved.length)} to ${STAGE_LABELS[to]}.`,
      ahead > 0 &&
        `${people(ahead)} stayed: ${ahead === 1 ? 'the meeting is' : 'their meetings are'} still ahead.`,
      failed > 0 && `${people(failed)} did not move. Try again.`,
    ].filter(Boolean);
    if (!said.length) return;
    toast.push({
      text: said.join(' '),
      ...(failed && !moved.length ? { tone: 'bad' as const } : {}),
      ...(moved.length
        ? {
            action: {
              label: 'Undo',
              // each card goes back to the column and the place it came from
              onClick: () => void Promise.all(moved.map((m) => undoStageMove(m.id, m.from, m.was))),
            },
          }
        : {}),
      ttl: 8000,
    });
  };
  const removeMany = async (chats: CoffeeChat[]) => {
    if (!user || !chats.length) return;
    if (chats.length === 1) return remove(chats[0]!);
    const gone: { chat: CoffeeChat; from: ChatStage }[] = [];
    let stopped = 0;
    let held = 0;
    let failed = 0;
    await each(chats, async (chat) => {
      try {
        const r = await takeOffPipeline(user, chat.id);
        if (!r.ok) {
          failed++;
          return;
        }
        gone.push({ chat, from: r.from });
        if (r.stopped) stopped++;
        held += r.held;
      } catch {
        failed++;
      }
    });
    toast.push({
      text: [
        gone.length > 0 && `Removed ${people(gone.length)} from your pipeline.`,
        stopped > 0 && `${stopped === 1 ? 'A LinkedIn warm-up' : `${stopped} LinkedIn warm-ups`} stopped.`,
        held > 0 && `${held === 1 ? 'A waiting message' : `${held} waiting messages`} will not send.`,
        failed > 0 && `${people(failed)} could not be removed. Try again.`,
      ]
        .filter(Boolean)
        .join(' '),
      ...(gone.length
        ? {
            action: {
              label: 'Undo',
              onClick: () =>
                void Promise.all(gone.map((g) => putBackOnPipeline(user, g.chat, g.from, g.chat.updatedAt))),
            },
          }
        : { tone: 'bad' as const }),
      ttl: 8000,
    });
  };
  const dialogs = (
    <>
      {asking && (
        <ScheduleChatDialog
          key={asking.id}
          chat={asking}
          firstName={byId.get(asking.personId)?.firstName ?? 'them'}
          current={meetingFor(asking)?.startAt}
          onClose={() => setAsking(undefined)}
        />
      )}
      {early && (
        <ConfirmEarlyDone
          firstName={byId.get(early.chat.personId)?.firstName ?? 'them'}
          at={early.at}
          onClose={() => setEarly(undefined)}
          onConfirm={() => {
            const c = early.chat;
            setEarly(undefined);
            move(c, 'completed', true);
          }}
        />
      )}
    </>
  );
  return { move, moveMany, remove, removeMany, setTime: setAsking, dialogs };
}
