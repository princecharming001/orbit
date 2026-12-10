/**
 * The optional sources of plan 43 in the browser. Orbit no longer offers any of them (core `OPTIONAL_SOURCES` is
 * empty): it reads LinkedIn, Gmail and Google Calendar only. What remains here is the reading of what is offered and in
 * use, which is always nothing, so rows an earlier build stored stay left out of closeness and of every screen.
 *
 * - Offered: in account mode the server says (GET /sources); in local mode the build does (`VITE_ORBIT_EXTRA_SOURCES`).
 *   Either answer is cut to `OPTIONAL_SOURCES`, so it is empty, the demo included.
 * - In use: offered and on (core `sourcesInUse`), so also nothing.
 */
import {
  OPTIONAL_SOURCES,
  type OptionalSource,
  parseExtraSources,
  type SourceStates,
  sourcesInUse,
} from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect } from 'react';
import { db } from '../db/schema';
import { callApi, isServerUser } from '../integrations/orbitApi';

const CURRENT_USER_KEY = 'currentUserId';
const statesKey = (userId: string) => `sources:${userId}`;

export interface SourcesView {
  offered: OptionalSource[];
  states: SourceStates;
  inUse: Set<OptionalSource>;
}

interface Stored {
  states: SourceStates;
  /** account mode: what the server last said it offers */
  offered?: OptionalSource[];
  at?: string;
}

/** accounts whose sources were asked of the server since this page loaded */
const asked = new Set<string>();

/** The owner's list this build was made with, cut to what Orbit offers: nothing. */
function builtInSources(): OptionalSource[] {
  return parseExtraSources(import.meta.env.VITE_ORBIT_EXTRA_SOURCES as string | undefined);
}

async function currentUser(userId?: string): Promise<string | undefined> {
  return userId ?? ((await db.kv.get(CURRENT_USER_KEY))?.value as string | undefined);
}

async function stored(userId: string): Promise<Stored> {
  const v = (await db.kv.get(statesKey(userId)))?.value as Stored | undefined;
  return {
    states: { ...(v?.states ?? {}) },
    ...(v?.offered ? { offered: v.offered } : {}),
  };
}

function offeredFrom(userId: string, s: Stored): OptionalSource[] {
  if (isServerUser(userId)) return (s.offered ?? []).filter((x) => OPTIONAL_SOURCES.includes(x));
  return builtInSources();
}

/**
 * What the student's sources look like right now, from what this browser holds (no network). With the user's id the
 * first thing it does is read the stored row, so a live query that calls it is told when the switch changes.
 */
function sourcesNow(userId?: string): Promise<SourcesView> {
  if (userId) return viewFor(userId);
  return currentUser().then((id) =>
    id ? viewFor(id) : { offered: builtInSources(), states: {}, inUse: new Set<OptionalSource>() },
  );
}

async function viewFor(id: string): Promise<SourcesView> {
  const s = await stored(id);
  const offered = offeredFrom(id, s);
  return {
    offered,
    states: s.states,
    inUse: sourcesInUse(offered, s.states),
  };
}

/**
 * Ask again: in account mode GET /sources (kept in `kv`); elsewhere what this browser holds. A failed request keeps
 * the last answer.
 */
export async function loadSources(userId?: string): Promise<SourcesView> {
  const id = await currentUser(userId);
  if (id && isServerUser(id)) {
    const r = await callApi('/sources', {});
    if (r.ok) {
      const offered = (r.value.offered ?? []).filter((s) => OPTIONAL_SOURCES.includes(s));
      // the server answers each source as {state, offSince, shareFollows}; an older answer gave the state alone
      const states: SourceStates = {};
      for (const [k, v] of Object.entries(r.value.states ?? {})) {
        const src = k as OptionalSource;
        if (!OPTIONAL_SOURCES.includes(src) || !v) continue;
        states[src] = typeof v === 'string' ? v : v.state;
      }
      await db.kv.put({
        key: statesKey(id),
        value: { states, offered, at: new Date().toISOString() } satisfies Stored,
      });
    }
  }
  return sourcesNow(id);
}

/** The sources whose rows count right now: offered and on. */
export async function inUseNow(userId?: string): Promise<Set<OptionalSource>> {
  return (await sourcesNow(userId)).inUse;
}

/**
 * The student's sources, watched: undefined while the first read is in flight. In account mode the server is asked
 * once when a screen first needs it, so what it offers and what the student set elsewhere show up here.
 */
export function useSources(userId: string | undefined): SourcesView | undefined {
  useEffect(() => {
    if (!userId || !isServerUser(userId) || asked.has(userId)) return;
    asked.add(userId);
    void loadSources(userId).catch(() => asked.delete(userId));
  }, [userId]);
  return useLiveQuery(async () => {
    if (!userId) return undefined;
    // read the kv row inside the query so a switch anywhere updates every screen
    await db.kv.get(statesKey(userId));
    return sourcesNow(userId);
  }, [userId]);
}
