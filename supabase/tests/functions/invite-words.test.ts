/**
 * The words of a LinkedIn invite (_shared/friends/inviteWords.ts): written by the drafts writer from the conversation
 * the two have, in the student's way with that person, never a pitch, and never an answer to something that waits
 * between them. A fake model stands in; every conversation here is made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inviteProblems, inviteWords, plainInvite } from '../../functions/_shared/friends/inviteWords.ts';
import { makeServices } from '../../functions/_shared/services.ts';
import {
  addPerson,
  addThread,
  agentConfig,
  anthropic,
  api,
  DAY,
  fakeNet,
  iso,
  jsonRes,
  signedInUser,
  systemText,
  userText,
} from '../helpers/agents.ts';
import { freshDb, type TestDb } from '../helpers/pglite.ts';

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t.pg.close();
});

const LINK = 'https://orbit.test/friends/join/AbCdEf123XyZ';
type Msg = [days: number, who: 'in' | 'out', text: string];
const CASUAL: Msg[] = [
  [60, 'out', 'yo u going to the thing friday'],
  [60, 'in', 'yeah prob, u?'],
  [59, 'out', 'ya ill be there'],
  [40, 'out', 'how did the final go lol'],
  [40, 'in', 'brutal haha'],
  [39, 'out', 'same honestly'],
  [20, 'out', 'lets get food when ur back'],
  [19, 'in', 'for sure'],
  [18, 'out', 'bet lmk'],
  [2, 'in', 'can u do thursday at 6?'],
];
const said = (body: string) => ({
  subject: null,
  body,
  ask: { kind: 'none', text: '' },
  hooks: [],
});

async function setup(replies: string[], msgs: Msg[] = CASUAL) {
  let n = 0;
  const claude = anthropic(() => said(replies[Math.min(n++, replies.length - 1)]!));
  const s = makeServices(agentConfig(fakeNet(claude.answer)), { db: t.db });
  const { userId } = await signedInUser(t);
  const personId = await addPerson(t, userId, {
    name: 'Maya Lin',
    memberId: `ACo${Math.random()}`,
    score: 60,
  });
  if (msgs.length)
    await addThread(
      t,
      userId,
      personId,
      msgs.map(([d, direction, body]) => ({ direction, at: iso(d * DAY), body })),
      { provider: 'linkedin' },
    );
  return { s, claude, userId, personId, o: { userId, personId, first: 'Maya', link: LINK } };
}

describe('the words of an invite', () => {
  it('are written from their conversation and typed the way the student types to them, the link untouched', async () => {
    const { s, claude, o } = await setup([
      `Hey Maya, been using this thing called Orbit to keep track of people. Heres an invite if u want it ${LINK}`,
    ]);
    const r = await inviteWords(s, o);
    expect(r).toEqual({
      by: 'writer',
      text: `been using this thing called orbit to keep track of people. heres an invite if u want it ${LINK}`,
    });
    const u = userText(claude.requests[0]!);
    expect(u).toContain('how did the final go lol');
    expect(u).toMatch(/casing: all lower-case/);
    expect(u).toMatch(/Example 1, sent to Maya:/);
    const sys = systemText(claude.requests[0]!);
    expect(sys).toContain('It must not read as promotion');
    expect(sys).toContain(LINK);
  });

  it('do not turn into an answer to what the person is waiting on', async () => {
    const { s, claude, o } = await setup([`been using this thing called orbit, heres an invite ${LINK}`]);
    await inviteWords(s, o);
    const u = userText(claude.requests[0]!);
    // the question is in the conversation, but it is not something this message has to deal with
    expect(u).toContain('can u do thursday at 6?');
    expect(u.match(/<open>([\s\S]*?)<\/open>/)?.[1] ?? '').not.toContain('thursday');
    expect(systemText(claude.requests[0]!)).not.toContain('Answer what they said');
    expect(systemText(claude.requests[0]!)).toContain('Do not answer, accept, agree to or promise anything');
  });

  it('that sound like an ad are written again, and after a second one the plain line goes', async () => {
    const pitch = `Orbit is a powerful platform that helps you grow your network, sign up here ${LINK}`;
    const again = await setup([pitch, `using this thing called orbit, heres an invite ${LINK}`]);
    expect(await inviteWords(again.s, again.o)).toMatchObject({ by: 'writer' });
    expect(userText(again.claude.requests[1]!)).toContain('sounds like an ad');
    const never = await setup([pitch]);
    const r = await inviteWords(never.s, never.o);
    expect(never.claude.requests).toHaveLength(2);
    expect(r.by).toBe('plain');
    // the plain line is in the student's casing too, with no greeting they never use
    expect(r.text).toBe(
      `i've been using this thing called orbit to keep track of people i know. figured i'd send you an invite: ${LINK}`,
    );
  });

  it('are the plain line when the writer is slow or gone, and for someone never written to', async () => {
    const { s, o } = await setup(['unused'], []);
    expect(await inviteWords(s, { ...o, timeoutMs: 0 })).toEqual({
      by: 'plain',
      text: plainInvite('Maya', LINK),
    });
    const off = makeServices(agentConfig(fakeNet(), {}), { db: t.db });
    expect(await inviteWords(off, o)).toEqual({ by: 'plain', text: plainInvite('Maya', LINK) });
  });

  it('carry this invite’s link once and no other', () => {
    const ok = `trying this thing called orbit, invite here ${LINK}`;
    expect(inviteProblems(ok, LINK)).toEqual([]);
    expect(inviteProblems(plainInvite('Maya', LINK), LINK)).toEqual([]);
    for (const bad of [
      `${ok} ${LINK}`,
      `${ok} https://example.com`,
      `${ok}.`,
      'trying this thing called orbit',
      `trying this thing ${LINK}`,
      `orbit ${'very '.repeat(50)} ${LINK}`,
    ])
      expect(inviteProblems(bad, LINK), bad).not.toEqual([]);
  });

  it('go out through the invite button, with the link that opens the invite', async () => {
    let sent = '';
    const claude = anthropic(() => {
      const link = systemText(claude.requests.at(-1)!).match(
        /https?:\/\/\S+\/friends\/join\/[A-Za-z0-9]+/,
      )![0];
      return said(`Hey Maya, been using this thing called Orbit, heres an invite ${link}`);
    });
    const net = fakeNet((c) => {
      if (c.url.endsWith('/api/v1/chats')) {
        sent = (c.body as { text: string }).text;
        return jsonRes(201, { chat_id: 'chat-1', message_id: 'msg-1' });
      }
      return claude.answer(c);
    });
    const me = await signedInUser(t);
    const personId = await addPerson(t, me.userId, { name: 'Maya Lin', memberId: 'ACoInviteMaya' });
    await t.db.sql`insert into orbit.integration_accounts (user_id, provider, external_account_id, status)
      values (${me.userId}::uuid, 'linkedin', 'acc-words', 'active')`;
    const inv = await api(t, net)<{ status: string; link: string }>('/friends/invite', me.token, {
      personId,
    });
    expect(inv.body.status).toBe('linkedin');
    expect(sent.toLowerCase()).toMatch(/^hey maya, been using this thing called orbit, heres an invite/);
    expect(sent.endsWith(inv.body.link)).toBe(true);
  });
});
