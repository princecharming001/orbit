/**
 * The watch behind "Orbit is ready": its own file so the sidebar's chip (on the first page) does not carry it. It loads
 * with the shell's watchers, after the first page.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { firstLoadTells } from '../../state/firstLoad';
import { onBecameReady, watchReadiness } from '../../state/readiness';
import { useSession } from '../../state/session';
import { useToast } from '../../ui';
import { useFirstStepsDone } from '../firstSteps';

/** Starts the watch for the whole app and says "Orbit is ready" when it happens in front of the student. */
export function ReadinessWatch() {
  const { userId } = useSession();
  const toast = useToast();
  const nav = useNavigate();
  // a new student meets Orbi first (the walkthrough, then its questions): ready before then, it is said after
  const firstDone = useFirstStepsDone();
  const first = useRef(firstDone);
  first.current = firstDone;
  const [held, setHeld] = useState(false);
  useEffect(() => watchReadiness(), []);
  const say = useRef(() => {});
  say.current = () => {
    // the first load's own screen says it
    if (firstLoadTells(userId)) return;
    toast.push({
      text: 'Orbit is ready. Your network is in and your first suggestions are waiting.',
      tone: 'good',
      ttl: 12_000,
      action: { label: 'See who to reach out to', onClick: () => nav('/inbox') },
    });
  };
  useEffect(() => onBecameReady(() => (first.current ? say.current() : setHeld(true))), []);
  useEffect(() => {
    if (!held || !firstDone) return;
    setHeld(false);
    say.current();
  }, [held, firstDone]);
  return null;
}
