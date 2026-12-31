/**
 * Whether the first load's screen (FirstLoad.tsx) is to come up. The screen itself, its styles and Orbi's are only
 * downloaded for a student who will see it: with the rest of the shell they arrived for everyone, in the middle of the
 * Map's opening, and it dropped frames (map-perf.spec.ts).
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { isAccountMode } from '../../integrations/orbitApi';
import { firstLoadDue, setCovering } from '../../state/firstLoad';
import { useSession } from '../../state/session';

const loadScreen = () => import('./FirstLoad');
const Screen = lazy(() =>
  // offline when Orbit opened: no cover, the page is theirs
  loadScreen().catch(() => ({ default: (_: { userId: string; onOver: () => void }) => null })),
);

/** In a browser driven by tests it comes up only when the test asks, like everything else that opens by itself. */
const heldBack = () =>
  (globalThis as { __ORBIT_FIRST_LOAD__?: unknown }).__ORBIT_FIRST_LOAD__ !== 'on' &&
  (navigator.webdriver || import.meta.env.MODE === 'test');

/** While the screen downloads, nothing else opens by itself. */
function Coming() {
  useEffect(() => {
    setCovering(true);
    return () => setCovering(false);
  }, []);
  return null;
}

export function FirstLoadGate() {
  const { user } = useSession();
  // looked at when the app opens and when who is signed in changes, not on every draw
  const [over, setOver] = useState<string>();
  if (!user || user.id === DEMO_USER_ID || !isAccountMode() || over === user.id) return null;
  if (heldBack() || !firstLoadDue(user)) return null;
  return (
    <Suspense fallback={<Coming />}>
      <Screen key={user.id} userId={user.id} onOver={() => setOver(user.id)} />
    </Suspense>
  );
}
