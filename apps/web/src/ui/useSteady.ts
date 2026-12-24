import { useInsertionEffect, useRef } from 'react';

/**
 * The same function for as long as the page lives, that always does what the newest one passed would do. For handlers
 * given to rows that are drawn again only when their own person changes (`memo`): a new function on every draw of the
 * page would draw every row with it. For handlers only, never to work out what is drawn.
 */
export function useSteady<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useInsertionEffect(() => {
    latest.current = fn;
  });
  return useRef((...args: A) => latest.current(...args)).current;
}
