/**
 * What a slow tool has finished so far, for a card that is already on screen: "Find warm routes" to five people opens
 * its panel at once and fills each person in as their routes come back, instead of waiting for all five. A tool
 * publishes under its run's id (ToolContext.toolUseId, the panel's own id for a tapped button); the panel reads what
 * is there and listens for the rest. Nothing here is stored: a reload reads the finished result instead.
 */
import type { ResultEnvelope } from './types';

type Listener = () => void;

const parts = new Map<string, Map<number, ResultEnvelope>>();
const listeners = new Map<string, Set<Listener>>();
/** the most runs kept at once: a run nobody shows (a model's own call) is dropped after a while */
const KEEP = 20;

function notify(key: string) {
  for (const fn of listeners.get(key) ?? []) fn();
}

/** One part of a run's answer, in its place (`index`: the order the parts were asked for). */
export function publishPartial(key: string | undefined, index: number, env: ResultEnvelope): void {
  if (!key) return;
  let m = parts.get(key);
  if (!m) {
    m = new Map();
    parts.set(key, m);
    while (parts.size > KEEP) parts.delete(parts.keys().next().value as string);
  }
  m.set(index, env);
  notify(key);
}

/** The parts finished so far, in order, with the ones still running left out. */
export function partialsNow(key: string): { index: number; env: ResultEnvelope }[] {
  return [...(parts.get(key) ?? new Map<number, ResultEnvelope>()).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, env]) => ({ index, env }));
}

export function subscribePartials(key: string, fn: Listener): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size) listeners.delete(key);
  };
}

/** The run finished: its whole answer is shown from now on. */
export function clearPartials(key: string): void {
  parts.delete(key);
}

export function resetPartialsForTests(): void {
  parts.clear();
  listeners.clear();
}
