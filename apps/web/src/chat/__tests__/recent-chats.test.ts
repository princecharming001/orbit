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

  it('keeps a pinned chat and the open chat whatever they are called', () => {
    const rows = tidyRecent(
      [chat('a', 'hey', { pinnedAt: '2026-10-06T11:00:00.000Z' }), chat('b', 'New chat'), chat('c', 'hello')],
      'b',
    );
    expect(rows.map((c) => c.id)).toEqual(['a', 'b']);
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
