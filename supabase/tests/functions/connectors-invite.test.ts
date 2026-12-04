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
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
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
