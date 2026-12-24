import type { OutboundMessage } from '@orbit/core';

/** Whether a row is waiting for its time: queued here with a time, or held by the server for one. */
export function isScheduled(
  o: Pick<OutboundMessage, 'status' | 'sendAt' | 'autopilot'> & Partial<Pick<OutboundMessage, 'channel'>>,
  now = Date.now(),
): boolean {
  if (!o.sendAt) return false;
  if (o.status === 'queued') return !!o.autopilot;
  if (o.status !== 'approved') return false;
  // a LinkedIn message the server holds waits for its paced time, however near
  if (o.channel === 'linkedin') return Date.parse(o.sendAt) > now;
  // an account's email approved on the server: the undo window's few seconds are not "scheduled"
  return Date.parse(o.sendAt) - now > 90_000;
}
