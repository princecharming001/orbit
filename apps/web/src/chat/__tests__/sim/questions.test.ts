/**
 * One question a reply, always with something to tap: openers that are too vague to act on, sent to the real model.
 * Skipped unless the sims are on (see run.test.ts for ORBIT_SIM_PROXY and ANTHROPIC_API_KEY); costs one short turn each.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { questionsIn } from '../../agent/afterTurn';
import { orbitTurn, SIM_ENABLED, seed, teardownSim } from './harness';

export const VAGUE_ASKS = [
  'i want to apply to startups',
  'help me get an internship',
  'i need to network more',
  "i'm raising a pre-seed in january",
  'write a message for me',
  'find me people in tech',
  'how do i ask for a referral',
  'i want to break into consulting and also find a mentor',
];

describe.skipIf(!SIM_ENABLED)('one question, with options', () => {
  afterAll(() => teardownSim());
  for (const ask of (process.env.SIM_ASKS?.split('|') ?? VAGUE_ASKS).map((a) => a.trim()))
    it(ask, async () => {
      const { engine } = await seed('demo');
      const c = await engine.startConversation({ temporary: false });
      const t = await orbitTurn(engine, c.id, ask);
      const pills = t.tools
        .filter((x) => x.kind === 'choices')
        .map((x) => JSON.stringify((x.data as { options?: unknown }).options));
      console.log(`\n> ${ask}\n${t.text}\n[${t.tools.map((x) => x.name).join(', ')}] ${pills.join(' ')}\n`);
      expect(t.error).toBeUndefined();
      expect(questionsIn(t.text), t.text).toBeLessThanOrEqual(1);
      if (questionsIn(t.text))
        expect(
          t.tools.some((x) => ['choices', 'clarify', 'setup', 'needs_confirmation'].includes(x.kind)),
        ).toBe(true);
    }, 120_000);
});
