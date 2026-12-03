import { buildDemoDataset } from '@orbit/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { evaluateImmediateSuggestions, withoutImmediateSuggestions } from './brief';
import { loadDemo } from './demo';

/**
 * "Try the demo" replays a season of mail through the engine (SH-03). The rules that raise cards are not asked after
 * each step of it (every card they raised was deleted at the end, and they were most of the work), and the long step
 * says how far it is.
 */

// A Tuesday afternoon, as in demo.test.ts
const NOW = new Date('2026-10-06T14:00:00');

const messages: string[] = [];
beforeAll(async () => {
  await loadDemo({ reset: true, now: NOW, onProgress: (m) => messages.push(m) });
}, 60_000);

describe('the demo build tells how far the replay is', () => {
  it('counts the emails played back, every five, and never past the total', () => {
    const total = buildDemoDataset({ now: NOW }).messages.length;
    expect(total).toBeGreaterThan(20);
    const counts = messages
      .map((m) => /^Playing back (\d+) of (\d+) emails$/.exec(m))
      .filter((m): m is RegExpExecArray => !!m);
    expect(counts.length).toBe(Math.floor((total - 1) / 5));
    counts.forEach((m, i) => {
      expect(Number(m[1])).toBe((i + 1) * 5);
      expect(Number(m[2])).toBe(total);
    });
  });

  it('keeps the steps in their order, and says them in plain words', () => {
    const at = (re: RegExp) => messages.findIndex((m) => re.test(m));
    expect(at(/^Adding sample LinkedIn connections/)).toBeGreaterThanOrEqual(0);
    expect(at(/^Playing back a sample season/)).toBeGreaterThan(at(/^Adding sample LinkedIn connections/));
    expect(at(/^Playing back \d+ of/)).toBeGreaterThan(at(/^Playing back a sample season/));
    const lastCount = messages.map((m) => /^Playing back/.test(m)).lastIndexOf(true);
    expect(at(/^Drawing the sample network/)).toBeGreaterThan(lastCount);
    expect(messages.at(-1)).toBe("Writing today's list");
    for (const m of messages) expect(m, m).not.toMatch(/[–—!]/);
  });
});

describe('what the replay leaves behind', () => {
  it('has no draft or card that belongs to a moment of the replay: every draft is a card of today', async () => {
    const outbound = await db.outbound.toArray();
    const cards = await db.suggestions.toArray();
    expect(outbound.length).toBeGreaterThan(0);
    for (const o of outbound)
      expect(
        cards.some((s) => s.outboundMessageId === o.id),
        o.id,
      ).toBe(true);
    for (const s of cards) expect(s.createdAt).toBe(NOW.toISOString());
  });

  it('keeps no record about a draft that no longer exists', async () => {
    const drafts = new Set((await db.outbound.toArray()).map((o) => o.id));
    for (const f of await db.feedback.toArray())
      expect(!f.outboundMessageId || drafts.has(f.outboundMessageId)).toBe(true);
  });
});

describe('the immediate rules, switched off for a replay', () => {
  it('does nothing while it is off, works again after, and again after the work failed', async () => {
    const asked = vi.spyOn(db.users, 'get');
    try {
      await withoutImmediateSuggestions(async () => {
        await evaluateImmediateSuggestions('someone', { personId: 'p' });
        // nested: a second switch-off does not turn it back on early
        await withoutImmediateSuggestions(async () => undefined);
        await evaluateImmediateSuggestions('someone', { personId: 'p' });
      });
      expect(asked).not.toHaveBeenCalled();

      await evaluateImmediateSuggestions('someone', { personId: 'p' });
      expect(asked).toHaveBeenCalledTimes(1);

      await expect(
        withoutImmediateSuggestions(async () => {
          throw new Error('the replay failed');
        }),
      ).rejects.toThrow('the replay failed');
      await evaluateImmediateSuggestions('someone', { personId: 'p' });
      expect(asked).toHaveBeenCalledTimes(2);
    } finally {
      asked.mockRestore();
    }
  });
});
