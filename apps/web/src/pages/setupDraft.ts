/**
 * What was typed on a setup step and not yet continued from, kept the way Settings keeps an edit: a moment after the
 * typing stops, and when the page is left. A reload, the browser's Back or a Skip then never loses it. A draft is only
 * a copy of the form, kept in this browser (never sent anywhere): Continue, Skip and Back still save the real answer,
 * and the step then forgets its draft so a later change somewhere else is not overridden by an old one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { db } from '../db/schema';

const PREFIX = 'setup:draft:';
const draftKey = (userId: string, step: string) => `${PREFIX}${userId}:${step}`;
/** How long after the last change the draft is written: short, so a reload right after typing keeps it. */
const SAVE_AFTER_MS = 250;

/** Forget every draft of a profile (setup is done). */
export async function clearSetupDrafts(userId: string): Promise<void> {
  const keys = await db.kv.where('key').startsWith(`${PREFIX}${userId}:`).primaryKeys();
  if (keys.length) await db.kv.bulkDelete(keys);
}

/**
 * Keeps `snapshot` (the step's form, as plain values) as the step's draft once the student has touched the step, and
 * hands a draft found on arrival to `apply`. `ready` turns true once that has been looked for: a step shows nothing
 * before it, so its form never flashes its stored values and then jumps to the draft. `found` says a draft was there,
 * for the step's own "fill once from what is stored" effects to stand aside. `touch` goes on the step's root: any
 * typing, click or key in it marks the form as the student's (a form that was only filled from storage is not a draft).
 * `discard` forgets the draft: called once the answer is saved for real.
 */
export function useStepDraft<T extends object>(
  userId: string,
  step: string,
  snapshot: T,
  apply: (saved: Partial<T>) => void,
) {
  const key = draftKey(userId, step);
  const [ready, setReady] = useState(false);
  const found = useRef(false);
  const dirty = useRef(false);
  const dropped = useRef(false);
  const latest = useRef({ snapshot, key });
  latest.current = { snapshot, key };
  const applyRef = useRef(apply);
  applyRef.current = apply;

  useEffect(() => {
    let live = true;
    db.kv
      .get(key)
      .then((row) => {
        if (!live) return;
        const saved = row?.value;
        if (saved && typeof saved === 'object') {
          found.current = true;
          applyRef.current(saved as Partial<T>);
        }
        setReady(true);
      })
      .catch(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [key]);

  const write = useCallback(() => {
    if (!dirty.current || dropped.current) return;
    const { snapshot: value, key: k } = latest.current;
    void db.kv.put({ key: k, value }).catch(() => undefined);
  }, []);

  const json = JSON.stringify(snapshot);
  useEffect(() => {
    if (!ready || !dirty.current) return;
    const t = setTimeout(write, SAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [json, ready, write]);

  // leaving the page or the step writes what is waiting
  useEffect(() => {
    window.addEventListener('pagehide', write);
    return () => {
      window.removeEventListener('pagehide', write);
      write();
    };
  }, [write]);

  const mark = () => {
    dirty.current = true;
    // typing again after a save that failed keeps drafting
    dropped.current = false;
  };
  const touch = {
    onInputCapture: mark,
    onClickCapture: mark,
    onKeyDownCapture: mark,
  };
  const discard = useCallback(async () => {
    dropped.current = true;
    await db.kv.delete(latest.current.key).catch(() => undefined);
  }, []);
  return { ready, found, touch, discard };
}
