/**
 * Two answers of create_draft that used to be a sentence and nothing to press. Asked for a message, a card always has
 * the message: something to edit and send, inside the card itself (the chat and the side panel alike).
 *
 * - WarmUpResult: a warm-up that started shows the warm-up, live: its steps, the note and the follow-up to edit, Send
 *   request now and Stop (the same plan a pipeline card opens).
 * - WriteHere: an answer saved before a draft was always written (a warm-up suggested, "wait a few days"), or a
 *   warm-up that could not start. One press writes the message, and its editor takes the card's place.
 */
import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type ReactNode, useContext, useState } from 'react';
import { WarmUpPlanView } from '../../../components/WarmUpPlanView';
import { db } from '../../../db/schema';
import { liveChatOf } from '../../../engine/drafts';
import { useSession } from '../../../state/session';
import { Avatar, Button } from '../../../ui';
import { type ResultEnvelope, type StepRun, tapActionId } from '../../types';
import { CardHead, GlassCard, StepRunnerContext } from './parts';

/** The person's chat when a warm-up is on it; null when there is none, undefined while it is read. */
function useWarmUpChat(personId: string) {
  return useLiveQuery(async () => {
    const [chat, person] = await Promise.all([liveChatOf(personId), db.people.get(personId)]);
    return chat?.warmUp && person ? { chat, person } : null;
  }, [personId]);
}

/** The warm-up itself, as it stands now; `fallback` when it is no longer there. */
export function WarmUpResult({ personId, fallback }: { personId: string; fallback: ReactNode }) {
  const { user } = useSession();
  const on = useWarmUpChat(personId);
  if (on === undefined || !user) return null;
  if (!on) return fallback;
  return (
    <GlassCard kind="text">
      <WarmUpPlanView user={user} person={on.person} chat={on.chat} />
    </GlassCard>
  );
}

export function WriteHere({
  person,
  text,
  input,
  href,
  send,
  draw,
}: {
  person: Person;
  text: string;
  /** what create_draft is asked, with the person */
  input: { kind?: string };
  href?: string;
  send: (text: string) => Promise<void> | void;
  /** draws the draft that came back, under the id of the run that wrote it */
  draw: (env: ResultEnvelope, toolUseId: string) => ReactNode;
}) {
  const runner = useContext(StepRunnerContext);
  const warmUp = useWarmUpChat(person.id);
  const run: StepRun = { tool: 'create_draft', input: { personId: person.id, ...input }, done: 'Draft' };
  const step = { label: 'Write the message', run };
  const id = runner.origin ? tapActionId(runner.origin, step) : undefined;
  // written here before, on an earlier visit: the draft is what the card shows
  const kept = useLiveQuery(async () => (id ? ((await db.chatActions.get(id)) ?? null) : null), [id]);
  const [env, setEnv] = useState<ResultEnvelope>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (kept === undefined || warmUp === undefined) return null;
  const written = env ?? (kept?.status === 'done' ? kept.envelope : undefined);
  if (written?.kind === 'draft' && id) return <>{draw(written, id)}</>;
  // a warm-up started since: it holds the note and the follow-up, with Send request now
  if (warmUp?.chat.stage === 'warming') return <WarmUpResult personId={person.id} fallback={null} />;
  const write = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (!runner.run) return void (await send(`Write to ${person.displayName}`));
      const r = await runner.run(step);
      if (r.kind === 'draft') setEnv(r);
      else setError(r.summary);
    } finally {
      setBusy(false);
    }
  };
  return (
    <GlassCard kind="text">
      <CardHead
        lead={<Avatar name={person.displayName} src={person.photoUrl} id={person.id} size={24} />}
        title={person.displayName}
        href={href}
      />
      <p className="text-[13px] text-ink-2">{text}</p>
      <div className="mt-3 flex justify-end">
        <Button variant="primary" disabled={busy} onClick={() => void write()} data-testid="write-here">
          {busy ? 'Writing' : 'Write the message'}
        </Button>
      </div>
      {error && (
        <p className="mt-2 text-[13px] text-bad" role="alert">
          {error}
        </p>
      )}
    </GlassCard>
  );
}
