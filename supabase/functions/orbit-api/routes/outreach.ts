/**
 * Mass outreach (docs/plan/47-outreach-commands.md):
 *   POST /outreach/split {use, words, people} → {groups, unsure}: the batch's people sorted by the student's own words
 *                                               (_shared/outreach/split.ts); nothing is stored
 * When it cannot sort them the browser falls back to its own groups: 429 budget_exceeded (the AI allowance is used
 * up), 503 unconfigured or unavailable (no Claude, or it is switched off), 502 upstream (the model failed or refused).
 */
import type { OutreachSplitPerson, OutreachSplitRequest } from '@orbit/core/server/api';
import { badRequest, HttpError, json } from '../../_shared/http.ts';
import { splitPeople } from '../../_shared/outreach/split.ts';
import type { Ctx, Route } from '../api.ts';
import { body, optWords } from './body.ts';

export const SPLIT_WORDS_MAX = 600;
export const SPLIT_MAX_PEOPLE = 60;
const FACT_MAX = 200;
const MORE_MAX = 400;

const USES = ['message', 'split', 'group'] as const;

function peopleOf(v: unknown): OutreachSplitPerson[] {
  if (!Array.isArray(v) || !v.length) throw badRequest('people is required');
  if (v.length > SPLIT_MAX_PEOPLE) throw badRequest(`at most ${SPLIT_MAX_PEOPLE} people`);
  const byId = new Map<string, OutreachSplitPerson>();
  for (const x of v) {
    const p = (x ?? {}) as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id || p.id.length > 200 || typeof p.name !== 'string')
      throw badRequest('each person has an id and a name');
    if (byId.has(p.id)) continue;
    const fact = (k: string, max = FACT_MAX) => optWords(p[k], `people.${k}`, max);
    byId.set(p.id, {
      id: p.id,
      name: fact('name') ?? '',
      title: fact('title'),
      company: fact('company'),
      school: fact('school'),
      headline: fact('headline'),
      more: fact('more', MORE_MAX),
      ...(typeof p.connected === 'boolean' ? { connected: p.connected } : {}),
    });
  }
  return [...byId.values()];
}

async function split(ctx: Ctx): Promise<Response> {
  const b = await body(ctx);
  const use = USES.find((u) => u === b.use);
  if (!use) throw badRequest('use is message, split or group');
  const words = optWords(b.words, 'words', SPLIT_WORDS_MAX, true);
  if (!words) throw badRequest('words is required');
  const req: OutreachSplitRequest = { use, words, people: peopleOf(b.people) };
  const r = await splitPeople(ctx.services().claude, ctx.userId!, req);
  if (r.ok) return json(200, r.split);
  if ('unconfigured' in r)
    throw new HttpError(503, 'unconfigured', 'Claude is not set up on this server', {
      'x-orbit-connector': 'unconfigured',
    });
  if ('budgetExceeded' in r)
    throw r.cap === 'provider_off'
      ? new HttpError(503, 'unavailable', 'unavailable right now')
      : new HttpError(429, 'budget_exceeded', 'The AI allowance is used up for now.');
  throw new HttpError(502, 'upstream', 'These people could not be sorted right now.');
}

export const outreachRoutes: Record<string, Route> = {
  '/outreach/split': { method: 'POST', auth: true, run: split },
};
