import { describe, expect, it, vi } from 'vitest';
import { inWalkFrame, memoryStorage, ownFilesOnly } from './walkFrame';

describe("the walkthrough's frame", () => {
  it('is never the page itself', () => expect(inWalkFrame).toBe(false));

  it('keeps things for as long as it is open, as a browser does', () => {
    const s = memoryStorage();
    expect(s.getItem('a')).toBeNull();
    s.setItem('a', 1 as never);
    expect([s.getItem('a'), s.length, s.key(0), s.key(1)]).toEqual(['1', 1, 'a', null]);
    s.removeItem('a');
    expect(s.length).toBe(0);
  });

  it('asks nobody but this site for anything', async () => {
    const real = vi.fn(async () => new Response('ok'));
    const f = ownFilesOnly(real as never, window.location.origin);
    await f('/logos/a.png');
    await f(new URL('/b', window.location.href));
    expect(real).toHaveBeenCalledTimes(2);
    await expect(f('https://server.example/api')).rejects.toThrow('Failed to fetch');
    await expect(f(new Request('https://server.example/api'))).rejects.toThrow('Failed to fetch');
    expect(real).toHaveBeenCalledTimes(2);
  });
});
