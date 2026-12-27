import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEMO_USER_ID } from '../engine/demoUser';
import { onboardingPath } from '../pages/onboardingPath';
import { useSession } from '../state/session';
import { Button, Modal } from '../ui';
import { useWalking } from './walk/walking';

/** Says the data on screen is a made-up student's, and offers the way to set Orbit up for real. */
export function DemoBanner() {
  const { user, setUserId } = useSession();
  const nav = useNavigate();
  const walking = useWalking();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (user?.id !== DEMO_USER_ID || walking) return null;
  const start = async () => {
    setBusy(true);
    try {
      const { leaveDemoForOwnSetup } = await import('../engine/account');
      const u = await leaveDemoForOwnSetup();
      await setUserId(u.id);
      // replace, so the browser's Back from Welcome leaves setup rather than returning to a page that sends it back
      nav(onboardingPath(2), { replace: true });
    } catch (e) {
      console.error(e);
      setBusy(false);
    }
  };
  return (
    <>
      <div
        className="border-b border-line bg-canvas text-[12.5px] md:text-[13px] px-4 md:px-10 py-1.5 md:py-2 flex flex-wrap items-center gap-x-3 gap-y-1"
        data-testid="demo-banner"
      >
        <span className="text-ink-2 min-w-0 inline-flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-ember shrink-0" aria-hidden />
          {/* short enough that the line and its action share one row, from a small phone to a tablet */}
          <span className="md:hidden">This is demo data.</span>
          <span className="hidden md:inline">
            Demo data for {user.fullName}, a made-up student. Nothing here is real or sent.
          </span>
        </span>
        <button
          className="font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink transition-colors"
          onClick={() => setAsking(true)}
          data-testid="demo-start-own"
        >
          Set up Orbit for me
        </button>
      </div>
      <Modal open={asking} onClose={() => setAsking(false)} title="Set up Orbit for yourself">
        <div className="space-y-3 text-[13.5px] text-ink-2">
          <p>
            Orbit clears the demo data from this browser and walks you through your own setup. It takes about
            three minutes, and you can skip the optional steps.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="primary" onClick={start} disabled={busy} data-testid="demo-start-confirm">
              {busy ? 'Starting…' : 'Start my setup'}
            </Button>
            <Button onClick={() => setAsking(false)}>Keep exploring</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
