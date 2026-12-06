/**
 * The plan of one LinkedIn warm-up as a dialog: who it is for, where it stands in one line, the bar, and the same
 * timeline every other surface shows (WarmUpTimeline.tsx): each step with its time, the words of the connection note
 * and the follow-up, and the quiet actions at the foot.
 *
 * One dialog for the whole app, mounted in the shell and opened through state/warmUpPlan.ts from wherever a warm-up
 * is listed outside the pipeline (a pipeline card opens the same timeline in place): Coming up on Drafts, and the
 * toast that says a warm-up started.
 */
import type { CoffeeChat, Person, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { db } from '../db/schema';
import { followUpAfterRequest } from '../engine/warmupSend';
import { useSession } from '../state/session';
import { closeWarmUpPlan, useWarmUpPlan } from '../state/warmUpPlan';
import { Avatar, Modal } from '../ui';
import { useAutoWarmUp } from './WarmUpCard';
import { WarmUpProgress, warmUpProgressSteps } from './WarmUpProgress';
import { WarmUpTimeline, warmUpStatusLine } from './WarmUpTimeline';

export { type PlanRow, type PlanStatus, warmUpPlanRows } from './WarmUpTimeline';

/** The plan's body: what the dialog shows, and what a test renders on its own. */
export function WarmUpPlanView({
  user,
  person,
  chat,
  now = new Date(),
  onClose,
}: {
  user: User;
  person: Person;
  chat: CoffeeChat;
  now?: Date;
  /** called when the student leaves the plan for another page */
  onClose?: () => void;
}) {
  const canAuto = useAutoWarmUp(user);
  const kept = useLiveQuery(async () => (await followUpAfterRequest(person.id)) ?? null, [person.id]);
  const plan = chat.warmUp;
  if (!plan) return null;
  const auto = plan.auto;
  return (
    <div className="space-y-3 text-[13.5px] text-ink-2" data-testid="warmup-plan-view">
      <div className="flex items-center gap-3">
        <Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={32} />
        <div className="min-w-0 flex-1">
          <Link
            to={`/people/${person.id}`}
            onClick={onClose}
            className="block font-medium text-ink truncate hover:underline"
            data-testid="warmup-plan-person"
          >
            {person.displayName}
          </Link>
          <p className="text-[12.5px] text-ink-3" data-testid="warmup-plan-lead">
            {warmUpStatusLine({ chat, person, now, tz: user.timezone, followUp: kept })}
          </p>
        </div>
      </div>
      <WarmUpProgress
        steps={warmUpProgressSteps({ plan, firstName: person.firstName, now, tz: user.timezone })}
        auto={!!auto && auto.status !== 'stopped'}
        plain
      />
      <WarmUpTimeline
        user={user}
        person={person}
        chat={chat}
        now={now}
        canAuto={canAuto}
        onNavigate={onClose}
        className="text-[13px]"
      />
    </div>
  );
}

/** The plan as a dialog, for the chat state/warmUpPlan.ts names. */
export function WarmUpPlanSheet() {
  const req = useWarmUpPlan();
  return req ? <Sheet key={req.chatId} chatId={req.chatId} /> : null;
}

function Sheet({ chatId }: { chatId: string }) {
  const { user } = useSession();
  const data = useLiveQuery(async () => {
    const chat = await db.chats.get(chatId);
    const person = chat ? await db.people.get(chat.personId) : undefined;
    return { chat, person };
  }, [chatId]);
  if (!user) return null;
  const close = () => closeWarmUpPlan();
  return (
    <Modal open onClose={close} title="Warm-up" width={480}>
      {!data ? null : data.chat?.warmUp && data.person ? (
        <WarmUpPlanView user={user} person={data.person} chat={data.chat} onClose={close} />
      ) : (
        <p className="text-[13.5px] text-ink-3" data-testid="warmup-plan-gone">
          This warm-up is no longer there.
        </p>
      )}
    </Modal>
  );
}
