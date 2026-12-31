import type { CoffeeChat, OutboundMessage, Person, User } from '@orbit/core';
import { ACTIVE_STAGES, newId } from '@orbit/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type BatchRow, db } from '../db/schema';
import {
  applyTemplate,
  batchLine,
  batchReach,
  cleanStaleBatches,
  createBatch,
  discardBatch,
  draftForBatch,
  keepDraft,
  keptWords,
  leftOut,
  leftOutLine,
  type RecipientState,
  recipientState,
  stateWords,
  templateMayWrite,
  undoDiscard,
} from './batch';
import { loadDemo } from './demo';
import { applyStage } from './stages';

/**
 * Send to many never writes a cold note to someone the student is already talking with, never writes over a message
 * that was already waiting, and says in one count who went and who was left out (audit round 2, PL-1, PL-2, PL-3,
 * PL-7, PL-8, PL-10, PL-11).
 */

let user: User;
const TEMPLATE = {
  subject: 'Quick question about {company}',
  body: "Hi {first},\n\nI'm a student at {school} and I'm interested in internships at {company}. Would you have 15 minutes in the next couple of weeks to tell me how you think about candidates for your team?\n\nThank you,",
};

beforeAll(async () => {
  user = await loadDemo({ reset: true });
}, 90_000);

const byName = async (name: string): Promise<Person> => {
  const all = await db.people.where('userId').equals(user.id).toArray();
  return all.find((p) => p.displayName === name)!;
};

const draftOf = (p: Person, over: Partial<OutboundMessage> = {}): OutboundMessage => ({
  id: newId('out'),
  userId: user.id,
  personId: p.id,
  channel: 'gmail',
  kind: 'outreach',
  toEmail: p.primaryEmail,
  bodyDraft: `Hi ${p.firstName}, a question.`,
  status: 'draft',
  generatedBy: 'template',
  createdAt: new Date().toISOString(),
  ...over,
});

/** A person with no chat and no history, so only what the test sets decides. */
async function stranger(over: Partial<Person> = {}): Promise<Person> {
  const [seed] = (await db.people.where('userId').equals(user.id).toArray()).filter((p) => !!p.primaryEmail);
  const p = {
    ...seed!,
    id: newId('p'),
    displayName: 'Pat Stranger',
    firstName: 'Pat',
    lastName: 'Stranger',
    primaryEmail: 'pat@beta.io',
    emails: ['pat@beta.io'],
    emailConfidence: 'verified',
    hiddenAt: undefined,
    doNotContact: false,
    lastInteractionAt: undefined,
    contact: undefined,
    strengthBreakdown: undefined,
    coldPitch: undefined,
    ...over,
  } as Person;
  await db.people.add(p);
  return p;
}

describe('already talking (PL-1)', () => {
  it('someone past "First message sent" is left out, whatever their chat says; nobody is written a cold note', async () => {
    const chats = await db.chats.where('userId').equals(user.id).toArray();
    const talking = chats.filter((c) =>
      ['replied', 'scheduling', 'scheduled', 'completed', 'followed_up', 'nurturing'].includes(c.stage),
    );
    expect(talking.length).toBeGreaterThan(10);
    for (const c of talking) {
      const p = (await db.people.get(c.personId))!;
      expect(
        await recipientState(user, p, new Date(), { linkedIn: false }),
        `${p.displayName} ${c.stage}`,
      ).toEqual({ state: 'talking' });
    }
    expect(stateWords({ state: 'talking' }, 'Hannah')).toBe('Already talking');
  });

  it('a chat the student or they ended is left out as closed, with the stage in the words', async () => {
    const chats = await db.chats.where('userId').equals(user.id).toArray();
    const declined = chats.find((c) => c.stage === 'declined')!;
    const p = (await db.people.get(declined.personId))!;
    const s = await recipientState(user, p, new Date(), { linkedIn: false });
    expect(s).toEqual({ state: 'closed', stage: 'declined' });
    expect(stateWords(s, p.firstName)).toBe('Said no or not now');
  });

  it('someone taken off the pipeline can be written to; someone who had said no first still cannot', async () => {
    const fresh = await stranger();
    const now = new Date();
    const chat = (stage: 'identified' | 'declined', personId: string) => ({
      id: crypto.randomUUID(),
      userId: user.id,
      personId,
      stage,
      stageEnteredAt: now.toISOString(),
      source: 'manual' as const,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const card = chat('identified', fresh.id) as unknown as CoffeeChat;
    await db.chats.add(card);
    await applyStage(card, 'archived', 'user', 'user:drag', { now });
    expect((await recipientState(user, fresh, now, { linkedIn: false })).state).toBe('ready');

    const declined = (await db.chats.where('userId').equals(user.id).toArray()).find(
      (c) => c.stage === 'declined',
    )!;
    await applyStage(declined, 'archived', 'user', 'user:drag', { now });
    const p = (await db.people.get(declined.personId))!;
    expect(await recipientState(user, p, now, { linkedIn: false })).toEqual({
      state: 'closed',
      stage: 'declined',
    });
  });

  it('draftForBatch writes nothing for someone already talking (the deep link too)', async () => {
    const hannah = await byName('Hannah Brooks');
    const before = await db.outbound.count();
    const r = await draftForBatch(user, hannah.id, new Date(), 'gmail');
    expect(r.draft).toBeUndefined();
    expect(r.why).toBe('Already talking');
    expect(await db.outbound.count()).toBe(before);
  });

  it('the page opened from /send?people=... leaves them out and says so in one line', async () => {
    const names = ['Hannah Brooks', 'Ethan Park', 'Omar Haddad', 'Maya Chen'];
    const ids = (await Promise.all(names.map(byName))).map((p) => p.id);
    const fresh = await stranger();
    const { ready, states } = await batchReach(user, [...ids, fresh.id], new Date(), { linkedIn: false });
    expect(ready).toBe(1);
    expect(leftOutLine([...states.values()])).toBe('4 left out: already talking');
  });
});

describe('the shared message never writes over a draft (PL-2, PL-3)', () => {
  it('audit repro: With a chat, select all, Write to them, Write one message for all: every draft keeps its words and subject', async () => {
    const people = await db.people.where('userId').equals(user.id).toArray();
    const chats = await db.chats.where('userId').equals(user.id).toArray();
    const open = new Set(chats.filter((c) => ACTIVE_STAGES.includes(c.stage)).map((c) => c.personId));
    const picked = people.filter((p) => open.has(p.id));
    expect(picked.length).toBeGreaterThan(15);
    const snapshot = async () =>
      new Map(
        (await db.outbound.where('userId').equals(user.id).toArray())
          .filter((o) => o.status === 'draft')
          .map((o) => [o.id, `${o.subject}|${o.bodyFinal ?? o.bodyDraft}`]),
      );
    const before = await snapshot();
    expect(before.size).toBeGreaterThan(3);
    const batch = await createBatch(
      user,
      picked.map((p) => p.id),
    );
    // what the page does for each person: who they are now, then a draft, then the shared message
    for (const p of picked) {
      const state = await recipientState(user, p, new Date(), { linkedIn: false });
      if (state.state !== 'ready') continue;
      const r = await draftForBatch(user, p.id, new Date(), 'gmail');
      if (!r.draft) continue;
      if (r.reused) await keepDraft(batch.id, r.draft.id);
    }
    const row = (await db.batches.get(batch.id))!;
    for (const p of picked) {
      for (const d of await db.outbound.where('personId').equals(p.id).toArray())
        if (d.status === 'draft') await applyTemplate(user, d, p, TEMPLATE, row);
    }
    const after = await snapshot();
    for (const [id, text] of before) expect(after.get(id), id).toBe(text);
    // Hannah's reply keeps no first-message subject over it
    const hannah = await byName('Hannah Brooks');
    const hers = (await db.outbound.where('personId').equals(hannah.id).toArray()).filter(
      (o) => o.status === 'draft',
    );
    expect(hers.length).toBeGreaterThan(0);
    for (const d of hers) expect(d.subject ?? '').not.toContain('Quick question');
  });

  it('only a first message the batch wrote itself takes the shared message', async () => {
    const p = await stranger();
    const mine = draftOf(p);
    const thanks = draftOf(p, { kind: 'thank_you', subject: 'Thank you' });
    const followUp = draftOf(p, { kind: 'bump' });
    const earlier = draftOf(p, { bodyDraft: 'My own words.', subject: 'Mine' });
    await db.outbound.bulkAdd([mine, thanks, followUp, earlier]);
    const batch: Pick<BatchRow, 'keptDraftIds'> = { keptDraftIds: [earlier.id] };
    expect(templateMayWrite(mine, batch)).toBe(true);
    for (const d of [thanks, followUp, earlier]) {
      expect(templateMayWrite(d, batch), d.kind).toBe(false);
      const r = await applyTemplate(user, d, p, TEMPLATE, batch);
      expect(r.kept).toBe(true);
      const now = (await db.outbound.get(d.id))!;
      expect(now.bodyFinal ?? now.bodyDraft).toBe(d.bodyDraft);
      expect(now.subject).toBe(d.subject);
    }
    const written = await applyTemplate(user, mine, p, TEMPLATE, batch);
    expect(written.kept).toBeUndefined();
    expect((await db.outbound.get(mine.id))!.subject).toBe('Quick question about Stripe');
  });

  it('a draft that was there before the batch is reused and marked, so the batch leaves it alone', async () => {
    const p = await stranger();
    const started = draftOf(p, { bodyDraft: 'Started by hand.' });
    await db.outbound.add(started);
    const batch = await createBatch(user, [p.id]);
    const r = await draftForBatch(user, p.id, new Date(), 'gmail');
    expect(r.draft?.id).toBe(started.id);
    expect(r.reused).toBe(true);
    await keepDraft(batch.id, started.id);
    expect((await db.batches.get(batch.id))!.keptDraftIds).toEqual([started.id]);
  });
});

describe('who is left out, and why (PL-1, PL-2, PL-10, PL-11)', () => {
  it('someone with a draft of another kind is left out; the batch’s own drafts do not count', async () => {
    const p = await stranger();
    const other = draftOf(p, { kind: 'congratulate' });
    await db.outbound.add(other);
    expect(await recipientState(user, p, new Date(), { linkedIn: false })).toEqual({ state: 'has_draft' });
    expect(stateWords({ state: 'has_draft' }, 'Pat')).toBe('Already has a draft');
    // a draft the batch itself holds is not "already has a draft"
    const own = await recipientState(user, p, new Date(), {
      linkedIn: false,
      ownDraftIds: new Set([other.id]),
    });
    expect(own.state).toBe('ready');
    await db.outbound.delete(other.id);
    // a first message already started is reused, not a reason to leave them out
    await db.outbound.add(draftOf(p));
    expect((await recipientState(user, p, new Date(), { linkedIn: false })).state).toBe('ready');
  });

  it('someone with a message already scheduled or opened elsewhere is left out', async () => {
    const p = await stranger();
    await db.outbound.add(
      draftOf(p, { status: 'queued', sendAt: new Date(Date.now() + 3_600_000).toISOString() }),
    );
    expect(await recipientState(user, p, new Date(), { linkedIn: false })).toEqual({ state: 'in_flight' });
  });

  it('the reasons add up to the total, biggest first', () => {
    const states: RecipientState[] = [
      ...Array.from({ length: 26 }, () => ({ state: 'no_email' }) as RecipientState),
      ...Array.from(
        { length: 3 },
        () => ({ state: 'wait', until: '2026-12-10T12:00:00Z' }) as RecipientState,
      ),
      { state: 'wait' },
      { state: 'cold_pitch' },
      ...Array.from({ length: 4 }, () => ({ state: 'talking' }) as RecipientState),
      { state: 'ready' },
    ];
    const { total, parts } = leftOut(states);
    expect(total).toBe(35);
    expect(parts.reduce((n, p) => n + p.n, 0)).toBe(total);
    expect(leftOutLine(states)).toBe(
      '35 left out: 26 no LinkedIn or email, 4 already talking, 4 wrote recently, 1 cold pitch',
    );
    // one reason: the number once
    expect(leftOutLine([{ state: 'talking' }, { state: 'talking' }])).toBe('2 left out: already talking');
    expect(leftOutLine([{ state: 'ready' }])).toBeUndefined();
    expect(leftOutLine([{ state: 'no_email', linkedInOff: true }])).toBe(
      '1 left out: no email, LinkedIn not connected',
    );
  });

  it('nobody can be reached: nothing is ready and every reason is named', async () => {
    const names = ['Noah Kim', 'Caleb Weber', 'Jonah Reyes'];
    const ids = (await Promise.all(names.map(byName))).map((p) => p.id);
    const { ready, states } = await batchReach(user, ids, new Date(), { linkedIn: false });
    expect(ready).toBe(0);
    const line = leftOutLine([...states.values()])!;
    expect(line).toMatch(/^3 left out: /);
    expect(leftOut([...states.values()]).total).toBe(3);
  });
});

describe('one count for the line in Drafts and the page (PL-7)', () => {
  it('a batch named for how many were picked says how many messages are left', () => {
    expect(batchLine('97 people, Dec 3', 66)).toEqual({
      title: 'Messages to 66 people, Dec 3',
      more: 'not approved yet',
    });
    // the page's own heading says "Message to 1 person" for one
    expect(batchLine('6 people, Dec 3', 1).title).toBe('Message to 1 person, Dec 3');
    // a name that says who (not how many) keeps the name and puts the number after it
    expect(batchLine('Recruiters, Dec 3', 5)).toEqual({
      title: 'Messages to Recruiters, Dec 3',
      more: '5 not approved yet',
    });
  });

  it('V-13: a draft the student already had is one of the messages, said apart: "46 new and 1 you already wrote"', () => {
    expect(batchLine('47 people, Dec 3', 47, 1)).toEqual({
      title: 'Messages to 47 people, Dec 3',
      more: '46 new and 1 you already wrote, not approved yet',
    });
    expect(batchLine('Recruiters, Dec 3', 5, 2).more).toBe('3 new and 2 you already wrote, not approved yet');
    // nothing kept, or nothing but kept ones: no split to say
    expect(batchLine('47 people, Dec 3', 47, 0).more).toBe('not approved yet');
    expect(batchLine('1 person, Dec 3', 1, 1).more).toBe('not approved yet');
    expect(keptWords(46, 1)).toBe('46 new and 1 you already wrote');
  });

  it('V-13: the left-out line says a closed chat the way its row does', () => {
    const closed = (stage: 'declined' | 'no_response') => ({ state: 'closed' as const, stage });
    // the row (stateWords, first letter lower) and the group are one phrase
    for (const stage of ['declined', 'no_response'] as const) {
      const row = stateWords(closed(stage), 'Daniel')!;
      expect(leftOutLine([closed(stage)])).toBe(`1 left out: ${row.charAt(0).toLowerCase()}${row.slice(1)}`);
    }
    expect(leftOutLine([closed('declined'), closed('declined'), { state: 'talking' }])).toBe(
      '3 left out: 2 said no or not now, 1 already talking',
    );
    expect(leftOutLine([closed('declined')])).not.toMatch(/chat closed/);
  });
});

describe('Discard, and the batch that cleans itself up (PL-8)', () => {
  async function batchWith(n: number, kept = 0) {
    const people: Person[] = [];
    for (let i = 0; i < n + kept; i++) people.push(await stranger({ displayName: `Pat ${i}` }));
    const drafts = people.map((p) => draftOf(p));
    await db.outbound.bulkAdd(drafts);
    const batch = await createBatch(
      user,
      people.map((p) => p.id),
      { draftIds: drafts.map((d) => d.id) },
    );
    // the last `kept` drafts were there before the batch
    await db.batches.update(batch.id, { keptDraftIds: drafts.slice(n).map((d) => d.id) });
    return { batch, drafts, people };
  }

  it('Discard sets the batch’s drafts aside in one go, leaves a draft that was there before, and Undo puts it all back', async () => {
    const { batch, drafts } = await batchWith(3, 1);
    const gone = await discardBatch(batch.id);
    expect(gone?.cancelled).toHaveLength(3);
    expect(await db.batches.get(batch.id)).toBeUndefined();
    expect((await db.outbound.bulkGet(drafts.map((d) => d.id))).map((d) => d!.status)).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
      'draft',
    ]);
    await undoDiscard(gone!);
    expect((await db.outbound.bulkGet(drafts.map((d) => d.id))).map((d) => d!.status)).toEqual([
      'draft',
      'draft',
      'draft',
      'draft',
    ]);
    expect((await db.batches.get(batch.id))?.keptDraftIds).toEqual([drafts[3]!.id]);
  });

  it('V-12: a big batch is set aside in one transaction, and Undo brings it back in one (47 took 2.6 seconds)', async () => {
    const { batch, drafts } = await batchWith(47, 1);
    const open = vi.spyOn(db, 'transaction');
    try {
      const gone = await discardBatch(batch.id);
      expect(gone?.cancelled).toHaveLength(47);
      expect(open).toHaveBeenCalledTimes(1);
      open.mockClear();
      await undoDiscard(gone!);
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      open.mockRestore();
    }
    // all back as drafts, the batch too
    expect((await db.outbound.bulkGet(drafts.map((d) => d.id))).every((d) => d!.status === 'draft')).toBe(
      true,
    );
    expect(await db.batches.get(batch.id)).toBeDefined();
  });

  it('a batch with something already scheduled keeps that, and only the rest goes', async () => {
    const { batch, drafts } = await batchWith(3);
    await db.outbound.update(drafts[0]!.id, {
      status: 'queued',
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const gone = await discardBatch(batch.id);
    expect(gone?.cancelled).toHaveLength(2);
    expect((await db.batches.get(batch.id))?.draftIds).toEqual([drafts[0]!.id]);
    expect((await db.outbound.get(drafts[0]!.id))!.status).toBe('queued');
  });

  it('a batch left alone for a day with nothing approved goes by itself; a young one, or one with something approved, stays', async () => {
    const now = new Date();
    const old = await batchWith(2);
    const young = await batchWith(2);
    const approved = await batchWith(2);
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    await db.batches.update(old.batch.id, { createdAt: twoDaysAgo });
    await db.batches.update(approved.batch.id, { createdAt: twoDaysAgo });
    await db.outbound.update(approved.drafts[0]!.id, {
      status: 'queued',
      sendAt: new Date(now.getTime() + 3_600_000).toISOString(),
    });
    await cleanStaleBatches(user.id, now);
    expect(await db.batches.get(old.batch.id)).toBeUndefined();
    expect((await db.outbound.bulkGet(old.drafts.map((d) => d.id))).map((d) => d!.status)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    expect(await db.batches.get(young.batch.id)).toBeDefined();
    expect(await db.batches.get(approved.batch.id)).toBeDefined();
    expect((await db.outbound.get(approved.drafts[1]!.id))!.status).toBe('draft');
  });
});
