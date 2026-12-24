import type { Organization, Person } from '@orbit/core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rowChange } from './rowStore';
import { orgsNow, peopleNow, useOrgsOf, usePeople, usePersonRow } from './rows';
import { db } from './schema';

const person = (id: string, more: Partial<Person> = {}): Person =>
  ({
    id,
    userId: 'u1',
    displayName: `Person ${id}`,
    firstName: 'Person',
    lastName: id,
    nameNormalized: `person ${id}`,
    emails: [],
    tags: [],
    sources: ['manual'],
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    isHuman: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...more,
  }) as Person;
const org = (id: string, name: string, more: Partial<Organization> = {}): Organization => ({
  id,
  name,
  nameNormalized: name.toLowerCase(),
  domains: [],
  ...more,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
function render(ui: ReactNode): () => void {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  roots.push(root);
  act(() => root.render(ui));
  return () => act(() => root.unmount());
}
function renderHook<T>(use: () => T): { result: { current: T }; unmount: () => void } {
  const result = {} as { current: T };
  const Host = () => {
    result.current = use();
    return null;
  };
  return { result, unmount: render(<Host />) };
}
const waitFor = (check: () => void) => act(() => vi.waitFor(check, { timeout: 3000, interval: 10 }));
const shown = () => document.body.textContent;
const idle = () => act(() => new Promise<void>((r) => setTimeout(r, 30)));

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = '';
});

describe('rowChange', () => {
  const quiet = new Set(['photoUrl', 'updatedAt']);
  it('tells nothing, a quiet change and a real one apart', () => {
    const a = person('a', { emails: ['a@b.c'] });
    expect(rowChange(a, { ...a, emails: ['a@b.c'] }, quiet)).toBe('none');
    expect(rowChange(a, { ...a, photoUrl: 'x', updatedAt: 'y' }, quiet)).toBe('quiet');
    expect(rowChange(a, { ...a, photoUrl: 'x', strength: 0.5 }, quiet)).toBe('loud');
  });
});

describe('usePeople', () => {
  it('has everyone of this student, in the database order, and hears of adds, edits and removals', async () => {
    await db.people.bulkAdd([person('b'), person('a'), person('other', { userId: 'u2' })]);
    const { result } = renderHook(() => usePeople('u1'));
    await waitFor(() => expect(result.current?.list.map((p) => p.id)).toEqual(['a', 'b']));
    await db.people.add(person('aa'));
    await waitFor(() => expect(result.current?.list.map((p) => p.id)).toEqual(['a', 'aa', 'b']));
    await db.people.update('a', { displayName: 'New name' });
    await waitFor(() => expect(result.current?.byId.get('a')?.displayName).toBe('New name'));
    await db.people.delete('b');
    await waitFor(() => expect(result.current?.list.map((p) => p.id)).toEqual(['a', 'aa']));
    await db.people.where('userId').equals('u1').delete();
    await waitFor(() => expect(result.current?.list).toEqual([]));
  });

  it('keeps the same list when a write changed nothing or only a photo, and the picture still hears it', async () => {
    await db.people.bulkAdd([person('a'), person('b')]);
    let draws = 0;
    const { result } = renderHook(() => {
      draws++;
      return usePeople('u1');
    });
    const photo = renderHook(() => usePersonRow('a'));
    await waitFor(() => expect(result.current?.list).toHaveLength(2));
    const first = result.current;
    const before = draws;
    await db.people.put(person('b'));
    await db.people.update('a', { photoUrl: 'https://example.com/a.png', updatedAt: '2026-02-02T00:00:00Z' });
    await waitFor(() => expect(photo.result.current?.photoUrl).toBe('https://example.com/a.png'));
    await idle();
    expect(result.current).toBe(first);
    expect(draws).toBe(before);
    // the next real change brings the photo with it, and leaves the other row as it was
    await db.people.update('a', { strength: 0.4 });
    await waitFor(() => expect(result.current).not.toBe(first));
    expect(result.current?.byId.get('a')?.photoUrl).toBe('https://example.com/a.png');
    expect(result.current?.byId.get('b')).toBe(first?.byId.get('b'));
  });

  it('reads only the rows a big write touched, and tells the pages once', async () => {
    const many = Array.from({ length: 900 }, (_, i) => person(`p${String(i).padStart(4, '0')}`));
    await db.people.bulkAdd(many);
    let draws = 0;
    const { result } = renderHook(() => {
      draws++;
      return usePeople('u1');
    });
    await waitFor(() => expect(result.current?.list).toHaveLength(900));
    const before = draws;
    const untouched = result.current?.byId.get('p0899');
    await db.people.bulkUpdate(many.slice(0, 120).map((p) => ({ key: p.id, changes: { strength: 0.9 } })));
    await waitFor(() => expect(result.current?.byId.get('p0119')?.strength).toBe(0.9));
    await idle();
    expect(draws).toBe(before + 1);
    expect(result.current?.byId.get('p0899')).toBe(untouched);
  });

  it('starts over when the database is wiped', async () => {
    await db.people.add(person('a'));
    const { result, unmount } = renderHook(() => usePeople('u1'));
    await waitFor(() => expect(result.current?.list).toHaveLength(1));
    unmount();
    await db.delete();
    await db.open();
    const again = renderHook(() => usePeople('u1'));
    await waitFor(() => expect(again.result.current?.list).toEqual([]));
  });
});

describe('peopleNow and orgsNow', () => {
  it('have a write made just before', async () => {
    await db.people.add(person('a'));
    expect((await peopleNow('u1')).list).toHaveLength(1);
    await db.people.update('a', { photoUrl: 'https://example.com/a.png' });
    expect((await peopleNow('u1')).byId.get('a')?.photoUrl).toBe('https://example.com/a.png');
    await db.people.add(person('b'));
    expect((await peopleNow('u1')).list).toHaveLength(2);
    await db.organizations.add(org('o1', 'Stripe'));
    expect((await orgsNow()).list.map((o) => o.name)).toEqual(['Stripe']);
    await db.organizations.clear();
    expect((await orgsNow()).list).toEqual([]);
  });
  it('hear of a table emptied and filled again, also while something listens for deletes', async () => {
    // Dexie then deletes the rows one by one instead of the whole range (engine/serverSync.ts has such a hook)
    const heard = vi.fn();
    db.people.hook('deleting', heard);
    try {
      await db.people.bulkPut([person('a'), person('b'), person('c')]);
      expect((await peopleNow('u1')).list).toHaveLength(3);
      await db.transaction('rw', db.people, async () => {
        await db.people.clear();
        await db.people.bulkPut([person('a'), person('b')]);
      });
      expect((await peopleNow('u1')).list.map((p) => p.id)).toEqual(['a', 'b']);
      await db.people.where('userId').equals('u1').delete();
      expect((await peopleNow('u1')).list).toEqual([]);
      expect(heard).toHaveBeenCalled();
    } finally {
      db.people.hook('deleting').unsubscribe(heard);
    }
  });
  it('inside a transaction see what the transaction wrote', async () => {
    await db.people.add(person('a'));
    await peopleNow('u1');
    await db.transaction('rw', db.people, async () => {
      await db.people.add(person('b'));
      expect((await peopleNow('u1')).list).toHaveLength(2);
    });
  });
});

describe('one row at a time', () => {
  it('reads a person nobody listed, once for many pictures, and hears when they appear', async () => {
    await db.people.add(person('a', { photoUrl: 'x' }));
    const Face = ({ id }: { id: string }) => <i>{usePersonRow(id)?.photoUrl ?? 'none'}</i>;
    render(
      <>
        <Face id="a" />
        <Face id="late" />
      </>,
    );
    await waitFor(() => expect(shown()).toBe('xnone'));
    await db.people.add(person('late', { photoUrl: 'late photo' }));
    await waitFor(() => expect(shown()).toBe('xlate photo'));
  });

  it('finds a company by id and by name, and a logo that arrives reaches its tile only', async () => {
    await db.organizations.bulkAdd([org('o1', 'Stripe'), org('o2', 'Plaid')]);
    let stripeDraws = 0;
    const plaid = renderHook(() => useOrgsOf('o2', 'Plaid'));
    const stripe = renderHook(() => {
      stripeDraws++;
      return useOrgsOf(undefined, 'Stripe');
    });
    await waitFor(() => expect(stripe.result.current?.named).toHaveLength(1));
    await waitFor(() => expect(plaid.result.current?.byId?.name).toBe('Plaid'));
    const before = stripeDraws;
    await db.organizations.update('o2', { logoUrl: 'https://example.com/p.png' });
    await waitFor(() => expect(plaid.result.current?.named[0]?.logoUrl).toBe('https://example.com/p.png'));
    expect(plaid.result.current?.byId?.logoUrl).toBe('https://example.com/p.png');
    expect(stripeDraws).toBe(before);
  });

  it('a database closed while a change is taken in is no loose error, and the change is not forgotten', async () => {
    const loose: unknown[] = [];
    const onLoose = (e: unknown) => loose.push(e);
    process.on('unhandledRejection', onLoose);
    const everyone = Array.from({ length: 300 }, (_, i) => person(`p${i}`));
    await db.people.bulkPut(everyone);
    const list = renderHook(() => usePeople('u1'));
    await waitFor(() => expect(list.result.current?.list).toHaveLength(300));
    // so many at once that the whole table is read again
    await db.people.bulkPut(everyone.map((p) => ({ ...p, displayName: 'New' })));
    db.close();
    await idle();
    await idle();
    process.off('unhandledRejection', onLoose);
    expect(loose).toEqual([]);
    await db.open();
    await waitFor(() => expect(list.result.current?.list.every((p) => p.displayName === 'New')).toBe(true));
    expect((await peopleNow('u1')).list.every((p) => p.displayName === 'New')).toBe(true);
  });
});
