/**
 * Orbit inside other assistants (apps/mcp), the pages on Orbit's own site:
 *
 *   POST /connect/request {request}            who is asking to connect, for what, and which account answers
 *   POST /connect/decide {request, allow, account}   the student's answer → {url}, back to the connector
 *   POST /connect/apps                         the connected apps (Settings)
 *   POST /connect/apps/disconnect {id}         ends one app's access at once
 *   POST /connect/sends/get {id}               a Send box, for an app that cannot show one in its chat
 *   POST /connect/sends/edit {id, draftId, body, subject?}
 *   POST /connect/sends/approve {id, pastSafe?}
 *   POST /connect/sends/cancel {id}
 *
 * All of them need the student's Orbit session, so what an app or its assistant says is never enough. Connecting an app
 * and sending from one need a membership; seeing, declining and ending do not. The connector asks again on every call.
 */
import { behindOf } from '../../_shared/behind.ts';
import { decideRequest, disconnectApp, listApps, viewRequest } from '../../_shared/connect/apps.ts';
import {
  cancelSend,
  editSend,
  getSend,
  pollSend,
  pressSend,
  type SendView,
  sendCards,
} from '../../_shared/connect/sends.ts';
import { featureOffered } from '../../_shared/features.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';
import { body, uuid } from './body.ts';
import { isMember } from './membership.ts';

export const CONNECT_URL = 'https://mcp.tryorbit.today';

/** Connecting is open once the owner launches it (Settings, Launch); what is already connected keeps working. */
async function offered(ctx: Ctx): Promise<void> {
  if (isOwner(ctx)) return;
  if (!(await featureOffered(ctx.db, 'assistants', ctx.env.features ?? [])))
    throw new HttpError(404, 'not_offered', 'Connecting an assistant to Orbit is not open yet.');
}

async function request(ctx: Ctx): Promise<Response> {
  await offered(ctx);
  const b = await body(ctx);
  const [r, [u], member] = await Promise.all([
    viewRequest(ctx.db, b.request, ctx.now()),
    ctx.db.sql<{ email: string }>`select email from orbit.users where id = ${ctx.userId!}::uuid`,
    isMember(ctx, ctx.userId!),
  ]);
  return json(200, { ...r, account: ctx.userId!, email: u?.email ?? null, member });
}

async function decide(ctx: Ctx): Promise<Response> {
  await offered(ctx);
  const b = await body(ctx);
  if (typeof b.allow !== 'boolean') throw badRequest('allow is required');
  if (b.allow) {
    // another tab may have signed in to another account since the page was drawn: only the one it shows is connected
    if (b.account !== ctx.userId)
      throw new HttpError(
        409,
        'account_changed',
        'You are signed in to a different Orbit account now. Check the account, then press Connect.',
      );
    if (!(await isMember(ctx, ctx.userId!)))
      throw new HttpError(402, 'membership_required', 'Connecting an app needs an Orbit membership.');
  }
  const { uid, ticket } = await decideRequest(ctx.db, ctx.userId!, b.request, b.allow, ctx.now());
  const base = (ctx.env.connectUrl || CONNECT_URL).replace(/\/+$/, '');
  return json(200, { url: `${base}/connect/i/${uid}/finish?ticket=${ticket}` });
}

async function apps(ctx: Ctx): Promise<Response> {
  const [list, member] = await Promise.all([listApps(ctx.db, ctx.userId!), isMember(ctx, ctx.userId!)]);
  return json(200, { apps: list, member });
}

async function disconnect(ctx: Ctx): Promise<Response> {
  const id = uuid(await body(ctx), 'id');
  await disconnectApp(ctx.db, ctx.userId!, id);
  return json(200, { ok: true });
}

const shown = async (ctx: Ctx, v: SendView) =>
  json(200, {
    ...v,
    items: undefined,
    cards: await sendCards(
      ctx.db,
      ctx.userId!,
      v.items.map((i) => i.draftId),
    ),
  });

async function get(ctx: Ctx): Promise<Response> {
  const id = uuid(await body(ctx), 'id');
  const v = await getSend(ctx.db, ctx.userId!, { id }, ctx.now());
  // the services are built only for a batch under way, which this may have to carry on
  if (v.state !== 'sending') return shown(ctx, v);
  return shown(ctx, await pollSend(ctx.services(), ctx.userId!, { id }, behindOf(ctx.waitUntil)));
}

async function edit(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  if (typeof b.body !== 'string') throw badRequest('body is required');
  if (b.subject !== undefined && b.subject !== null && typeof b.subject !== 'string')
    throw badRequest('subject must be text');
  const change = {
    draftId: uuid(b, 'draftId'),
    body: b.body,
    subject: b.subject as string | null | undefined,
  };
  return shown(ctx, await editSend(ctx.db, ctx.userId!, { id: uuid(b, 'id') }, change, ctx.now()));
}

async function approve(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const v = await pressSend(
    ctx.services(),
    ctx.userId!,
    { id: uuid(b, 'id') },
    { via: 'page', pastSafe: b.pastSafe === true, behind: behindOf(ctx.waitUntil) },
  );
  return shown(ctx, v);
}

const cancel = async (ctx: Ctx) =>
  shown(ctx, await cancelSend(ctx.db, ctx.userId!, { id: uuid(await body(ctx), 'id') }, ctx.now()));

export const connectRoutes: Record<string, Route> = {
  '/connect/request': { method: 'POST', auth: true, run: request },
  '/connect/decide': { method: 'POST', auth: true, run: decide },
  '/connect/apps': { method: 'POST', auth: true, run: apps },
  '/connect/apps/disconnect': { method: 'POST', auth: true, run: disconnect },
  '/connect/sends/get': { method: 'POST', auth: true, run: get },
  '/connect/sends/edit': { method: 'POST', auth: true, run: edit },
  '/connect/sends/approve': { method: 'POST', auth: true, run: approve },
  '/connect/sends/cancel': { method: 'POST', auth: true, run: cancel },
};
