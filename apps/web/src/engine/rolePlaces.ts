/**
 * Plan 47: the place index for Roles in the browser. Roles matches places by metro ("San Francisco" is "SF" and
 * "San Jose"), which needs the index network search already loads on demand (`networkSearch/data`, a chunk of its
 * own). It is loaded the first time Roles asks and handed to core (`setRolePlaces`), where the filters, the place
 * labels on the cards and the demo's sample server read it. Until it is there they fall back to the words as written.
 */
import { rolePlaces, setRolePlaces } from '@orbit/core';
import { useEffect, useState } from 'react';
import { placeIndex } from './networkSearch/data';

let loading: Promise<boolean> | undefined;

/** Load the index and hand it to core; answers whether it is there. Never throws: Roles works without it. */
export function ensureRolePlaces(): Promise<boolean> {
  if (rolePlaces()) return Promise.resolve(true);
  loading ??= placeIndex()
    .then((index) => {
      setRolePlaces(index);
      return true;
    })
    .catch(() => {
      loading = undefined;
      return false;
    });
  return loading;
}

/** Whether the index is there, for a page that reads places: it renders again once it is. */
export function useRolePlaces(): boolean {
  const [ready, setReady] = useState(() => !!rolePlaces());
  useEffect(() => {
    let live = true;
    void ensureRolePlaces().then((ok) => {
      if (live && ok) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

/** Test hook: forget the index. */
export function resetRolePlacesForTests(): void {
  loading = undefined;
  setRolePlaces(undefined);
}
