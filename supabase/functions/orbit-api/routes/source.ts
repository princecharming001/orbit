/**
 * Sourcing (§6):
 *   POST /source/search {goalId?, purpose, query?, homeCity?, filters?, limit?}  → {batchId, results, unconfigured, relaxed}
 *   POST /source/add {recommendationIds}                              → {people: [{id, displayName, chatId}]}
 *        each is in People with a chat at To contact (an old client's `pipeline` is read and ignored)
 *   POST /source/connect {recommendationId} | {personId, keep?}       → {person: {id, displayName, chatId}, sent, code?, reason?, kept?}
 *                                                                       keep {draftId, body, kind}: the LinkedIn note waits
 *                                                                       for them to accept (a request with no note goes)
 *        saves them as /source/add does, then one LinkedIn connection request with no note from the student's own
 *        LinkedIn, once per person; whatever stops the request, they are saved and `reason` says why (connect.ts)
 *   POST /source/email {recommendationId} | {personId}                → {email?, emailConfidence?, emailStatus}
 *        one person's address looked up on demand (plan 35 C3): a search no longer pays for everyone's. Answers
 *        within EMAIL_LOOKUP_DEADLINE_MS, under the browser's own wait: 'could not check' when the providers are slow
 *   POST /source/active {recommendationIds?, personIds?}              → {quiet: ids, unread}
 *        "Only people active on LinkedIn" (plan 49): who among them has posted nothing in a year (active.ts); nothing
 *        is read unless the student turned the setting on
 *   POST /actions/result {jobId}  → {status: 'pending'} | {status: 'done', result} | {status: 'failed', error}
 *
 * `background: true` on /source/search and /source/connect (and /warmups/go): answered at once with `pending: true` and
 * a `jobId`, the slow part runs behind the answer, and /actions/result gives what the route would have answered. A
 * Connect that Orbit itself can refuse (do not contact, already asked, a limit) is answered as without it.
 */
import type { SourceConnectRequest, SourceSearchRequest } from '@orbit/core/server/api';
import { GOAL_KINDS, type MessageKind } from '@orbit/core/types';
import { actionResult, startAction } from '../../_shared/actions.ts';
import { behindOf } from '../../_shared/behind.ts';
import { badRequest, json } from '../../_shared/http.ts';
import { ACTIVE_MAX, quietAmong } from '../../_shared/sourcing/active.ts';
import { connectSourced } from '../../_shared/sourcing/connect.ts';
import {
  lookupPersonEmail,
  lookupRecommendationEmail,
  lookupWithin,
} from '../../_shared/sourcing/ondemand.ts';
import { addSourced, runSourcing } from '../../_shared/sourcing/run.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, UUID, uuid } from './body.ts';

const list = (v: unknown, key: string): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 25 || !v.every((x) => typeof x === 'string' && x.length <= 200))
    throw badRequest(`filters.${key} must be a list of short strings`);
  return v as string[];
};

/** Which filters of a people search only rank: each is must or nice, anything else is a bad request. */
export function needsOf(v: unknown): NonNullable<SourceSearchRequest['filters']>['needs'] {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('filters.needs must be an object');
  const o = v as Record<string, unknown>;
  const out: Record<string, 'must' | 'nice'> = {};
  for (const k of ['role', 'locations', 'everOrganizations', 'keywords'] as const) {
    if (o[k] === undefined) continue;
    if (o[k] !== 'must' && o[k] !== 'nice') throw badRequest(`filters.needs.${k} is must or nice`);
    out[k] = o[k];
  }
  return Object.keys(out).length ? out : undefined;
}

/** The checks a search asks of each person: up to 6 short sentences, each a must-have unless said otherwise. */
export function criteriaOf(v: unknown): SourceSearchRequest['criteria'] {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 6) throw badRequest('criteria must be a list of at most 6');
  const out: NonNullable<SourceSearchRequest['criteria']> = [];
  for (const x of v) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (typeof o.text !== 'string' || o.text.length > 200)
      throw badRequest('each criterion needs a short text');
    const text = o.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (o.need !== undefined && o.need !== 'must' && o.need !== 'nice')
      throw badRequest('criterion need is must or nice');
    out.push({ text, need: o.need === 'nice' ? 'nice' : 'must' });
  }
  return out.length ? out : undefined;
}

async function search(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const f = (b.filters ?? {}) as Record<string, unknown>;
  if (typeof f !== 'object' || Array.isArray(f)) throw badRequest('filters must be an object');
  if (b.query !== undefined && (typeof b.query !== 'string' || b.query.length > 500))
    throw badRequest('query is too long');
  const req: SourceSearchRequest = {
    goalId: optUuid(b, 'goalId'),
    purpose: b.purpose as SourceSearchRequest['purpose'],
    query: typeof b.query === 'string' ? b.query : undefined,
    homeCity: typeof b.homeCity === 'string' && b.homeCity.length <= 80 ? b.homeCity : undefined,
    filters: {
      organizations: list(f.organizations, 'organizations'),
      titles: list(f.titles, 'titles'),
      locations: list(f.locations, 'locations'),
      schools: list(f.schools, 'schools'),
      seniority: list(f.seniority, 'seniority'),
      keywords: list(f.keywords, 'keywords'),
      currentOrganizations: list(f.currentOrganizations, 'currentOrganizations'),
      everOrganizations: list(f.everOrganizations, 'everOrganizations'),
      needs: needsOf(f.needs),
    },
    limit: typeof b.limit === 'number' ? b.limit : undefined,
    withEmails: b.withEmails === true ? true : undefined,
    criteria: criteriaOf(b.criteria),
    peopleOnly: b.peopleOnly === true ? true : undefined,
  };
  const s = ctx.services();
  const behind = b.background === true ? behindOf(ctx.waitUntil) : undefined;
  if (!behind) return json(200, await runSourcing(s, ctx.userId!, req));
  if (!GOAL_KINDS.includes(req.purpose)) throw badRequest('unknown purpose');
  const jobId = await startAction(s, ctx.userId!, 'search', { ...req }, behind, (id) =>
    runSourcing(s, ctx.userId!, req, id),
  );
  return json(200, { batchId: jobId, results: [], unconfigured: [], relaxed: [], pending: true, jobId });
}

async function add(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  // an older client may still send `pipeline`: it is checked for shape and ignored, since a save always opens a card
  if (b.pipeline !== undefined && typeof b.pipeline !== 'boolean')
    throw badRequest('pipeline must be true or false');
  return json(
    200,
    await addSourced(ctx.services(), ctx.userId!, b.recommendationIds, behindOf(ctx.waitUntil)),
  );
}

async function connect(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const recommendationId = optUuid(b, 'recommendationId');
  const personId = optUuid(b, 'personId');
  if (!recommendationId === !personId) throw badRequest('send one of recommendationId or personId');
  const keep = keptNote(b.keep);
  if (keep && !personId) throw badRequest('keep goes with personId');
  return json(
    200,
    await connectSourced(
      ctx.services(),
      ctx.userId!,
      {
        recommendationId,
        personId,
        ...(keep ? { keep } : {}),
        // past the safe number of requests, chosen on this press
        ...(b.pastSafe === true ? { pastSafe: true } : {}),
      },
      b.background === true ? behindOf(ctx.waitUntil) : undefined,
    ),
  );
}

/** `keep` on a Connect: the LinkedIn note kept as the message for after they accept ({draftId, body, kind}). */
function keptNote(v: unknown): SourceConnectRequest['keep'] {
  if (v === undefined || v === null) return undefined;
  const k = v as Record<string, unknown>;
  if (typeof k !== 'object' || Array.isArray(k)) throw badRequest('keep is {draftId, body, kind}');
  if (typeof k.draftId !== 'string' || !UUID.test(k.draftId)) throw badRequest('keep.draftId is a draft id');
  if (typeof k.body !== 'string' || !k.body.trim() || k.body.length > 20_000)
    throw badRequest('keep.body must be the message, at most 20,000 characters');
  if (typeof k.kind !== 'string' || !/^[a-z_]{2,40}$/.test(k.kind))
    throw badRequest('keep.kind is a message kind');
  return { draftId: k.draftId, body: k.body, kind: k.kind as MessageKind };
}

/** POST /actions/result {jobId}: how something asked for with `background: true` went (actions.ts). */
async function result(ctx: Ctx): Promise<Response> {
  return json(200, await actionResult(ctx.db, ctx.userId!, uuid(await body(ctx), 'jobId')));
}

async function email(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const recommendationId = optUuid(b, 'recommendationId');
  const personId = optUuid(b, 'personId');
  if (!recommendationId === !personId) throw badRequest('send one of recommendationId or personId');
  const s = ctx.services();
  return json(
    200,
    await lookupWithin(
      recommendationId
        ? lookupRecommendationEmail(s, ctx.userId!, recommendationId)
        : lookupPersonEmail(s, ctx.userId!, personId!),
    ),
  );
}

async function active(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const ids = (key: string): string[] => {
    const v = b[key];
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && UUID.test(x)))
      throw badRequest(`${key} must be a list of ids`);
    return [...new Set(v as string[])];
  };
  const ask = { recommendationIds: ids('recommendationIds'), personIds: ids('personIds') };
  if (ask.recommendationIds.length + ask.personIds.length > ACTIVE_MAX)
    throw badRequest(`at most ${ACTIVE_MAX} people at once`);
  return json(200, await quietAmong(ctx.services(), ctx.userId!, ask));
}

export const sourceRoutes: Record<string, Route> = {
  '/source/search': { method: 'POST', auth: true, run: search },
  '/source/add': { method: 'POST', auth: true, run: add },
  '/source/connect': { method: 'POST', auth: true, run: connect },
  '/source/active': { method: 'POST', auth: true, run: active },
  '/source/email': { method: 'POST', auth: true, run: email },
  '/actions/result': { method: 'POST', auth: true, run: result },
};
