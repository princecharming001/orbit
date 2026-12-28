import type { BetaContentBlockParam } from '@anthropic-ai/sdk/resources/beta/messages';
import { beforeEach, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { ChatStore, PICTURES_MAX } from '../agent/store';

beforeEach(async () => {
  await wipeDatabase();
});

it('sends the newest pictures again, and names an older one that no longer fits', async () => {
  const store = new ChatStore();
  const c = await store.createConversation({ userId: 'u1', model: 'm', temporary: false });
  const say = async (n: number, size: number) => {
    await store.append(c.id, {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'a'.repeat(size) } },
        { type: 'text', text: `look ${n}` },
      ],
    });
    await store.append(c.id, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
  };
  // the oldest is small enough for the room left, and still does not go in place of a newer one
  await say(1, 10);
  await say(2, PICTURES_MAX * 0.6);
  await say(3, PICTURES_MAX * 0.6);
  const sent = await store.history(c.id);
  const kinds = sent
    .filter((m) => m.role === 'user')
    .map((m) => (m.content as BetaContentBlockParam[]).map((b) => b.type));
  expect(kinds).toEqual([
    ['text', 'text'],
    ['text', 'text'],
    ['image', 'text'],
  ]);
  expect(JSON.stringify(sent[0])).toContain('no longer attached');
  // what is stored keeps them all
  const again = new ChatStore();
  expect(JSON.stringify(await again.messages(c.id)).length).toBeGreaterThan(PICTURES_MAX * 1.2);
});

it('leaves room for the pictures of the message going now, and for a long talk', async () => {
  const store = new ChatStore();
  const c = await store.createConversation({ userId: 'u1', model: 'm', temporary: false });
  await store.append(c.id, {
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'a'.repeat(300_000) } },
      { type: 'text', text: 'look' },
    ],
  });
  await store.append(c.id, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
  const kept = async (coming?: { size: number; count: number }) =>
    JSON.stringify(await store.history(c.id, coming)).includes('"image"');
  expect(await kept()).toBe(true);
  expect(await kept({ size: 600_000, count: 4 })).toBe(false);
  expect(await kept({ size: 100, count: 20 })).toBe(false);
  await store.append(c.id, { role: 'user', content: [{ type: 'text', text: 'w'.repeat(900_000) }] });
  await store.append(c.id, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
  expect(await kept()).toBe(false);
});
