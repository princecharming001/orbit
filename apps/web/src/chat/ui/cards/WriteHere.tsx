/**
 * An answer saved before create_draft always wrote a draft ("wait a few days", or a choice the student no longer has):
 * a sentence and nothing to press. Asked for a message, a card always has the message: one press writes it here, and
 * its editor takes the card's place, inside the card itself (the chat and the side panel alike).
 */
import type { Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { type ReactNode, useContext, useState } from 'react';
import { db } from '../../../db/schema';
import { Avatar, Button } from '../../../ui';
import { type ResultEnvelope, type StepRun, tapActionId } from '../../types';
import { CardHead, GlassCard, StepRunnerContext } from './parts';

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
  const run: StepRun = { tool: 'create_draft', input: { personId: person.id, ...input }, done: 'Draft' };
  const step = { label: 'Write the message', run };
  const id = runner.origin ? tapActionId(runner.origin, step) : undefined;
  // written here before, on an earlier visit: the draft is what the card shows
  const kept = useLiveQuery(async () => (id ? ((await db.chatActions.get(id)) ?? null) : null), [id]);
  const [env, setEnv] = useState<ResultEnvelope>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (kept === undefined) return null;
  const written = env ?? (kept?.status === 'done' ? kept.envelope : undefined);
  if (written?.kind === 'draft' && id) return <>{draw(written, id)}</>;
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
