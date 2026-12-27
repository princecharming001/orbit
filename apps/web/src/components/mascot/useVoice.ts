/** Talking to the mascot: the browser's own speech reading, where it has one. The words land in the box as they are said. */
import { useCallback, useEffect, useRef, useState } from 'react';

interface Recognition {
  lang: string;
  interimResults: boolean;
  start(): void;
  abort(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
}
function speechApi(): (new () => Recognition) | undefined {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/** `heard` follows the words as they come; `done` has all of them once the student stops talking. */
export function useVoice(heard: (words: string) => void, done: (words: string) => void) {
  const [on, setOn] = useState(false);
  const rec = useRef<Recognition | undefined>(undefined);
  const now = useRef({ heard, done });
  now.current = { heard, done };
  /** stops and forgets what was said */
  const drop = useCallback(() => {
    const r = rec.current;
    rec.current = undefined;
    r?.abort();
    setOn(false);
  }, []);
  useEffect(() => drop, [drop]);
  const toggle = useCallback(() => {
    // pressed again: that was all of it
    if (rec.current) return rec.current.stop();
    const Api = speechApi();
    if (!Api) return;
    const r = new Api();
    r.lang = navigator.language || 'en-US';
    r.interimResults = true;
    let words = '';
    r.onresult = (e) => {
      words = [...Array(e.results.length).keys()].map((i) => e.results[i]![0]!.transcript).join('');
      if (rec.current === r) now.current.heard(words);
    };
    r.onend = () => {
      if (rec.current !== r) return;
      rec.current = undefined;
      setOn(false);
      if (words.trim()) now.current.done(words);
    };
    rec.current = r;
    try {
      r.start();
      setOn(true);
    } catch {
      rec.current = undefined;
    }
  }, []);
  return { can: !!speechApi(), on, toggle, drop };
}
