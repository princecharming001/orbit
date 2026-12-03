import { useEffect, useRef, useState } from 'react';

/** How long typing must pause before it is saved: short, so a reload a moment after an edit finds it saved. */
export const AUTOSAVE_MS = 200;

/**
 * Settings save as they are made, like Limits and schedule: an edit is written a moment after the typing stops, at
 * once when a field is left or a choice is made (a field's own `change` and `focusout`), and when the section closes
 * or the tab hides, so leaving the page or reloading never loses it. `valid` holds a save back (an empty name) and the
 * page says why.
 */
export function useAutosave<T>(
  value: T,
  save: (v: T) => Promise<unknown>,
  valid = true,
): 'saved' | 'saving' | 'held' {
  const json = JSON.stringify(value);
  const [savedJson, setSavedJson] = useState(json);
  const latest = useRef({ value, json, save, valid, savedJson });
  latest.current = { value, json, save, valid, savedJson };
  const flush = () => {
    const l = latest.current;
    if (!l.valid || l.json === l.savedJson) return;
    latest.current.savedJson = l.json;
    l.save(l.value)
      .then(() => setSavedJson(l.json))
      .catch(() => undefined);
  };
  useEffect(() => {
    if (!valid || json === savedJson) return;
    const t = setTimeout(flush, AUTOSAVE_MS);
    return () => clearTimeout(t);
  });
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && flush();
    // a field left or a choice made: the value is final, so it is saved now and not after the pause (after React has
    // taken the new value into the form, hence the zero timeout)
    const settled = () => void setTimeout(flush, 0);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('change', settled);
    document.addEventListener('focusout', settled);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('change', settled);
      document.removeEventListener('focusout', settled);
      flush();
    };
  }, []);
  return !valid ? 'held' : json === savedJson ? 'saved' : 'saving';
}
