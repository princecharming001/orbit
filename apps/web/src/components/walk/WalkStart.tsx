/** Where the walkthrough starts: builds the made-up student's Orbit and starts from the top. */
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSession } from '../../state/session';
import { Spinner } from '../../ui';
import { tellPage } from '../../walkFrame';
import { AGAIN_KEY, WALK_KEY } from './walking';

let building: Promise<string> | undefined;
export default function WalkStart() {
  const { setUserId } = useSession();
  const nav = useNavigate();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the address is opened
  useEffect(() => {
    let live = true;
    building ??= import('../../engine/demo')
      .then((m) => m.loadDemo({ reset: true }))
      .then((u) => u.id)
      .finally(() => {
        building = undefined;
      });
    void building
      .then(async (id) => {
        if (!live) return;
        const again = sessionStorage.getItem(AGAIN_KEY) !== null;
        sessionStorage.setItem(WALK_KEY, again ? 'on' : 'start');
        if (!again) sessionStorage.removeItem(`${WALK_KEY}:done`);
        await setUserId(id);
        nav('/', { replace: true });
      })
      .catch(() => live && tellPage('failed'));
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="h-full flex items-center justify-center">
      <Spinner />
    </div>
  );
}
