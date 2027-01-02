/**
 * The browser's trip to Google through Composio and back, for a signed-in student connecting their mail or calendar.
 *
 *   GET /auth/google/start?redirect=      → signing in: who they are and nothing more (auth.ts googleStart). Mail and the
 *                                           calendar are never connected by it, each has a button of its own
 *   GET /auth/composio/go?state=          → Composio's link to Google
 *   GET /auth/composio/callback?session_uri= → where Composio sends the browser back
 *
 * Who came back. Composio's link can be copied, and its page shows the address it returns to, so neither says that the
 * browser that gave consent is the one that started. So Composio is set to hold every connection at this callback (its
 * "callback identity verification"), with a one-time `session_uri` only the consenting browser is given; and the trip's
 * start leaves a cookie only the starting browser has. Both are needed, and nothing is redeemed without the cookie.
 *
 * ORBIT_COMPOSIO_VERIFIER = 'on' (a provider secret) says the callback is set as the verifier in Composio's project.
 * Until then nothing here is used: without it Composio returns to the page the link names, with no `session_uri`.
 */
import { completeAuth, composioConfigOf } from '../../_shared/composio.ts';
import { redirect } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { done, googleStart } from '../auth.ts';
import { type Attempt, PURPOSE } from './googleConnect.ts';

const TTL_MS = 15 * 60_000;
const COOKIE = '__Host-orbit-google';

/** Lax: the way back from Google is a link followed at the top of the page, and nothing else may send it. */
const setCookie = (value: string, seconds: number) => ({
  'set-cookie': `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`,
});
const clear = setCookie('', 0);

function cookieState(req: Request): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=') || undefined;
  }
  return undefined;
}

const withCookie = (res: Response, cookie: Record<string, string>): Response => {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(cookie)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
};

/** A signed-in student on the way to connect: the cookie has to be set by a page of this address, not by a fetch. */
async function go(ctx: Ctx): Promise<Response> {
  const state = ctx.url.searchParams.get('state') ?? '';
  const [st] = await ctx.db.sql<{ details: Attempt }>`
    select details from orbit.oauth_states
     where state = ${state} and purpose = ${PURPOSE} and expires_at > ${ctx.now()}::timestamptz`;
  if (!st?.details.url) return redirect(`${ctx.env.appUrl}/settings/integrations`);
  return redirect(st.details.url, setCookie(state, TTL_MS / 1000));
}

async function callback(ctx: Ctx): Promise<Response> {
  const out = (res: Response) => withCookie(res, clear);
  const lost = () => out(done(ctx.env.appUrl, { error: 'invalid_state' }));
  const state = cookieState(ctx.req);
  const cfg = composioConfigOf(ctx.services().env);
  if (!state || !cfg) return lost();
  const [st] = await ctx.db.sql<{
    purpose: string | null;
    user_id: string | null;
    redirect_to: string;
    details: Attempt;
  }>`
    select purpose, user_id, redirect_to, details from orbit.oauth_states
     where state = ${state} and expires_at > ${ctx.now()}::timestamptz`;
  if (st?.purpose !== PURPOSE) return lost();
  const attempt = st.details;
  const session = ctx.url.searchParams.get('session_uri');
  const owner = attempt.owner ?? st.user_id;
  // the app asks how it went (/google/connect/finish), and says so in its own words when it did not
  if (session && owner) await completeAuth(cfg.apiKey, ctx.fetch, session, owner).catch(() => undefined);
  return out(redirect(`${ctx.env.appUrl}${st.redirect_to}?connect=${encodeURIComponent(state)}`));
}

export const composioSignInRoutes: Record<string, Route> = {
  '/auth/google/start': { method: 'GET', auth: false, google: true, run: googleStart },
  '/auth/composio/go': { method: 'GET', auth: false, run: go },
  '/auth/composio/callback': { method: 'GET', auth: false, run: callback },
};
