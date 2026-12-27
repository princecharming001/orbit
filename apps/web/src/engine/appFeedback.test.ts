import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  owner: false,
  server: true,
  call: vi.fn(
    async (_route: string, _body: unknown): Promise<unknown> => ({ ok: true, value: { saved: true } }),
  ),
}));
vi.mock('../integrations/orbitApi', () => ({
  accountUser: () => ({ id: 'u', isOwner: api.owner }),
  isServerUser: () => api.server,
  callApi: api.call,
}));

import { feedbackSaid, ownerAsksFeedback, saidAt, sendWaiting, unsent } from './appFeedback';
import { fitShot, handOver, sendWith, sentOn, shotsOf } from './feedbackShots';

const u = { id: 'u' };
beforeEach(() => {
  localStorage.clear();
  api.owner = false;
  api.server = true;
  api.call.mockReset().mockResolvedValue({ ok: true, value: { saved: true } });
});

describe('/fb', () => {
  it('sends the words with the page and the time, and keeps nothing behind', async () => {
    const now = new Date('2026-12-16T15:00:00Z');
    expect((await feedbackSaid(u, ' the map is slow ', { page: '/map', now })).ok).toBe(true);
    expect(api.call).toHaveBeenCalledTimes(1);
    expect(api.call.mock.calls[0]).toEqual([
      '/feedback',
      { id: expect.any(String), text: 'the map is slow', page: '/map', at: now.toISOString() },
    ]);
    expect(unsent('u')).toEqual([]);
  });
  it('without a connection it says so, and sends the same note later under the same id', async () => {
    api.call.mockResolvedValue({ ok: false, code: 'network' });
    expect((await feedbackSaid(u, 'hi there')).text).toMatch(/send it when I can/);
    const id = unsent('u')[0]!.id;
    api.call.mockResolvedValue({ ok: true, value: { saved: true } });
    await sendWaiting(u);
    expect((api.call.mock.calls.at(-1)![1] as { id: string }).id).toBe(id);
    expect(unsent('u')).toEqual([]);
  });
  it('a note the server will never take is not sent forever, and not called saved', async () => {
    api.call.mockResolvedValue({ ok: false, status: 400 });
    expect((await feedbackSaid(u, 'x')).ok).toBe(false);
    expect(unsent('u')).toEqual([]);
  });
  it('without an account it stays here and says so', async () => {
    api.server = false;
    expect((await feedbackSaid(u, 'nice')).text).toMatch(/only keep that in this browser/);
    expect(api.call).not.toHaveBeenCalled();
  });
  it('only the owner can read the list, by asking or with /fb list', async () => {
    const asks = [
      'show me the feedback',
      'any new feedback?',
      'what feedback did',
      'read all the feedback',
      'feedback list',
    ];
    expect(asks.map(ownerAsksFeedback)).toEqual([false, false, false, false, false]);
    api.owner = true;
    expect(asks.map(ownerAsksFeedback)).toEqual([true, true, false, true, true]);
    for (const t of ['give Maya feedback', 'ask for feedback on my resume', 'feedback'])
      expect(ownerAsksFeedback(t), t).toBe(false);
    const rows = [{ id: 'a', text: 'slow', at: '2026-12-16T15:00:00.000Z', name: 'Alex Kim' }];
    api.call.mockResolvedValue({ ok: true, value: { rows } });
    expect(await feedbackSaid(u, 'list')).toMatchObject({ ok: true, rows });
    expect(api.call.mock.calls[0]![0]).toBe('/admin/feedback');
    api.owner = false;
    await feedbackSaid(u, 'list');
    expect(api.call.mock.calls.at(-1)![0]).toBe('/feedback');
  });
  it('dates a note, with the year when it is another one', () => {
    const now = new Date('2026-12-16T15:00:00Z');
    expect(saidAt('2026-12-16T15:04:00Z', now)).toMatch(/^Dec 16, \d/);
    expect(saidAt('2025-12-16T15:04:00Z', now)).toContain('2025');
  });

  describe('with screenshots', () => {
    const shots = [{ type: 'image/webp' as const, data: 'UklGRg==', w: 4, h: 4 }];
    const bodies = () => api.call.mock.calls.map((c) => c[1] as { text: string; shots?: unknown[] });
    it('sends them with the words, and a picture alone says what it is', async () => {
      api.call.mockResolvedValue({ ok: true, value: { saved: true, shots: 1 } });
      expect((await feedbackSaid(u, '', { shots })).text).toContain('with your screenshot');
      expect(bodies()[0]).toMatchObject({ text: 'Screenshot', shots });
    });
    it('offline they wait with the note and go out with it', async () => {
      api.call.mockResolvedValue({ ok: false, code: 'network' });
      await feedbackSaid(u, 'look', { shots });
      expect(localStorage.getItem('orbit:feedback:u')).not.toContain('UklGR');
      api.call.mockResolvedValue({ ok: true, value: { saved: true, shots: 1 } });
      await sendWaiting(u);
      expect(bodies().at(-1)).toMatchObject({ text: 'look', shots });
      expect(await shotsOf(unsent('u')[0]?.id ?? (bodies().at(-1) as unknown as { id: string }).id)).toEqual(
        [],
      );
    });
    it('one the server refuses does not take the words with it, and that is said', async () => {
      api.call.mockImplementation(async (_r, b) =>
        (b as { shots?: unknown }).shots ? { ok: false, status: 413 } : { ok: true, value: { saved: true } },
      );
      const said = await feedbackSaid(u, 'look', { shots });
      expect(said.text).toContain('Not every screenshot made it');
      expect(bodies().at(-1)).not.toHaveProperty('shots');
      expect(unsent('u')).toEqual([]);
    });
    it('one that could not be opened is said; with nothing else there is no note', async () => {
      expect((await feedbackSaid(u, '', { shots: [], tried: 1 })).text).toContain("can't open that one");
      expect(api.call).not.toHaveBeenCalled();
      expect((await feedbackSaid(u, 'slow', { shots: [], tried: 1 })).text).toContain('Not every screenshot');
      expect(bodies()[0]).toMatchObject({ text: 'slow' });
    });
    it('pictures too big for the connection hold nothing else up, and in the end the words go alone', async () => {
      api.call.mockImplementation(async (_r, b) =>
        (b as { shots?: unknown }).shots
          ? { ok: false, code: 'network' }
          : { ok: true, value: { saved: true } },
      );
      await feedbackSaid(u, 'big one', { shots });
      expect((await feedbackSaid(u, 'small one')).text).toContain('passed it on');
      expect(unsent('u').map((n) => n.text)).toEqual(['big one']);
      await sendWaiting(u);
      await sendWaiting(u);
      expect(unsent('u')).toEqual([]);
      expect(bodies().at(-1)).toMatchObject({ text: 'big one' });
      expect(bodies().at(-1)).not.toHaveProperty('tries');
    });
    it('a message keeps its own pictures when the same words are sent again', () => {
      const sent = (url: string) => ({ urls: [url], shots: Promise.resolve(shots) });
      sendWith('Screenshot', sent('a'));
      expect(sentOn('live1', 'Screenshot')?.urls).toEqual(['a']);
      expect(handOver('row1', 'Screenshot')?.urls).toEqual(['a']);
      sendWith('Screenshot', sent('b'));
      expect(handOver('row2', 'Screenshot')?.urls).toEqual(['b']);
      expect(sentOn('row1', 'Screenshot')?.urls).toEqual(['a']);
      expect(sentOn('live1', 'Screenshot')?.urls).toEqual(['a']);
      sendWith('Screenshot', undefined);
      expect(handOver('row3', 'Screenshot')).toBeUndefined();
    });
    it('for the owner, "list" with a picture is a note, not the list', async () => {
      api.owner = true;
      await feedbackSaid(u, 'list', { shots });
      expect(api.call.mock.calls[0]![0]).toBe('/feedback');
    });
  });
  it('draws a screenshot at a size that can still be read', () => {
    expect(fitShot(800, 600, 1600)).toEqual({ w: 800, h: 600 });
    const wide = fitShot(5120, 2880, 1600);
    expect(wide.w * wide.h).toBeLessThanOrEqual(1600 * 1600 * 1.81);
    const page = fitShot(1200, 14000, 1600);
    expect(page.h).toBeLessThanOrEqual(8000);
    expect(Math.abs(page.w / page.h - 1200 / 14000)).toBeLessThan(0.002);
  });
});
