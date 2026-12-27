/**
 * Going past the safe daily amount is only ever the student's press on an outreach (docs/plan/47 §8): no chat tool
 * can ask for it, nothing that runs in the background passes it, and a message with a time never takes it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inputJsonSchema, tools } from '../chat/registry';
import { db, wipeDatabase } from '../db/schema';
import { demoSend, setConnectorsMockForTests } from '../integrations/connectorsMock';
import { leaveFakeApi, signInToFakeApi } from '../test/account';
import { addChat, addDraft, addPeople, makeBatch, student } from '../test/outreachWorld';
import { draftForBatch } from './batch';
import { wantedFrom } from './outreachGroups';
import { sendOutreach } from './outreachSend';
import { approveAndSend, sendDueQueued } from './send';
import { pullNow, refreshSyncStatus } from './serverSync';

const SRC = join(__dirname, '..');
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );

describe('past the safe amount', () => {
  it('is in no chat tool', () => {
    expect(tools.length).toBeGreaterThan(50);
    for (const t of tools) expect(JSON.stringify(inputJsonSchema(t)), t.name).not.toMatch(/pastSafe/i);
  });

  it('is known only to the press and the sends it calls', () => {
    const using = sources(SRC)
      .filter((f) => readFileSync(f, 'utf8').includes('pastSafe'))
      .map((f) => f.slice(SRC.length + 1))
      .sort();
    expect(using).toEqual([
      // the card's own press
      'chat/ui/cards/outreach/work.ts',
      'engine/batch.ts',
      'engine/blankRequest.ts',
      'engine/invitesRoom.ts',
      'engine/outreachSend.ts',
      'engine/send.ts',
      // the press on the page an assistant links to: its own "Send 3 more anyway", after the student was told
      'integrations/orbitApi.ts',
      'pages/ConnectSend.tsx',
    ]);
    const send = readFileSync(join(SRC, 'engine/send.ts'), 'utf8');
    const from = send.indexOf('export async function sendDueQueued');
    expect(from).toBeGreaterThan(0);
    expect(send.slice(from, send.indexOf('\nexport ', from + 10))).not.toContain('pastSafe');
  });
});

describe('a message with a time', () => {
  beforeEach(async () => {
    await wipeDatabase();
    setConnectorsMockForTests(true);
    demoSend.direct = true;
    await db.users.put(student);
    return () => {
      setConnectorsMockForTests(undefined);
      demoSend.direct = false;
    };
  });

  it('never goes past the safe amount', async () => {
    const [p] = await addPeople(['Ana One']);
    const d = await addDraft(await makeBatch('email', [{ name: 'A', people: [p!] }]), p!.id);
    const at = new Date(Date.now() + 86_400_000);
    expect(
      await approveAndSend(student, d.id, d.bodyDraft, d.subject, new Date(), {
        scheduleAt: at,
        pickedTime: true,
        pastSafe: true,
      }),
    ).toMatchObject({ ok: false });
    expect((await db.outbound.get(d.id))!.status).toBe('draft');
  });

  it('is held back when they wrote after it was scheduled', async () => {
    const people = await addPeople(['Ana One', 'Bo Two']);
    const b = await makeBatch('email', [{ name: 'A', people }]);
    const at = new Date(Date.now() + 86_400_000);
    for (const p of people) {
      await addChat(p.id);
      const d = await addDraft(b, p.id);
      const r = await approveAndSend(student, d.id, d.bodyDraft, d.subject, new Date(), {
        scheduleAt: at,
        pickedTime: true,
      });
      expect(r).toMatchObject({ ok: true });
    }
    await db.chats.update(`c_${people[0]!.id}`, {
      lastInboundAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await sendDueQueued(student, new Date(at.getTime() + 60_000));
    const [ana, bo] = await db.outbound.bulkGet((await db.batches.get(b.id))!.draftIds);
    expect(ana).toMatchObject({ status: 'draft' });
    expect(ana!.error).toContain('wrote back since');
    expect(bo!.status).toBe('sent');
  });
});

describe('with an account', () => {
  afterEach(leaveFakeApi);

  it.each([undefined, true])('tells the server only when the press said so (%s)', async (pastSafe) => {
    await wipeDatabase();
    const { api, user } = await signInToFakeApi();
    api.state.status.google.scopes = ['https://www.googleapis.com/auth/gmail.send'];
    api.state.linkedin.status = 'active';
    await refreshSyncStatus();
    const person = {
      id: crypto.randomUUID(),
      userId: user.id,
      displayName: 'Ana One',
      primaryEmail: 'ana@acme.com',
      linkedinUrl: 'https://www.linkedin.com/in/ana-one',
      sources: ['manual'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    api.state.pages.push({ changes: { people: [person] } });
    await pullNow(user.id);
    const ana = (await db.people.get(person.id))!;
    for (const [channel, route] of [
      ['email', '/drafts/approve'],
      ['linkedin', '/source/connect'],
    ] as const) {
      const b = await makeBatch(channel, [{ name: 'A', people: [ana] }]);
      await db.batches.update(b.id, { userId: user.id });
      const { draft } = await draftForBatch(
        user,
        ana.id,
        new Date(),
        channel === 'email' ? 'gmail' : channel,
        {
          outreach: true,
        },
      );
      await db.batches.update(b.id, {
        draftIds: [draft!.id],
        wroteFrom: { [draft!.id]: wantedFrom(b, b.groups![0]!, ana.id) },
      });
      const r = await sendOutreach(b.id, { personIds: [ana.id], pastSafe });
      expect(r.failed, channel).toEqual([]);
      expect([...r.sent, ...r.requested]).toEqual([ana.id]);
      const sent = api.calls.filter((c) => c.route === route);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body.pastSafe).toBe(pastSafe);
      // the next one starts with nothing sent
      await db.outbound.clear();
      await db.chats.clear();
    }
  });
});
