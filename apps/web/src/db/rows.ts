import type { Organization, Person } from '@orbit/core';
import { normalizeCompany } from '@orbit/core';
import Dexie, { type Table } from 'dexie';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { type RowSnapshot, RowStore } from './rowStore';
import { db, onDatabaseOpened, writeStamp } from './schema';

/**
 * The student's people and the companies, once in memory for the whole app (db/rowStore.ts says how they are kept up
 * to date). A page that lists people reads `usePeople`; a photo or a logo reads its own row, `usePersonRow` and
 * `useOrgsOf`, with no read of the database. Code that is not a page uses `peopleNow` and `orgsNow`.
 *
 * The rows are shared: read them, never change one in place.
 */

/** What a background job writes about someone that no list shows: their picture is drawn from the row itself. */
const QUIET_PERSON: ReadonlySet<string> = new Set<keyof Person | 'updatedAt'>([
  'photoUrl',
  'updatedAt',
  'linkedinFollowers',
  'fieldSources',
]);
const QUIET_ORG: ReadonlySet<string> = new Set<keyof Organization>(['logoUrl']);

export const peopleStore = new RowStore<Person>(db.name, 'people', () => db.people as Table<Person, string>, {
  userField: 'userId',
  quiet: QUIET_PERSON,
});
export const orgStore = new RowStore<Organization>(
  db.name,
  'organizations',
  () => db.organizations as Table<Organization, string>,
  { quiet: QUIET_ORG },
);
onDatabaseOpened((name) => {
  if (name !== db.name) return;
  peopleStore.reset();
  orgStore.reset();
});

/** Read both once, before a page asks: called when the signed-in app opens. */
export function warmRows(userId: string): void {
  void peopleStore.ensure(userId);
  void orgStore.ensure();
}

const nothing = () => () => undefined;

function useRows<T extends { id: string }>(
  store: RowStore<T>,
  userId: string | undefined,
): RowSnapshot<T> | undefined {
  // asked for while drawing, so the read starts before the page is on screen; asking again costs nothing
  if (userId !== undefined) void store.ensure(userId);
  // a page still open when the database is wiped and opened again asks once more
  useEffect(() => {
    if (userId !== undefined) void store.ensure(userId);
  });
  return useSyncExternalStore(userId === undefined ? nothing : store.subscribe, () =>
    userId === undefined ? undefined : store.snapshot(userId),
  );
}

/**
 * Everyone the student knows, or undefined while they are first read. The same list until someone changes in a way a
 * list shows: a photo that arrives is not told here (`Avatar` hears it by itself).
 */
export const usePeople = (userId: string | undefined): RowSnapshot<Person> | undefined =>
  useRows(peopleStore, userId);

/** Every company, or undefined while they are first read. */
export const useOrgs = (): RowSnapshot<Organization> | undefined => useRows(orgStore, '');

/** One person as they are now, photo included; undefined until read, or when there is nobody by that id. */
export function usePersonRow(id: string | undefined): Person | undefined {
  const subscribe = useCallback(
    (fn: () => void) => (id ? peopleStore.subscribeOne(id, fn) : () => undefined),
    [id],
  );
  return useSyncExternalStore(subscribe, () => (id ? peopleStore.one(id) : undefined));
}

/** The companies by the name they are matched on, made once per change; an answer that did not change stays the same. */
let named = new Map<string, Organization[]>();
let namedAt = -1;
function orgsNamed(norm: string): Organization[] {
  if (namedAt !== orgStore.version) {
    const next = new Map<string, Organization[]>();
    for (const o of orgStore.rowsNow()) {
      const had = next.get(o.nameNormalized);
      if (had) had.push(o);
      else next.set(o.nameNormalized, [o]);
    }
    for (const [k, list] of next) {
      const old = named.get(k);
      if (old && old.length === list.length && old.every((o, i) => o === list[i])) next.set(k, old);
    }
    named = next;
    namedAt = orgStore.version;
  }
  return named.get(norm) ?? NONE;
}
const NONE: Organization[] = [];

/** The company by its id, and every company of the same name; undefined until the companies are read. */
export function useOrgsOf(
  orgId: string | undefined,
  name: string | undefined,
): { byId?: Organization; named: Organization[] } | undefined {
  void orgStore.ensure();
  const norm = normalizeCompany(name);
  const list = useSyncExternalStore(orgStore.subscribeAny, () =>
    orgStore.ready() ? (norm ? orgsNamed(norm) : NONE) : undefined,
  );
  const byId = useSyncExternalStore(orgStore.subscribeAny, () => (orgId ? orgStore.one(orgId) : undefined));
  return list && { byId, named: list };
}

/**
 * Inside a transaction only the transaction's own reads count, and inside a live query only a read of the database
 * tells it when to run again: both ask the database.
 */
const mustAsk = (): boolean =>
  !!Dexie.currentTransaction || !!(Dexie.Promise as unknown as { PSD?: { subscr?: unknown } }).PSD?.subscr;

/**
 * Everyone, as the database has them now, for code that is not a page. A write made just before is always in it. The
 * list is the caller's own to sort; the people in it are shared, so they are never changed in place.
 */
export async function peopleNow(
  userId: string,
): Promise<{ list: Person[]; byId: ReadonlyMap<string, Person> }> {
  if (mustAsk()) {
    const list = await db.people.where('userId').equals(userId).toArray();
    return { list, byId: new Map(list.map((p) => [p.id, p])) };
  }
  const { list, byId } = await peopleStore.now(userId);
  return { list: [...list], byId };
}
export const allPeople = (userId: string): Promise<Person[]> => peopleNow(userId).then((x) => x.list);

/** Every company, the same way. */
export async function orgsNow(): Promise<{ list: Organization[]; byId: ReadonlyMap<string, Organization> }> {
  if (mustAsk()) {
    const list = await db.organizations.toArray();
    return { list, byId: new Map(list.map((o) => [o.id, o])) };
  }
  const { list, byId } = await orgStore.now();
  return { list: [...list], byId };
}
export const allCompanies = (): Promise<Organization[]> => orgsNow().then((x) => x.list);

/**
 * A word that changes whenever anybody changes in a way that matters to more than their picture, for work kept from
 * one ask to the next (the reach graph). `undefined` while a write is still being taken in: wait for `peopleNow`.
 */
export function peopleStamp(userId: string): string | undefined {
  if (mustAsk()) return `asked ${writeStamp(['people'])}`;
  return peopleStore.settled(userId) ? `kept ${peopleStore.loud}` : undefined;
}
