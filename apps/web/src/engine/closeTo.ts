/**
 * "Close to {target}" for the Map (under the routes): the people the target knows best, whether or not the student
 * knows them, each with one short reason. Signed in, orbit-api answers from every tie it stores (POST
 * /paths/close-to); locally, and when the server cannot be reached, the same core ranking runs over the browser's
 * reach graph, with the target's LinkedIn mutuals counted as connections of theirs. People the routes already show
 * are left out, so no one is listed twice.
 */
import type { CloseToEntry } from '@orbit/core';
import { callApi, isServerUser } from '../integrations/orbitApi';
import { buildReachGraph, closeToIn } from './graph';

export async function closeToTarget(
  userId: string,
  targetId: string,
  opts: { exclude?: readonly string[]; mutualIds?: readonly string[]; limit?: number } = {},
): Promise<CloseToEntry[]> {
  const exclude = [...new Set(opts.exclude ?? [])].filter((id) => id !== targetId);
  if (isServerUser(userId)) {
    const r = await callApi('/paths/close-to', { targetPersonId: targetId, exclude }).catch(() => undefined);
    if (r?.ok) return r.value.people.slice(0, opts.limit ?? r.value.people.length);
  }
  const { g } = await buildReachGraph(userId);
  return closeToIn(g, targetId, { exclude: new Set(exclude), mutualIds: opts.mutualIds, limit: opts.limit });
}
