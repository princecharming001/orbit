import { liveQuery } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDemo } from '../engine/demo';
import { inMemory } from './memoryStage';
import { allPeople, peopleStore } from './rows';
import { db, wipeDatabase } from './schema';

/** Every table, as it stands on disk. */
async function disk(): Promise<Record<string, unknown[]>> {
  const idb = await new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open('orbit');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const out: Record<string, unknown[]> = {};
  for (const name of Array.from(idb.objectStoreNames))
    out[name] = await new Promise((ok, no) => {
      const r = idb.transaction(name).objectStore(name).getAll();
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  idb.close();
  return out;
}

/** Ids in the order they are asked for and a clock that stands still, so two builds can be compared as they are. */
function pin(now: Date): void {
  let n = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  );
  let r = 0;
  vi.spyOn(Math, 'random').mockImplementation(() => {
    r = (r * 16807 + 11) % 2147483647;
    return r / 2147483647;
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the demo built in memory is the demo built in the database', () => {
  for (const [label, at] of [
    ['a Tuesday afternoon', '2026-10-06T14:00:00'],
    ['a Sunday night', '2026-10-11T23:00:00'],
    ['a Monday in the winter break', '2027-01-04T07:00:00'],
  ] as const)
    it(`row for row, on ${label}`, async () => {
      const now = new Date(at);
      pin(now);
      await wipeDatabase();
      await loadDemo({ now, everyStep: true });
      const slow = await disk();
      vi.restoreAllMocks();
      pin(now);
      await loadDemo({ reset: true, now });
      const fast = await disk();
      expect(Object.keys(fast)).toEqual(Object.keys(slow));
      for (const name of Object.keys(slow)) expect(fast[name], name).toEqual(slow[name]);
      // and it is a whole demo, not two empty ones
      for (const name of [
        'people',
        'messages',
        'chats',
        'suggestions',
        'outbound',
        'briefs',
        'recommendations',
      ])
        expect(slow[name]!.length, name).toBeGreaterThan(0);
    }, 120_000);
});

describe('tables in memory behave as the browser’s do', () => {
  beforeEach(() => wipeDatabase());
  const person = (id: string, over: object = {}) =>
    ({ id, userId: 'u', displayName: id, emails: [], tags: [], sources: [], strength: 0, ...over }) as never;

  it('answers the reads the app makes as the database does', async () => {
    // numbers in one index and words in another: only the indexes the app still has can be asked (db/schema.ts)
    const work = async () => {
      await db.people.bulkPut([
        person('c', { linkedinSlug: 0.2, emails: ['x@a.co', 'y@a.co'] }),
        person('a', { linkedinSlug: 0.9, primaryEmail: 'ann' }),
        person('b', { linkedinSlug: 0.2, primaryEmail: 'bob', emails: ['y@a.co'] }),
        person('d', { userId: 'v', linkedinSlug: 0.5, primaryEmail: 'anna' }),
      ]);
      await db.people.where('linkedinSlug').equals(0.2).modify({ displayName: 'changed' });
      await db.profileMarks.bulkPut([
        { id: '1', userId: 'u', kind: 'medal', markKey: 'z' } as never,
        { id: '2', userId: 'u', kind: 'pin', markKey: 'y' } as never,
        { id: '3', userId: 'v', kind: 'pin', markKey: 'x' } as never,
      ]);
      await db.outbound.bulkPut([
        { id: '1', userId: 'u', status: 'sent', sentAt: '2026-10-02' } as never,
        { id: '2', userId: 'u', status: 'draft' } as never,
        { id: '3', userId: 'u', status: 'sent', sentAt: '2026-10-01' } as never,
        { id: '4', userId: 'v', status: 'sent', sentAt: '2026-10-01' } as never,
      ]);
      const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
      return {
        all: await db.people.toArray(),
        byStrength: ids(await db.people.orderBy('linkedinSlug').toArray()),
        strongest: ids(await db.people.orderBy('linkedinSlug').reverse().limit(2).toArray()),
        list: ids(await db.people.where('emails').equals('y@a.co').toArray()),
        anyList: ids(await db.people.where('emails').anyOf('x@a.co', 'y@a.co').distinct().toArray()),
        any: ids(await db.people.where('id').anyOf(['d', 'a', 'zz']).toArray()),
        starts: ids(await db.people.where('primaryEmail').startsWith('ann').toArray()),
        between: ids(await db.people.where('linkedinSlug').between(0.2, 0.9, false, false).toArray()),
        first: (
          await db.people
            .where('userId')
            .equals('u')
            .filter((p) => p.id !== 'a')
            .first()
        )?.id,
        count: await db.people.where('userId').equals('u').count(),
        keys: await db.people.where('userId').notEqual('u').primaryKeys(),
        unique: await db.people.orderBy('userId').uniqueKeys(),
        many: ids((await db.people.bulkGet(['b', 'nobody', 'a'])).filter((p) => !!p)),
        pair: ids(await db.profileMarks.where({ userId: 'u', kind: 'pin' }).toArray()),
        state: ids(await db.outbound.where('[userId+status]').equals(['u', 'sent']).toArray()),
        states: ids(
          await db.outbound
            .where('[userId+status]')
            .anyOf([
              ['u', 'draft'],
              ['v', 'sent'],
            ])
            .toArray(),
        ),
        day: ids(
          await db.outbound
            .where('[userId+sentAt]')
            .between(['u', '2026-10-01'], ['u', '2026-10-03'], true, true)
            .toArray(),
        ),
        newest: ids(
          await db.outbound
            .where('[userId+sentAt]')
            .between(['u', ''], ['u', '\uffff'])
            .reverse()
            .limit(1)
            .toArray(),
        ),
        half: ids(await db.profileMarks.where('userId').equals('u').toArray()),
        added: await db.people.add(person('a')).catch((e: Error) => e.name),
        gone: await db.people.where('userId').equals('v').delete(),
      };
    };
    const real = await work();
    const staged = await inMemory(db, wipeDatabase, work);
    expect(staged).toEqual(real);
    expect((await db.people.toArray()).map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('hands out copies: changing what was read or written changes nothing kept', async () => {
    await inMemory(db, wipeDatabase, async () => {
      const mine = { id: 'a', userId: 'u', tags: ['one'], emails: [], sources: [] };
      await db.people.put(mine as never);
      mine.tags.push('two');
      const read = (await db.people.get('a'))!;
      read.tags.push('three');
      expect((await db.people.get('a'))!.tags).toEqual(['one']);
    });
    expect((await db.people.get('a'))!.tags).toEqual(['one']);
  });

  it('puts back a transaction that fails, and two that add to one row take turns', async () => {
    await inMemory(db, wipeDatabase, async () => {
      await db.people.put(person('a'));
      await expect(
        db.transaction('rw', db.people, async () => {
          await db.people.update('a', { displayName: 'half' });
          await db.people.put(person('b'));
          throw new Error('no');
        }),
      ).rejects.toThrow('no');
      expect(await db.people.toArray()).toEqual([person('a')]);
      const more = () =>
        db.transaction('rw', db.people, async () => {
          const p = (await db.people.get('a'))!;
          await db.people.get('b');
          await db.people.update('a', { strength: p.strength + 1 });
        });
      await Promise.all([more(), more(), more()]);
      expect((await db.people.get('a'))!.strength).toBe(3);
    });
  });

  it('the people every page shares are as written, during the work and after it', async () => {
    const names = async () => (await allPeople('u')).map((p) => p.displayName);
    // a page is looking at the list all along
    const stop = peopleStore.subscribe(() => undefined);
    await db.people.put(person('old'));
    expect(await names()).toEqual(['old']);
    await inMemory(db, wipeDatabase, async () => {
      await db.people.put(person('a'));
      expect(await names()).toEqual(['a']);
      await db.people.put(person('b'));
      await db.people.update('a', { displayName: 'changed' });
      expect(await names()).toEqual(['changed', 'b']);
      await db.people.delete('b');
      expect(await names()).toEqual(['changed']);
    });
    expect(await names()).toEqual(['changed']);
    await vi.waitFor(() => expect(peopleStore.snapshot('u')?.list.map((p) => p.id)).toEqual(['a']));
    await db.people.put(person('c'));
    expect(await names()).toEqual(['changed', 'c']);
    stop();
  });

  it('puts nothing on disk when the work fails, and the database goes on working', async () => {
    await expect(
      inMemory(db, wipeDatabase, async () => {
        await db.people.put(person('a'));
        throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    expect((await disk()).people).toEqual([]);
    await db.people.put(person('b'));
    expect((await disk()).people).toHaveLength(1);
  });

  it('holds nothing on disk until the end', async () => {
    await inMemory(db, wipeDatabase, async () => {
      await db.people.put(person('a'));
      expect((await disk()).people).toEqual([]);
    });
    expect((await disk()).people).toHaveLength(1);
  });

  it('can answer before the disk has it, and then nothing written in between is lost', async () => {
    let saved: Promise<void> | undefined;
    let onDisk = false;
    await inMemory(
      db,
      wipeDatabase,
      async () => {
        await db.people.bulkPut([person('a'), person('b'), person('c')]);
      },
      (write) => {
        saved = write.then(() => void (onDisk = true));
      },
    );
    expect(onDisk).toBe(false);
    // the app goes on at once: a change, a new row, one gone, and a transaction of its own
    await Promise.all([
      db.people.update('a', { displayName: 'changed' }),
      db.people.delete('b'),
      db.transaction('rw', db.people, async () => {
        const c = (await db.people.get('c'))!;
        await db.people.put({ ...c, strength: 1 });
      }),
    ]);
    const seen: number[] = [];
    const watch = liveQuery(() => db.people.count()).subscribe((n) => seen.push(n));
    await vi.waitFor(() => expect(seen).toEqual([2]));
    await db.people.put(person('d'));
    await vi.waitFor(() => expect(seen.at(-1)).toBe(3));
    await saved;
    await db.people.put(person('e'));
    await vi.waitFor(() => expect(seen.at(-1)).toBe(4));
    watch.unsubscribe();
    const kept = (await disk()).people as { id: string; displayName: string; strength: number }[];
    expect(kept.map((p) => p.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(kept[0]!.displayName).toBe('changed');
    expect(kept[1]!.strength).toBe(1);
    expect(await db.people.toArray()).toEqual(kept);
  });
});
