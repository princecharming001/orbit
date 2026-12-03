/**
 * CH-24: Retry asks again in the answer's place (the student's question is not drawn twice), and Copy takes the whole
 * answer, not the one headline line a card carries.
 */
import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { clearPrefs } from '../../integrations/prefs';
import { createChatEngine } from '../agent';
import { ChatStore } from '../agent/store';
import { makeStubRegistry, type StubRegistry } from '../test/stubRegistry';
import type { ChatEngine } from '../types';
import { answerAsText } from '../ui/answerText';
import { type AssistantTurn, type Block, getThread, resetThread, threadActions } from '../ui/threadStore';

let user: User;
let stub: StubRegistry;
let engine: ChatEngine;

beforeEach(async () => {
  await wipeDatabase();
  await clearPrefs();
  resetThread();
  user = await createLocalUser({ fullName: 'Sam Lee', firstName: 'Sam', timezone: 'America/New_York' });
  stub = makeStubRegistry();
  engine = createChatEngine({
    registry: stub.registry,
    execute: stub.execute,
    user: () => user,
    store: new ChatStore(),
    prefixMismatch: 'error',
  });
});

describe('Retry on the newest answer (CH-24)', () => {
  it('asks again in its place: one bubble for the question, one answer', async () => {
    const actions = threadActions(engine);
    await actions.send('who went quiet');
    expect(getThread().turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    const first = getThread().turns.at(-1)!;
    await actions.retry(first.id);
    const turns = getThread().turns;
    // the audit saw a second identical bubble and a second answer
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(turns.filter((t) => t.role === 'user')).toHaveLength(1);
    expect(turns.at(-1)!.id).not.toBe(first.id);
    expect((turns.at(-1) as AssistantTurn).status).toBe('done');
    // the question really ran again
    expect(stub.calls.map((c) => c.name)).toEqual(['list_pipeline', 'list_pipeline']);
  });

  it('keeps the earlier exchanges when the newest answer is retried', async () => {
    const actions = threadActions(engine);
    await actions.send('who went quiet');
    await actions.send('show my pipeline');
    expect(getThread().turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    await actions.retry(getThread().turns.at(-1)!.id);
    const turns = getThread().turns;
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(turns.flatMap((t) => (t.role === 'user' ? [t.text] : []))).toEqual([
      'who went quiet',
      'show my pipeline',
    ]);
  });
});

describe('Copy takes the whole answer (CH-24)', () => {
  const tool = (kind: string, data: unknown, summary: string): Block => ({
    type: 'tool',
    toolUseId: `t-${kind}`,
    toolName: kind,
    status: 'done',
    envelope: { kind, data, summary } as never,
  });

  it('writes the words, then each person, not only the headline', () => {
    const blocks: Block[] = [
      { type: 'text', text: 'Here is who you know at **Stripe**.' },
      tool(
        'people',
        {
          people: [
            { id: 'p1', name: 'Maya Chen', title: 'Product Manager', company: 'Stripe' },
            { id: 'p2', name: 'Amara Adeyemi', title: 'Engineer', company: 'Stripe' },
          ],
        },
        '2 people at Stripe.',
      ),
    ];
    expect(answerAsText(blocks)).toBe(
      [
        'Here is who you know at Stripe.',
        '2 people at Stripe.\nMaya Chen, Product Manager at Stripe\nAmara Adeyemi, Engineer at Stripe',
      ].join('\n\n'),
    );
  });

  it('writes a draft as the message itself, with who it is to', () => {
    const blocks: Block[] = [
      tool(
        'draft',
        {
          draft: { id: 'd1', bodyDraft: 'Hi Maya, thank you for the time on Monday.', subject: 'Thank you' },
          person: { id: 'p1', displayName: 'Maya Chen', firstName: 'Maya', lastName: 'Chen' },
        },
        'Thank-you to Maya.',
      ),
    ];
    const text = answerAsText(blocks);
    expect(text).toContain('To Maya Chen');
    expect(text).toContain('Subject: Thank you');
    expect(text).toContain('Hi Maya, thank you for the time on Monday.');
  });

  it('writes a pipeline as one line a chat, and says a card it does not know by its summary', () => {
    const blocks: Block[] = [
      tool(
        'pipeline',
        {
          items: [
            {
              person: { id: 'p1', name: 'Daniel Okafor', company: 'Ramp' },
              stageLabel: 'Quiet',
              nextStep: 'Follow up',
            },
          ],
        },
        '1 chat in your pipeline.',
      ),
      tool('brief', { whatever: true }, 'Your day in one line.'),
    ];
    expect(answerAsText(blocks)).toBe(
      '1 chat in your pipeline.\nDaniel Okafor, Ramp (Quiet). Next: Follow up\n\nYour day in one line.',
    );
  });

  it('does not repeat a headline the words already said, and skips a step that failed', () => {
    const blocks: Block[] = [
      { type: 'text', text: '22 chats in your pipeline.' },
      tool('pipeline', { items: [] }, '22 chats in your pipeline.'),
      tool('error', { detail: 'boom' }, 'This step did not finish'),
    ];
    expect(answerAsText(blocks)).toBe('22 chats in your pipeline.');
  });
});
