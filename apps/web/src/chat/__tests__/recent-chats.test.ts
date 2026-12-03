import { describe, expect, it } from 'vitest';
import type { ChatConversation } from '../types';
import { sentenceCase, tidyRecent } from '../ui/recentChats';

const chat = (id: string, title: string, extra: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  userId: 'u1',
  title,
  model: 'router',
  createdAt: '2026-10-06T10:00:00.000Z',
  updatedAt: '2026-10-06T10:00:00.000Z',
  ...extra,
});

describe('the sidebar Recent list (NU-35)', () => {
  it('shows one row for chats with the same title, the newest (the list is newest first)', () => {
    const rows = tidyRecent([
      chat('a', 'who do I know at Juniper'),
      chat('b', 'Who do I know at Juniper.'),
      chat('c', 'write to Lena'),
    ]);
    expect(rows.map((c) => c.id)).toEqual(['a', 'c']);
  });

  it.each(['New chat', 'hey', 'Hi', 'thanks', 'ok', 'a', '?', '...', 'test'])(
    'leaves out a chat titled "%s": nothing was asked',
    (title) => {
      expect(tidyRecent([chat('a', title)])).toEqual([]);
    },
  );

  it.each([
    'Undo that',
    'undo',
    'Connect gmail',
    'Connect my LinkedIn.',
    'Delete my data',
    'Draft a thank-you',
    'Draft a thank-you.',
    'Find a route to a company',
    'Show my pipeline',
    'Who should I message today',
    'Who should I message today?',
    'Who went quiet?',
    'Add someone I met',
    'What can you do?',
    'Find people at Stripe',
    'Add your first person',
    'Import your LinkedIn connections',
  ])('leaves out a chat that was only the command "%s" (PL-39)', (title) => {
    expect(tidyRecent([chat('a', title)])).toEqual([]);
  });

  it('keeps a chat that began with a chip phrase and then went on, and one that only starts with it', () => {
    const rows = tidyRecent([
      chat('a', 'Draft a thank-you', { updatedAt: '2026-10-06T10:20:00.000Z' }),
      chat('b', 'Draft a thank-you to Lena after the Stripe call'),
      chat('c', 'Show my pipeline for next week'),
    ]);
    expect(rows.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps a pinned chat and the open chat whatever they are called', () => {
    const rows = tidyRecent(
      [
        chat('a', 'hey', { pinnedAt: '2026-10-06T11:00:00.000Z' }),
        chat('b', 'New chat'),
        chat('c', 'hello'),
        chat('d', 'Undo that', { pinnedAt: '2026-10-06T11:00:00.000Z' }),
        chat('e', 'Show my pipeline'),
      ],
      'b',
    );
    expect(rows.map((c) => c.id)).toEqual(['a', 'b', 'd']);
  });

  it('a title that only repeats a pinned one is still merged away', () => {
    const rows = tidyRecent([
      chat('a', 'Write to Lena', { pinnedAt: '2026-10-06T11:00:00.000Z' }),
      chat('b', 'write to lena'),
    ]);
    expect(rows.map((c) => c.id)).toEqual(['a']);
  });

  it('shows titles in sentence case: only the first letter changes', () => {
    expect(sentenceCase('who do I know at Juniper')).toBe('Who do I know at Juniper');
    expect(sentenceCase('  show my pipeline')).toBe('Show my pipeline');
    expect(sentenceCase('LinkedIn warm-up')).toBe('LinkedIn warm-up');
    expect(sentenceCase('')).toBe('');
  });
});
