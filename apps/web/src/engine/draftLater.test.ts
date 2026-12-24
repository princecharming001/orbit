import type { OutboundMessage, Person, Suggestion, User } from '@orbit/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, wipeDatabase } from '../db/schema';
import { partialField, setLlmClientFactoryForTests } from '../integrations/anthropic';
import { clearPrefs, writePrefs } from '../integrations/prefs';
import { createLocalUser } from './account';
import { ensureDrafts, redraftOnceKnown, regenerateDraft } from './brief';
import { draftsInWriting, keepWords, settledDraft } from './draftLater';
import { composeDraft, saveDraftEdits } from './drafts';

let user: User;
const person: Person = {
  id: 'p1',
  userId: '',
  firstName: 'Priya',
  lastName: 'Shah',
  displayName: 'Priya Shah',
  primaryEmail: 'priya@acme.com',
  emails: [],
  aliases: [],
  currentTitle: 'Product Manager',
  currentOrganizationRaw: 'Acme',
  relationshipType: 'unknown',
  strength: 0.4,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
} as unknown as Person;

/** Claude, answered by hand: `say` streams a piece of the body, `finish` ends the message. */
function claude(opts: { stream?: boolean } = {}) {
  const calls = { stream: 0, parse: 0 };
  let onText: ((d: string, all: string) => void) | undefined;
  let raw = '{"subject":"A question about Acme","body":"';
  let end!: (v: unknown) => void;
  let fail!: (e: unknown) => void;
  let begun!: () => void;
  const started = new Promise<void>((r) => {
    begun = r;
  });
  const body = 'Hi Priya,\n\nHow did you choose Acme? Would you have 15 minutes to talk?\n\nSam';
  const answer = () => ({
    stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
    parsed_output: { subject: 'A question about Acme', body, body_short: null, claims: [] },
  });
  const whole = new Promise((a, b) => {
    end = a;
    fail = b;
  });
  setLlmClientFactoryForTests(
    () =>
      ({
        messages: {
          parse: async () => {
            calls.parse++;
            return answer();
          },
          ...(opts.stream === false
            ? {}
            : {
                stream: () => {
                  calls.stream++;
                  return {
                    on: (_e: string, fn: typeof onText) => {
                      onText = fn;
                      begun();
                    },
                    finalMessage: () => whole,
                  };
                },
              }),
        },
      }) as never,
  );
  return {
    calls,
    body,
    started,
    say: async (text: string) => {
      raw += text;
      onText?.(text, raw);
      await new Promise((r) => setTimeout(r, 50));
    },
    finish: () => end(answer()),
    fail: (e: unknown) => fail(e),
  };
}

const compose = async (): Promise<OutboundMessage> => {
  const r = await composeDraft(user, 'p1', 'outreach', { confirmed: true, skipWarmUp: true });
  if (r.kind !== 'draft') throw new Error(r.kind);
  return r.draft;
};

beforeEach(async () => {
  await wipeDatabase();
  await clearPrefs();
  user = await createLocalUser({
    email: 'sam@cornell.edu',
    firstName: 'Sam',
    fullName: 'Sam Lee',
    school: 'Cornell',
  });
  await db.people.add({ ...person, userId: user.id });
  writePrefs({ anthropicApiKey: 'sk-ant-test' });
});
afterEach(() => setLlmClientFactoryForTests(undefined));

describe('a draft opens at once and gets better behind the page', () => {
  it('opens with the template while the model is still writing, then holds its words', async () => {
    const ai = claude();
    const draft = await compose();
    expect(draft.generatedBy).toBe('template');
    expect(draft.bodyDraft).toContain('Priya');
    expect(draftsInWriting.get().get(draft.id)).toEqual({ phase: 'waiting' });
    await ai.started;
    await ai.say('Hi Priya,\\n\\nHow did you ch');
    expect(draftsInWriting.get().get(draft.id)).toEqual({
      phase: 'writing',
      text: 'Hi Priya,\n\nHow did you ch',
    });
    // the words so far are on screen only: half a message is never the draft
    expect((await db.outbound.get(draft.id))!.bodyDraft).toBe(draft.bodyDraft);
    ai.finish();
    const done = await settledDraft(draft);
    expect(done.generatedBy).toBe('llm');
    expect(done.bodyDraft).toBe(ai.body);
    expect(done.subject).toBe('A question about Acme');
    expect(draftsInWriting.get().has(draft.id)).toBe(false);
  });

  it('never overwrites what the student typed, even before it is saved', async () => {
    const ai = claude();
    const draft = await compose();
    await ai.started;
    keepWords(draft.id);
    await ai.say('Hi Priya');
    expect(draftsInWriting.get().has(draft.id)).toBe(false);
    ai.finish();
    await new Promise((r) => setTimeout(r, 30));
    expect((await db.outbound.get(draft.id))!.bodyDraft).toBe(draft.bodyDraft);
  });

  it('leaves a draft edited or sent in the meantime as it is', async () => {
    const ai = claude();
    const draft = await compose();
    await ai.started;
    await saveDraftEdits(draft, 'My own words.', draft.subject ?? '');
    ai.finish();
    const now = await settledDraft(draft);
    expect(now.bodyFinal).toBe('My own words.');
    expect(now.bodyDraft).toBe(draft.bodyDraft);
    expect(now.generatedBy).toBe('template');
  });

  it('keeps the template when the model is down, and asks whole once when only the stream broke', async () => {
    const ai = claude();
    const draft = await compose();
    await ai.started;
    ai.fail(new Error('stream closed'));
    const now = await settledDraft(draft);
    expect(ai.calls).toEqual({ stream: 1, parse: 1 });
    expect(now.bodyDraft).toBe(ai.body);
  });

  it('works with a client that only answers whole', async () => {
    const ai = claude({ stream: false });
    const now = await settledDraft(await compose());
    expect(ai.calls.parse).toBe(1);
    expect(now.bodyDraft).toBe(ai.body);
  });

  it('opens with the template and asks nobody without a key', async () => {
    await clearPrefs();
    const ai = claude();
    const draft = await compose();
    expect(draftsInWriting.get().has(draft.id)).toBe(false);
    expect(ai.calls).toEqual({ stream: 0, parse: 0 });
  });

  it('a redraft shows its words as they come and saves them whole', async () => {
    await clearPrefs();
    const draft = await compose();
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
    const ai = claude();
    const seen: string[] = [];
    const redraft = regenerateDraft(user, draft.id, {}, new Date(), { onText: (t) => seen.push(t) });
    await ai.started;
    await ai.say('Hi Pri');
    ai.finish();
    expect((await redraft)!.bodyDraft).toBe(ai.body);
    expect(seen).toEqual(['Hi Pri']);
  });

  it('a draft opened before Orbit knew what they do is written again once their profile is read', async () => {
    await clearPrefs();
    await db.people.update('p1', { currentTitle: undefined, currentOrganizationRaw: undefined });
    const draft = await compose();
    let read!: () => void;
    redraftOnceKnown(user, draft, new Promise<void>((r) => (read = r)));
    expect((await db.outbound.get(draft.id))!.bodyDraft).toBe(draft.bodyDraft);
    await db.people.update('p1', {
      currentTitle: 'Product Manager',
      currentOrganizationRaw: 'Acme',
    });
    read();
    const now = await settledDraft(draft);
    expect(now.bodyDraft).not.toBe(draft.bodyDraft);
    expect(now.bodyDraft).toContain('Acme');
  });

  it('the profile read never writes over what the student typed while waiting', async () => {
    await clearPrefs();
    await db.people.update('p1', { currentTitle: undefined, currentOrganizationRaw: undefined });
    const draft = await compose();
    let read!: () => void;
    redraftOnceKnown(user, draft, new Promise<void>((r) => (read = r)));
    keepWords(draft.id);
    await db.people.update('p1', { currentTitle: 'Product Manager', currentOrganizationRaw: 'Acme' });
    read();
    await new Promise((r) => setTimeout(r, 30));
    expect((await db.outbound.get(draft.id))!.bodyDraft).toBe(draft.bodyDraft);
  });
});

describe('ensureDrafts', () => {
  it('writes several cards side by side, each once however often it is asked for', async () => {
    await clearPrefs();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const personId = `card_p${i}`;
      await db.people.add({
        ...person,
        id: personId,
        userId: user.id,
        firstName: `Ana${i}`,
        displayName: `Ana${i} Shah`,
        primaryEmail: `ana${i}@acme.com`,
      });
      await db.suggestions.add({
        id: `card_${i}`,
        userId: user.id,
        kind: 'new_outreach',
        personId,
        status: 'pending',
        payload: { channel: 'gmail' },
        createdAt: '2026-09-01T00:00:00Z',
      } as unknown as Suggestion);
      ids.push(`card_${i}`);
    }
    await Promise.all([
      ensureDrafts(user, ids),
      ensureDrafts(user, ids.slice(0, 3)),
      ensureDrafts(user, ids),
    ]);
    const drafts = await db.outbound.where('userId').equals(user.id).toArray();
    expect(drafts).toHaveLength(7);
    expect(new Set(drafts.map((d) => d.personId)).size).toBe(7);
  });
});

describe('partialField', () => {
  it('reads a field that is still being written', () => {
    expect(partialField('{"subject":"Hi', 'body')).toBeUndefined();
    expect(partialField('{"subject":"Hi","body":"', 'body')).toBe('');
    expect(partialField('{"subject":"a \\"body\\": x","body": "One\\nTwo \\u00e9 \\"q\\"', 'body')).toBe(
      'One\nTwo é "q"',
    );
    expect(partialField('{"body":"One\\', 'body')).toBe('One');
    expect(partialField('{"body":"One\\u00', 'body')).toBe('One');
    expect(partialField('{"body":"One","body_short":"Two', 'body')).toBe('One');
    expect(partialField('{"body":"One","body_short":"Two', 'body_short')).toBe('Two');
  });
});
