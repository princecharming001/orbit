import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useId, useState } from 'react';
import { adultConfirmation, adultConfirmedAt, confirmAdult } from '../../engine/ageTerms';
import { DEMO_USER_ID } from '../../engine/demoUser';

/**
 * "I am 18 or older and agree to the Terms and Privacy Policy" (engine/ageTerms.ts): one small box on the first step a
 * student sees, required to go on, and never shown again once ticked. `box` is undefined when there is nothing to
 * ask (already confirmed, or still being read); `ok` is false until it is ticked.
 */
export function useAgeTerms(userId: string) {
  // null: read, and not confirmed yet; undefined: still reading
  const stored = useLiveQuery(async () => (await adultConfirmation(userId)) ?? null, [userId]);
  // a tick carried through Google sign-in is kept on this profile once it is read, outside the live query: a live
  // query only reads (a write inside one throws, and the page would crash)
  useEffect(() => {
    if (stored) void adultConfirmedAt(userId).catch(() => undefined);
  }, [userId, stored]);
  const [ticked, setTicked] = useState(false);
  // never the made-up demo student: nobody is signing up there
  const asking = stored === null && userId !== DEMO_USER_ID;
  const id = useId();
  const link = 'font-medium text-ink underline decoration-[#cfcdc9] underline-offset-4 hover:decoration-ink';
  const box = asking ? (
    <label
      htmlFor={id}
      className="flex items-start gap-2.5 text-left text-[12.5px] leading-[1.5] text-ink-2 cursor-pointer"
    >
      <input
        id={id}
        type="checkbox"
        required
        aria-required="true"
        checked={ticked}
        onChange={(e) => setTicked(e.target.checked)}
        className="mt-[1.5px] h-4 w-4 shrink-0 rounded-[4px] border-line accent-[#0a0a0a]"
        data-testid="ob-age-terms"
      />
      <span>
        I am 18 or older and agree to the{' '}
        <a className={link} href={`${import.meta.env.BASE_URL}terms/`} target="_blank" rel="noopener">
          Terms
        </a>{' '}
        and{' '}
        <a className={link} href={`${import.meta.env.BASE_URL}privacy/`} target="_blank" rel="noopener">
          Privacy Policy
        </a>
        .
      </span>
    </label>
  ) : undefined;
  return {
    box,
    ok: stored !== undefined && (!asking || ticked),
    reading: stored === undefined,
    waiting: asking && !ticked ? 'Tick the box to continue.' : undefined,
    confirm: async (opts: { carry?: boolean } = {}) => {
      if (asking && ticked) await confirmAdult(userId, opts);
    },
  };
}
