/**
 * Who the student and a person on the Map both know, as LinkedIn says (`useTargetMutuals`), and the one line the panel
 * shows when LinkedIn could not say (`MutualsNote`): not connected, done for today, not checked yet, or failed with a
 * way to try again. Nobody in common needs no line: the panel's heading says there is no way to them yet.
 */
import type { Person, User } from '@orbit/core';
import { useEffect, useState } from 'react';
import { targetMutuals } from '../../engine/externalRoutes';
import type { MutualsResult } from '../../engine/linkedinLive';
import { Button, ButtonLink } from '../../ui';
import { TAP } from './quiet';

/**
 * The target's mutuals: undefined while LinkedIn is asked; `retry` asks again after a failure. While a retry runs the
 * failed answer stays (`retrying`), so the state on screen keeps its place and only its button spins.
 */
export function useTargetMutuals(
  user: User | undefined,
  target: Person | undefined,
): { result?: MutualsResult; retry: () => void; retrying: boolean } {
  const [state, setState] = useState<{ key: string; result?: MutualsResult; retrying?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const key = user && target ? `${user.id}:${target.id}:${target.linkedinMemberId ?? ''}` : '';
  useEffect(() => {
    if (!key || !user || !target) return;
    let live = true;
    setState((s) => (attempt > 0 && s?.key === key && s.result ? { ...s, retrying: true } : { key }));
    void targetMutuals(user, target).then((result) => live && setState({ key, result }));
    return () => {
      live = false;
    };
    // the target object changes on every read; who it is (and their member id) is what matters
  }, [key, attempt]);
  const mine = state?.key === key ? state : undefined;
  return {
    result: mine?.result,
    retry: () => setAttempt((a) => a + 1),
    retrying: !!mine?.retrying,
  };
}

/** A failure's sentence without its "Try again": the button under it says that. */
export function withoutRetryWords(message: string): string {
  const said = message
    .replace(/\s*(Please )?try again( later| in a moment| in a minute)?\.?\s*$/i, '')
    .replace(/[,;:]\s*$/, '')
    .trim();
  if (!said) return 'LinkedIn did not answer.';
  return /[.?]$/.test(said) ? said : `${said}.`;
}

export function MutualsNote({
  target,
  result,
  retry,
  retrying,
}: {
  target: Person;
  result?: MutualsResult;
  retry: () => void;
  retrying: boolean;
}) {
  const first = target.firstName || target.displayName;
  if (!result || result.ok || result.reason === 'no_member_id') return null;
  const { reason, message } = result;
  const said =
    reason === 'not_connected'
      ? `Connect LinkedIn to see which of your connections know ${first}.`
      : reason === 'error'
        ? withoutRetryWords(message)
        : message;
  return (
    <div
      className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2"
      data-testid="reach-mutuals"
      data-reason={reason}
      aria-busy={retrying || undefined}
    >
      <p className="text-[13px] leading-[19px] text-ink-2">{said}</p>
      {reason === 'not_connected' && (
        <ButtonLink
          to="/settings/integrations"
          size="sm"
          variant="secondary"
          className={TAP}
          data-testid="reach-mutuals-connect"
        >
          Connect
        </ButtonLink>
      )}
      {reason === 'error' && (
        <Button
          size="sm"
          variant="secondary"
          className={TAP}
          onClick={retry}
          loading={retrying}
          data-testid="reach-mutuals-retry"
        >
          Try again
        </Button>
      )}
    </div>
  );
}
