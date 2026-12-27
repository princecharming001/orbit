import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANA_USER_ID,
  createFakeOrbitApi,
  FAKE_API_BASE,
  type FakeOrbitApi,
  withFriend,
} from '../test/fakeOrbitApi';
import { onMembershipRequired } from './membershipRequired';
import {
  accountUser,
  callApi,
  clearSession,
  completeSignIn,
  googleSignInUrl,
  isAccountMode,
  isSignedIn,
  loadSession,
  parseAuthFragment,
  REFRESH_BEFORE_MS,
  refreshSession,
  resetSessionForTests,
  sessionTokensForTests,
  setOrbitApiBaseForTests,
  setOrbitApiFetchForTests,
  signInErrorText,
  signOutAccount,
} from './orbitApi';

let api: FakeOrbitApi;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T14:00:00Z'));
  api = createFakeOrbitApi();
  setOrbitApiBaseForTests(api.base);
  setOrbitApiFetchForTests(api.fetch);
  resetSessionForTests();
  await clearSession();
});

afterEach(async () => {
  await clearSession();
  resetSessionForTests();
  setOrbitApiFetchForTests(undefined);
  setOrbitApiBaseForTests(undefined);
  vi.useRealTimers();
});

/** Move the browser's clock and the server's together. */
function tick(ms: number) {
  vi.setSystemTime(new Date(Date.now() + ms));
  api.advance(ms);
}

describe('account mode switch', () => {
  it('is off without VITE_ORBIT_API, and every call says so without a request', async () => {
    setOrbitApiBaseForTests(null);
    expect(isAccountMode()).toBe(false);
    const r = await callApi('/goals/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'off' });
    expect(api.calls).toHaveLength(0);
    expect(googleSignInUrl()).toBeUndefined();
  });

  it('builds the sign-in address with the app as the place to come back to', () => {
    expect(googleSignInUrl('https://app.test/orbit')).toBe(
      `${FAKE_API_BASE}/auth/google/start?redirect=${encodeURIComponent('https://app.test/orbit')}`,
    );
  });

  it('a signed-out call never reaches the server and says to sign in', async () => {
    const r = await callApi('/goals/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'signed_out' });
    expect(r.ok ? '' : r.message).toMatch(/Sign in with Google/);
    expect(api.calls).toHaveLength(0);
  });
});

describe('sign-in', () => {
  it('reads #code and #error from /auth/done', () => {
    expect(parseAuthFragment('#code=abc')).toEqual({ code: 'abc' });
    expect(parseAuthFragment('#error=access_denied')).toEqual({ error: 'access_denied' });
    expect(parseAuthFragment('')).toEqual({ error: 'no_code' });
  });

  it('trades the code for a session, keeps the refresh token and the user', async () => {
    const r = await completeSignIn(`#code=${api.code}`);
    expect(r.ok).toBe(true);
    expect(isSignedIn()).toBe(true);
    expect(accountUser()?.email).toBe('maya@cornell.edu');
    expect(api.calls[0]).toMatchObject({ route: '/auth/session', body: { code: api.code } });
    // a fresh tab (memory gone) finds the stored refresh token and the user
    resetSessionForTests();
    expect(isSignedIn()).toBe(false);
    await loadSession();
    expect(isSignedIn()).toBe(true);
    expect(sessionTokensForTests().accessToken).toBeUndefined();
    expect(accountUser()?.id).toBe(api.state.user.id);
  });

  it('explains errors in plain words: access_denied says invite-only, an expired code says sign in again', async () => {
    const denied = await completeSignIn('#error=access_denied');
    expect(denied).toMatchObject({ ok: false, error: 'access_denied' });
    expect(denied.ok ? '' : denied.message).toMatch(/invite-only/);
    // there is no way in without an account, so none is offered
    for (const code of ['access_denied', 'account_deleted', 'unconfigured'])
      expect(signInErrorText(code)).not.toMatch(/without Google/);
    const expired = await completeSignIn('#code=stale');
    expect(expired).toMatchObject({ ok: false, error: 'expired' });
    expect(isSignedIn()).toBe(false);
    for (const code of ['invalid_state', 'email_unverified', 'sign_in_failed', 'unconfigured', 'whatever'])
      expect(signInErrorText(code)).not.toMatch(/_/);
  });

  it('sign-out revokes the session on the server and forgets it here', async () => {
    await completeSignIn(`#code=${api.code}`);
    await signOutAccount();
    expect(api.routes()).toContain('/auth/logout');
    expect(isSignedIn()).toBe(false);
    resetSessionForTests();
    await loadSession();
    expect(isSignedIn()).toBe(false);
  });
});

describe('calls with the session', () => {
  beforeEach(async () => {
    await completeSignIn(`#code=${api.code}`);
    api.calls.length = 0;
  });

  it('sends the access token as a Bearer and returns the typed body', async () => {
    const r = await callApi('/goals/list', {});
    expect(r).toEqual({ ok: true, value: { goals: [] } });
    expect(api.calls[0]?.auth).toMatch(/^Bearer at_/);
  });

  it('refreshes five minutes before the token expires, and the refresh token rotates', async () => {
    const before = sessionTokensForTests();
    tick(60 * 60_000 - REFRESH_BEFORE_MS + 1000);
    const r = await callApi('/goals/list', {});
    expect(r.ok).toBe(true);
    expect(api.routes()).toEqual(['/auth/refresh', '/goals/list']);
    const after = sessionTokensForTests();
    expect(after.accessToken).not.toBe(before.accessToken);
    expect(after.refreshToken).not.toBe(before.refreshToken);
  });

  it('does not refresh while the token is fresh', async () => {
    tick(30 * 60_000);
    await callApi('/goals/list', {});
    expect(api.routes()).toEqual(['/goals/list']);
  });

  it('retries once after a 401, with a refreshed token', async () => {
    // the server forgets the access token (a restart, a rotated secret): 401, refresh, retry
    api.state.access.clear();
    const r = await callApi('/memory/list', {});
    expect(r).toEqual({ ok: true, value: { memories: [] } });
    expect(api.routes()).toEqual(['/memory/list', '/auth/refresh', '/memory/list']);
  });

  it('a refresh that is refused ends the session in plain words', async () => {
    api.state.access.clear();
    api.state.refresh = undefined;
    const r = await callApi('/memory/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'signed_out' });
    expect(r.ok ? '' : r.message).toMatch(/Sign in with Google again/);
    expect(isSignedIn()).toBe(false);
  });

  it('maps a 503 unconfigured answer to a typed result, with what is missing', async () => {
    api.state.unconfigured.add('/research/person');
    const r = await callApi('/research/person', { personId: 'p1' });
    expect(r).toMatchObject({ ok: false, reason: 'unconfigured', missing: ['EXA_API_KEY'] });
    expect(r.ok ? '' : r.message).not.toMatch(/_|unconfigured/);
  });

  it('turns other refusals into plain words, never codes', async () => {
    const r = await callApi('/goals/archive', { id: 'nope' });
    expect(r).toMatchObject({ ok: false, reason: 'error', status: 404, code: 'not_found' });
    expect(r.ok ? '' : r.message).toBe('No such goal.');
    const fail = await callApi('/account/delete', { confirm: 'nope' as 'DELETE' });
    expect(fail.ok ? '' : fail.message).not.toMatch(/[{}_]/);
  });

  it('a paid feature refused for want of a membership (402) says so plainly and asks for the pay step', async () => {
    const real = api.fetch;
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/drafts/compose'))
        return new Response(
          JSON.stringify({
            error: {
              code: 'membership_required',
              message: 'Orbit needs a membership to do this. Become a member to keep going.',
            },
          }),
          { status: 402, headers: { 'content-type': 'application/json' } },
        );
      return real(input, init);
    });
    const heard = vi.fn();
    const stop = onMembershipRequired(heard);
    const r = await callApi('/drafts/compose', { personId: 'p1' } as never);
    stop();
    expect(r).toMatchObject({ ok: false, reason: 'error', status: 402, code: 'membership_required' });
    expect(r.ok ? '' : r.message).toBe('Orbit needs a membership to do this. Become a member to keep going.');
    expect(heard).toHaveBeenCalledTimes(1);
    // the session is kept: this is not a sign-in problem
    expect(isSignedIn()).toBe(true);
    // a free route still answers, and says nothing about membership
    expect((await callApi('/goals/list', {})).ok).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('says the server cannot be reached when the network fails', async () => {
    setOrbitApiFetchForTests(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await callApi('/goals/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'network' });
  });

  it('a 401 followed by a refresh the network drops is a failed request, never "session ended"', async () => {
    // the server forgot the access token, and the wifi goes before the refresh gets through
    api.state.access.clear();
    const real = api.fetch;
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/auth/refresh')) throw new TypeError('Failed to fetch');
      return real(input, init);
    });
    const r = await callApi('/memory/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'network' });
    expect(r.ok ? '' : r.message).not.toMatch(/session ended|Sign in/i);
    // the session is kept, here and in the stored copy
    expect(isSignedIn()).toBe(true);
    expect(sessionTokensForTests().refreshToken).toBeTruthy();
    // the connection is back: the same session carries on, with no new sign-in
    setOrbitApiFetchForTests(api.fetch);
    expect(await callApi('/memory/list', {})).toEqual({ ok: true, value: { memories: [] } });
  });

  it('a refresh the server answers with a fault keeps the session too', async () => {
    api.state.access.clear();
    const real = api.fetch;
    setOrbitApiFetchForTests(async (input, init) => {
      if (String(input).endsWith('/auth/refresh'))
        return new Response(
          JSON.stringify({ error: { code: 'internal', message: 'something went wrong' } }),
          {
            status: 500,
            headers: { 'content-type': 'application/json' },
          },
        );
      return real(input, init);
    });
    const r = await callApi('/memory/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'network' });
    expect(isSignedIn()).toBe(true);
  });

  it("a fault on the server carries the request's reference, so whoever is asked can find it", async () => {
    const fault = (headers: Record<string, string>) =>
      setOrbitApiFetchForTests(
        async () =>
          new Response(JSON.stringify({ error: { code: 'internal', message: 'something went wrong' } }), {
            status: 500,
            headers: { 'content-type': 'application/json', ...headers },
          }),
      );
    fault({ 'x-request-id': '3f9c2d1e-aaaa-4bbb-8ccc-0123456789ab' });
    const r = await callApi('/goals/list', {});
    expect(r).toMatchObject({ ok: false, reason: 'error', status: 500, reference: '3f9c2d1e' });
    expect(r.ok ? '' : r.message).toBe('Something went wrong. Reference 3f9c2d1e.');
    // no id from the server: the words stand alone
    fault({});
    const plain = await callApi('/goals/list', {});
    expect(plain.ok ? '' : plain.message).toBe('Something went wrong.');
    expect(plain.ok ? '' : plain.reference).toBeUndefined();
    // an id that is not a sane token is never shown
    fault({ 'x-request-id': '<script>alert(1)</script>' });
    const odd = await callApi('/goals/list', {});
    expect(odd.ok ? '' : odd.message).toBe('Something went wrong.');
  });

  it('a refusal that says what is wrong in plain words needs no reference', async () => {
    const real = api.fetch;
    setOrbitApiFetchForTests(async (input, init) => {
      const res = await real(input, init);
      const headers = new Headers(res.headers);
      headers.set('x-request-id', '3f9c2d1e-aaaa-4bbb-8ccc-0123456789ab');
      return new Response(res.body, { status: res.status, headers });
    });
    const r = await callApi('/goals/archive', { id: 'nope' });
    expect(r.ok ? '' : r.message).toBe('No such goal.');
  });
});

describe('a press whose page goes away right after', () => {
  /** which calls asked the browser to finish them without the page */
  const watch = () => {
    const seen: [string, boolean][] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let hold = false;
    setOrbitApiFetchForTests(async (input, init) => {
      seen.push([String(input).replace(api.base, ''), init?.keepalive === true]);
      if (hold) await gate;
      return api.fetch(input, init);
    });
    return { seen, open, hold: () => (hold = true) };
  };

  it('a small change outlives the page; a read, a stream and the session do not', async () => {
    await completeSignIn(`#code=${api.code}`);
    const { seen } = watch();
    await callApi('/drafts/cancel', { draftId: 'd1' });
    await callApi('/goals/list', {});
    await callApi('/sync/pull', {});
    await callApi(
      '/drafts/compose',
      { personId: 'p', kind: 'outreach', channel: 'gmail' },
      {
        onStream: async () => ({ ok: false, reason: 'error', message: '' }),
      },
    );
    await refreshSession({ force: true });
    expect(seen).toEqual([
      ['/drafts/cancel', true],
      ['/goals/list', false],
      ['/sync/pull', false],
      ['/drafts/compose', false],
      ['/auth/refresh', false],
    ]);
  });

  it('stays under what a browser takes, and sends the rest the plain way, each once', async () => {
    await completeSignIn(`#code=${api.code}`);
    const { seen, open, hold } = watch();
    hold();
    const words = (n: number) => ({ draftId: 'd1', body: 'x'.repeat(n) });
    const all = [40_000, 20_000, 20_000, 1_000].map((n) => callApi('/drafts/approve', words(n)));
    await vi.waitFor(() => expect(seen).toHaveLength(4));
    expect(seen.map(([, k]) => k)).toEqual([false, true, false, true]);
    open();
    await Promise.all(all);
    // the room is given back
    await callApi('/drafts/approve', words(20_000));
    expect(seen.map(([, k]) => k)).toEqual([false, true, false, true, true]);
  });

  it('a lost connection is never answered by asking again', async () => {
    await completeSignIn(`#code=${api.code}`);
    let n = 0;
    setOrbitApiFetchForTests(async () => {
      n++;
      throw new TypeError('Failed to fetch');
    });
    expect(await callApi('/comments/act', { postId: 'p1', action: 'dm' } as never)).toMatchObject({
      ok: false,
      reason: 'network',
    });
    expect(n).toBe(1);
  });
});

describe('the opening (plan 56)', () => {
  const alone = () => api.calls.filter((c) => !c.opening).map((c) => c.route);
  beforeEach(async () => {
    await completeSignIn(`#code=${api.code}`);
    api.calls.length = 0;
  });

  it('answers everything the app asks as it opens with one request, whoever asks first', async () => {
    const [me, status] = await Promise.all([callApi('/auth/me', {}), callApi('/sync/status', {})]);
    const rest = await Promise.all([
      callApi('/notify/status', {}),
      callApi('/replies/list', {}),
      callApi('/linkedin/status', {}),
      callApi('/zoom/status', {}),
      callApi('/meet/status', {}),
    ]);
    for (const r of [me, status, ...rest]) expect(r.ok).toBe(true);
    expect(me.ok && me.value.user.id).toBe(api.state.user.id);
    expect(api.state.opens).toBe(1);
    expect(alone()).toEqual([]);
  });

  it('gives each answer once, and none that is out of date', async () => {
    await callApi('/auth/me', {});
    await callApi('/auth/me', {});
    expect(alone()).toEqual(['/auth/me']);
    // what changed since is not a question for an old answer
    tick(6_000);
    await callApi('/sync/status', {});
    expect(alone()).toEqual(['/auth/me', '/sync/status']);
    tick(30_000);
    await callApi('/replies/list', {});
    expect(alone()).toEqual(['/auth/me', '/sync/status', '/replies/list']);
    expect(api.state.opens).toBe(1);
  });

  it('a change drops the part it is about, also while the opening is on its way', async () => {
    const me = callApi('/auth/me', {});
    const before = callApi('/linkedin/status', {});
    await callApi('/linkedin/sync', {});
    await Promise.all([me, before, callApi('/linkedin/status', {}), callApi('/zoom/status', {})]);
    expect(alone().filter((r) => r === '/linkedin/status').length).toBeGreaterThan(0);
    expect(alone()).not.toContain('/zoom/status');
  });

  it('one part that failed is asked by itself, and says what is wrong', async () => {
    api.state.unconfigured.add('/zoom/status');
    const zoom = await callApi('/zoom/status', {});
    expect(zoom).toMatchObject({ ok: false, reason: 'unconfigured' });
    expect(alone()).toEqual(['/zoom/status']);
  });

  it('a server from before it is asked the way it always was', async () => {
    api.state.noOpen = true;
    const [me, status] = await Promise.all([callApi('/auth/me', {}), callApi('/sync/status', {})]);
    expect(me.ok && status.ok).toBe(true);
    expect(alone().sort()).toEqual(['/auth/me', '/sync/status']);
  });

  it('LinkedIn, Zoom and Meet asked again within seconds are one request, and a change asks again', async () => {
    api.state.noOpen = true;
    api.state.linkedin = { status: 'active', relations: 3 };
    api.state.callApps.zoom.status = 'active';
    for (let i = 0; i < 3; i++)
      for (const r of ['/linkedin/status', '/zoom/status'] as const) await callApi(r, {});
    expect(alone()).toEqual(['/linkedin/status', '/zoom/status']);
    await callApi('/linkedin/sync', {});
    await callApi('/linkedin/status', {});
    expect(alone()).toEqual(['/linkedin/status', '/zoom/status', '/linkedin/sync', '/linkedin/status']);
    tick(11_000);
    await callApi('/zoom/status', {});
    expect(alone().filter((r) => r === '/zoom/status')).toHaveLength(2);
  });

  it('"not connected" is kept only while a page loads, and a caller waiting for a change always asks the server', async () => {
    api.state.noOpen = true;
    await callApi('/linkedin/status', {});
    await callApi('/linkedin/status', {});
    expect(alone()).toEqual(['/linkedin/status']);
    api.state.linkedin = { status: 'active', relations: 3 };
    tick(3_100);
    expect(await callApi('/linkedin/status', {})).toMatchObject({
      value: { status: 'active', relations: 3 },
    });
    // the import goes on: the count kept a moment ago is not the answer to someone watching it
    api.state.linkedin = { status: 'active', relations: 40 };
    expect(await callApi('/linkedin/status', {}, { live: true })).toMatchObject({ value: { relations: 40 } });
  });
});

describe('the same read asked twice', () => {
  beforeEach(async () => {
    await completeSignIn(`#code=${api.code}`);
    // each read by itself, as from a server without the opening
    api.state.noOpen = true;
    api.calls.length = 0;
  });

  it('is one request when asked at once and for a few seconds after, and each caller has a copy of its own', async () => {
    const [a, b] = await Promise.all([callApi('/goals/list', {}), callApi('/goals/list', {})]);
    expect(a).toEqual(b);
    const c = await callApi('/goals/list', {});
    expect(api.routes()).toEqual(['/goals/list']);
    if (!a.ok || !c.ok) throw new Error('not read');
    a.value.goals.push({} as never);
    expect(c.value.goals).toEqual([]);
    tick(20_000);
    await callApi('/goals/list', {});
    expect(api.routes()).toEqual(['/goals/list', '/goals/list']);
  });

  it('is asked again after a change to the same part, and after a failure', async () => {
    await callApi('/memory/list', {});
    await callApi('/goals/list', {});
    api.calls.length = 0;
    await callApi('/goals/archive', { id: 'nope' });
    await callApi('/goals/list', {});
    await callApi('/memory/list', {});
    expect(api.routes()).toEqual(['/goals/archive', '/goals/list']);
    api.calls.length = 0;
    api.state.unconfigured.add('/friends');
    await callApi('/friends', {});
    await callApi('/friends', {});
    expect(api.routes()).toEqual(['/friends', '/friends']);
  });

  it('a read with input is one request for the same input asked at once, and is never kept', async () => {
    withFriend(api, { id: api.state.user.id, firstName: 'Maya' });
    api.calls.length = 0;
    const ana = { friendUserId: ANA_USER_ID };
    const [a, b, other] = await Promise.all([
      callApi('/friends/shares', ana),
      callApi('/friends/shares', { ...ana }),
      callApi('/friends/shares', { ...ana, q: 'dan' }),
    ]);
    // the same question twice is one request; other words are another question
    expect(api.calls.map((c) => [c.route, c.body.q])).toEqual([
      ['/friends/shares', undefined],
      ['/friends/shares', 'dan'],
    ]);
    if (!a.ok || !b.ok || !other.ok) throw new Error('not read');
    expect(a.value).toEqual(b.value);
    expect(a.value).not.toBe(b.value);
    expect(other.value.shares.length).toBeLessThan(a.value.shares.length);
    // nothing is kept once it has landed: asked again, it is read again
    await callApi('/friends/shares', ana);
    expect(api.routes()).toHaveLength(3);
    // and a read with input drops nothing: the friends list kept a moment ago still stands
    api.calls.length = 0;
    await callApi('/friends', {});
    await callApi('/friends/shares', ana);
    await callApi('/friends/network', { friendUserIds: [ANA_USER_ID] });
    await callApi('/friends', {});
    expect(api.routes()).toEqual(['/friends', '/friends/shares', '/friends/network']);
  });

  it('the sync status asked by two parts of a page at once is one request, and never one from before a change', async () => {
    await Promise.all([callApi('/sync/status', {}), callApi('/sync/status', {})]);
    expect(api.routes()).toEqual(['/sync/status']);
    await callApi('/sync/status', {});
    expect(api.routes()).toEqual(['/sync/status', '/sync/status']);
    // a status read still on its way when a Google account is changed is not handed to whoever asks after the change
    api.calls.length = 0;
    const before = callApi('/sync/status', {});
    const change = callApi('/google/sync', { mode: 'incremental' });
    const after = callApi('/sync/status', {});
    await Promise.all([before, change, after]);
    expect(api.routes().filter((r) => r === '/sync/status')).toHaveLength(2);
    // nor one asked for while the change was being made, once it is done
    api.calls.length = 0;
    const changing = callApi('/google/sync', { mode: 'incremental' });
    const during = callApi('/sync/status', {});
    await changing;
    await Promise.all([during, callApi('/sync/status', {})]);
    expect(api.routes().filter((r) => r === '/sync/status')).toHaveLength(2);
    // a change to something the status does not report leaves the shared read alone
    api.calls.length = 0;
    const first = callApi('/sync/status', {});
    const other = callApi('/goals/archive', { id: 'nope' });
    await Promise.all([first, other, callApi('/sync/status', {})]);
    expect(api.routes().filter((r) => r === '/sync/status')).toHaveLength(1);
  });

  it('a change is never shared: the same change made twice is sent twice', async () => {
    await Promise.all([
      callApi('/goals/archive', { id: 'nope' }),
      callApi('/goals/archive', { id: 'nope' }),
      callApi('/friends/groups/bounty/withdraw', { slug: 'berkeley', id: 'nope' }),
      callApi('/friends/groups/bounty/withdraw', { slug: 'berkeley', id: 'nope' }),
    ]);
    expect(api.routes().sort()).toEqual([
      '/friends/groups/bounty/withdraw',
      '/friends/groups/bounty/withdraw',
      '/goals/archive',
      '/goals/archive',
    ]);
  });

  it('the bounties of a group, and the student’s own, asked twice at once are one request each', async () => {
    await Promise.all([
      callApi('/friends/groups/bounties', { slug: 'berkeley' }),
      callApi('/friends/groups/bounties', { slug: 'berkeley' }),
      callApi('/friends/bounties/mine', {}),
      callApi('/friends/bounties/mine', {}),
    ]);
    expect(api.routes().sort()).toEqual(['/friends/bounties/mine', '/friends/groups/bounties']);
  });

  it('never gives one student the answer of another', async () => {
    await callApi('/goals/list', {});
    await clearSession();
    expect(await callApi('/goals/list', {})).toMatchObject({ ok: false, reason: 'signed_out' });
  });
});
