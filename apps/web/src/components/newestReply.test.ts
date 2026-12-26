import { expect, it } from 'vitest';
import { newestReply } from './Conversation';

it('of several messages waiting for one person, the newest is the one shown, whatever order they are read in', () => {
  const time = {
    kind: 'schedule_propose',
    status: 'pending',
    createdAt: '2026-12-20T10:00:00.000Z',
  } as const;
  const thanks = { kind: 'thank_you', status: 'pending', createdAt: '2026-12-26T10:00:00.000Z' } as const;
  const first = { kind: 'new_outreach', status: 'pending', createdAt: '2026-12-27T10:00:00.000Z' } as const;
  expect(newestReply([time, thanks, first])).toBe(thanks);
  expect(newestReply([first, thanks, time])).toBe(thanks);
  expect(newestReply([first])).toBeUndefined();
});
