import 'fake-indexeddb/auto';
import type { CommentCard, EmailMessage, EmailThread, OutboundMessage, Person, User } from '@orbit/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { draftAcceptedFollowUps, saveFollowUp } from './afterAccept';
import { answerReply } from './answerReply';
import { dmFallback, knowsAuthor } from './comments';
import { connectNoteFor, connectWords } from './connectRequest';
import { planCard, talkedAlready, wroteAfter } from './relationship';
import { warmUpWords } from './warmupSend';

/** Plan 53 §4.9: the places in the browser that write a line to someone read what the two already said. */

const NOW = new Date('2026-12-20T18:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const user = {
  id: 'u1',
  firstName: 'Sam',
  fullName: 'Sam Park',
  email: 'sam@school.edu',
  school: 'State University',
  timezone: 'America/New_York',
} as unknown as User;

const person = (id: string, o: Partial<Person> = {}): Person =>
  ({
    id,
    userId: 'u1',
    displayName: 'Maya Chen',
    firstName: 'Maya',
    nameNormalized: 'maya chen',
    emails: [`${id}@co.com`],
    primaryEmail: `${id}@co.com`,
    linkedinUrl: `https://www.linkedin.com/in/${id}`,
    linkedinSlug: id,
    currentOrganizationRaw: 'Ramp',
    currentTitle: 'Engineer',
    relationshipType: 'unknown',
    strength: 0,
    interactionCount: 0,
    sources: ['manual'],
    isHuman: true,
    tags: [],
    createdAt: ago(300),
    updatedAt: ago(300),
    ...o,
  }) as unknown as Person;

async function talk(
  personId: string,
  lines: { out: boolean; days: number; text: string }[],
  channel: 'gmail' | 'linkedin' = 'linkedin',
): Promise<string[]> {
  const threadId = `th_${personId}_${channel}`;
  await db.threads.put({
    id: threadId,
    userId: 'u1',
    externalThreadId: channel === 'linkedin' ? `linkedin:${personId}` : `g_${personId}`,
    channel,
    messageCount: lines.length,
    participantEmails: [],
    participantPersonIds: [personId],
    category: 'networking',
    categoryConfidence: 1,
    isNetworking: true,
  } as unknown as EmailThread);
  const ids: string[] = [];
  for (const [i, l] of lines.entries()) {
    const id = `m_${personId}_${channel}_${i}`;
    ids.push(id);
    await db.messages.put({
      id,
      userId: 'u1',
      threadId,
      externalMessageId: id,
      channel,
      direction: l.out ? 'outbound' : 'inbound',
      fromEmail: l.out ? 'sam@school.edu' : `${personId}@co.com`,
      toEmails: l.out ? [`${personId}@co.com`] : ['sam@school.edu'],
      ccEmails: [],
      ...(l.out ? {} : { fromPersonId: personId }),
      sentAt: ago(l.days),
      bodyText: l.text,
      headers: {},
      isAutomated: false,
      processedAt: ago(l.days),
    } as unknown as EmailMessage);
  }
  return ids;
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.users.put(user);
  await db.people.bulkPut([person('maya'), person('dan', { displayName: 'Dan Lee', firstName: 'Dan' })]);
});

describe('what the browser knows of the two of them', () => {
  it('a person they wrote with is known; one they only wrote to, or never, is not', async () => {
    await talk('maya', [
      { out: true, days: 20, text: 'hey maya, how was the move?' },
      { out: false, days: 19, text: 'so good! settling in' },
    ]);
    await talk('dan', [{ out: true, days: 20, text: 'Hi Dan, would love to hear about your team.' }]);
    expect(await talkedAlready('u1', person('maya'), NOW)).toBe(true);
    expect(await talkedAlready('u1', person('dan'), NOW)).toBe(false);
  });

  it('what came after a moment, without the note itself', async () => {
    await talk('dan', [{ out: true, days: 2, text: 'Hi Dan, my note.' }]);
    expect(await wroteAfter('u1', 'dan', ago(3), ['hi dan,  my note.'])).toBe(false);
    expect(await wroteAfter('u1', 'dan', ago(3))).toBe(true);
    expect(await wroteAfter('u1', 'dan', ago(1))).toBe(false);
  });
});

describe('a card Orbit started', () => {
  it('waits on the student when they asked something, and says so', async () => {
    await talk('maya', [
      { out: true, days: 6, text: 'great to catch up!' },
      { out: false, days: 2, text: 'Same! Can you send me your resume?' },
    ]);
    const plan = await planCard('u1', person('maya'), 'nurture', NOW);
    expect(plan.do).toBe('ask_student');
    expect(plan.reason).toMatch(/^Maya's .* is waiting on you$/);
  });

  it('is written as asked when nothing waits', async () => {
    await talk('maya', [
      { out: false, days: 40, text: 'Thanks, talk soon!' },
      { out: true, days: 39, text: 'talk soon!' },
    ]);
    expect((await planCard('u1', person('maya'), 'nurture', NOW)).do).toBe('write');
  });
});

describe('connecting on LinkedIn with someone they already email', () => {
  it('neither introduces the student nor keeps a thank-you for accepting', async () => {
    await talk(
      'maya',
      [
        { out: true, days: 20, text: 'Hey Maya, how was the move?' },
        { out: false, days: 19, text: 'So good, settling in.' },
      ],
      'gmail',
    );
    const note = await connectNoteFor(user, person('maya'));
    expect(note).toBe('Hey Maya, figured we should be connected on here too. Sam');
    const w = await connectWords(user, { personId: 'maya' });
    expect(w).toEqual({ note, followUp: '' });
    expect(await warmUpWords(user, person('maya'))).toEqual({ note, followUp: '' });
  });

  it('a stranger still gets both', async () => {
    const w = await connectWords(user, { personId: 'dan' });
    expect(w.note).toMatch(/Dan/);
    expect(w.note).not.toMatch(/on here too/);
    expect(w.followUp).toMatch(/Dan/);
  });
});

describe('a follow-up kept for after they accept', () => {
  const note = (sentDays: number): OutboundMessage =>
    ({
      id: 'note1',
      userId: 'u1',
      personId: 'dan',
      channel: 'linkedin',
      kind: 'outreach',
      bodyDraft: 'Hi Dan, my note.',
      status: 'sent',
      sentAt: ago(sentDays),
      generatedBy: 'template',
      createdAt: ago(sentDays),
    }) as OutboundMessage;

  it('is ready to send when nothing passed since', async () => {
    await db.people.update('dan', { linkedinConnectedOn: ago(1) });
    await db.outbound.put(note(3));
    await saveFollowUp('dan', 'Hey Dan, thanks for accepting.', 'note1');
    expect(await draftAcceptedFollowUps(user, NOW)).toBe(1);
    const [card] = await db.suggestions.toArray();
    expect(card!.reasonText).toMatch(/ready to send/);
  });

  it('says to read it first when they wrote in between', async () => {
    await db.people.update('dan', { linkedinConnectedOn: ago(1) });
    await db.outbound.put(note(3));
    await saveFollowUp('dan', 'Hey Dan, thanks for accepting.', 'note1');
    await talk('dan', [{ out: false, days: 1, text: 'Hey! What are you working on?' }]);
    expect(await draftAcceptedFollowUps(user, NOW)).toBe(1);
    const [card] = await db.suggestions.toArray();
    expect(card!.reasonText).toMatch(/have written since/);
  });
});

describe('an answer goes back where the question was asked', () => {
  it('on LinkedIn for a LinkedIn question, by email for an email', async () => {
    for (const [id, channel] of [
      ['maya', 'linkedin'],
      ['dan', 'gmail'],
    ] as const) {
      const [messageId] = await talk(id, [{ out: false, days: 1, text: 'When do you graduate?' }], channel);
      await db.suggestions.put({
        id: `s_${id}`,
        userId: 'u1',
        kind: 'needs_you',
        status: 'pending',
        dedupeKey: `n:${id}`,
        personId: id,
        priorityScore: 1,
        reasonText: '',
        signals: {},
        payload: { messageId },
        carriedOver: 0,
        createdAt: ago(1),
      } as never);
      const r = await answerReply(user, { suggestionId: `s_${id}`, answer: 'May 2027' }, NOW);
      expect(r.ok).toBe(true);
      const [d] = await db.outbound.where('personId').equals(id).toArray();
      expect(d!.channel).toBe(channel);
      expect(d!.bodyDraft.includes('\n')).toBe(channel === 'gmail');
      expect(!!d!.toEmail).toBe(channel === 'gmail');
    }
  });
});

describe('the message to the author of a post', () => {
  const card = (slug: string) =>
    ({ id: 'c', author: { name: 'Maya Chen', url: `https://www.linkedin.com/in/${slug}` } }) as CommentCard;
  it('does not introduce itself to someone the student talks to', async () => {
    await talk('maya', [
      { out: true, days: 20, text: 'hey' },
      { out: false, days: 19, text: 'hey you' },
    ]);
    expect(await knowsAuthor(card('maya'))).toBe(true);
    expect(await knowsAuthor(card('dan'))).toBe(false);
    expect(await knowsAuthor(card('nobody'))).toBe(false);
    expect(dmFallback(card('maya'), true)).not.toMatch(/open to a short chat/);
  });
});
