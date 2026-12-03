/**
 * V-16e: "I got an interview at Stripe!" with Stripe not yet a target says it added Stripe, marks it interviewing, and
 * offers Undo on the card (removing asks before it happens, as removing always does).
 */
import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { ChatStore } from '../agent/store';
import { execute, registry } from '../registry';
import type { ResultEnvelope, TurnEvent } from '../types';
import { cardSteps } from '../ui/cards/steps';

let user: User;
beforeAll(async () => {
  await wipeDatabase();
  await clearPrefs();
  user = await createLocalUser({ fullName: 'Sam Okafor', firstName: 'Sam', school: 'Cornell University' });
}, 90_000);

async function say(engine: ReturnType<typeof createChatEngine>, conversationId: string, text: string) {
  const events: TurnEvent[] = [];
  await engine.send(conversationId, text, (e) => events.push(e));
  const spoken = events
    .filter((e): e is Extract<TurnEvent, { type: 'text' }> => e.type === 'text')
    .map((e) => e.delta)
    .join('');
  const names = new Map(events.flatMap((e) => (e.type === 'tool_start' ? [[e.toolUseId, e.toolName]] : [])));
  const cards = events.flatMap((e) =>
    e.type === 'tool_result'
      ? [{ tool: names.get(e.toolUseId) ?? '', envelope: e.envelope as ResultEnvelope }]
      : [],
  );
  return { spoken, cards };
}

describe('an interview at a company that is not a target yet', () => {
  it('adds it and says so, marks it interviewing, and offers Undo', async () => {
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => new Date('2026-12-03T15:00:00Z'),
      client: () => undefined,
    });
    const c = await engine.startConversation({ temporary: false });
    const r = await say(engine, c.id, 'I got an interview at Stripe!');
    expect(r.spoken).toMatch(/Stripe was not on your targets, so I added it\./);
    const rows = await db.targetCompanies.where('userId').equals(user.id).toArray();
    expect(rows.map((t) => [t.nameRaw, t.status])).toEqual([['Stripe', 'interviewing']]);
    const first = r.cards[0]!;
    expect(first.envelope.kind).toBe('settings');
    expect(cardSteps(first.tool, first.envelope)).toEqual([
      { label: 'Undo', message: 'Remove Stripe from my targets' },
    ]);
    // the Undo words ask before removing
    const undo = await say(engine, c.id, 'Remove Stripe from my targets');
    expect(undo.cards.some((x) => x.envelope.kind === 'needs_confirmation')).toBe(true);
    expect(await db.targetCompanies.where('userId').equals(user.id).count()).toBe(1);
  }, 60_000);

  // runs after the first test, which left Stripe on the list
  it('a company already on the list is only marked, and offers no Undo', async () => {
    const engine = createChatEngine({
      registry,
      execute,
      user: () => user,
      store: new ChatStore(),
      now: () => new Date('2026-12-03T15:00:00Z'),
      client: () => undefined,
    });
    const c = await engine.startConversation({ temporary: false });
    const r = await say(engine, c.id, 'I got an interview at Stripe!');
    expect(r.spoken).toMatch(/Stripe is marked as interviewing\./);
    expect(r.spoken).not.toMatch(/added it/);
    for (const card of r.cards) expect(cardSteps(card.tool, card.envelope)).toEqual([]);
  }, 60_000);
});
