/**
 * The bullets on a Next steps tile for an exact action (engine/nextActions.ts): why this person, from what Orbit
 * holds about them. What ties the student to them comes first (people you both know, a school, an employer, what has
 * passed between you), then who the student knows at their company, then what is worth knowing about them (where they
 * were before, what they wrote). Never the day they were added, and never only where they work: the tile's own line
 * says that. Each bullet is a few words, with the whole sentence behind it for the hover.
 */
import type { NextAction, Person, Recommendation, User } from '@orbit/core';
import { normalizeCompany, whyThem } from '@orbit/core';
import { db } from '../db/schema';
import { addPoints, type StripBullet, tellsMore, whyLines } from './careerFeed';
import { type LoadedPointContext, loadPointContext, personPoints, whySignalsFor } from './personPoints';

export const STEP_BULLETS = 3;

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const nameOf = (p: Person) => p.displayName || p.firstName;
const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

/** Who the student knows at this person's company: someone they know well by name, else how many connections. */
export function insiders(
  person: Person,
  people: Iterable<Person>,
  /** the bullets above it: a friend one of them names is not named again */
  above: readonly StripBullet[] = [],
): StripBullet | undefined {
  const org = normalizeCompany(person.currentOrganizationRaw);
  if (!org) return undefined;
  const there: Person[] = [];
  for (const p of people)
    if (
      p.id !== person.id &&
      p.isHuman &&
      !p.hiddenAt &&
      p.firstName &&
      (p.linkedinConnectedOn || p.strength >= 0.3) &&
      normalizeCompany(p.currentOrganizationRaw) === org
    )
      there.push(p);
  if (!there.length) return undefined;
  there.sort((a, b) => b.strength - a.strength);
  const company = person.currentOrganizationRaw!.trim();
  const close = there.filter((p) => p.strength >= 0.4);
  const named = (close.length ? close : there).slice(0, 3);
  const rest = there.length - named.length;
  const names = named.map(nameOf);
  const who = rest ? `${names.join(', ')} and ${rest} other${rest === 1 ? '' : 's'} you know` : list(names);
  const full = `${who} ${there.length === 1 ? 'works' : 'work'} at ${company} too.`;
  const named0 = above.some((b) => b.text.split(/[^\p{L}\p{N}'-]+/u).includes(named[0]!.firstName));
  if (named0 && there.length === 1) return undefined;
  const text =
    there.length === 1
      ? `You know ${named[0]!.firstName} there`
      : close.length && !named0
        ? `You know ${close[0]!.firstName} and ${there.length - 1} other${there.length === 2 ? '' : 's'} there`
        : `You know ${there.length} people there`;
  return { text, full };
}

/** What a follow-up or an intro ask opens with: how long it has been quiet, or who makes the introduction. */
function lead(a: NextAction, why: { kind: string; text: string }[]): StripBullet[] {
  if (a.kind === 'follow_up') {
    const sent = /on your (.+?) (LinkedIn message|email)$/.exec(a.label);
    const out: StripBullet[] = [
      { text: a.reason, full: sent ? `You sent your ${sent[2]} on ${sent[1]}. ${a.reason}.` : undefined },
    ];
    if (a.topic) out.push({ text: `About “${a.topic}”` });
    return out;
  }
  if (a.kind === 'intro_ask') {
    const via = /^Ask (.+?) to introduce you to /.exec(a.label)?.[1];
    return [
      {
        text: via ? `Intro through ${via}` : 'Intro through a friend',
        full: why.find((w) => w.kind === 'warm_path')?.text,
      },
    ];
  }
  return [];
}

/** The bullets for one action, at most three. `ctx` holds everything read for the people on the strip. */
export function stepBullets(
  a: NextAction,
  person: Person,
  ctx: LoadedPointContext,
  rec: Pick<Recommendation, 'reasons'> & Partial<Pick<Recommendation, 'bestPath'>> = { reasons: [] },
): StripBullet[] {
  const via = a.viaPersonId ? ctx.people.get(a.viaPersonId) : undefined;
  const pctx = { ...ctx, dossier: ctx.dossiers.get(person.id) };
  const why = whyThem(whySignalsFor(person, rec, pctx, via), { filler: false });
  const out = lead(a, why);
  const add = (b: StripBullet | undefined) => {
    if (b && out.length < STEP_BULLETS && !out.some((x) => x.text === b.text)) out.push(b);
  };
  // what the lead has said already is not said again: the way in, or that the student wrote and heard nothing
  const rest = why.filter(
    (w) =>
      tellsMore(w) &&
      w.kind !== 'city' &&
      !(a.kind === 'intro_ask' && w.kind === 'warm_path') &&
      !(a.kind === 'follow_up' && w.kind === 'history'),
  );
  for (const b of whyLines(rest, person.currentOrganizationRaw, { max: STEP_BULLETS, counts: true })) add(b);
  add(insiders(person, ctx.people.values(), out));
  addPoints(out, personPoints(person, rec, pctx), person, STEP_BULLETS);
  for (const b of whyLines(
    why.filter((w) => w.kind === 'city'),
    person.currentOrganizationRaw,
  ))
    add(b);
  // little on record: why they fit what the student is after, then what the message can ask and how it goes
  const goal = why.find((w) => w.kind === 'goal');
  const target = whySignalsFor(person, rec, pctx).goal?.company;
  if (out.length < 2 && target)
    add({
      text: target.priority === 1 ? 'At one of your top targets' : 'At a company on your list',
      full: goal?.text,
    });
  if (out.length < 2 && a.kind !== 'follow_up' && a.topic && !/^their work\b/.test(a.topic))
    add({ text: cap(a.topic), full: `Your first message can ask about ${a.topic}.` });
  if (out.length < 2 && a.kind === 'email') add({ text: 'By email' });
  if (out.length < 2 && a.kind === 'linkedin_message')
    add({
      text: 'No request needed on LinkedIn',
      full: 'LinkedIn lets you message them now, with no request.',
    });
  return out;
}

/** The bullets for every action on the strip, by the action's key. Read once for all of them. */
export async function loadStepBullets(
  user: Pick<User, 'id' | 'school'>,
  actions: readonly NextAction[],
  now = new Date(),
): Promise<Map<string, StripBullet[]>> {
  const out = new Map<string, StripBullet[]>();
  if (!actions.length) return out;
  const ids = [...new Set(actions.map((a) => a.personId))];
  const [ctx, recs] = await Promise.all([
    loadPointContext(user, ids, now),
    db.recommendations.where('personId').anyOf(ids).toArray(),
  ]);
  const recOf = new Map(recs.map((r) => [r.personId, r]));
  for (const a of actions) {
    const p = ctx.people.get(a.personId);
    if (p) out.set(a.key, stepBullets(a, p, ctx, recOf.get(p.id)));
  }
  return out;
}
