/**
 * The morning deck's two ways to leave a decision undone read differently: "Skip" leaves it in Drafts, the other puts
 * it off and says so (audit PP-27).
 */
import { describe, expect, it } from 'vitest';
import { decisionActions } from './morning';

describe('the way out of a decision for a day', () => {
  it('is "Remind me tomorrow", not a word that reads like Skip', () => {
    const a = decisionActions({ kind: 'needs_you', chatId: 'c1' }, { firstName: 'Robin', hasDraft: false });
    const later = a.find((x) => x.id === 'tomorrow')!;
    expect(later.label).toBe('Remind me tomorrow');
    expect(later.effect).toBe('snooze');
    expect(later.hint).toMatch(/tomorrow/i);
    expect(a.map((x) => x.label)).not.toContain('Skip');
    expect(later.label).not.toMatch(/[—–!]/);
  });
});
