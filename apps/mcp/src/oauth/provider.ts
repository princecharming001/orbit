/**
 * Signing in: OAuth 2.1 as Claude and ChatGPT expect it (register or a client metadata document, PKCE, refresh tokens
 * that change on every use), by oidc-provider.
 *
 * Orbit's own page asks the student (tryorbit.today/connect), every time, whatever this browser did before. The
 * library's cookie stays on this address, under the one sign-in it belongs to, and the student's answer only counts in
 * the browser that has it (_shared/connect/apps.ts says why).
 */
import { createHmac, generateKeyPairSync } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Provider, { interactionPolicy } from 'oidc-provider';
import {
  CONNECT_SCOPES,
  connectApp,
  goodRedirect,
  openRequest,
  REQUEST_TTL_MS,
  takeTicket,
} from '../../../../supabase/functions/_shared/connect/apps.ts';
import { isMember } from '../../../../supabase/functions/_shared/membership.ts';
import type { Deps } from '../deps.ts';
import { page } from '../page.ts';
import { sqlAdapter } from './adapter.ts';

const HOUR = 3600;
const DAY = 24 * HOUR;
export const SCOPE = CONNECT_SCOPES.join(' ');

export const resourceOf = (deps: Pick<Deps, 'url'>) => `${deps.url}/mcp`;

export function makeProvider(deps: Deps): Provider {
  const resource = resourceOf(deps);
  // nobody checks these signatures (access tokens are opaque), but the library wants a key to exist
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { Check, base } = interactionPolicy;
  const policy = base();
  policy
    .get('login')!
    .checks.add(
      new Check('ask_every_time', 'the student is asked on every connection', (ctx) =>
        ctx.oidc.result?.login ? Check.NO_NEED_TO_PROMPT : Check.REQUEST_PROMPT,
      ),
    );
  const provider = new Provider(deps.url, {
    adapter: sqlAdapter(deps.db, deps.now),
    jwks: { keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig' }] },
    cookies: {
      keys: [createHmac('sha256', deps.cookieSecret).update('orbit connect cookies').digest('base64url')],
      short: { signed: true, httpOnly: true, sameSite: 'lax' },
      long: { signed: true, httpOnly: true, sameSite: 'lax' },
    },
    scopes: ['openid', 'offline_access'],
    clientAuthMethods: ['none'],
    // an app that does not say how it signs in would be taken for one with a secret, and refused
    clientDefaults: { token_endpoint_auth_method: 'none' },
    pkce: { required: () => true },
    responseTypes: ['code'],
    findAccount: (_ctx: unknown, id: string) => ({ accountId: id, claims: () => ({ sub: id }) }),
    interactions: { policy, url: (_ctx: unknown, i: { uid: string }) => `/connect/i/${i.uid}` },
    features: {
      devInteractions: { enabled: false },
      registration: { enabled: true },
      revocation: { enabled: true },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      clientIdMetadataDocument: { enabled: true, ack: 'draft-03' },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx: unknown, asked: string) => {
          if (asked.replace(/\/$/, '') !== resource && asked.replace(/\/$/, '') !== deps.url)
            throw Object.assign(new Error('invalid_target'), {
              error: 'invalid_target',
              error_description: 'this server only signs in to Orbit',
              statusCode: 400,
              status: 400,
              expose: true,
            });
          return { scope: SCOPE, audience: resource, accessTokenFormat: 'opaque', accessTokenTTL: HOUR };
        },
      },
    },
    rotateRefreshToken: true,
    // a connection lasts until the student ends it or leaves it unused for 90 days, never with a browser's session
    expiresWithSession: () => false,
    issueRefreshToken: async (_ctx: unknown, client: { grantTypeAllowed(t: string): boolean }) =>
      client.grantTypeAllowed('refresh_token'),
    ttl: {
      AccessToken: HOUR,
      AuthorizationCode: 60,
      Interaction: REQUEST_TTL_MS / 1000,
      RefreshToken: 90 * DAY,
      Grant: 3 * 365 * DAY,
      Session: REQUEST_TTL_MS / 1000,
      IdToken: HOUR,
    },
    renderError: (ctx: { type: string; body: string }, out: { error: string }) => {
      ctx.type = 'html';
      ctx.body = page(
        'This connection did not work',
        out.error === 'invalid_redirect_uri' || out.error === 'invalid_client'
          ? 'Orbit does not recognise the app that sent you here. Remove Orbit from it and add it again.'
          : 'Go back to the app you came from and connect Orbit again.',
      );
    },
  });
  provider.proxy = deps.url.startsWith('https://');
  provider.on('server_error', ((_ctx: unknown, e: Error) =>
    deps.log({ step: 'sign_in_error', error: e.name, detail: e.message.slice(0, 160) })) as never);
  provider.on('grant.error', ((_ctx: unknown, e: Error & { error?: string }) =>
    deps.log({ step: 'token_refused', error: e.error ?? e.name })) as never);
  return provider;
}

const expired = (res: ServerResponse) => {
  res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
  res.end(
    page(
      'This page has expired',
      'Go back to the app you were connecting and start again. It takes a moment.',
    ),
  );
};

/** /connect/i/:uid: the library sent the browser here. What is asked is stored and Orbit's own page asks it. */
export async function startInteraction(
  deps: Deps,
  provider: Provider,
  uid: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const i = await provider.interactionDetails(req, res).catch(() => undefined);
  if (!i || i.uid !== uid) return expired(res);
  if (!goodRedirect(i.params.redirect_uri)) {
    res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      page('This app cannot be connected', 'Orbit connects to apps on the web or on your own computer.'),
    );
    return;
  }
  const client = await provider.Client.find(i.params.client_id);
  await openRequest(deps.db, {
    uid,
    clientId: i.params.client_id,
    clientName: client?.clientName,
    redirectUri: i.params.redirect_uri,
    scopes: String(i.params.scope ?? '').split(' '),
    now: deps.now(),
  });
  res.writeHead(303, { location: `${deps.appUrl}/connect?request=${uid}`, 'cache-control': 'no-store' });
  res.end();
}

/** /connect/i/:uid/finish?ticket=…: the student answered, and is back in the browser that started. */
export async function finishInteraction(
  deps: Deps,
  provider: Provider,
  uid: string,
  ticket: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const i = await provider.interactionDetails(req, res).catch(() => undefined);
  if (!i || i.uid !== uid) return expired(res);
  const answer = ticket ? await takeTicket(deps.db, ticket, uid, deps.now()) : undefined;
  if (!answer) return expired(res);
  if (!answer.allowed) {
    await provider.interactionFinished(req, res, {
      error: 'access_denied',
      error_description: 'The student did not connect Orbit.',
    });
    return;
  }
  // asked when they pressed Connect too; this is what gives out the access
  if (!(await isMember(deps.db, answer.userId, deps.ownerId))) {
    await provider.interactionFinished(req, res, {
      error: 'access_denied',
      error_description: 'Connecting Orbit needs an Orbit membership.',
    });
    return;
  }
  const { client_id: clientId, redirect_uri: redirectUri } = i.params;
  const asked = String(i.params.scope ?? '').split(' ');
  const scopes = CONNECT_SCOPES.filter((s) => asked.includes(s));
  const grant = new provider.Grant({ accountId: answer.userId, clientId });
  grant.addOIDCScope('openid offline_access');
  // some apps name this server without its /mcp: the yes has to cover the name they used (already checked to be this
  // server's), or they are asked again for ever
  if (scopes.length)
    for (const name of new Set([resourceOf(deps), ...[i.params.resource ?? []].flat()]))
      grant.addResourceScope(String(name), scopes.join(' '));
  const grantId = await grant.save();
  const client = await provider.Client.find(clientId);
  await connectApp(deps.db, {
    userId: answer.userId,
    grantId,
    clientId,
    clientName: client?.clientName,
    redirectUri,
    scopes,
  });
  await provider.interactionFinished(
    req,
    res,
    { login: { accountId: answer.userId, remember: false }, consent: { grantId } },
    { mergeWithLastSubmission: false },
  );
}
