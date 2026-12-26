import type { BountyChat, User } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { bountyState, listed, listsBehind, loadMyBounties } from '../../engine/bounties';
import { bountyLines, catchUpBountyLines } from '../../engine/bountyChats';
import { useLive } from '../../state/useLive';

const NO_LINES: ReadonlyMap<string, BountyChat> = new Map();

/**
 * The student's bounties, read once when a list of them opens and again when the pull brings a line they do not know:
 * someone offered, an offer ended, a bounty closed. New words in a chat come with the line itself.
 */
export function useMyBounties(user: User) {
  const s = useLive(bountyState);
  const mine = s.userId === user.id ? s : undefined;
  const [failed, setFailed] = useState<string>();
  const held = useLiveQuery(() => bountyLines(user.id), [user.id]);
  const lines = held ?? NO_LINES;
  useEffect(() => {
    void loadMyBounties(user).then(setFailed);
    void catchUpBountyLines(user);
  }, [user.id]);
  const moved = [...lines.values()].map((l) => `${l.claimId}:${l.state}:${l.bountyState}`).join();
  useEffect(() => {
    if (listsBehind(bountyState.get(), [...lines.values()])) void loadMyBounties(user);
  }, [moved]);
  const asked = useMemo(() => {
    const ids = mine?.asked;
    // a bounty the student called off is gone; the ones helping still have its chat
    return ids && listed(mine, ids).filter((b) => b.status !== 'cancelled');
  }, [mine]);
  const helping = useMemo(() => {
    const ids = mine?.helping;
    return ids && listed(mine, ids);
  }, [mine]);
  return { asked, helping, lines, failed: asked ? undefined : failed };
}
