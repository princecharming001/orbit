/**
 * Drafts (§7, §8.5):
 *   POST /drafts/compose {personId, kind, goalId?, channel, replyToMessageId?}  → {draft}; channel gmail, linkedin,
 *                                                       instagram or x (plan 43: a tap to send; Instagram's `note`
 *                                                       when it will land in their requests);
 *                                                       stream: true: the words as they are written, as server-sent
 *                                                       events (compose/stream.ts has the protocol), `done` last.
 *                                                       For a mass outreach batch (plan 47 §0.2) also {outreach?,
 *                                                       register?, brief?, note?, example?, changes?, asMessage?}
 *   POST /drafts/words {personId, kind, channel, …}    → {draft: the words}; nothing stored: a draft the browser keeps,
 *                                                       written when it is opened (DraftWordsRequest)
 *   POST /drafts/approve {draftId, sendAt?, pickedTime?, confirm?, body?, subject?, attachments?, write?, paced?,
 *                         clickedAt?, pastSafe?, background?}
 *                                                    → {draft}; no sendAt = the next send window; LinkedIn needs
 *                                                       confirm: true and goes at once, or with paced: true (Send to
 *                                                       many's one click) at its sendAt, paced after the others and
 *                                                       checked again right before it goes (paced only with pacing on,
 *                                                       PACING_ENABLED in core; off, a later sendAt needs pickedTime:
 *                                                       the student's own Schedule send, email only); due now = sent now; a body or
 *                                                       subject approves the student's words and keeps the edit;
 *                                                       `write` {personId, kind, channel: 'linkedin'} with confirm
 *                                                       and body: a LinkedIn message the student wrote in the app
 *                                                       is kept under draftId and sent on this tap;
 *                                                       afterAccept: true with confirm: a LinkedIn follow-up to
 *                                                       someone with a request out, approved to go on its own a few
 *                                                       minutes after they accept (nothing goes now);
 *                                                       pastSafe: true sends now past the safe daily amount, up to
 *                                                       OVER_CAPS (409 past_safe_now_only with sendAt, paced or
 *                                                       afterAccept);
 *                                                       background: true: one that is due now is approved and
 *                                                       answered at once, {draft (still `approved`), pending: true},
 *                                                       and sent behind the answer: how it went is on the draft in
 *                                                       the next pulls (sent, failed with its error, or approved for
 *                                                       a later time when the provider was busy)
 *   POST /drafts/cancel {draftId}                      → {draft} (an approved send that has not gone out)
 *   POST /drafts/discard {draftId}                     → {draft}
 */
import type { DraftComposeRequest, DraftWrite } from '@orbit/core/server/api';
import { GOAL_KINDS, type GoalKind, type MessageKind } from '@orbit/core/types';
import { behindOf, started } from '../../_shared/behind.ts';
import {
  type ComposeRequest,
  composeDraft,
  composeWords,
  type OnWords,
} from '../../_shared/compose/compose.ts';
import { type DraftRow, loadDraft, toServerDraft } from '../../_shared/compose/drafts.ts';
import { streamDraft } from '../../_shared/compose/stream.ts';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { parseIncomingFiles, setDraftFiles } from '../../_shared/sending/files.ts';
import {
  approveAndSend,
  cancelDraft,
  discardDraft,
  instagramRequestNote,
  keepWrittenDraft,
} from '../../_shared/sending/send.ts';
import { isOffered, sourceIsOn } from '../../_shared/sources/states.ts';
import { EMAIL_DEADLINE_MS } from '../../_shared/sourcing/email.ts';
import { lookupPersonEmail, lookupWithin } from '../../_shared/sourcing/ondemand.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, optWords, UUID, uuid } from './body.ts';

const KINDS: readonly MessageKind[] = [
  'outreach',
  'bump',
  'schedule',
  'thank_you',
  'nurture',
  'congratulate',
  'referral_ask',
  'intro_request',
  'reply',
  'report_back',
  'first_touch',
  'warm_first_touch',
  'forwardable_blurb',
  'reengage',
];

/** What a message of a mass outreach batch adds (plan 47 §0.2): words cleaned and cut at their lengths, never refused. */
function groupFields(
  b: Record<string, unknown>,
): Pick<ComposeRequest, 'outreach' | 'register' | 'brief' | 'note' | 'example' | 'changes' | 'asMessage'> {
  const register = b.register === undefined || b.register === null ? undefined : (b.register as GoalKind);
  if (register && !GOAL_KINDS.includes(register)) throw badRequest('register is not a goal kind');
  const brief = optWords(b.brief, 'brief', 550);
  const note = optWords(b.note, 'note', 200);
  const e = b.example as { subject?: unknown; body?: unknown } | undefined | null;
  if (e && (typeof e !== 'object' || Array.isArray(e))) throw badRequest('example is {subject?, body}');
  const words = optWords(e?.body, 'example.body', 2000, true);
  const subject = optWords(e?.subject, 'example.subject', 200);
  const asked = b.changes ?? [];
  if (!Array.isArray(asked) || asked.some((c) => typeof c !== 'string'))
    throw badRequest('changes is a list of text');
  const changes = asked
    .map((c) => optWords(c, 'changes', 160))
    .filter((c) => c !== undefined)
    .slice(0, 6);
  return {
    ...(b.outreach === true ? { outreach: true } : {}),
    ...(register ? { register } : {}),
    ...(brief ? { brief } : {}),
    ...(note ? { note } : {}),
    ...(words ? { example: { ...(subject ? { subject } : {}), body: words } } : {}),
    ...(changes.length ? { changes } : {}),
    ...(b.asMessage === true ? { asMessage: true } : {}),
  };
}

async function compose(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const kind = b.kind as DraftComposeRequest['kind'];
  if (!KINDS.includes(kind)) throw badRequest('kind is not a message kind');
  if (b.channel !== 'gmail' && b.channel !== 'linkedin' && b.channel !== 'instagram' && b.channel !== 'x')
    throw badRequest('channel is gmail, linkedin, instagram or x');
  const group = groupFields(b);
  const s = ctx.services();
  const personId = uuid(b, 'personId');
  const channel = b.channel;
  const behind = behindOf(ctx.waitUntil);
  const write = async (onWords?: OnWords): Promise<DraftRow> => {
    if (channel === 'instagram' || channel === 'x')
      return composeSocial(ctx, channel, kind, personId, b, onWords);
    // an email to someone Orbit has no address for: the student asked to email them, so the address is looked up (plan
    // 35 C3), the free sources first, while the draft is written; without one the draft is written all the same. An
    // address that failed the verifier is as good as none: the lookup runs again for another
    const since = Date.now();
    const address =
      channel === 'gmail' && kind !== 'reply'
        ? started(lookupPersonEmail(s, ctx.userId!, personId))
        : undefined;
    if (address) behind?.(address.catch(() => undefined));
    const r = await composeDraft(
      s,
      {
        userId: ctx.userId!,
        personId,
        kind,
        channel,
        goalId: optUuid(b, 'goalId') ?? null,
        replyToMessageId: optUuid(b, 'replyToMessageId'),
        ...group,
      },
      { onWords },
    );
    // the address is there with the draft when it can be found in time, as it always was; a streamed one is not held
    // back for it, and the address follows in the next pull
    if (address && !(onWords && behind))
      await lookupWithin(address, Math.max(0, EMAIL_DEADLINE_MS - (Date.now() - since))).catch(
        () => undefined,
      );
    return r.draft;
  };
  if (b.stream === true) return streamDraft(async (onWords) => toServerDraft(await write(onWords)), behind);
  return json(200, { draft: toServerDraft(await write()) });
}

/** What only the browser holds of a conversation: at most a dozen lines, each cut; a line that is not one is dropped. */
function conversationField(v: unknown): ComposeRequest['conversation'] {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .slice(-12)
    .filter(
      (m): m is { id?: unknown; at: string; out?: unknown; channel?: unknown; text: string } =>
        !!m && typeof m === 'object' && typeof m.text === 'string' && !Number.isNaN(Date.parse(m.at)),
    )
    .map((m, i) => ({
      id: typeof m.id === 'string' ? m.id.slice(0, 80) : `sent-${i}`,
      at: new Date(m.at).toISOString(),
      out: m.out === true,
      channel: typeof m.channel === 'string' ? m.channel.slice(0, 20) : 'other',
      text: m.text.slice(0, 1000),
    }));
  return out.length ? out : undefined;
}

async function words(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const kind = b.kind as MessageKind;
  if (!KINDS.includes(kind) || kind === 'forwardable_blurb') throw badRequest('kind is not a message kind');
  if (b.channel !== 'gmail' && b.channel !== 'linkedin') throw badRequest('channel is gmail or linkedin');
  const facts = optWords(b.facts, 'facts', 2500, true);
  const forwardNote = optWords(b.forwardNote, 'forwardNote', 2000, true);
  const current = optWords(b.current, 'current', 3000, true);
  const { changes } = groupFields({ changes: b.changes });
  const req: ComposeRequest = {
    userId: ctx.userId!,
    personId: uuid(b, 'personId'),
    kind,
    channel: b.channel,
    goalId: optUuid(b, 'goalId') ?? null,
    replyToMessageId: optUuid(b, 'replyToMessageId'),
    targetPersonId: optUuid(b, 'targetPersonId'),
    conversation: conversationField(b.conversation),
    ...(facts ? { facts } : {}),
    ...(kind === 'intro_request' && forwardNote ? { forwardNote, notePair: true } : {}),
    ...(current && changes ? { current } : {}),
    ...(changes ? { changes } : {}),
    ...(b.orbitStarted === true ? { orbitStarted: true } : {}),
    ...(Array.isArray(b.leaveOut)
      ? { leaveOut: b.leaveOut.filter((x): x is string => typeof x === 'string').slice(0, 20) }
      : {}),
  };
  const s = ctx.services();
  if (b.stream === true)
    return streamDraft((onWords) => composeWords(s, req, { onWords }), behindOf(ctx.waitUntil));
  return json(200, { draft: await composeWords(s, req) });
}

/**
 * An Instagram or X draft (plan 43 §4, §5 "Sending"): written as a short chat message, the way a LinkedIn one is, then
 * put on that channel, in the chat the student has with them when there is one. On Instagram, when they do not follow
 * the student, the draft carries the note that it lands in their requests. Sending it always takes the student's tap.
 * A source not offered or off for the student is 404 or 409.
 */
async function composeSocial(
  ctx: Ctx,
  channel: 'instagram' | 'x',
  kind: DraftComposeRequest['kind'],
  personId: string,
  b: Record<string, unknown>,
  onWords?: OnWords,
): Promise<DraftRow> {
  const userId = ctx.userId!;
  const name = channel === 'x' ? 'X' : 'Instagram';
  const env = channel === 'x' && ctx.env.x?.offered ? [...ctx.offered, 'x' as const] : ctx.offered;
  if (!(await isOffered(ctx.db, channel, env))) throw new HttpError(404, 'not_found', 'not found');
  if (!(await sourceIsOn(ctx.db, userId, channel, env)))
    throw new HttpError(409, 'source_off', `${name} is off. Turn it on in Settings first.`);
  const [acct] = await ctx.db.sql<{ status: string }>`
    select status from orbit.integration_accounts where user_id = ${userId}::uuid and provider = ${channel}`;
  if (acct?.status !== 'active') throw new HttpError(409, 'not_connected', `${name} is not connected`);
  const threads = started(ctx.db.sql<{ external_id: string }>`
    select external_id from orbit.threads
     where user_id = ${userId}::uuid and provider = ${channel} and participant_count <= 1
       and participant_person_ids @> array[${personId}]::uuid[]
     order by last_at desc nulls last limit 1`);
  const requests = started(
    channel === 'instagram' ? instagramRequestNote(ctx.db, userId, personId) : Promise.resolve(null),
  );
  const r = await composeDraft(
    ctx.services(),
    {
      userId,
      personId,
      kind,
      channel: 'linkedin',
      goesOn: channel,
      goalId: optUuid(b, 'goalId') ?? null,
      replyToMessageId: optUuid(b, 'replyToMessageId'),
      ...groupFields(b),
    },
    { onWords },
  );
  const [[t], note] = await Promise.all([threads, requests]);
  const [row] = await ctx.db.sql<DraftRow>`
    update orbit.drafts
       set channel = ${channel}, subject = null, thread_external_id = ${t?.external_id ?? null},
           ask = coalesce(ask, '{}'::jsonb) || ${{ channel, ...(note ? { note } : {}) }}::jsonb
     where id = ${r.draft.id}::uuid
    returning *`;
  return row ?? r.draft;
}

/**
 * `write` on an approval: who a message the student wrote in the app is for, and its kind. LinkedIn and email are
 * written this way (each on the tap that approves it); anything else is a 400.
 */
export function writtenDraft(b: Record<string, unknown>): DraftWrite | undefined {
  if (b.write === undefined || b.write === null) return undefined;
  const w = b.write as Record<string, unknown>;
  if (typeof w !== 'object' || Array.isArray(w)) throw badRequest('write is {personId, kind, channel}');
  if (w.channel !== 'linkedin' && w.channel !== 'gmail')
    throw badRequest('write.channel is linkedin or gmail');
  if (typeof w.personId !== 'string' || !UUID.test(w.personId))
    throw badRequest('write.personId is required');
  const kind = w.kind as DraftWrite['kind'];
  if (!KINDS.includes(kind)) throw badRequest('write.kind is not a message kind');
  if (w.channel === 'linkedin') return { personId: w.personId, kind, channel: 'linkedin' };
  const text = (v: unknown, max: number, name: string) => {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || v.length > max)
      throw badRequest(`write.${name} must be text of at most ${max}`);
    return v.trim() || undefined;
  };
  const to = text(w.to, 254, 'to');
  if (to && !/^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(to))
    throw badRequest('write.to is not an email address');
  const threadId = text(w.threadId, 200, 'threadId');
  const inReplyTo = text(w.inReplyTo, 998, 'inReplyTo');
  return {
    personId: w.personId,
    kind,
    channel: 'gmail',
    ...(to ? { to } : {}),
    ...(threadId ? { threadId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
  };
}

async function approve(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const draftId = uuid(b, 'draftId');
  const write = writtenDraft(b);
  // files the student attached (a resume): kept and listed on the draft before it is approved, since approving a
  // draft that is due now sends it
  const files = parseIncomingFiles(b.attachments);
  if (files) {
    // an email the student wrote in the app is kept first, so its files have a draft to go on
    if (write)
      await keepWrittenDraft(ctx.db, ctx.userId!, {
        draftId,
        write,
        confirm: b.confirm === true,
        ...(typeof b.body === 'string' ? { body: b.body } : {}),
        ...(typeof b.subject === 'string' || b.subject === null
          ? { subject: b.subject as string | null }
          : {}),
      });
    await loadDraft(ctx.db, ctx.userId!, draftId);
    await setDraftFiles(ctx.db, ctx.userId!, draftId, files);
  }
  const req = {
    draftId,
    sendAt: typeof b.sendAt === 'string' ? b.sendAt : undefined,
    confirm: b.confirm === true,
    ...(b.paced === true ? { paced: true } : {}),
    ...(b.pickedTime === true ? { pickedTime: true } : {}),
    // a LinkedIn follow-up approved to go on its own once the person accepts the request (nothing goes now)
    ...(b.afterAccept === true ? { afterAccept: true } : {}),
    // past the safe daily amount, chosen on this press
    ...(b.pastSafe === true ? { pastSafe: true } : {}),
    ...(typeof b.clickedAt === 'string' ? { clickedAt: b.clickedAt } : {}),
    ...(typeof b.undoSec === 'number' ? { undoSec: b.undoSec } : {}),
    // the words as the student left them (plan 29 §B2.4)
    ...(b.body !== undefined ? { body: b.body as string } : {}),
    ...(b.subject !== undefined ? { subject: b.subject as string | null } : {}),
    ...(write ? { write } : {}),
  };
  const behind = b.background === true ? behindOf(ctx.waitUntil) : undefined;
  return json(200, await approveAndSend(ctx.services(), ctx.userId!, req, behind));
}

async function cancel(ctx: Ctx): Promise<Response> {
  return json(200, { draft: await cancelDraft(ctx.db, ctx.userId!, uuid(await body(ctx), 'draftId')) });
}

async function discard(ctx: Ctx): Promise<Response> {
  return json(200, { draft: await discardDraft(ctx.db, ctx.userId!, uuid(await body(ctx), 'draftId')) });
}

export const draftRoutes: Record<string, Route> = {
  '/drafts/compose': { method: 'POST', auth: true, run: compose },
  '/drafts/words': { method: 'POST', auth: true, run: words },
  '/drafts/approve': { method: 'POST', auth: true, run: approve },
  '/drafts/cancel': { method: 'POST', auth: true, run: cancel },
  '/drafts/discard': { method: 'POST', auth: true, run: discard },
};
