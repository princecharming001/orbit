import type { ExtensionLookupResponse, ExtensionProfile } from '@orbit/core/extension';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ApiResult } from '../api';
import { KEEP_MS, Lookups } from '../lookups';

const ana: ExtensionProfile = { slug: 'ana-li', name: 'Ana Li', mutuals: [{ name: 'Harris Rao' }] };
type Answer = ApiResult<ExtensionLookupResponse>;
/** every question, with the test deciding when it is answered */
let asked: { deep: boolean; answer: (a: Answer) => void }[];
let lookups: Lookups;
const named = (id: string, more = false) =>
  ({
    target: { id },
    routes: [],
    people: {},
    ...(more ? { more } : {}),
  }) as unknown as ExtensionLookupResponse;
const say = (n: number, id: string) => asked[n]!.answer({ ok: true, value: named(id) });
/** until the question has gone out */
const out = (n: number) => vi.waitFor(() => expect(asked).toHaveLength(n));
const idOf = (r: Awaited<ReturnType<Lookups['get']>>) => (r.ok ? r.value.target.id : r.error);

beforeEach(() => {
  let kept: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: async (k: string | null) => (k === null ? { ...kept } : { [k]: kept[k] }),
        set: async (o: object) => void (kept = { ...kept, ...o }),
        remove: async (ks: string[]) => {
          for (const k of ks) delete kept[k];
        },
      },
    },
  });
  vi.useRealTimers();
  asked = [];
  lookups = new Lookups(
    { lookup: (_p, deep = false) => new Promise((answer) => asked.push({ deep, answer })) },
    () => 'u1',
  );
});

it('a deep answer takes the quick one’s place, for a quick question too', async () => {
  const quick = lookups.get(ana);
  await out(1);
  say(0, 'quick');
  expect(idOf(await quick)).toBe('quick');
  const deep = lookups.get(ana, { deep: true });
  await out(2);
  expect(asked.map((a) => a.deep)).toEqual([false, true]);
  // the quick one still answers while the deep one is on its way
  expect(idOf(await lookups.get(ana))).toBe('quick');
  say(1, 'deep');
  expect(idOf(await deep)).toBe('deep');
  expect(idOf(await lookups.get(ana))).toBe('deep');
  expect(idOf(await lookups.get(ana, { deep: true }))).toBe('deep');
  expect(asked).toHaveLength(2);
});

it('a quick answer that comes in after the deep one does not take its place', async () => {
  const quick = lookups.get(ana);
  await out(1);
  const deep = lookups.get(ana, { deep: true });
  await out(2);
  say(1, 'deep');
  await deep;
  say(0, 'quick');
  expect(idOf(await quick)).toBe('quick');
  expect(idOf(await lookups.get(ana))).toBe('deep');
});

it('a deep question that fails leaves the quick answer', async () => {
  const quick = lookups.get(ana);
  await out(1);
  say(0, 'quick');
  await quick;
  const deep = lookups.get(ana, { deep: true });
  await out(2);
  asked[1]!.answer({ ok: false, error: 'offline' });
  expect(idOf(await deep)).toBe('offline');
  expect(idOf(await lookups.get(ana))).toBe('quick');
});

it('the same question twice at once is asked once; a few minutes later, or afresh, it is asked again', async () => {
  const both = [lookups.get(ana, { deep: true }), lookups.get(ana, { deep: true })];
  await out(1);
  say(0, 'one');
  expect((await Promise.all(both)).map(idOf)).toEqual(['one', 'one']);
  const fresh = lookups.get(ana, { fresh: true });
  await out(2);
  say(1, 'two');
  expect(idOf(await fresh)).toBe('two');
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + KEEP_MS + 1);
  void lookups.get(ana);
  await out(3);
  vi.restoreAllMocks();
});
