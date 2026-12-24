import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { createLocalUser } from '../engine/account';
import { CHIPS } from './agent/chipList';
import { chipsFor } from './agent/chips';
import { lazyChatEngine } from './lazyEngine';
import { registry } from './registry';
import type { TurnEvent } from './types';

describe('the chat engine that downloads its weight later', () => {
  let user: User;
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    user = await createLocalUser({ fullName: 'Alex Rivera', firstName: 'Alex' });
  });

  it('shows the same chips before and after: every chip names a tool that is there', () => {
    expect(chipsFor(registry)).toEqual(CHIPS);
  });

  it('lists, renames, pins and archives chats without the rest', async () => {
    const engine = lazyChatEngine({ user: () => user });
    const c = await engine.startConversation({ temporary: false });
    await engine.renameConversation(c.id, 'About Stripe');
    await engine.pinConversation(c.id, true);
    const [listed] = await engine.listConversations();
    expect(listed).toMatchObject({ id: c.id, title: 'About Stripe' });
    expect(listed?.pinnedAt).toBeTruthy();
    await engine.archiveConversation(c.id);
    expect(await engine.listConversations()).toEqual([]);
  });

  it('answers a message in a temporary chat it started itself, and saves none of it', async () => {
    const engine = lazyChatEngine({ user: () => user });
    const c = await engine.startConversation({ temporary: true });
    const events: TurnEvent[] = [];
    await engine.send(c.id, 'show my pipeline', (e) => events.push(e));
    expect(events.at(-1)?.type).toBe('done');
    expect((await engine.loadConversation(c.id)).messages.length).toBeGreaterThan(1);
    expect(await db.chatMessages.count()).toBe(0);
  });
});
