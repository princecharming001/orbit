/**
 * The student's voice (plan 29 §B2.4, §B4):
 *   GET|POST /voice                 → {card, cardProse, notes, soundsLikeYou, relearnedAt}: the card in sentences,
 *                                      the notes in force, and how much recent drafts sound like the student
 *   POST /voice/notes {id, action}  → {note}: keep or forget one note; a forgotten note is never learned again
 *   POST /voice/tone {personId, tone?, length?} → {notes}: how the student writes to one person; tone null undoes it
 *   POST /voice/relearn             → {queued}: the sent mail embedded, the card learned again from it and the edits
 *                                      read into notes, in the background
 */
import type { VoiceNoteResponse, VoiceRelearnResponse, VoiceToneResponse } from '@orbit/core/server/api';
import { activeVoiceNotes } from '@orbit/core/style/voice';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { sourcesFor } from '../../_shared/sources/states.ts';
import { decideNote, queueRelearn, setTone, voiceStatus } from '../../_shared/voice/voice.ts';
import type { Ctx, Route } from '../api.ts';
import { body, uuid } from './body.ts';

async function status(ctx: Ctx): Promise<Response> {
  if (ctx.req.method === 'POST') await ctx.req.body?.cancel();
  return json(200, await voiceStatus(ctx.db, ctx.userId!, ctx.now()));
}

async function notes(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  if (typeof b.id !== 'string' || !b.id.trim() || b.id.length > 100) throw badRequest('id names a note');
  if (b.action !== 'keep' && b.action !== 'forget') throw badRequest('action is keep or forget');
  const note = await decideNote(ctx.db, ctx.userId!, b.id, b.action, ctx.now());
  if (!note) throw new HttpError(404, 'not_found', 'no such note');
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', ${`voice.note.${b.action}`}, 'users', ${ctx.userId!}, ${{ note: b.id }}::jsonb)`;
  const out: VoiceNoteResponse = { note };
  return json(200, out);
}

async function tone(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const personId = uuid(b, 'personId');
  if (
    b.tone !== undefined &&
    b.tone !== null &&
    b.tone !== 'casual' &&
    b.tone !== 'neutral' &&
    b.tone !== 'formal'
  )
    throw badRequest('tone is casual, neutral, formal or null');
  if (b.length !== undefined && b.length !== 'shorter' && b.length !== 'longer')
    throw badRequest('length is shorter or longer');
  if (b.tone === undefined && b.length === undefined) throw badRequest('nothing to change');
  const { excluded } = await sourcesFor(ctx.db, ctx.userId!, ctx.offered);
  const notes = await setTone(
    ctx.db,
    ctx.userId!,
    personId,
    { tone: b.tone, length: b.length },
    ctx.now(),
    excluded.providers,
  );
  if (!notes) throw new HttpError(404, 'not_found', 'no such person');
  await ctx.db.sql`
    insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
    values (${ctx.userId!}::uuid, 'user', 'voice.tone', 'people', ${personId},
            ${{ tone: b.tone ?? null, length: b.length ?? null }}::jsonb)`;
  const out: VoiceToneResponse = { notes: activeVoiceNotes(notes) };
  return json(200, out);
}

async function relearn(ctx: Ctx): Promise<Response> {
  await ctx.req.body?.cancel();
  await queueRelearn(ctx.services().queue, ctx.userId!, ctx.now());
  const out: VoiceRelearnResponse = { queued: true };
  return json(200, out);
}

export const voiceRoutes: Record<string, Route> = {
  '/voice': { method: 'GET|POST', auth: true, run: status },
  '/voice/notes': { method: 'POST', auth: true, run: notes },
  '/voice/tone': { method: 'POST', auth: true, run: tone },
  '/voice/relearn': { method: 'POST', auth: true, run: relearn },
};
