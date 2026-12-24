import type { CalendarEvent, ChatStage, CoffeeChat, OutboundMessage, Person, Suggestion } from '@orbit/core';
import { wentQuiet } from '@orbit/core';
import { db } from '../../db/schema';
import { outreachFunnelWho } from '../../engine/callsWeek';
import { notVolunteeredAmong } from '../../engine/coldPitch';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { thankedOn } from '../../engine/drafts';
import { activeGoals } from '../../engine/goals';
import { recentPaths } from '../../engine/paths';
import { readWaiting } from '../../engine/waiting';
import { waitingOnYou } from '../../engine/waitingOn';
import { isServerUser } from '../../integrations/orbitApi';
import { ago } from './chatContext';
import { chatModeNote, SETTINGS_ROUTE } from './mode';
import type { RouterContext } from './router';

/**
 * What the no-key router knows about the student when it reads a message: their people and companies, open cards,
 * unsent drafts, the next booked chat, goals, routes found in this tab and what is connected. The engine builds it for
 * every router turn; the offline simulation builds the same thing to see where a chip's message would go.
 */
export async function routerContextFor(
  userId: string,
  now: Date,
): Promise<Omit<RouterContext, 'registry' | 'thread'>> {
  const [all, companies, extra, user, more, settings, orgs, funnel] = await Promise.all([
    db.people.where('userId').equals(userId).toArray(),
    companiesFor(userId),
    routerExtras(userId, now),
    db.users.get(userId),
    routerMore(userId),
    db.settings.get(userId),
    db.organizations.toArray(),
    outreachFunnelWho(userId, now).catch(() => undefined),
  ]);
  const humans = all.filter((p) => p.isHuman);
  const firstName = (id: string) => {
    const p = all.find((x) => x.id === id);
    return p?.firstName || p?.displayName.split(' ')[0] || undefined;
  };
  const named = new Set(companies.map((c) => c.toLowerCase()));
  return {
    people: humans.filter((p) => !p.hiddenAt),
    hidden: humans.filter((p) => !!p.hiddenAt),
    companies,
    // what each company does, for the ones the student knows (an ask by field: "who do I know in finance")
    orgs: orgs
      .filter((o) => !!o.industry && named.has(o.name.toLowerCase()))
      .map((o) => ({ name: o.name, industry: o.industry })),
    funnel: funnel && {
      wrote: funnel.wrote,
      replied: funnel.replied,
      booked: funnel.booked,
      repliedNames: funnel.repliedIds.map(firstName).filter((n): n is string => !!n),
    },
    ...extra,
    ...more,
    now,
    weeklyTarget: settings?.weeklyOutreachTarget,
    firstName: user?.firstName,
    modeNote: chatModeNote()?.text ?? '',
    settingsHref: SETTINGS_ROUTE,
  };
}

async function companiesFor(userId: string): Promise<string[]> {
  const [targets, people] = await Promise.all([
    db.targetCompanies.where('userId').equals(userId).toArray(),
    db.people.where('userId').equals(userId).toArray(),
  ]);
  const names = new Set<string>();
  for (const t of targets) names.add(t.nameRaw);
  for (const p of people) if (p.currentOrganizationRaw) names.add(p.currentOrganizationRaw);
  return [...names];
}

/** "3 d ago" said in words: "3 days ago". */
const saidWhen = (s: string) =>
  s.replace(/^(\d+) d ago$/, '$1 days ago').replace(/^(\d+) wk ago$/, '$1 weeks ago');

/** The open cards, unsent drafts and next booked chat the router can name. */
async function routerExtras(userId: string, now: Date) {
  const [cards, drafts, events, integrations, allChats, allEvents, targetRows] = await Promise.all([
    db.suggestions
      .where('userId')
      .equals(userId)
      .filter((s) => s.status === 'pending')
      .toArray(),
    db.outbound
      .where('userId')
      .equals(userId)
      .filter((o) => ['draft', 'failed', 'handed_off'].includes(o.status))
      .toArray(),
    db.events
      .where('userId')
      .equals(userId)
      .filter((e) => e.status !== 'cancelled' && !!e.chatId && new Date(e.startAt).getTime() > now.getTime())
      .toArray(),
    db.integrations.where('userId').equals(userId).toArray(),
    db.chats.where('userId').equals(userId).toArray(),
    db.events.where('userId').equals(userId).toArray(),
    db.targetCompanies.where('userId').equals(userId).toArray(),
  ]);
  const live = integrations.some(
    (i) => i.provider === 'linkedin_live' && i.status !== 'revoked' && !!i.externalAccountId,
  );
  // a cold pitch is never named or counted as waiting: Orbit does not bring them up on its own
  const quiet = await notVolunteeredAmong(
    userId,
    cards.map((c) => c.personId),
  ).catch(() => new Set<string>());
  const open = cards.filter((c) => !c.personId || !quiet.has(c.personId));
  const [wrote, user, waiting] = await Promise.all([
    waitingOnYou(userId, now, { limit: 6 }).catch(() => []),
    db.users.get(userId),
    // the one definition of what is waiting (engine/waiting.ts): the Drafts badge, the Home line and every answer
    readWaiting(userId, now),
  ]);
  const next = events.sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  const nextChat = next?.chatId ? await db.chats.get(next.chatId) : undefined;
  const writing = await writingFacts({ cards: open, drafts, chats: allChats, events: allEvents, now, quiet });
  return {
    ...writing,
    openTargets: targetRows
      .filter((t) => t.status !== 'closed')
      .sort((a, b) => a.priority - b.priority || a.nameRaw.localeCompare(b.nameRaw))
      .map((t) => t.nameRaw),
    cards: open
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((c) => ({ id: c.id, personId: c.personId, kind: c.kind })),
    drafts: drafts
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((d) => ({
        id: d.id,
        personId: d.personId,
        status: d.status,
        kind: d.kind,
        body: d.bodyFinal ?? d.bodyDraft ?? '',
        subject: d.subject ?? undefined,
        suggestionId: d.suggestionId ?? undefined,
      })),
    nextChat: nextChat ? { personId: nextChat.personId } : undefined,
    goals: (await activeGoals(userId)).map((g) => ({ id: g.id, kind: g.kind, title: g.title })),
    paths: recentPaths(),
    account: isServerUser(userId),
    waiting: waiting.count,
    toSend: { messages: waiting.count, batches: waiting.batches.length, decisions: waiting.decisions.length },
    replyWaiting: wrote.map((w) => ({
      personId: w.personId,
      name: w.name,
      firstName: w.firstName,
      when: saidWhen(ago(w.at, now, user?.timezone || undefined)),
    })),
    // what is connected, the same way the snapshot's Setup line counts it
    setup: {
      linkedin: live || integrations.some((i) => i.provider === 'linkedin_csv'),
      linkedinLive: live,
      google: integrations.some((i) => i.provider === 'google' && i.status !== 'revoked'),
      demo: userId === DEMO_USER_ID,
    },
  };
}

const DAY = 86_400_000;

/**
 * What "write a thank you after my call", "everyone I met this week" and "all my follow-ups" point at, and where each
 * chat stands: read once from the rows the router context already holds.
 */
async function writingFacts(rows: {
  cards: Suggestion[];
  drafts: OutboundMessage[];
  chats: CoffeeChat[];
  events: CalendarEvent[];
  now: Date;
  quiet: Set<string>;
}): Promise<Pick<RouterContext, 'stages' | 'owedThanks' | 'metThisWeek' | 'followUps'>> {
  const { cards, drafts, chats, events, now, quiet } = rows;
  const live = chats
    .filter((c) => c.stage !== 'archived')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const stages: Record<string, ChatStage> = {};
  for (const c of live) if (!(c.personId in stages)) stages[c.personId] = c.stage;
  const open = (id?: string): id is string => !!id && !quiet.has(id);
  const thankCards = cards
    .filter((c) => c.kind === 'thank_you')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((c) => c.personId)
    .filter(open);
  const finished = live
    .filter((c) => c.stage === 'completed' && !!c.completedAt)
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
  const owed: string[] = [];
  for (const id of thankCards) if (!owed.includes(id)) owed.push(id);
  // a chat that finished in the last two weeks is owed a thank-you until one has gone
  for (const c of finished) {
    if (!open(c.personId) || owed.includes(c.personId)) continue;
    if (now.getTime() - Date.parse(c.completedAt!) > 14 * DAY) continue;
    if (!(await thankedOn(c.personId).catch(() => undefined))) owed.push(c.personId);
  }
  // met this week: a chat marked done, or a booked chat whose time has passed, in the last seven days
  const weekAgo = now.getTime() - 7 * DAY;
  const met: { id: string; at: string }[] = [];
  for (const c of finished)
    if (c.completedAt && Date.parse(c.completedAt) >= weekAgo)
      met.push({ id: c.personId, at: c.completedAt });
  const chatPerson = new Map(chats.map((c) => [c.id, c.personId]));
  for (const e of events) {
    const t = Date.parse(e.startAt);
    if (e.status === 'cancelled' || !e.chatId || t > now.getTime() || t < weekAgo) continue;
    const id = chatPerson.get(e.chatId);
    if (id) met.push({ id, at: e.startAt });
  }
  const metIds = [
    ...new Map(met.sort((a, b) => b.at.localeCompare(a.at)).map((m) => [m.id, m])).keys(),
  ].filter(open);
  // follow-ups: a follow-up card or draft is waiting, newest first, then the chats that went quiet ("bump everyone
  // who has not replied" means them too)
  const followIds = [
    ...cards.filter((c) => c.kind === 'follow_up_bump').map((c) => c.personId),
    ...drafts.filter((d) => d.kind === 'bump' && d.status === 'draft').map((d) => d.personId),
    ...live.filter((c) => wentQuiet(c, now)).map((c) => c.personId),
  ].filter(open);
  const wanted = [...new Set([...owed, ...metIds, ...followIds])];
  const found = wanted.length ? await db.people.bulkGet(wanted) : [];
  const nameOf = new Map(
    found.filter((p): p is Person => !!p && p.isHuman && !p.hiddenAt).map((p) => [p.id, p.displayName]),
  );
  const refs = (ids: string[]) =>
    [...new Set(ids)].flatMap((id) => (nameOf.has(id) ? [{ personId: id, name: nameOf.get(id)! }] : []));
  return { stages, owedThanks: refs(owed), metThisWeek: refs(metIds), followUps: refs(followIds) };
}

/** The rows a card button acts on, so the router can name them: open promises, target companies, recommendations,
 * warm-ups in progress, duplicate suggestions and notes that found nobody. */
async function routerMore(userId: string) {
  const [items, targets, recs, chats, merges, notes] = await Promise.all([
    db.actionItems
      .where('userId')
      .equals(userId)
      .filter((a) => a.status === 'open')
      .toArray(),
    db.targetCompanies.where('userId').equals(userId).toArray(),
    db.recommendations.where('userId').equals(userId).toArray(),
    db.chats
      .where('userId')
      .equals(userId)
      // a warm-up Orbit runs itself has no step for the student to mark or skip
      .filter((c) => c.stage === 'warming' && !!c.warmUp && c.warmUp.auto?.status !== 'running')
      .toArray(),
    db.merges
      .where('userId')
      .equals(userId)
      .filter((m) => m.status === 'pending')
      .toArray(),
    db.notes
      .where('userId')
      .equals(userId)
      .filter((n) => n.matchStatus === 'unmatched')
      .toArray(),
  ]);
  return {
    actionItems: items.map((a) => ({ id: a.id, personId: a.personId, text: a.text })),
    targets: targets.map((t) => ({
      id: t.id,
      name: t.nameRaw,
      priority: t.priority,
      closed: t.status === 'closed',
    })),
    recs: recs.map((r) => ({ id: r.id, personId: r.personId, status: r.status })),
    warmups: chats.map((c) => ({
      chatId: c.id,
      personId: c.personId,
      next: c.warmUp?.actions.find((a) => !a.doneAt && !a.skippedAt)?.id,
    })),
    merges: merges.map((m) => ({ id: m.id, personIds: [m.personAId, m.personBId] })),
    unmatchedNotes: notes.map((n) => ({ id: n.id, title: n.title, at: n.occurredAt })),
  };
}
