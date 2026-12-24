/** /email and /linkedin typed in the message box (plan 47 §4.4): the command runs as typed, and saves and sends nothing. */
import type { User } from '@orbit/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { loadDemo } from '../../engine/demo';
import { connectLinkedInLive } from '../../engine/linkedinLive';
import { createChatEngine } from '../agent';
import { execute, registry } from '../registry';
import { readOutreachData } from '../tools/outreach';
import type { ResultEnvelope, TurnEvent } from '../types';
import { NOW } from './helpers';

let user: User;
beforeAll(async () => {
  user = await loadDemo({ now: NOW });
  await connectLinkedInLive(user);
}, 90_000);

async function say(text: string) {
  const engine = createChatEngine({ registry, execute, user, now: () => NOW, client: () => undefined });
  const conversation = await engine.startConversation({ temporary: false });
  const events: TurnEvent[] = [];
  await engine.send(conversation.id, text, (e) => events.push(e));
  const results = events.flatMap((e): ResultEnvelope[] => (e.type === 'tool_result' ? [e.envelope] : []));
  const kept = await engine.loadConversation(conversation.id);
  const turn = kept.messages.find((m) => m.role === 'user');
  return { events, results, kept, turn: JSON.stringify(turn?.content) };
}

describe('a command in the message box', () => {
  it('/linkedin finds people and opens the card, without the model and without saving or sending', async () => {
    const before = await Promise.all([db.people.count(), db.outbound.count(), db.batches.count()]);
    const r = await say('/linkedin 6 product managers at fintechs');
    expect(r.results.map((e) => e.kind)).toEqual(['outreach']);
    const data = readOutreachData(r.results[0]!.data)!;
    expect(data.ask).toMatchObject({ channel: 'linkedin', count: 6, query: 'product managers at fintechs' });
    expect(data.people.filter((p) => p.picked)).toHaveLength(6);
    expect(r.events.at(-1)?.type).toBe('done');
    expect(await Promise.all([db.people.count(), db.outbound.count(), db.batches.count()])).toEqual(before);
    // the first search of a session reads everyone, which the tests' database is slow at
  }, 60_000);

  it('keeps the turn as typed, and names the chat without a slash', async () => {
    const r = await say('/email 10 founders in New York');
    expect(r.turn).toContain('/email 10 founders in New York');
    expect(r.kept.conversation.title).toBe('Email outreach: founders in New York');
  });

  it('never keeps pasted addresses in the turn or the name', async () => {
    const r = await say('/email Jane Doe <jane.doe@acme-example.com>\nSam Park, sam@northwind-example.com');
    const data = readOutreachData(r.results[0]!.data)!;
    expect(data.people.map((p) => p.name)).toEqual(['Jane Doe', 'Sam Park']);
    expect(r.turn).not.toContain('acme-example');
    expect(r.turn).toContain('/email 2 pasted people');
    expect(r.kept.conversation.title).not.toMatch(/@|\//);
  });

  it('a path or an unknown command is an ordinary message', async () => {
    for (const text of ['/etc/hosts is a file', '/emails to send']) {
      const r = await say(text);
      expect(r.results.some((e) => e.kind === 'outreach')).toBe(false);
      expect(r.turn).toContain(text);
    }
  });
});
