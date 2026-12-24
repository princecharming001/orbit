import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTask } from './breathe';

const g = globalThis as { scheduler?: unknown };
const had = g.scheduler;
afterEach(() => {
  g.scheduler = had;
});
describe('long work done in stretches', () => {
  it('goes on behind whatever else waits, not ahead of it', async () => {
    const postTask = vi.fn((fn: () => void) => Promise.resolve(fn()));
    const yieldNow = vi.fn(() => Promise.resolve());
    g.scheduler = { postTask, yield: yieldNow };
    await nextTask();
    expect(postTask).toHaveBeenCalledWith(expect.any(Function), { priority: 'background' });
    expect(yieldNow).not.toHaveBeenCalled();
  });
});
