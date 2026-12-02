/**
 * A card button's result shown in the side panel (plan 42): the button runs its tool in place, its envelope is kept
 * here under the button's action id, and the panel opens "/result/<id>" to draw it as the same card the chat would,
 * with every button on it working. Nothing is added to the thread.
 *
 * The cache holds what this tab ran; a reload reads the same envelope from the action row the run recorded
 * (db.chatActions), so a panel address keeps working after a refresh.
 */
import { db } from '../../db/schema';
import type { ResultEnvelope } from '../types';

export interface PanelResult {
  toolName: string;
  envelope: ResultEnvelope;
  /** the panel's title: what the button did ("Draft to Zain", "Routes to 3 people") */
  title?: string;
}

/**
 * A button's run still going: the panel opens at once on it and shows who it is about while the tool works, so the
 * student sees something happening (each person named, filled in as their part comes back).
 */
export interface PanelPending {
  toolName: string;
  input: Record<string, unknown>;
  title?: string;
  /** who the run is about, in the order asked, for the rows shown while it works */
  names?: string[];
}

const RESULT_PATH = '/result/';
const cache = new Map<string, PanelResult>();
const pending = new Map<string, PanelPending>();
const listeners = new Map<string, Set<() => void>>();

function notify(id: string) {
  for (const fn of listeners.get(id) ?? []) fn();
}

/** Called when the result (or the run) behind an address changes. */
export function subscribePanelResult(id: string, fn: () => void): () => void {
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size) listeners.delete(id);
  };
}

/** The run behind an address started: the panel can open on it before it finishes. */
export function rememberPanelPending(id: string, run: PanelPending): void {
  cache.delete(id);
  pending.set(id, run);
  notify(id);
}

/** The run still going behind an address, if any. */
export function panelPendingNow(id: string): PanelPending | undefined {
  return cache.has(id) ? undefined : pending.get(id);
}

/** The panel address of a result. */
export const resultHref = (id: string) => `${RESULT_PATH}${encodeURIComponent(id)}`;

/** The action id a result address names, or undefined for any other address. */
export function resultIdOf(path: string): string | undefined {
  if (!path.startsWith(RESULT_PATH)) return undefined;
  try {
    return decodeURIComponent(path.slice(RESULT_PATH.length)) || undefined;
  } catch {
    return undefined;
  }
}

export function rememberPanelResult(id: string, result: PanelResult): void {
  cache.set(id, result);
  pending.delete(id);
  notify(id);
}

/** What this tab ran, at once (no lookup). */
export function panelResultNow(id: string): PanelResult | undefined {
  return cache.get(id);
}

/** What a result address shows: this tab's run, else the action row it recorded. */
export async function loadPanelResult(id: string): Promise<PanelResult | null> {
  const hit = cache.get(id);
  if (hit) return hit;
  const row = await db.chatActions.get(id);
  if (!row?.envelope) return null;
  return { toolName: row.toolName, envelope: row.envelope, title: row.origin?.label };
}

export function resetPanelResultsForTests(): void {
  cache.clear();
  pending.clear();
  listeners.clear();
}
