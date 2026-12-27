import 'fake-indexeddb/auto';
import type { User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { discardDraft, restoreDraft } from './drafts';
import { learnFromChange, sayWhyDiscarded, setWritingTo, writingOn, writingTo } from './writingTo';

const user = { id: 'u1', firstName: 'Sam', fullName: 'Sam Lee' } as User;
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const maya = { id: 'maya', userId: 'u1', firstName: 'Maya', displayName: 'Maya Chen', emails: [] };

async function talk(personId: string, texts: { out: boolean; text: string }[], channel = 'linkedin') {
  const id = `t_${personId}_${channel}`;
  await db.threads.put({ id, userId: 'u1', channel, participantPersonIds: [personId], subject: '' } as never);
  await db.messages.bulkPut(
    texts.map((m, i) => ({
      id: `${id}_${i}`,
      userId: 'u1',
      threadId: id,
      direction: m.out ? 'outbound' : 'inbound',
      ...(m.out ? {} : { fromPersonId: personId }),
      sentAt: ago(texts.length - i),
      bodyText: m.text,
      toEmails: [],
      ccEmails: [],
      isAutomated: false,
    })) as never,
  );
}
const LOWER = ['yo you around', 'lmk when free', 'nice see you there', 'ok bet', 'same lol', 'on my way'];

beforeEach(async () => {
  await Promise.all([db.people, db.threads, db.messages, db.settings, db.outbound].map((t) => t.clear()));
  await db.people.put(maya as never);
  await db.settings.put({ userId: 'u1' } as never);
});

describe('how the student writes to someone', () => {
  it('is read from their own messages, and says nothing with too few', async () => {
    await talk('maya', [{ out: true, text: 'hey' }]);
    expect(await writingTo(user, 'maya')).toEqual({});
    await talk(
      'maya',
      LOWER.flatMap((text) => [
        { out: false, text: 'Hi there.' },
        { out: true, text },
      ]),
    );
    expect((await writingTo(user, 'maya')).words).toBe('short, lower-case, no greeting, no sign-off');
    expect(await writingOn(user)).toEqual([
      { channel: 'linkedin', words: 'short, lower-case, no greeting, no sign-off' },
    ]);
  });

  it('is what they set, until they take it back', async () => {
    expect(await setWritingTo(user, maya as never, { tone: 'formal' })).toEqual({ ok: true });
    expect((await writingTo(user, 'maya')).tone).toBe('formal');
    await setWritingTo(user, maya as never, { tone: null });
    expect(await writingTo(user, 'maya')).toEqual({});
  });

  it('hears "shorter", and not a change about what the message says', async () => {
    await learnFromChange(user, 'maya', 'mention the fair');
    expect(await writingTo(user, 'maya')).toEqual({});
    await learnFromChange(user, 'maya', 'make it shorter');
    expect(await writingTo(user, 'maya')).toEqual({ length: 'shorter' });
  });

  it('keeps why a draft was thrown away, and Undo takes the reason off the draft', async () => {
    await db.outbound.put({
      id: 'd1',
      userId: 'u1',
      personId: 'maya',
      status: 'draft',
      bodyDraft: 'x',
    } as never);
    await discardDraft('d1');
    await sayWhyDiscarded(user, { id: 'd1', personId: 'maya' }, 'too_formal');
    expect((await db.outbound.get('d1'))!.discardReason).toBe('too_formal');
    expect((await writingTo(user, 'maya')).tone).toBe('casual');
    await restoreDraft('d1');
    expect((await db.outbound.get('d1'))!.discardReason).toBeUndefined();
  });
});
