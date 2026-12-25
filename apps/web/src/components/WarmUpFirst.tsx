/**
 * "Warm up first", beside Send on a first message to someone known only from LinkedIn and never talked to. The draft
 * is what the student asked for, so it is always there to send: this is only an option for the ones who want it.
 * One press starts the warm-up (StartWarmUp.tsx) and the draft stays where it is. Nothing shows for anyone a warm-up
 * does not suit, with warm-ups off in Settings, or once one is under way.
 */
import { type OutboundMessage, warmUpPressLabel } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { startsWithWarmUp } from '../engine/brief';
import { liveChatOf } from '../engine/drafts';
import { useSession } from '../state/session';
import { StartWarmUpButton } from './StartWarmUp';

export function WarmUpFirst({
  draft,
}: {
  draft: Pick<OutboundMessage, 'personId' | 'kind' | 'channel' | 'status'>;
}) {
  const { user } = useSession();
  const userId = user?.id;
  const { personId } = draft;
  const first = draft.kind === 'outreach' && draft.channel === 'linkedin' && draft.status === 'draft';
  const fits = useLiveQuery(async () => {
    if (!first || !userId) return false;
    const chat = await liveChatOf(personId);
    // a message went already, or a warm-up is on
    if (chat && chat.stage !== 'identified') return false;
    // someone not active on LinkedIn: there is nothing to warm up on
    if (warmUpPressLabel(await db.people.get(personId)) !== 'Warm up') return false;
    return startsWithWarmUp({ id: userId }, personId, 'linkedin');
  }, [first, userId, personId]);
  if (!fits) return null;
  return (
    <StartWarmUpButton
      personId={personId}
      label="Warm up first"
      variant="ghost"
      data-testid="draft-warm-up-first"
    />
  );
}
