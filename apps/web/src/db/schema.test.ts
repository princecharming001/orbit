import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { OrbitDB } from './schema';

const NAME = 'orbit-upgrade-test';

afterEach(async () => {
  await Dexie.delete(NAME);
});

describe('the browser database upgrade to version 8 (plan 24)', () => {
  it('moves the retired "Anything else?" into what the student is going for, after an aim already there', async () => {
    // a database as version 7 left it: goals with the free text
    const old = new Dexie(NAME);
    old.version(7).stores({ goals: 'userId' });
    await old.open();
    await old.table('goals').bulkPut([
      { userId: 'u1', cycleLabel: 'Summer 2027', targetFunctions: ['pm'], freeText: ' Small teams. ' },
      { userId: 'u2', cycleLabel: 'Summer 2027', targetFunctions: [], freeText: 'Mission first', aim: 'PM' },
      { userId: 'u3', cycleLabel: 'Summer 2027', targetFunctions: [], freeText: '   ' },
    ]);
    old.close();
    const db = new OrbitDB(NAME);
    await db.open();
    const rows = await db.goals.toArray();
    const by = new Map(rows.map((r) => [r.userId, r as unknown as Record<string, unknown>]));
    expect(by.get('u1')).toMatchObject({ aim: 'Small teams.', targetFunctions: ['pm'] });
    expect(by.get('u2')?.aim).toBe('PM\n\nMission first');
    expect(by.get('u3')?.aim).toBeUndefined();
    for (const r of rows) expect('freeText' in r).toBe(false);
    db.close();
  });
});

describe('the browser database upgrade to version 27 (indexes for the reads every page makes)', () => {
  it('keeps every row as it was and answers the new indexes', async () => {
    const old = new Dexie(NAME);
    old.version(26).stores({
      people:
        'id, userId, nameNormalized, primaryEmail, linkedinSlug, currentOrganizationId, strength, lastInteractionAt, *emails, *phones',
      suggestions: 'id, userId, status, kind, personId, chatId, dedupeKey, briefId, priorityScore',
      outbound: 'id, userId, personId, chatId, status, sentAt, suggestionId',
      notes: 'id, userId, occurredAt, chatId, matchStatus, [source+externalId]',
      threads: 'id, userId, externalThreadId, lastMessageAt, chatId',
      messages: 'id, userId, threadId, externalMessageId, sentAt, fromPersonId',
      chats: 'id, userId, personId, stage, threadId',
      events: 'id, userId, externalEventId, startAt, chatId, *attendeePersonIds',
    });
    await old.open();
    const rows = {
      people: { id: 'p1', userId: 'u1', displayName: 'Ana', emails: ['a@b.co'], tags: [], sources: [] },
      suggestions: { id: 's1', userId: 'u1', status: 'pending', personId: 'p1' },
      outbound: { id: 'o1', userId: 'u1', status: 'sent', sentAt: '2026-05-01T00:00:00Z', personId: 'p1' },
      // rows an older version or a bad import left without the field an index reads
      notes: { id: 'n1', userId: 'u1', personIds: ['p1', 'p2'] },
      threads: { id: 't1', userId: 'u1', participantPersonIds: null },
      messages: { id: 'm1', userId: 'u1', threadId: 't1', sentAt: '2026-05-01T00:00:00Z' },
      chats: { id: 'c1', userId: 'u1', stage: 'replied', personId: 'p1' },
      events: { id: 'e1', userId: 'u1', startAt: '2026-05-01T00:00:00Z', attendeePersonIds: ['p1'] },
    };
    for (const [t, r] of Object.entries(rows)) await old.table(t).add(r);
    old.close();
    const db = new OrbitDB(NAME);
    await db.open();
    for (const [t, r] of Object.entries(rows)) expect(await db.table(t).get(r.id)).toEqual(r);
    const count = (t: string, index: string, key: unknown) =>
      db
        .table(t)
        .where(index)
        .equals(key as string)
        .count();
    expect(await count('suggestions', '[userId+status]', ['u1', 'pending'])).toBe(1);
    expect(await count('outbound', '[userId+status]', ['u1', 'sent'])).toBe(1);
    expect(await count('outbound', '[userId+sentAt]', ['u1', '2026-05-01T00:00:00Z'])).toBe(1);
    expect(await count('notes', 'personIds', 'p2')).toBe(1);
    expect(await count('messages', '[threadId+sentAt]', ['t1', '2026-05-01T00:00:00Z'])).toBe(1);
    expect(await count('chats', '[userId+stage]', ['u1', 'replied'])).toBe(1);
    expect(await count('events', '[userId+startAt]', ['u1', '2026-05-01T00:00:00Z'])).toBe(1);
    expect(await count('people', 'emails', 'a@b.co')).toBe(1);
    db.close();
  });
});

describe('the browser database upgrade to version 29 (LinkedIn warm-ups are gone)', () => {
  it('moves what was warming up to To contact, drops its cards and its table, and leaves the rest', async () => {
    const old = new Dexie(NAME);
    old.version(28).stores({
      chats: 'id, userId, personId, stage, threadId, [userId+stage]',
      stageEvents: 'id, userId, chatId, status, createdAt',
      suggestions:
        'id, userId, status, kind, personId, chatId, dedupeKey, briefId, priorityScore, [userId+status]',
      targetPlans: 'id, userId, targetCompanyId, status',
      warmups: 'id, userId, personId, status',
      kv: 'key',
    });
    await old.open();
    const asked = '2026-12-20T10:00:00.000Z';
    await old.table('chats').bulkAdd([
      { id: 'c1', userId: 'u1', personId: 'p1', stage: 'warming', connectionRequestedAt: asked },
      { id: 'c2', userId: 'u1', personId: 'p2', stage: 'replied' },
    ]);
    await old.table('stageEvents').bulkAdd([
      { id: 'e1', userId: 'u1', chatId: 'c1', fromStage: 'identified', toStage: 'warming' },
      { id: 'e2', userId: 'u1', chatId: 'c2', fromStage: 'warming', toStage: 'outreach_sent' },
      { id: 'e3', userId: 'u1', chatId: 'c2', fromStage: 'outreach_sent', toStage: 'replied' },
    ]);
    await old.table('suggestions').bulkAdd([
      { id: 's1', userId: 'u1', status: 'pending', kind: 'warm_up_engage', personId: 'p1' },
      {
        id: 's2',
        userId: 'u1',
        status: 'pending',
        kind: 'new_outreach',
        personId: 'p2',
        reasonText: 'Orbit finished the warm-up. Send Sam your message.',
      },
    ]);
    const other = { draft: 'intro_request', route: { line: 'through Maya' } };
    await old.table('targetPlans').bulkAdd([
      {
        id: 't1',
        userId: 'u1',
        steps: [{ draft: 'warm_up', route: { line: 'on LinkedIn, a warm-up first' } }, other],
      },
      // a row with no steps at all must not stop the upgrade
      { id: 't2', userId: 'u1' },
    ]);
    // a press of Warm up cut off by a reload, and one of Connect: only the second still has something to finish
    await old.table('kv').bulkAdd([
      { key: 'pressed:u1:warmup:p1', value: { kind: 'warmup', id: 'warmup:p1', userId: 'u1' } },
      { key: 'pressed:u1:out1', value: { kind: 'connect', id: 'out1', userId: 'u1' } },
      { key: 'other', value: { kind: 'warmup' } },
    ]);
    await old.table('warmups').add({ id: 'w1', userId: 'u1', personId: 'p1', status: 'running' });
    old.close();
    const db = new OrbitDB(NAME);
    await db.open();
    // the request that is out is still on the chat
    expect(await db.chats.get('c1')).toMatchObject({ stage: 'identified', connectionRequestedAt: asked });
    expect((await db.chats.get('c2'))?.stage).toBe('replied');
    const moves = (await db.stageEvents.toArray()) as unknown as { fromStage: string; toStage: string }[];
    expect(moves.map((e) => [e.fromStage, e.toStage])).toEqual([
      ['identified', 'identified'],
      ['identified', 'outreach_sent'],
      ['outreach_sent', 'replied'],
    ]);
    expect((await db.suggestions.toArray()).map((s) => [s.id, s.reasonText])).toEqual([
      ['s2', 'Your first message is ready.'],
    ]);
    expect((await db.targetPlans.get('t1'))?.steps).toEqual([
      { draft: 'outreach', route: { line: 'on LinkedIn' } },
      other,
    ]);
    expect(await db.targetPlans.get('t2')).toEqual({ id: 't2', userId: 'u1' });
    expect((await db.kv.toArray()).map((r) => r.key).sort()).toEqual(['other', 'pressed:u1:out1']);
    expect(db.tables.map((t) => t.name)).not.toContain('warmups');
    expect([...db.backendDB().objectStoreNames]).not.toContain('warmups');
    db.close();
  });
});

describe('declaring the versions once (opening Orbit)', () => {
  type Inside = {
    _versions: { _cfg: { version: number; dbschema: unknown; contentUpgrade: unknown } }[];
    _dbSchema: unknown;
    _storeNames: string[];
  };
  const shape = (db: OrbitDB) => {
    const d = db as unknown as Inside;
    return JSON.parse(
      JSON.stringify({
        versions: d._versions.map((v) => ({
          version: v._cfg.version,
          schema: v._cfg.dbschema,
          upgrades: !!v._cfg.contentUpgrade,
        })),
        schema: d._dbSchema,
        stores: d._storeNames,
        tables: db.tables.map((t) => [t.name, t.schema]),
        verno: db.verno,
      }),
    );
  };

  it('leaves Dexie holding what it works out by itself, for every version', () => {
    OrbitDB.SLOW_SCHEMA = true;
    let slow: OrbitDB;
    try {
      slow = new OrbitDB(NAME);
    } finally {
      OrbitDB.SLOW_SCHEMA = false;
    }
    const fast = new OrbitDB(NAME);
    const want = shape(slow);
    expect(want.versions.length).toBeGreaterThan(20);
    // every version knows its tables: an upgrade from an old browser reads them
    for (const v of want.versions) expect(Object.keys(v.schema).length).toBeGreaterThan(0);
    expect(shape(fast)).toEqual(want);
    expect(fast.people.schema.indexes.map((i) => i.name)).toEqual(
      slow.people.schema.indexes.map((i) => i.name),
    );
  });

  it('works the tables out once for each version, not once more for every version declared', () => {
    let passes = 0;
    class Counted extends OrbitDB {
      constructor() {
        super(NAME);
      }
    }
    // counted on a database of its own: the constructor has run, so declare one more version and see what it costs
    const db = new Counted();
    const version = db.Version.prototype;
    const parse = version._parseStoresSpec;
    version._parseStoresSpec = function (...args: Parameters<typeof parse>) {
      passes++;
      return parse.apply(this, args);
    };
    const versions = (db as unknown as Inside)._versions.length;
    db.version(db.verno).stores({});
    // one pass for each version is what the constructor now pays in all (it paid this for every version declared)
    expect(passes).toBe(versions);
  });
});
