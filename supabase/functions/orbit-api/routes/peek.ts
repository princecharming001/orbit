/**
 * POST /peek {q} → who is within reach of Orbit's students, for a visitor typing in the landing page's search box.
 *
 * No session: anyone may ask. The answer holds a job, a company and a count of ways in, never a name, and never which
 * student knows them (_shared/friends/peek.ts). Counted against the caller's network with a minute and a day of its
 * own, on top of the api's, so the list cannot be walked: five rows a question, no second page.
 */

import { sha256Hex } from '../../_shared/crypto.ts';
import { peek } from '../../_shared/friends/peek.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { clientIp } from '../../_shared/origins.ts';
import { ipBuckets } from '../../_shared/ratelimit.ts';
import type { Ctx, Route } from '../api.ts';
import { body } from './body.ts';

export const PEEK_PER_MINUTE = 60;
export const PEEK_PER_DAY = 600;
const TEXT_MAX = 200;

async function run(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  if (typeof b.q !== 'string') throw badRequest('q is required');
  if (b.q.length > TEXT_MAX) throw badRequest('q is too long');
  const visitor = (await sha256Hex(`${ctx.session.secret}:peek:${clientIp(ctx.req)}`)).slice(0, 32);
  const ok = await ctx.take(ipBuckets('peek', visitor, ctx.now(), PEEK_PER_MINUTE, PEEK_PER_DAY));
  if (!ok.allowed) throw new HttpError(429, 'rate_limited', 'too many searches, try again shortly');
  return json(200, await peek(ctx.db, b.q));
}

export const peekRoutes: Record<string, Route> = {
  '/peek': { method: 'POST', auth: false, run },
};
