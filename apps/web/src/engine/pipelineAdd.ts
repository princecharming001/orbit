/**
 * Put someone on the student's pipeline at "To contact" (a chat at `identified`), the way Add a person, a LinkedIn
 * search pick and the chat all do it. Someone already on it keeps their card and its stage; only an archived chat is
 * left behind for a new one.
 */
import type { Channel, CoffeeChat, User } from '@orbit/core';
import { newId } from '@orbit/core';
import { db } from '../db/schema';
import { allowDetection } from './notNetworking';

export async function addToPipeline(
  user: Pick<User, 'id'>,
  personId: string,
  opts: { source?: CoffeeChat['source']; channel?: Channel; reason?: string; now?: Date } = {},
): Promise<{ chat: CoffeeChat; added: boolean } | undefined> {
  const person = await db.people.get(personId);
  if (!person || person.userId !== user.id) return undefined;
  const open = await db.chats
    .where('personId')
    .equals(personId)
    .filter((c) => c.stage !== 'archived')
    .first();
  if (open) return { chat: open, added: false };
  const at = (opts.now ?? new Date()).toISOString();
  const channel: Channel =
    opts.channel ?? (person.primaryEmail ? 'gmail' : person.linkedinUrl ? 'linkedin' : 'gmail');
  const chat: CoffeeChat = {
    id: newId('c'),
    userId: user.id,
    personId,
    organizationId: person.currentOrganizationId,
    stage: 'identified',
    stageEnteredAt: at,
    source: opts.source ?? 'manual',
    goalTags: [],
    outreachChannel: channel,
    bumpCount: 0,
    priority: 2,
    createdAt: at,
    updatedAt: at,
  };
  // taken off the pipeline before: adding them again is the student's word, so their chats are read again
  await allowDetection(user.id, personId);
  await db.chats.add(chat);
  await db.stageEvents.add({
    id: newId('se'),
    userId: user.id,
    chatId: chat.id,
    toStage: 'identified',
    status: 'applied',
    actor: 'user',
    reason: opts.reason ?? 'user:added',
    createdAt: at,
    decidedAt: at,
  });
  return { chat, added: true };
}

/**
 * Undo for cards just put on the pipeline: each one still at To contact, with nothing sent from it, goes, with its
 * stage history. A card that moved on or has a message out stays. Returns how many went.
 */
export async function removeFromPipeline(chatIds: string[]): Promise<number> {
  let n = 0;
  for (const id of chatIds) {
    const chat = await db.chats.get(id);
    if (!chat || chat.stage !== 'identified') continue;
    const out = await db.outbound
      .where('chatId')
      .equals(id)
      .filter((o) => o.status !== 'draft' && o.status !== 'cancelled')
      .count();
    if (out) continue;
    await db.transaction('rw', db.chats, db.stageEvents, async () => {
      await db.stageEvents.where('chatId').equals(id).delete();
      await db.chats.delete(id);
    });
    n++;
  }
  return n;
}

/**
 * Undo for an add made a moment ago (Add a person, Save in Discover): the pipeline card it opened goes, when nothing
 * has happened on it yet, and someone who was not in Orbit before the add is taken out again with what the add
 * worked out about them (where they work, who they connect to). Someone with anything of the student's on them
 * already (a draft, a chat, a note, a message) is only hidden, never deleted. Someone who was in Orbit before the
 * add stays as they were.
 */
export async function undoAdd(
  user: Pick<User, 'id'>,
  added: { personId: string; chatId?: string; created?: boolean },
  now = new Date(),
): Promise<void> {
  if (added.chatId) {
    const chat = await db.chats.get(added.chatId);
    // only the untouched card: one already written from or moved is the student's work
    if (
      chat &&
      chat.userId === user.id &&
      chat.stage === 'identified' &&
      !chat.firstOutreachAt &&
      !chat.warmUp
    ) {
      const events = await db.stageEvents.where('chatId').equals(chat.id).primaryKeys();
      await db.stageEvents.bulkDelete(events);
      await db.chats.delete(chat.id);
    }
  }
  if (!added.created) return;
  const id = added.personId;
  const person = await db.people.get(id);
  if (!person || person.userId !== user.id) return;
  const count = (table: 'chats' | 'outbound' | 'touchpoints' | 'actionItems') =>
    db[table].where('personId').equals(id).count();
  const theirs =
    (await count('chats')) +
    (await count('outbound')) +
    (await count('touchpoints')) +
    (await count('actionItems')) +
    (await db.notes.filter((n) => n.personIds.includes(id)).count());
  if (theirs > 0) {
    await db.people.update(id, { hiddenAt: now.toISOString() });
    return;
  }
  // nothing of the student's is on them: every row the add derived for them goes with the person
  for (const t of db.tables) {
    if (t.name === 'people') continue;
    const byPerson =
      t.schema.primKey.name === 'personId' || t.schema.indexes.some((i) => i.name === 'personId');
    if (byPerson) await t.where('personId').equals(id).delete();
  }
  await db.edges.where('personAId').equals(id).delete();
  await db.edges.where('personBId').equals(id).delete();
  await db.merges.filter((m) => m.personAId === id || m.personBId === id).delete();
  await db.people.delete(id);
}

const UUID_IN_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/** A row's id without the prefix this browser gives the rows it makes: `c_<uuid>` and `<uuid>` are one row. */
const sameRowKey = (id: string) => UUID_IN_ID.exec(id)?.[1]?.toLowerCase() ?? id;

/**
 * The cards the board draws: one for each person. A person has one open card at a time (addToPipeline), so a second
 * open chat for them is a double (the same card stored twice, or two made in a race), and the board shows the one
 * touched last. Closed chats are history and all stay, except the same chat stored twice.
 */
export function oneCardEach<T extends Pick<CoffeeChat, 'id' | 'personId' | 'stage' | 'updatedAt'>>(
  chats: T[],
): T[] {
  const newest = (a: T, b: T) => ((b.updatedAt ?? '') > (a.updatedAt ?? '') ? b : a);
  const open = new Map<string, T>();
  const closed = new Map<string, T>();
  for (const c of chats) {
    const isClosed = c.stage === 'archived';
    const key = isClosed ? sameRowKey(c.id) : sameRowKey(c.personId);
    const into = isClosed ? closed : open;
    const had = into.get(key);
    into.set(key, had ? newest(had, c) : c);
  }
  const kept = new Set([...open.values(), ...closed.values()]);
  return chats.filter((c) => kept.has(c));
}
