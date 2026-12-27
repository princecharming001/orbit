/**
 * Plan 44 §9.4: features the owner switches on for every student from Settings, Stop buttons, with no redeploy. The server
 * says which are on beside the user (`features` on /auth/session and /auth/me); the browser reads one answer,
 * `featureOn`, everywhere a feature shows (the side bar, the route, the command palette, the chat tool and its card).
 *
 * Off by default everywhere. The demo is open to anyone on the landing page, so it shows only DEMO_FEATURES (none
 * while a feature waits on the owner's account); the tests turn more on with `window.__ORBIT_DEMO_FEATURES__`. A local
 * copy with no Orbit account has none: nothing is offered that cannot work there.
 *
 * SHELVED_FEATURES are put away for now: off on every real account whatever the server says, the owner's too.
 */
import { useEffect, useState } from 'react';
import {
  accountUser,
  isServerUser,
  isSignedIn,
  refreshAccount,
  subscribeSession,
} from '../integrations/orbitApi';

/** engine/demo DEMO_USER_ID (not imported: demo.ts imports most of the engine) */
const DEMO_ID = 'demo-user';

export const FEATURES = ['roles', 'comments', 'mascot', 'assistants', 'google_via_composio'] as const;
export type Feature = (typeof FEATURES)[number];

/** What a visitor trying the demo sees: none while a feature waits on the owner's account. */
const DEMO_FEATURES: readonly Feature[] = [];

/**
 * Features put away for now. The server shows the owner every feature so they can try one before it is launched;
 * a name here hides it on the owner's screen as well (the tab, the page, the command palette, the chat tool and its
 * cards). Only the screen changes: the server's routes, jobs and tables are untouched, so taking the name off this
 * list brings the feature back exactly as it was. Comments is the exception: the server retired it too
 * (supabase/functions/_shared/features.ts), so it makes no calls and needs both lists changed to come back.
 */
export const SHELVED_FEATURES: readonly Feature[] = ['roles', 'comments'];

/** The features a test turned on by hand with `window.__ORBIT_DEMO_FEATURES__`: nothing on the live site sets it. */
function byHand(): readonly Feature[] {
  const extra = (globalThis as { __ORBIT_DEMO_FEATURES__?: unknown }).__ORBIT_DEMO_FEATURES__;
  return Array.isArray(extra) ? FEATURES.filter((f) => extra.includes(f)) : [];
}

/** The demo's features: DEMO_FEATURES, and any a test turned on by hand. */
function demoFeatures(): readonly Feature[] {
  return [...DEMO_FEATURES, ...byHand().filter((f) => !DEMO_FEATURES.includes(f))];
}

/** What a test set by hand: a feature on or off whatever the account says. */
const forced = new Map<Feature, boolean>();

/** Test hook: force a feature on or off (undefined goes back to what the account says). */
export function setFeatureForTests(feature: Feature, on: boolean | undefined): void {
  if (on === undefined) forced.delete(feature);
  else forced.set(feature, on);
  for (const l of listeners) l();
}

const listeners = new Set<() => void>();

/** Whether `feature` is on for this student. */
export function featureOn(feature: Feature, userId: string | undefined): boolean {
  const f = forced.get(feature);
  if (f !== undefined) return f;
  if (!userId) return false;
  if (userId === DEMO_ID) return demoFeatures().includes(feature);
  if (!isServerUser(userId)) return false;
  // put away: off here too, unless a test keeps it on by hand so the code behind it stays tested
  if (SHELVED_FEATURES.includes(feature) && !byHand().includes(feature)) return false;
  // the mascot starts on the owner's account alone; the server's switch list does not know it yet
  if (feature === 'mascot' && accountUser()?.isOwner) return true;
  return (accountUser()?.features ?? []).includes(feature);
}

let asked = false;

/** Whether `feature` is on, followed as the session changes; the server is asked once a visit. */
export function useFeature(feature: Feature, userId: string | undefined): boolean {
  const [on, setOn] = useState(() => featureOn(feature, userId));
  useEffect(() => {
    const update = () => setOn(featureOn(feature, userId));
    update();
    listeners.add(update);
    const off = subscribeSession(update);
    if (isSignedIn() && !asked) {
      asked = true;
      void refreshAccount().then(update, () => {
        asked = false;
      });
    }
    return () => {
      listeners.delete(update);
      off();
    };
  }, [feature, userId]);
  return on;
}

/** Test hook: the next useFeature asks the server again. */
export function resetFeatureAskForTests(): void {
  asked = false;
}
