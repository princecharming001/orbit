/**
 * What the sidebar remembers while it is open: the state the background sends, an answer for each profile, and what
 * the student was writing to whom. Everything is kept by profile, so an answer or a message can only ever show under
 * the person it belongs to, however fast the student moves between profiles.
 */
import type { ExtensionLookupResponse, ExtensionProfile } from '@orbit/core/extension';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Failure, OrbitBridge, PanelState } from '../shared/bridge';
import { merge, reorder, samePerson, type Who } from './merge';

const NOT_READY: PanelState = {
  ready: false,
  signedIn: false,
  import: { phase: 'idle' },
  onLinkedIn: false,
};

export function usePanelState(bridge: OrbitBridge): PanelState {
  const [state, setState] = useState(NOT_READY);
  useEffect(() => {
    let live = true;
    let heard = false;
    const off = bridge.subscribe((s) => {
      heard = true;
      setState(s);
    });
    // a change that came first is newer than this answer
    void bridge.state().then((s) => {
      if (live && !heard) setState(s);
    });
    return () => {
      live = false;
      off();
    };
  }, [bridge]);
  return state;
}

/** Whose sidebar this is: known from the sign-in, before the account itself has loaded. */
export const studentOf = (s: PanelState) => s.userId ?? s.account?.user.id;

export const profileKey = (p: ExtensionProfile) => p.slug.toLowerCase();

export interface Look {
  /** the routes as they are shown */
  value?: ExtensionLookupResponse;
  /** the person those routes lead to */
  who?: Who;
  /** LinkedIn is being asked for more than the quick answer had */
  deeper?: boolean;
  /** the whole answer, when its order is not the one shown */
  pending?: ExtensionLookupResponse;
  error?: Failure;
  /** how many connections Orbit had when it was asked */
  network?: number;
}

/** Who can introduce the student to the person on screen. */
export function useLook(
  bridge: OrbitBridge,
  s: PanelState,
): {
  look?: Look;
  /** asks once more, past what is kept */
  again: () => void;
  /** puts the routes in their newer order; `keep` says which ones no longer in it stay */
  refresh: (keep: (route: string) => boolean) => void;
} {
  const [looks, setLooks] = useState<Record<string, Look>>({});
  const seq = useRef(0);
  /** the newest question about each person: an answer to an older one is dropped */
  const asked = useRef<Record<string, number>>({});
  const latest = useRef(looks);
  latest.current = looks;
  const firstNetwork = useRef<number>(undefined);
  const network = s.account?.network.connections;
  firstNetwork.current ??= network;
  const profile = s.signedIn && !s.ownProfile ? s.profile : undefined;
  const key = profile && profileKey(profile);
  const onScreen = useRef(key);
  onScreen.current = key;
  const owner = studentOf(s);

  const ask = useCallback(
    async (p: ExtensionProfile, fresh: boolean, connections: number | undefined) => {
      const k = profileKey(p);
      const mine = ++seq.current;
      asked.current[k] = mine;
      const change = (to: (now: Look) => Partial<Look>) =>
        setLooks((l) => ({ ...l, [k]: { ...l[k], ...to(l[k] ?? {}) } }));
      const take = (value: ExtensionLookupResponse, last: boolean) =>
        change((now) => {
          const next = { memberId: p.memberId, name: p.name, id: value.target.id };
          const same = !!now.who && samePerson(now.who, next);
          // routes to someone else are dropped, never merged: they would stand under this person's name
          const m = merge(same ? now.value : undefined, value);
          return {
            value: m.value,
            who: {
              ...next,
              memberId: next.memberId ?? (same ? now.who?.memberId : undefined),
              key: same ? now.who!.key : (next.memberId ?? next.id),
            },
            deeper: !last,
            // the quick answer's order says nothing yet about the one the whole answer will have
            ...(last || !same ? { pending: last && m.moved ? value : undefined } : {}),
          };
        });
      change((now) => ({
        error: undefined,
        network: connections,
        // another member at the same address: their routes are waited for, not guessed from the last one's
        ...(p.memberId && now.who?.memberId && p.memberId !== now.who.memberId
          ? { value: undefined, who: undefined, pending: undefined, deeper: false }
          : {}),
      }));
      const quick = await bridge.lookup(p, { fresh });
      if (asked.current[k] !== mine) return;
      // a second look that fails leaves the routes already there
      if (!quick.ok) return change(() => ({ error: quick.error, deeper: false }));
      // someone the student has already left is asked about in full when they come back
      const more = !!quick.value.more && !quick.value.self;
      take(quick.value, !more);
      if (!more || onScreen.current !== k) return;
      const deep = await bridge.lookup(p, { fresh, deep: true }).catch(() => undefined);
      if (asked.current[k] !== mine) return;
      if (deep?.ok) take(deep.value, true);
      else change(() => ({ deeper: false }));
    },
    [bridge],
  );

  // another student's answers, or an earlier session's, are never shown
  const was = useRef(owner);
  useEffect(() => {
    if ((s.ready && !s.signedIn) || (owner && was.current && was.current !== owner)) {
      asked.current = {};
      setLooks({});
    }
    if (owner) was.current = owner;
  }, [s.ready, s.signedIn, owner]);

  // asked when a person comes on screen, when their card names more, and when an import has brought more people
  const card =
    profile && JSON.stringify([profile.memberId, profile.degree, profile.mutuals, profile.company]);
  useEffect(() => {
    if (!profile || !key) return;
    const kept = latest.current[key];
    const more = network !== undefined && network !== firstNetwork.current && kept?.network !== network;
    void ask(profile, more, network);
  }, [key, card, network, owner, ask]);

  return {
    look: key ? looks[key] : undefined,
    again: () => void (profile && ask(profile, true, network)),
    refresh: (keep) =>
      key &&
      setLooks((l) => {
        const now = l[key];
        if (!now?.value || !now.pending) return l;
        return { ...l, [key]: { ...now, value: reorder(now.value, now.pending, keep), pending: undefined } };
      }),
  };
}

/** One route's message, by person and by who gets it. */
export interface Pad {
  /** what the student has typed; the suggestion shows until then */
  text?: string;
  open?: boolean;
  busy?: boolean;
  problem?: string;
  /** no time when Orbit only said that an ask is already there */
  asked?: { at?: string; sent?: boolean; why?: string };
}

export interface Pads {
  get: (key: string) => Pad;
  set: (key: string, change: Partial<Pad>) => void;
}

/** What is being written, kept while the sidebar is open and only for the student who wrote it. */
export function usePads(owner: string | undefined): Pads {
  const [pads, setPads] = useState<Record<string, Pad>>({});
  const was = useRef(owner);
  useEffect(() => {
    if (owner && was.current && was.current !== owner) setPads({});
    if (owner) was.current = owner;
  }, [owner]);
  return {
    get: (key) => pads[`${owner} ${key}`] ?? {},
    // by student too: an ask that ends after another one has signed in stays with whoever sent it
    set: (key, change) =>
      setPads((p) => ({ ...p, [`${owner} ${key}`]: { ...p[`${owner} ${key}`], ...change } })),
  };
}
