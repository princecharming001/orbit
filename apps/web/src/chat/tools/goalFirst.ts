/**
 * Plan 23's tools: the plan from a job posting, and the week's chats. The weekly review's numbers come from
 * week_review (engine/weekReview.ts).
 */

import { pendingSuggestions } from '../../db/reads';
import { allPeople } from '../../db/rows';
import { db } from '../../db/schema';
import { afterText, type ChatRow, clockOf, dayKey, dayLabel, upcomingChats } from '../../engine/chatsView';
import { companyFindsForTurn, planPathsWeak } from '../../engine/companyFinds';
import { connectAddsLine, linkedInFileImported } from '../../engine/linkedinFile';
import { connectedNotetaker } from '../../engine/notesCheck';
import { upsertOrganization } from '../../engine/people';
import { realCalls } from '../../engine/realCalls';
import { planFromInput, postingLine, whenText } from '../../engine/targetPlan';
import { buildWeekReview } from '../../engine/weekReview';
import { z } from '../../zod';
import { type AnyTool, defineTool, ok, toModel } from './_shared';

export const planForPosting = defineTool({
  name: 'plan_for_posting',
  kind: 'write',
  description:
    'Call this when the student pastes a job posting link, pastes a posting\'s text, or says which role and company they are applying to ("I\'m applying to Stripe", "SWE intern at Ramp"). Orbit reads the posting and picks up to three people who can get them in (someone who recruits, someone on the team, someone who leads it), each with the way in and the day. The company is not added to their targets by this: the card has a Make it a target button the student presses if they want it there. Nothing is drafted or sent: the card\'s Draft all three does that.',
  input: z.object({
    url: z.string().optional().describe('The posting link, as pasted.'),
    text: z
      .string()
      .optional()
      .describe(
        'The posting text, or the role and company ("Software Engineer Intern at Stripe"), or a company.',
      ),
  }),
  capabilities: ['job_plan'],
  progress: 'Reading the posting',
  async execute(input, ctx) {
    const what = input.url?.trim() || input.text?.trim();
    if (!what) throw new Error('Paste the job link, or name the role and company.');
    // mentioning a company is not choosing it as a target: the plan is shown, and the card's button adds the target
    const r = await planFromInput(ctx.user, what, ctx.now, { addTarget: false });
    if (!r.ok) throw new Error(r.message);
    const p = r.plan;
    const names = new Map(
      (await db.people.bulkGet(p.steps.map((s) => s.personId))).filter((x) => !!x).map((x) => [x!.id, x!]),
    );
    const first = (id: string) => names.get(id)?.firstName ?? 'them';
    const steps = p.steps.map((s) => ({
      personId: s.personId,
      name: names.get(s.personId)?.displayName ?? s.found?.name,
      role: s.roleText,
      route: s.route.line,
      score: Math.round(s.route.score * 100),
      when: whenText(s, first, ctx.now, ctx.user.timezone),
    }));
    const target = await db.targetCompanies.get(p.targetCompanyId);
    // nobody in the network there: Orbit looks on LinkedIn by itself (the card shows the same kept lookup)
    const co = p.posting.company;
    // every pick a long shot counts as nobody: the best people there to write to directly lead
    const weak = p.steps.length > 0 && planPathsWeak(p.steps);
    const found =
      (!p.steps.length && p.cold) || weak
        ? await companyFindsForTurn(ctx.user, co, `${ctx.conversationId}|${ctx.said ?? ''}`, ctx.now).catch(
            () => undefined,
          )
        : undefined;
    const fresh = found?.people.filter((x) => !x.personId) ?? [];
    const notTarget = target
      ? ''
      : ` ${co} is not one of your targets: the card has a Make ${co} a target button if you want it there.`;
    const summary =
      weak && fresh.length
        ? `No strong way in, so here are the best people at ${co} to write to directly: ${fresh
            .slice(0, 3)
            .map((x) => (x.title ? `${x.name} (${x.title})` : x.name))
            .join(', ')}. Your plan's picks are long shots: ${steps.map((s) => s.name).join(', ')}.`
        : p.steps.length
          ? `Your plan for ${postingLine(p.posting)}: ${steps.map((s) => `${s.name} (${s.role}, ${s.when})`).join('; ')}. Nothing is drafted until you say so.`
          : p.cold
            ? fresh.length
              ? `Nobody you know is at ${co} yet, so Orbit looked on LinkedIn: ${fresh
                  .slice(0, 3)
                  .map((x) => (x.title ? `${x.name} (${x.title})` : x.name))
                  .join(
                    ', ',
                  )}${fresh.length > 3 ? ` and ${fresh.length - 3} more` : ''}. None are in your People until you pick one.`
              : found?.lookup.status === 'not_connected'
                ? (await linkedInFileImported(ctx.user.id))
                  ? connectAddsLine(co)
                  : `Nobody you know is at ${co} yet. Connect LinkedIn and Orbit finds people at ${co}.`
                : found?.lookup.status === 'none'
                  ? `Nobody you know is at ${co} yet, and Orbit found nobody at ${co} on LinkedIn. It looks again next week.`
                  : `Nobody you know is at ${co} yet.`
            : `Everyone Orbit would pick at ${co} is already in your pipeline.`;
    const said = summary + notTarget;
    const org = target?.organizationId ?? (await upsertOrganization(co))?.id;
    return ok(
      'plan',
      { planId: p.id },
      {
        posting: p.posting,
        steps,
        inPipeline: p.inPipeline,
        more: p.more,
        isTarget: !!target,
        ...(fresh.length
          ? {
              onLinkedIn: fresh
                .slice(0, 8)
                .map((x) => ({ name: x.name, title: x.title, degree: x.distance })),
            }
          : {}),
      },
      said,
      org ? `/companies/${org}` : undefined,
    );
  },
  toModel,
});

function rowOut(r: ChatRow, tz: string) {
  return {
    personId: r.person.id,
    name: r.person.displayName,
    at: r.startAt ? clockOf(r.startAt, tz) : undefined,
    minutes: r.minutes,
    // a call that is over has nothing to join
    join: r.after ? undefined : r.joinUrl,
    ...(r.otherJoinUrls?.length ? { alsoOnCalendarWith: r.otherJoinUrls } : {}),
    after: r.after ? afterText(r.after) : undefined,
  };
}

/** A chat as the chats card draws it: the face, when, and what came back or what is next. */
function chatCardRow(r: ChatRow, tz: string, when: string, href: string, now: Date) {
  return {
    personId: r.person.id,
    name: r.person.displayName,
    photoUrl: r.person.photoUrl,
    role: [r.person.currentTitle, r.person.currentOrganizationRaw].filter(Boolean).join(' at ') || undefined,
    when,
    time: r.startAt ? clockOf(r.startAt, tz) : undefined,
    // a chat that already happened is not under a day heading: its time says which day it was
    day: r.after && r.startAt ? dayLabel(dayKey(r.startAt, tz), now, tz) : undefined,
    minutes: r.minutes,
    // a call that is over has nothing to join
    join: r.after ? undefined : r.joinUrl,
    after: r.after
      ? afterText(r.after)
          .split(' · ')
          .map((x) => x.trim())
          .filter(Boolean)
      : undefined,
    href,
  };
}

export const listUpcomingChats = defineTool({
  name: 'list_upcoming_chats',
  kind: 'read',
  description:
    'Call this when the student asks about their coffee chats: who they are meeting today or this week, when the next chat is, what came back from a chat that just happened (notes in, a thank-you ready), or which chats have no time yet. Returns the days with each chat, the ones that just happened, and the ones agreed to with no time set.',
  input: z.object({}),
  capabilities: ['chats_upcoming'],
  progress: 'Looking at your chats',
  async execute(_input, ctx) {
    const userId = ctx.user.id;
    const tz = ctx.user.timezone || 'UTC';
    const [events, chats, people, notes, facts, suggestions, taker] = await Promise.all([
      db.events
        .where('userId')
        .equals(userId)
        .toArray()
        .then((all) => realCalls(userId, all)),
      db.chats.where('userId').equals(userId).toArray(),
      allPeople(userId),
      db.notes.where('userId').equals(userId).toArray(),
      db.facts.where('userId').equals(userId).toArray(),
      pendingSuggestions(userId),
      connectedNotetaker(userId),
    ]);
    const v = upcomingChats(
      { events, chats, people, notes, facts, suggestions, notetaker: taker?.name },
      ctx.now,
      tz,
    );
    const items = [
      ...v.justHappened.map((r) => ({
        text: `${r.person.displayName} · ${afterText(r.after!)}`,
        sub: 'Just happened',
        href: `/people/${r.person.id}`,
      })),
      ...v.days.flatMap((d) =>
        d.rows.map((r) => ({
          text: `${r.person.displayName} · ${clockOf(r.startAt!, tz)}`,
          sub: d.label,
          href: `/people/${r.person.id}?tab=facts&prep=1`,
        })),
      ),
      ...v.noTime.map((r) => ({
        text: `${r.person.displayName} · no time set`,
        sub: 'No time yet',
        href: `/people/${r.person.id}`,
      })),
    ];
    const n = v.days.reduce((k, d) => k + d.rows.length, 0);
    const summary = items.length
      ? `${n ? `${n} ${n === 1 ? 'chat' : 'chats'} coming up${v.todayCount ? `, ${v.todayCount} today` : ''}` : 'No chats coming up'}${v.justHappened.length ? `; ${v.justHappened.length} just happened` : ''}${v.noTime.length ? `; ${v.noTime.length} with no time yet` : ''}.`
      : 'No chats booked. When someone agrees to talk, it shows up in Conversations.';
    const chatCard = [
      ...v.justHappened.map((r) => chatCardRow(r, tz, 'Just happened', `/people/${r.person.id}`, ctx.now)),
      ...v.days.flatMap((d) =>
        d.rows.map((r) => chatCardRow(r, tz, d.label, `/people/${r.person.id}?tab=facts&prep=1`, ctx.now)),
      ),
      ...v.noTime.map((r) => chatCardRow(r, tz, 'No time yet', `/people/${r.person.id}`, ctx.now)),
    ];
    return ok(
      'list',
      { title: 'Your chats', items, chats: chatCard },
      {
        days: v.days.map((d) => ({ day: d.label, chats: d.rows.map((r) => rowOut(r, tz)) })),
        justHappened: v.justHappened.map((r) => rowOut(r, tz)),
        noTime: v.noTime.map((r) => rowOut(r, tz)),
      },
      summary,
      '/chats',
    );
  },
  toModel,
});

export const weekReviewTool = defineTool({
  name: 'week_review',
  kind: 'read',
  description:
    'Call this when the student asks how their week went, for their weekly review or recap, or what moved this week. Returns the week that ends on the last Sunday: how many they reached, who replied, chats booked and who went quiet against their weekly target, who moved, what is waiting on them, and next week. The same numbers as the Sunday review.',
  input: z.object({}),
  capabilities: ['week_review'],
  progress: 'Adding up your week',
  async execute(_input, ctx) {
    const r = await buildWeekReview(ctx.user, ctx.now);
    const names = (xs: { name: string }[]) => xs.map((x) => x.name);
    const out = {
      weekEnding: r.weekEnding,
      reached: names(r.reached),
      replied: names(r.replied),
      booked: names(r.booked),
      wentQuiet: names(r.quiet),
      weeklyTarget: r.target,
      moved: r.moved.map((m) => m.text),
      waitingCards: r.waiting.suggestionIds.length,
      overduePromises: r.waiting.overdue.map((o) => o.text),
      next: r.next,
      holiday: r.holiday,
    };
    const items = [
      ...r.moved.map((m) => ({ text: m.text, href: `/people/${m.personId}` })),
      ...(r.next.planLine ? [{ text: r.next.planLine }] : []),
    ];
    const faces = async (xs: { personId: string; name: string }[]) => {
      const rows = await db.people.bulkGet(xs.map((x) => x.personId));
      return xs.map((x, i) => ({ personId: x.personId, name: x.name, photoUrl: rows[i]?.photoUrl }));
    };
    const week = {
      target: r.target,
      reached: await faces(r.reached),
      replied: await faces(r.replied),
      booked: await faces(r.booked),
      quiet: await faces(r.quiet),
      moved: r.moved.map((m) => ({ personId: m.personId, name: m.name, text: m.text })),
    };
    return ok(
      'list',
      { title: `Your week: ${r.headline}`, items, week },
      out,
      `${r.headline}. Your target is ${r.target} first messages a week.${r.waiting.suggestionIds.length ? ` ${r.waiting.suggestionIds.length} waiting on you in Drafts.` : ''}`,
      '/inbox?review=1',
    );
  },
  toModel,
});

export const goalFirstTools: AnyTool[] = [planForPosting, listUpcomingChats, weekReviewTool];
