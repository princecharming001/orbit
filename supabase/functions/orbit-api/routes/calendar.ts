/**
 * Calendar (§8.3):
 *   POST /calendar/slots {personId?, tz?, count?}  → {slots, tz}: free 30-minute slots on three different days
 *   POST /calendar/book {draftId, slotStart}       → {eventId} with invites sent, or {needsConsent: {url}} the first
 *                                                   time (calendar.events is asked for incrementally)
 *   POST /calendar/invite {…}                      → {eventId, meetUrl?}: the invite for a chat scheduled in the app, for
 *                                                   an account connected through Composio (others send it themselves)
 */
import type { InviteRequest } from '@orbit/core/server/api';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { bookSlot, inviteToChat, slotsFor } from '../../_shared/slots/slots.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optUuid, uuid } from './body.ts';

async function slots(ctx: Ctx): Promise<Response> {
  const b = await body(ctx, true);
  if (b.tz !== undefined && typeof b.tz !== 'string') throw badRequest('tz must be an IANA zone');
  const count = b.count === undefined ? undefined : Number(b.count);
  const r = await slotsFor(ctx.services(), ctx.userId!, {
    personId: optUuid(b, 'personId'),
    tz: b.tz as string | undefined,
    count: Number.isFinite(count) ? count : undefined,
  });
  return json(200, { slots: r.slots, tz: r.tz });
}

async function book(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  if (typeof b.slotStart !== 'string') throw badRequest('slotStart is required');
  const r = await bookSlot(
    ctx.services(),
    ctx.userId!,
    { draftId: uuid(b, 'draftId'), slotStart: b.slotStart },
    ctx.env.appUrl,
  );
  return json(200, r);
}

const words = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

async function invite(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const who = (b.attendee ?? {}) as { email?: unknown; name?: unknown };
  const email = words(who.email, 320);
  const summary = words(b.summary, 300);
  const requestId = words(b.requestId, 100);
  const start = Date.parse(String(b.startAt));
  const end = Date.parse(String(b.endAt));
  if (!email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email))
    throw badRequest('attendee.email is required');
  if (!summary || !requestId) throw badRequest('summary and requestId are required');
  if (!(end > start) || end - start > 24 * 3_600_000)
    throw badRequest('startAt and endAt must be a real time span');
  const [acct] = await ctx.db.sql<{ via: string }>`
    select via from orbit.integration_accounts
     where user_id = ${ctx.userId!}::uuid and provider = 'google' and is_primary`;
  if (acct?.via !== 'composio')
    throw new HttpError(
      409,
      'not_connected',
      'Connect your calendar in Settings, Integrations, then try again.',
    );
  const r: InviteRequest = {
    summary,
    description: words(b.description, 4000),
    location: words(b.location, 1000),
    startAt: new Date(start).toISOString(),
    endAt: new Date(end).toISOString(),
    timeZone: words(b.timeZone, 100),
    attendee: { email, name: words(who.name, 200) },
    meet: b.meet === true,
    requestId,
  };
  return json(200, await inviteToChat(ctx.services(), ctx.userId!, r));
}

export const calendarRoutes: Record<string, Route> = {
  '/calendar/slots': { method: 'POST', auth: true, run: slots },
  '/calendar/book': { method: 'POST', auth: true, run: book },
  '/calendar/invite': { method: 'POST', auth: true, run: invite },
};
