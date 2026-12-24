import type { CalendarEvent, ChatStage, CoffeeChat, Person } from '@orbit/core';
import { STAGE_LABELS } from '@orbit/core';
import { type ReactNode, useRef, useState } from 'react';
import { db } from '../../db/schema';
import { moveSettled } from '../../engine/move';
import { allowDetection } from '../../engine/notNetworking';
import { moveChatGuarded, undoStageMove } from '../../engine/pipeline';
import { putBackOnPipeline, takeOffPipeline } from '../../engine/pipelineRemove';
import { useSession } from '../../state/session';
import { useToast } from '../../ui';
import { ConfirmEarlyDone, ScheduleChatDialog } from '../ScheduleChat';
import { useOpenNextStep } from './NextStep';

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
      const undo = { label: 'Undo', onClick: () => undoStageMove(chat.id, from) };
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
        action: { label: 'Undo', onClick: () => void putBackOnPipeline(user, chat, r.from) },
        ttl: 8000,
      });
    } catch {
      toast.push({ text: 'That did not go through. Try again.', tone: 'bad' });
    } finally {
      moving.current.delete(chat.id);
    }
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
  return { move, remove, setTime: setAsking, dialogs };
}
