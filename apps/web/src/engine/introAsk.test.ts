/**
 * An intro ask never says a note to forward is in it without carrying one, whoever wrote the words, and the kind of
 * ask follows the tie (core drafts/introAsk.ts, docs/research/intro-asks.md).
 */
import type { Person, User } from '@orbit/core';
import { carriesNote, promisesNote } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { setLlmClientFactoryForTests } from '../integrations/anthropic';
import { clearPrefs, writePrefs } from '../integrations/prefs';
import { createLocalUser } from './account';
import { draftForSuggestion } from './brief';
import { settledDraft } from './draftLater';
import { requestIntro } from './drafts';
import { dismissSuggestion, pendingNoteFor } from './send';

const NOW = new Date('2026-10-20T15:00:00Z');
let user: User;

const person = (id: string, name: string, extra: Partial<Person> = {}): Person => {
  const [firstName, ...rest] = name.split(' ');
  return {
    id,
    userId: user.id,
    displayName: name,
    firstName: firstName!,
    lastName: rest.join(' '),
    nameNormalized: name.toLowerCase(),
    emails: [`${id}@x.com`],
    primaryEmail: `${id}@x.com`,
    relationshipType: 'unknown',
    strength: 0.6,
    interactionCount: 0,
    sources: ['gmail'],
    isHuman: true,
    tags: [],
    createdAt: user.createdAt,
    updatedAt: user.createdAt,
    ...extra,
  };
};

/** Claude, answering every draft with these words. */
const claudeSays = (body: string) => {
  const calls = { n: 0, system: '' };
  const answer = () => ({
    stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
    parsed_output: { subject: 'An introduction to Priya', body, body_short: null, claims: [] },
  });
  setLlmClientFactoryForTests(
    () =>
      ({
        messages: {
          parse: async (req: { system?: unknown }) => {
            calls.n++;
            calls.system = JSON.stringify(req.system ?? '');
            return answer();
          },
        },
      }) as never,
  );
  return calls;
};

beforeEach(async () => {
  await wipeDatabase();
  await clearPrefs();
  user = await createLocalUser({
    email: 'ravi@umich.edu',
    firstName: 'Ravi',
    fullName: 'Ravi Jain',
    school: 'University of Michigan',
  });
  await db.people.bulkPut([
    person('p_kenji', 'Kenji Watanabe', { currentOrganizationRaw: 'Lazard', currentTitle: 'Analyst' }),
    person('p_priya', 'Priya Raman', {
      currentOrganizationRaw: 'Stripe',
      currentTitle: 'University Recruiter',
    }),
  ]);
});
afterEach(() => setLlmClientFactoryForTests(undefined));

describe('the model rewrites an intro ask', () => {
  it('and keeps the pointer but drops the note: the note is put back, once', async () => {
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
    const ai = claudeSays(
      'Hi Kenji,\n\nSmall ask. Would you be comfortable introducing me to Priya Raman at Stripe? I put together a short note you can forward.\n\nNo worries at all if not.\n\nThanks,\nRavi',
    );
    const r = (await requestIntro(user, 'p_kenji', 'p_priya', { path: { score: 0.5 }, now: NOW }))!;
    const done = await settledDraft(r.draft!);
    expect(ai.n).toBeGreaterThan(0);
    expect(done.generatedBy).toBe('llm');
    expect(promisesNote(done.bodyDraft)).toBe(true);
    expect(carriesNote(done.bodyDraft)).toBe(true);
    expect(done.bodyDraft).toMatch(
      /I put together a short note you can forward\.\n\n"Hi Priya, Ravi Jain is [^"]+"\n\nNo worries at all if not\./,
    );
    expect(done.bodyDraft.match(/Hi Priya,/g)).toHaveLength(1);
    // and the model is told the rule
    expect(ai.system).toContain('Never say that a note, blurb or anything else is attached');
  });

  it('with nothing to put back, the pointer goes: a redraft with no note at hand never says there is one', async () => {
    const r = (await requestIntro(user, 'p_kenji', 'p_priya', { path: { score: 0.5 }, now: NOW }))!;
    const s = (await db.suggestions.get(r.suggestion.id))!;
    // the paths that redraft a suggestion pass no note (the morning brief, a changed plan)
    await db.outbound.delete(r.draft!.id);
    const again = (await draftForSuggestion(user, s, NOW))!;
    expect(again.bodyDraft).toContain('introducing me to Priya Raman');
    expect(promisesNote(again.bodyDraft)).toBe(false);
    expect(again.bodyDraft).not.toMatch(/note below/i);
  });
});

describe('the kind of ask follows the tie', () => {
  it('someone the student barely knows is asked whether they know the person well enough, and no note is sent', async () => {
    await db.people.update('p_kenji', { strength: 0.1 });
    const r = (await requestIntro(user, 'p_kenji', 'p_priya', { path: { score: 0.2 }, now: NOW }))!;
    const ask = (await db.outbound.get(r.draft!.id))!;
    expect(ask.bodyDraft).toMatch(/Do you know Priya Raman[^?]* well enough to introduce us\?/i);
    expect(ask.bodyDraft).toMatch(/I can send a short note you could forward/i);
    expect(promisesNote(ask.bodyDraft)).toBe(false);
    expect(carriesNote(ask.bodyDraft)).toBe(false);
    // "I can send a short note" is true: the note is kept ready as a draft of its own, for after the yes
    const note = (await pendingNoteFor(ask))!;
    expect(note.kind).toBe('forwardable_blurb');
    expect(note.channel).toBe(ask.channel);
    expect(note.bodyDraft).toMatch(/Priya/);
    expect(note.bodyDraft).not.toMatch(/\b(I|my|me)\b/);
    // and it goes when the ask is dismissed
    await dismissSuggestion(user.id, r.suggestion, 'not_now');
    expect(await pendingNoteFor(ask)).toBeUndefined();
  });

  it('so is a friend whose tie to the target is thin on the route', async () => {
    const r = (await requestIntro(user, 'p_kenji', 'p_priya', {
      path: {
        score: 0.3,
        band: 'possible',
        hops: [
          { fromId: 'me', toId: 'p_kenji', weight: 0.8, type: 'email' },
          { fromId: 'p_kenji', toId: 'p_priya', weight: 0.25, type: 'linkedin', band: 'connected' },
        ],
      } as never,
      now: NOW,
    }))!;
    const ask = (await db.outbound.get(r.draft!.id))!;
    expect(ask.bodyDraft).toMatch(/well enough to introduce us\?/i);
    expect(carriesNote(ask.bodyDraft)).toBe(false);
  });

  it('someone they know, who knows the target, gets the ask with the note in it', async () => {
    const r = (await requestIntro(user, 'p_kenji', 'p_priya', { path: { score: 0.5 }, now: NOW }))!;
    const ask = (await db.outbound.get(r.draft!.id))!;
    expect(promisesNote(ask.bodyDraft)).toBe(true);
    expect(carriesNote(ask.bodyDraft)).toBe(true);
    // the note is in the ask: no second draft beside it
    expect(await pendingNoteFor(ask)).toBeUndefined();
  });
});
