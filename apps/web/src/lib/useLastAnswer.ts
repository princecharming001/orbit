/**
 * `useState` for an answer from the server that opens with the one from last time (lib/lastAnswer.ts): the part of a
 * page that uses it shows what it showed before at once, asks the server behind, and swaps the new answer in when it
 * lands. Nothing but showing is done with what was kept.
 *
 * `key` says whose answer and to what question, exactly: the signed-in user, and the friend, the group or the sort. An
 * answer under one key is never shown under another. No key (a search with words typed) keeps nothing.
 */
import { type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { forgetForVisit, keepAnswer, keepForVisit, lastAnswer, readLastAnswer } from './lastAnswer';

type Held<T> = { key: string | undefined; within: string | undefined; value: T | undefined; fresh: boolean };

export interface LastAnswerOptions {
  /** kept in memory only, gone with the tab: for what belongs to someone else (lastAnswer.keepForVisit) */
  visitOnly?: boolean;
  /**
   * While this stays the same, a new key with nothing kept goes on showing what the key before showed until its own
   * answer lands (another sort of the same list, words typed in its search). Without it the page shows nothing.
   */
  within?: string;
}

export type LastAnswer<T> = [
  value: T | undefined,
  /** the server's answer (kept, and counted as fresh), or a change made to what is shown (kept too) */
  set: (next: SetStateAction<T | undefined>) => void,
  /** the server has answered since this opened: what is shown is no longer only what was kept */
  fresh: boolean,
  /** the server refused: drop what is shown and, when it was kept for this visit only, what was kept */
  forget: () => void,
];

export function useLastAnswer<T>(key: string | undefined, opts: LastAnswerOptions = {}): LastAnswer<T> {
  const { visitOnly, within } = opts;
  const [held, setHeld] = useState<Held<T>>(() => ({
    key,
    within,
    value: key ? lastAnswer<T>(key) : undefined,
    fresh: false,
  }));
  let now = held;
  if (held.key !== key || held.within !== within) {
    // another question: what was kept for it, or, inside the same list, the rows on screen until its answer lands
    const kept = key ? lastAnswer<T>(key) : undefined;
    const stays = within !== undefined && within === held.within ? held.value : undefined;
    now = { key, within, value: kept !== undefined ? kept : stays, fresh: false };
    setHeld(now);
  }
  const cur = useRef(now);
  cur.current = now;

  // the first opening of this visit: what was shown the visit before, unless the server has answered meanwhile
  useEffect(() => {
    if (!key || visitOnly || lastAnswer(key) !== undefined) return;
    let live = true;
    void readLastAnswer<T>(key).then((value) => {
      const c = cur.current;
      if (!live || value === undefined || c.key !== key || c.fresh) return;
      cur.current = { ...c, value };
      setHeld(cur.current);
    });
    return () => {
      live = false;
    };
  }, [key, visitOnly]);

  const keep = useCallback(
    (value: T) => {
      if (!key) return;
      if (visitOnly) keepForVisit(key, value);
      else keepAnswer(key, value);
    },
    [key, visitOnly],
  );
  const set = useCallback(
    (next: SetStateAction<T | undefined>) => {
      const c = cur.current;
      const answer = typeof next !== 'function';
      if (c.key !== key) {
        // an answer that comes back after the page moved to another question: kept for its own, shown nowhere
        if (answer && next !== undefined) keep(next);
        return;
      }
      const value = answer ? next : (next as (prev: T | undefined) => T | undefined)(c.value);
      if (!answer && Object.is(value, c.value)) return;
      cur.current = { ...c, value, fresh: c.fresh || answer };
      if (value !== undefined) keep(value);
      setHeld(cur.current);
    },
    [key, keep],
  );
  const forget = useCallback(() => {
    if (key && visitOnly) forgetForVisit(key);
    const c = cur.current;
    if (c.key !== key) return;
    cur.current = { ...c, value: undefined, fresh: true };
    setHeld(cur.current);
  }, [key, visitOnly]);
  return [now.value, set, now.fresh, forget];
}
