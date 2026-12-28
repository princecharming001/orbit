/**
 * Signing in through Composio: one Google screen, Composio's, says who the student is and connects their Gmail.
 *
 *   GET /auth/google/start?redirect=      → Composio's link to Google, once it is on (below); else auth.ts googleStart
 *   GET /auth/composio/go?state=          → the same trip for a signed-in student connecting mail or the calendar
 *   GET /auth/composio/callback?session_uri= → where Composio sends the browser back
 *
 * Who came back. Composio's link can be copied, and its page shows the address it returns to, so neither says that the
 * browser that gave consent is the one that started: someone could send their own link to a student and be signed in as
 * them. So Composio is set to hold every connection at this callback (its "callback identity verification"), with a
 * one-time `session_uri` only the consenting browser is given; and the trip's start leaves a cookie only the starting
 * browser has. Both are needed, and nothing is redeemed without the cookie.
 *
 * ORBIT_COMPOSIO_VERIFIER = 'on' (a provider secret) says the callback is set as the verifier in Composio's project.
 * Until then nothing here is used: without it Composio returns to the page the link names, with no `session_uri`.
 */
import { completeAuth, composioConfigOf, deleteConnection, startConnection } from '../../_shared/composio.ts';
import { randomToken } from '../../_shared/crypto.ts';
import { featureOffered } from '../../_shared/features.ts';
import { redirect } from '../../_shared/http.ts';
import { createLoginCode } from '../../_shared/session.ts';
import { SIGNUPS_CLOSED_TEXT } from '../../_shared/switches.ts';
import type { Ctx, Route } from '../api.ts';
import { done, googleStart, SignupsClosed, safeRedirect, upsertGoogleUser } from '../auth.ts';
import { type Attempt, attachConnection, hasMail, PURPOSE, verifierOn, whose } from './googleConnect.ts';

const SIGN_IN = 'composio_sign_in';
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

export async function signInStart(ctx: Ctx): Promise<Response> {
  const cfg = composioConfigOf(ctx.services().env);
  const on =
    !!cfg &&
    (await featureOffered(ctx.db, 'google_via_composio', ctx.env.features ?? [])) &&
    (await verifierOn(ctx));
  if (!cfg || !on) return googleStart(ctx);
  const target = safeRedirect(ctx.url.searchParams.get('redirect'), ctx.env.appUrl);
  if (!target) return done(ctx.env.appUrl, { error: 'bad_redirect' });
  // Composio's name for whoever this is: they have no Orbit account yet, or have not said which
  const owner = `signin-${randomToken(16)}`;
  const service = cfg.googleConfig ? 'google' : 'mail';
  let made: Awaited<ReturnType<typeof startConnection>>;
  try {
    made = await startConnection(cfg, ctx.fetch, {
      userId: owner,
      service,
      callbackUrl: `${ctx.env.functionsUrl}/orbit-api/auth/composio/callback`,
    });
  } catch (e) {
    // Composio is down or refuses: Orbit's own screen, which asks for a name and address, keeps the door open
    console.error('[composio] sign-in link', e instanceof Error ? e.message : 'failed');
    return googleStart(ctx);
  }
  const state = randomToken(32);
  const now = ctx.now();
  const details: Attempt = { service, connectionId: made.connectionId, owner };
  await ctx.db.sql`
    insert into orbit.oauth_states (state, code_verifier, redirect_to, scopes, purpose, details, created_at, expires_at)
    values (${state}, '', ${target}, ${[]}::text[], ${SIGN_IN}, ${details}::jsonb, ${now}::timestamptz,
            ${new Date(now.getTime() + TTL_MS)}::timestamptz)`;
  return redirect(made.url, setCookie(state, TTL_MS / 1000));
}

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
  if (!st || (st.purpose !== SIGN_IN && st.purpose !== PURPOSE)) return lost();
  const attempt = st.details;
  const session = ctx.url.searchParams.get('session_uri');
  const owner = attempt.owner ?? st.user_id;
  const confirm = async () =>
    !!session &&
    !!owner &&
    (await completeAuth(cfg.apiKey, ctx.fetch, session, owner).catch(() => undefined)) ===
      attempt.connectionId;

  if (st.purpose === PURPOSE) {
    // the app asks how it went (/google/connect/finish), and says so in its own words when it did not
    await confirm();
    return out(redirect(`${ctx.env.appUrl}${st.redirect_to}?connect=${encodeURIComponent(state)}`));
  }

  // one sign-in for each trip, whichever of two tabs gets here first
  const [mine] = await ctx.db.sql<{ state: string }>`
    delete from orbit.oauth_states where state = ${state} returning state`;
  if (!mine) return lost();
  const back = (f: Record<string, string>) => out(done(st.redirect_to, f));
  const letGo = () => deleteConnection(cfg.apiKey, ctx.fetch, attempt.connectionId).catch(() => false);
  if (!(await confirm())) {
    await letGo();
    return back({ error: 'sign_in_failed' });
  }
  try {
    const id = await whose(ctx, cfg.apiKey, attempt, true);
    if (!id?.sub || !id.email) {
      await letGo();
      return back({ error: id?.sub ? 'email_unverified' : 'sign_in_failed' });
    }
    const { sub, email } = id;
    const userId = await ctx.db.begin((tx) =>
      upsertGoogleUser(tx, {
        sub,
        email,
        name: id.name,
        givenName: id.givenName,
        familyName: id.familyName,
        picture: id.picture,
        scopes: ['openid', 'email', 'profile'],
        nameOnly: true,
      }),
    );
    if (!userId) {
      await letGo();
      return back({ error: 'account_deleted' });
    }
    // an unticked box for Gmail is no reason to turn them away: setup asks for it again in its own step. And mail that
    // works through Orbit's own app, with the calendar that came with it, stays until they choose to move it
    const [acct] = await ctx.db.sql<{ via: string; status: string; scopes: string[] | null }>`
      select via, status, scopes from orbit.integration_accounts
       where user_id = ${userId}::uuid and provider = 'google' and external_account_id = ${sub}`;
    const works = acct?.via !== 'composio' && acct?.status === 'active' && hasMail(acct.scopes ?? []);
    if (works || !hasMail(id.scopes)) await letGo();
    else await attachConnection(ctx, cfg, userId, attempt, id.scopes);
    return back({ code: await createLoginCode(ctx.db, userId, ctx.now()) });
  } catch (e) {
    await letGo();
    if (e instanceof SignupsClosed) return back({ error: 'signups_closed', message: SIGNUPS_CLOSED_TEXT });
    console.error('[composio] sign-in', e instanceof Error ? e.name : 'failed');
    return back({ error: 'sign_in_failed' });
  }
}

export const composioSignInRoutes: Record<string, Route> = {
  '/auth/google/start': { method: 'GET', auth: false, google: true, run: signInStart },
  '/auth/composio/go': { method: 'GET', auth: false, run: go },
  '/auth/composio/callback': { method: 'GET', auth: false, run: callback },
};
