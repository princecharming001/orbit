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
});
