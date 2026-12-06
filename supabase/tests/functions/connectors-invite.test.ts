/**
 * orbit-connectors /send for a connection request (the browser's live LinkedIn, no Orbit account): a request with no
 * text is a request with no note, and a refused request says why in `reason`, so the draft card can offer "Send a
 * request without a note" (note_limit), say a request is already out (already_invited), or say the weekly limit is
 * reached (invite_limit). Unipile is a fake fetch: nothing here reaches LinkedIn.
 */
import { describe, expect, it } from 'vitest';
import { type ConnectorDeps, unipileSend } from '../../functions/orbit-connectors/connectors.ts';

const BASE = 'https://unipile.test';
const deps = { unipileBase: BASE, unipileKey: 'unipile-placeholder' } as ConnectorDeps;

function fake(status: number, body: unknown) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const doFetch = (async (url: string, init?: RequestInit) => {
    // a message is sent as a form, a request as JSON
    const sent = init?.body;
    calls.push({
      url,
      body: sent instanceof FormData ? Object.fromEntries(sent.entries()) : JSON.parse(String(sent ?? '{}')),
    });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, doFetch };
}

describe('unipileSend: connection requests', () => {
  it('a request with no text goes with no note at all', async () => {
    const f = fake(201, { invitation_id: 'inv-9' });
    const r = await unipileSend(deps, { accountId: 'acc', memberId: 'ACoAAJane', invite: true }, f.doFetch);
    expect(r).toMatchObject({ ok: true, invited: true, messageId: 'inv-9' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`${BASE}/api/v1/users/invite`);
    expect(f.calls[0]!.body).toEqual({ account_id: 'acc', provider_id: 'ACoAAJane' });
  });

  it('a plain message still needs words', async () => {
    const f = fake(201, {});
    const r = await unipileSend(deps, { accountId: 'acc', memberId: 'ACoAAJane' }, f.doFetch);
    expect(r).toMatchObject({ ok: false, reason: 'bad_request' });
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    [
      'a note over the limit',
      'Hi Jane',
      { type: 'errors/cannot_resend_yet', detail: 'Resend not possible yet' },
      'note_limit',
    ],
    [
      'a request with no note over the limit',
      '',
      { type: 'errors/cannot_resend_yet', detail: 'Resend not possible yet' },
      'invite_limit',
    ],
    [
      'a request already waiting',
      'Hi Jane',
      { type: 'errors/already_invited_recently', detail: 'Should not be reinvited so soon' },
      'already_invited',
    ],
    [
      'anything else',
      'Hi Jane',
      { type: 'errors/invalid_recipient', detail: 'Recipient cannot be invited' },
      'refused',
    ],
  ])('%s is refused as %s', async (_what, text, body, reason) => {
    const f = fake(422, body);
    const r = await unipileSend(
      deps,
      { accountId: 'acc', memberId: 'ACoAAJane', invite: true, text },
      f.doFetch,
    );
    expect(r).toMatchObject({ ok: false, reason });
    expect(f.calls).toHaveLength(1);
  });
});

describe('unipileSend: a message into the conversation already open with them', () => {
  const LONG = 'x'.repeat(640);

  it('goes into that chat, with no profile lookup and no request, however long it is', async () => {
    const f = fake(201, { message_id: 'msg-7' });
    const r = await unipileSend(
      deps,
      { accountId: 'acc', slug: 'robert-bell', chatId: 'chat-robert', text: LONG },
      f.doFetch,
    );
    expect(r).toEqual({ ok: true, invited: false, chatId: 'chat-robert', messageId: 'msg-7' });
    expect(f.calls).toEqual([
      { url: `${BASE}/api/v1/chats/chat-robert/messages`, body: { account_id: 'acc', text: LONG } },
    ]);
  });

  it('a refusal there is said as it is: never turned into a connection request', async () => {
    const f = fake(422, { type: 'errors/invalid_recipient', detail: 'Recipient cannot be reached' });
    const r = await unipileSend(
      deps,
      { accountId: 'acc', memberId: 'ACoAARobert', chatId: 'chat-robert', text: 'Hi Robert' },
      f.doFetch,
    );
    expect(r).toMatchObject({ ok: false, reason: 'refused' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls.some((c) => c.url.endsWith('/users/invite'))).toBe(false);
  });

  it('a chat LinkedIn no longer has: a new chat with them, still a message and never a request', async () => {
    const urls: string[] = [];
    const doFetch = (async (url: string) => {
      urls.push(url);
      return url.endsWith('/messages')
        ? new Response(JSON.stringify({ type: 'errors/resource_not_found' }), { status: 404 })
        : new Response(JSON.stringify({ chat_id: 'chat-new', message_id: 'msg-8' }), { status: 201 });
    }) as typeof fetch;
    const r = await unipileSend(
      deps,
      { accountId: 'acc', memberId: 'ACoAARobert', chatId: 'chat-gone', text: 'Hi Robert' },
      doFetch,
    );
    expect(r).toMatchObject({ ok: true, invited: false, chatId: 'chat-new', messageId: 'msg-8' });
    expect(urls).toEqual([`${BASE}/api/v1/chats/chat-gone/messages`, `${BASE}/api/v1/chats`]);
  });

  it('a request ignores the chat: Connect is still Connect', async () => {
    const f = fake(201, { invitation_id: 'inv-1' });
    const r = await unipileSend(
      deps,
      { accountId: 'acc', memberId: 'ACoAAJane', chatId: 'chat-jane', invite: true, text: 'Hi Jane' },
      f.doFetch,
    );
    expect(r).toMatchObject({ ok: true, invited: true });
    expect(f.calls.map((c) => c.url)).toEqual([`${BASE}/api/v1/users/invite`]);
  });
});
