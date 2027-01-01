/** Read tools: a few broad lookups with filters, never one per page. Nothing here changes data. */

import type {
  CalendarEvent,
  CoffeeChat,
  OutboundMessage,
  PathsFindResponse,
  Person,
  Suggestion,
} from '@orbit/core';
import {
  ACTIVE_STAGES,
  buildIntroWeb,
  CLOSED_STAGES,
  conflictingFacts,
  describeIntroChain,
  draftWarmUpComment,
  FACT_TYPE_LABELS,
  FUNCTION_LABELS,
  findPlaybookSection,
  introStories,
  isColdPitch,
  KNOWLEDGE_IDS,
  keptOutOfSuggestions,
  MAX_WORDS,
  MESSAGE_KIND_LABELS,
  normalizeCompany,
  ownWordsOf,
  PACING_ENABLED,
  promiseText,
  REACH_BAND_LABELS,
  RELATIONSHIP_LABELS,
  STAGE_HELP,
  STAGE_LABELS,
  STAGE_ORDER,
  TARGET_STATUS_LABELS,
  TOUCHPOINT_LABELS,
  warmUpProgress,
  whyCard,
  whyThem,
  withoutRetiredTies,
  wordsIn,
} from '@orbit/core';
import { keysFor, kindOfOrg } from '@orbit/core/search';
import { eventsWith, notesAbout } from '../../db/reads';
import { allCompanies } from '../../db/rows';
import { db } from '../../db/schema';
import { raiseFirstSteps } from '../../engine/brief';
import { outreachFunnel } from '../../engine/callsWeek';
import { localScore } from '../../engine/closeness';
import { notVolunteeredAmong } from '../../engine/coldPitch';
import {
  type CompanyFind,
  type CompanyLookup,
  companyFindsForTurn,
  longShots,
  strongRoute,
  warmPathStrength,
} from '../../engine/companyFinds';
import { resolutionsFor, resolveCompanyRef } from '../../engine/companyRef';
import { contactOf, contactsFrom, contactWords, talkedSets } from '../../engine/contact';
import { conversationWith } from '../../engine/conversation';
import { DEMO_USER_ID } from '../../engine/demoUser';
import { lastInboundOf, liveChatOf, nextMessageKind } from '../../engine/drafts';
import { featureOn } from '../../engine/features';
import { afterSendText } from '../../engine/firstStep';
import { fitFor, type RankContext, rankContext, rankWays } from '../../engine/fitRank';
import { friendRouteOf, friendRoutes } from '../../engine/friends';
import { isGivenName } from '../../engine/given-names';
import {
  COMPANY_TEAM_LABELS,
  type CompanyReach,
  isColdDirect,
  isUnambiguous,
  rankReachTargets,
  reachCompany,
  reachPerson,
  WARMER_ROUTES_WHY,
} from '../../engine/graph';
import { broughtByExtension } from '../../engine/linkedinExtension';
import { linkedInLiveStatus } from '../../engine/linkedinLive';
import { linkedinFactsForMany } from '../../engine/linkedinReach';
import { mailAddress } from '../../engine/mailAddress';
import { namedPeopleLabel, previewNoteMatch } from '../../engine/notes';
import { ownFacts } from '../../engine/ownFacts';
import { findPathsOnServer, serverPathView } from '../../engine/paths';
import { loadPointContext, whySignalsFor } from '../../engine/personPoints';
import { wentQuiet } from '../../engine/pipeline';
import { buildPrep, personSummary } from '../../engine/prep';
import { realCalls } from '../../engine/realCalls';
import { introducerIdFor, isColdRecommendation } from '../../engine/recommend';
import { dossierView, localDossier } from '../../engine/research';
import { currentResumeFacets } from '../../engine/resume';
import { filterPeople, lastTouch, rankPeople } from '../../engine/search';
import {
  checkSendAllowed,
  draftEnvelope,
  googleSendActive,
  handoffLink,
  isConnectionNote,
  reviewDraft,
} from '../../engine/send';
import { allOf } from '../../engine/slightly';
import {
  firstsThisWeek,
  newestRepliesByPerson,
  nextStepTitle,
  notYetWritten,
  SUGGESTION_KIND_LABELS,
  todayCards,
  todaySummaryText,
  weekStats,
} from '../../engine/today';
import { newestCardsBrief, waitingFrom, waitingLine } from '../../engine/waiting';
import { waitingOnYou } from '../../engine/waitingOn';
import { villageAvailable, villageOffered, type WarmIntro, warmIntrosFor } from '../../engine/warmIntros';
import { hasLlm } from '../../integrations/anthropic';
import { currentGoogleToken, googleClientId } from '../../integrations/google';
import { CHAT_MODEL } from '../../integrations/llmState';
import { isServerUser } from '../../integrations/orbitApi';
import {
  dailyLlmCaps,
  hasSavedKey,
  keyRejected,
  llmFeatures,
  readPrefs,
  todaysLlmUsage,
} from '../../integrations/prefs';
import { sharedClaudeAvailable } from '../../integrations/shared-claude';
import { stepAddress } from '../../pages/onboardingSteps';
import { z } from '../../zod';
import { shortVersion } from '../agent/routerAsks';
import { clarifyResult, resolutionTerm } from '../clarify';
import { publishPartial } from '../partials';
import { SECTION_NAMES, SETTING_IDS, settingById, settingHref } from '../settingsMap';
import type { ResultEnvelope, ToolContext } from '../types';
import {
  type AnyTool,
  autoOpen,
  cardRef,
  chatRef,
  clip,
  defineTool,
  draftRef,
  fmtDay,
  fmtWhen,
  ok,
  type Packed,
  peopleById,
  personRef,
  plural,
  requireDraft,
  requirePerson,
  requireSuggestion,
  toModel,
  wrapped,
} from './_shared';

const STAGES = STAGE_ORDER as [CoffeeChat['stage'], ...CoffeeChat['stage'][]];
const DAY = 86_400_000;
/** What get_person hands the model by default (plan 35 A3): the last 6 messages at 400 characters, 15 timeline rows. */
export const PERSON_MESSAGES = 6;
export const PERSON_MESSAGE_CHARS = 400;
export const PERSON_TIMELINE = 15;
/** A note's raw text as the model reads it; the note page shows the whole of it. */
export const NOTE_CHARS = 1_200;

async function userRows<T>(
  table: { where: (k: string) => { equals: (v: string) => { toArray: () => Promise<T[]> } } },
  userId: string,
): Promise<T[]> {
  return table.where('userId').equals(userId).toArray();
}

// ---------- get_today_brief ----------

async function cardDetail(ctx: ToolContext, s: Suggestion, people: Map<string, Person>) {
  const person = s.personId ? people.get(s.personId) : undefined;
  const base = {
    ...cardRef(s, person),
    kindLabel: SUGGESTION_KIND_LABELS[s.kind].label,
    deferred: !!s.deferred,
    snoozedUntil: s.snoozedUntil,
  };
  const extra: Record<string, unknown> = {};
  if (s.kind === 'confirm_stage') {
    const ev =
      typeof s.payload.stageEventId === 'string'
        ? await db.stageEvents.get(s.payload.stageEventId)
        : undefined;
    extra.toStage = s.payload.toStage;
    extra.toStageLabel =
      typeof s.payload.toStage === 'string'
        ? STAGE_LABELS[s.payload.toStage as CoffeeChat['stage']]
        : undefined;
    if (ev?.evidenceRefTable === 'messages' && ev.evidenceRefId) {
      const m = await db.messages.get(ev.evidenceRefId);
      if (m) extra.evidence = wrapped(ctx, 'email', m.bodyText, 600);
    }
  }
  if (s.kind === 'confirm_intro' && typeof s.payload.messageId === 'string') {
    const m = await db.messages.get(s.payload.messageId);
    if (m) extra.evidence = wrapped(ctx, 'email', m.bodyText, 600);
    extra.threadId = s.payload.threadId;
    const intro = typeof s.payload.introducerId === 'string' ? people.get(s.payload.introducerId) : undefined;
    extra.introducer = intro?.displayName;
  }
  if (s.kind === 'confirm_merge') {
    extra.mergeId = s.payload.mergeId;
    const other =
      typeof s.payload.otherPersonId === 'string' ? people.get(s.payload.otherPersonId) : undefined;
    extra.otherPerson = other ? personRef(other) : undefined;
  }
  if (s.kind === 'warm_up_engage' && s.chatId) {
    const chat = await db.chats.get(s.chatId);
    const action = chat?.warmUp?.actions.find((a) => a.id === s.payload.actionId);
    if (action)
      extra.warmUpStep = {
        actionId: action.id,
        kind: action.kind,
        label: action.label,
        url: action.url,
        dueAt: action.dueAt,
      };
  }
  if (s.kind === 'action_item_reminder' && typeof s.payload.actionItemId === 'string') {
    const item = await db.actionItems.get(s.payload.actionItemId);
    if (item)
      extra.promise = {
        actionItemId: item.id,
        text: wrapped(ctx, 'promise', item.text, 200),
        dueAt: item.dueAt,
      };
  }
  if (s.kind === 'confirm_note_match') extra.noteId = s.payload.noteId;
  return { ...base, ...extra };
}

export const getTodayBrief = defineTool({
  name: 'get_today_brief',
  kind: 'read',
  description:
    "Call this when the student asks what is on their plate, what they should do today, who is waiting on them, how their week is going, or opens the chat with no question. Returns today's cards (with ids for the other tools), the cards that can wait, who wrote and waits on an answer (wroteToYou, with a gist of what they said; cold pitches are never in it), chats coming up this week, chats that went quiet, messages opened but not confirmed sent, drafts they started, people they added but never wrote to, this week's numbers and any integration problem. Pass cardId to read one card in detail (its evidence email, the merge candidates, the warm-up step).",
  input: z.object({
    cardId: z
      .string()
      .optional()
      .describe(
        'Read one card in detail instead of the whole brief (a suggestion id from a previous result).',
      ),
  }),
  capabilities: [
    'badge_pending_count',
    'daily_maintenance_auto',
    'card_review_draft',
    'card_warmup_open_linkedin',
    'today_write_to_added_person',
    'today_continue_draft',
    'today_open_prep',
    'pipeline_next_chip',
    'integration_fix_link',
    'card_note_match_pick',
    'demo_banner_keep_exploring',
    'demo_back_to_demo',
  ],
  progress: 'Looking at your day',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const now = ctx.now;
    // asking for Today is the moment to raise the next first message (after a send, or when the brief's was put away)
    if (!input.cardId) await raiseFirstSteps(ctx.user, now).catch(() => undefined);
    const [suggestions, briefs, events, people, outbound, chats, settings, integrations, batches] =
      await Promise.all([
        userRows<Suggestion>(db.suggestions, userId),
        db.briefs.where('userId').equals(userId).toArray(),
        userRows<CalendarEvent>(db.events, userId),
        userRows<Person>(db.people, userId),
        userRows<OutboundMessage>(db.outbound, userId),
        userRows<CoffeeChat>(db.chats, userId),
        db.settings.get(userId),
        db.integrations.where('userId').equals(userId).toArray(),
        db.batches.where('userId').equals(userId).toArray(),
      ]);
    const byId = new Map(people.map((p) => [p.id, p]));
    const calls = await realCalls(userId, events);
    if (input.cardId) {
      const s = await requireSuggestion(ctx, input.cardId);
      const detail = await cardDetail(ctx, s, byId);
      const draft = s.outboundMessageId ? await db.outbound.get(s.outboundMessageId) : undefined;
      const ui = { card: detail, draft };
      const model = {
        card: detail,
        draft: draft
          ? {
              ...draftRef(draft, s.personId ? byId.get(s.personId) : undefined),
              body: draft.bodyFinal ?? draft.bodyDraft,
            }
          : undefined,
      };
      return ok(
        'suggestion',
        ui,
        model,
        `${detail.kindLabel}${detail.person ? ` for ${detail.person}` : ''}: ${detail.reason}`,
        detail.href,
      );
    }
    // the brief that picks the day's cards, the one the badge and the Home line use (engine/waiting.ts)
    const latest = newestCardsBrief(briefs);
    // a cold pitch is never raised here, flagged or reading as selling (engine/coldPitch.ts)
    const quiet = await notVolunteeredAmong(
      userId,
      suggestions.map((s) => s.personId),
    );
    const live = suggestions.filter(
      (s) =>
        (s.status === 'pending' ||
          (s.status === 'snoozed' && !!s.snoozedUntil && new Date(s.snoozedUntil) <= now)) &&
        !(s.personId && quiet.has(s.personId)),
    );
    // who wrote and waits on an answer, pitches left out (engine/waitingOn.ts)
    const wrote = await waitingOnYou(userId, now, { limit: 6 });
    const today = todayCards(live, latest, now);
    const { more } = today;
    // what is waiting comes from the one definition the badge, the Home line and the morning brief read; the cards
    // listed are exactly the ones it counted (a message already opened in the mail app is counted as opened)
    const waiting = waitingFrom({ suggestions, outbound, latest, batches, people: byId, quiet, now });
    // questions from people whose messages read as sales: one quiet line at the end, never a row or a count
    const salesSeen = new Set<string>();
    const sales: { personId: string; name: string }[] = [];
    // a question still open, or one put away this week because its sender was flagged as a cold pitch
    const salesQuestion = (s: Suggestion) =>
      s.status === 'pending' ||
      (s.status === 'expired' &&
        s.expiredReason === 'cold_pitch' &&
        now.getTime() - new Date(s.decidedAt ?? s.createdAt).getTime() < 7 * DAY);
    for (const s of suggestions) {
      const pid = s.personId;
      if (
        s.kind !== 'needs_you' ||
        !salesQuestion(s) ||
        s.payload.closed ||
        !pid ||
        !quiet.has(pid) ||
        salesSeen.has(pid)
      )
        continue;
      salesSeen.add(pid);
      const name = byId.get(pid)?.displayName ?? (s.payload.personName as string | undefined);
      if (name && !byId.get(pid)?.hiddenAt) sales.push({ personId: pid, name });
    }
    const counted = new Set([...waiting.cards, ...waiting.decisions].map((s) => s.id));
    const cards = today.cards.filter((s) => counted.has(s.id));
    const upcoming = calls
      .filter(
        (e) =>
          e.status !== 'cancelled' &&
          new Date(e.startAt).getTime() > now.getTime() - 3_600_000 &&
          new Date(e.startAt).getTime() - now.getTime() < 7 * DAY &&
          e.attendeePersonIds.length > 0,
      )
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
    const visiblePeople = people.filter((p) => p.isHuman && !p.hiddenAt).length;
    const sentFirsts = firstsThisWeek(outbound, now);
    const toSend = {
      messages: waiting.count,
      batches: waiting.batches.length,
      decisions: waiting.decisions.length,
    };
    const summary = latest
      ? todaySummaryText(
          cards,
          calls,
          visiblePeople,
          now,
          toSend.messages || toSend.decisions ? waitingLine(toSend) : undefined,
          { people: byId, next: sentFirsts.length > 0 },
        )
      : 'Your first brief will appear here.';
    // a first message sent in the last two days with no answer yet: what Orbit does next, said once above the card
    const lastSent = [...sentFirsts].sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''))[0];
    const lastSentTo = lastSent ? byId.get(lastSent.personId) : undefined;
    const lastSentChat = lastSent ? chats.find((c) => c.personId === lastSent.personId) : undefined;
    const said =
      lastSent &&
      lastSentTo &&
      now.getTime() - new Date(lastSent.sentAt!).getTime() < 2 * DAY &&
      (!lastSentChat || lastSentChat.stage === 'outreach_sent')
        ? afterSendText(lastSentTo.displayName, lastSent.channel === 'linkedin' ? 'linkedin' : 'gmail')
        : undefined;
    const onToday = new Set([...cards, ...more].map((x) => x.chatId).filter(Boolean));
    const quietChats = chats
      .filter(
        (c) =>
          wentQuiet(c, now) &&
          !onToday.has(c.id) &&
          byId.get(c.personId) &&
          !keptOutOfSuggestions(byId.get(c.personId)),
      )
      .sort((a, b) => (a.lastOutboundAt ?? '').localeCompare(b.lastOutboundAt ?? ''));
    const shownDrafts = new Set([...cards, ...more].map((x) => x.outboundMessageId));
    const handedOff = outbound.filter((o) => o.status === 'handed_off' && !shownDrafts.has(o.id));
    // drafts the student started, a Send to many batch's own drafts left out (they are one item, the batch)
    const started = waiting.started;
    const toWrite = notYetWritten(people, chats, outbound, suggestions, now).slice(0, 3);
    const warming = chats
      .filter((c) => c.stage === 'warming' && c.warmUp && !keptOutOfSuggestions(byId.get(c.personId)))
      .map((c) => {
        const prog = warmUpProgress(c.warmUp!, now, ctx.user.timezone);
        const next = prog.ready ? undefined : c.warmUp!.actions.find((a) => !a.doneAt && !a.skippedAt);
        return {
          chatId: c.id,
          person: byId.get(c.personId)?.displayName,
          personId: c.personId,
          done: prog.done,
          total: prog.total,
          ready: prog.ready,
          readyFrom: fmtDay(prog.readyFrom, ctx),
          nextStep: next
            ? { actionId: next.id, label: next.label, url: next.url, dueAt: fmtDay(next.dueAt, ctx) }
            : undefined,
        };
      });
    const replies = await newestRepliesByPerson(userId, new Date(now.getTime() - 30 * 86_400_000));
    const funnel = await outreachFunnel(userId, now).catch(() => undefined);
    const week = weekStats(
      outbound,
      chats,
      people,
      settings?.weeklyOutreachTarget ?? 4,
      now,
      replies,
      funnel,
    );
    const problems = integrations
      .filter((i) => i.status === 'needs_reauth' || i.status === 'error')
      .map((i) => ({ provider: i.provider, error: i.lastError, href: '/settings/integrations' }));
    // the Drafts badge: the same number, from the same function
    const badge = waiting.count;
    const cardsOut = await Promise.all(cards.map((s) => cardDetail(ctx, s, byId)));
    const moreOut = more.map((s) => ({
      ...cardRef(s, s.personId ? byId.get(s.personId) : undefined),
      kindLabel: SUGGESTION_KIND_LABELS[s.kind].label,
    }));
    const ui = {
      ...(said ? { said } : {}),
      summary,
      briefDate: latest?.briefDate,
      cards: cardsOut,
      more: moreOut,
      upcoming,
      // the brief card's "Coming up" line: the next chat and who it is with
      nextUp: upcoming[0]
        ? {
            startAt: upcoming[0].startAt,
            title: upcoming[0].title,
            person: byId.get(upcoming[0].attendeePersonIds[0]!)?.displayName,
          }
        : undefined,
      quiet: quietChats,
      handedOff,
      started,
      toWrite,
      warming,
      week,
      problems,
      badge,
      // what is waiting, said once: messages (the badge), of them batches, and the things to decide; the card words it
      toSend: { ...toSend, extra: waiting.count - waiting.cards.length },
      sales,
      isDemo: ctx.user.id === DEMO_USER_ID,
    };
    const model = {
      summary,
      ...(said ? { justSent: said } : {}),
      briefDate: latest?.briefDate,
      cards: cardsOut,
      canWait: moreOut,
      comingUp: upcoming.slice(0, 8).map((e) => ({
        when: fmtWhen(e.startAt, ctx),
        title: e.title,
        people: e.attendeePersonIds.map((id) => byId.get(id)?.displayName).filter(Boolean),
        personIds: e.attendeePersonIds,
      })),
      wroteToYou: wrote.map((w) => ({
        personId: w.personId,
        person: w.name,
        channel: w.channel === 'linkedin' ? 'LinkedIn' : 'email',
        when: fmtWhen(w.at, ctx),
        gist: wrapped(ctx, w.channel === 'linkedin' ? 'linkedin_message' : 'email', w.text, 280),
        howToAnswer:
          'Say who wrote and, in a few words, what they said or asked, and call show_conversation for them so the card shows their message.',
      })),
      waitingOnReply: quietChats.slice(0, 6).map((c) => ({
        chatId: c.id,
        personId: c.personId,
        person: byId.get(c.personId)?.displayName,
        stage: STAGE_LABELS[c.stage],
        youWroteOn: fmtDay(c.lastOutboundAt, ctx),
      })),
      openedNotMarkedSent: handedOff.map((o) => draftRef(o, byId.get(o.personId))),
      draftsYouStarted: started.slice(0, 5).map((o) => draftRef(o, byId.get(o.personId))),
      peopleToWriteTo: toWrite.map((p) => personRef(p)),
      warmUps: warming,
      thisWeek: week,
      problems,
      draftsBadge: badge,
      // sales messages phrased as questions: left out of the rows and counts, shown as one collapsed line
      salesMessagesLeftOut: sales.length,
      waiting: {
        messagesToSend: toSend.messages,
        ofThemBatches: toSend.batches,
        thingsToDecide: toSend.decisions,
        say: waitingLine(toSend) || 'nothing is waiting',
      },
      isDemo: ui.isDemo,
    };
    return ok('brief', ui, model, summary, '/inbox');
  },
  toModel,
});

// ---------- list_pipeline ----------

export const listPipeline = defineTool({
  name: 'list_pipeline',
  kind: 'read',
  description:
    'Call this when the student asks where a chat stands, who is in a stage, which chats went quiet, how many people at a company are in the pipeline, or wants the board, table or companies view. Returns the chats with their person, stage, time in stage, next card and booked time. Filter by stage, company, target companies or quiet chats; closed stages (declined, no response, archived) only with includeClosed.',
  input: z.object({
    stage: z.enum(STAGES).optional().describe('Only chats in this stage.'),
    query: z.string().optional().describe('Only chats whose person name or company contains this text.'),
    targetsOnly: z.boolean().optional().describe('Only people at target companies.'),
    quietOnly: z
      .boolean()
      .optional()
      .describe("Only chats waiting a week or more for a reply to the student's last message."),
    includeClosed: z
      .boolean()
      .optional()
      .describe('Include declined, no response and archived chats (left out by default).'),
    view: z
      .enum(['board', 'table', 'companies'])
      .optional()
      .describe(
        'How to group the answer: by stage (board), as a flat sorted list (table), or by company (companies).',
      ),
    sortBy: z
      .enum(['stage', 'person', 'inStage', 'lastSent', 'lastReply', 'closeness'])
      .optional()
      .describe('Table order.'),
    limit: z.number().int().min(1).max(100).optional().describe('At most this many chats (default 40).'),
  }),
  capabilities: ['pipeline_view_switch', 'pipeline_filter', 'pipeline_sort', 'pipeline_open_company'],
  progress: 'Looking at your pipeline',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const [chats, people, suggestions, targets, events] = await Promise.all([
      userRows<CoffeeChat>(db.chats, userId),
      userRows<Person>(db.people, userId),
      userRows<Suggestion>(db.suggestions, userId),
      db.targetCompanies.where('userId').equals(userId).toArray(),
      userRows<CalendarEvent>(db.events, userId),
    ]);
    const byId = new Map(people.map((p) => [p.id, p]));
    const targetNames = new Set(targets.map((t) => normalizeCompany(t.nameRaw)));
    const q = input.query?.trim().toLowerCase();
    const closed = new Set(CLOSED_STAGES);
    let rows = chats
      .map((chat) => ({ chat, person: byId.get(chat.personId) }))
      .filter(
        (r): r is { chat: CoffeeChat; person: Person } =>
          !!r.person && r.person.isHuman && !keptOutOfSuggestions(r.person),
      )
      .filter((r) => (input.includeClosed || input.stage ? true : !closed.has(r.chat.stage)))
      .filter((r) => !input.stage || r.chat.stage === input.stage)
      .filter(
        (r) =>
          !q ||
          r.person.displayName.toLowerCase().includes(q) ||
          (r.person.currentOrganizationRaw ?? '').toLowerCase().includes(q),
      )
      .filter((r) => !input.targetsOnly || targetNames.has(normalizeCompany(r.person.currentOrganizationRaw)))
      .filter((r) => !input.quietOnly || wentQuiet(r.chat, ctx.now));
    const order = new Map(STAGE_ORDER.map((s, i) => [s, i]));
    const key = input.sortBy ?? 'stage';
    rows = rows.sort((a, b) => {
      switch (key) {
        case 'person':
          return a.person.displayName.localeCompare(b.person.displayName);
        case 'inStage':
          return a.chat.stageEnteredAt.localeCompare(b.chat.stageEnteredAt);
        case 'lastSent':
          return (b.chat.lastOutboundAt ?? '').localeCompare(a.chat.lastOutboundAt ?? '');
        case 'lastReply':
          return (b.chat.lastInboundAt ?? '').localeCompare(a.chat.lastInboundAt ?? '');
        case 'closeness':
          return b.person.strength - a.person.strength;
        default:
          return (
            (order.get(a.chat.stage) ?? 99) - (order.get(b.chat.stage) ?? 99) ||
            b.chat.updatedAt.localeCompare(a.chat.updatedAt)
          );
      }
    });
    const total = rows.length;
    rows = rows.slice(0, input.limit ?? 40);
    const meetingFor = (c: CoffeeChat) =>
      events
        .filter(
          (e) =>
            e.status !== 'cancelled' &&
            (e.chatId === c.id || e.attendeePersonIds.includes(c.personId)) &&
            new Date(e.endAt) > ctx.now,
        )
        .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
    const list = rows.map(({ chat, person }) => {
      const next = suggestions.find(
        (s) => s.status === 'pending' && (s.chatId === chat.id || (s.personId === person.id && !s.chatId)),
      );
      const meeting = chat.stage === 'scheduled' ? meetingFor(chat) : undefined;
      return {
        ...chatRef(chat),
        person: person.displayName,
        title: person.currentTitle,
        company: person.currentOrganizationRaw,
        isTarget: targetNames.has(normalizeCompany(person.currentOrganizationRaw)),
        daysInStage: Math.max(
          0,
          Math.round((ctx.now.getTime() - new Date(chat.stageEnteredAt).getTime()) / DAY),
        ),
        quiet: wentQuiet(chat, ctx.now),
        youWroteOn: fmtDay(chat.lastOutboundAt, ctx),
        theyWroteOn: fmtDay(chat.lastInboundAt, ctx),
        meetingAt: meeting
          ? fmtWhen(meeting.startAt, ctx)
          : chat.stage === 'scheduled'
            ? 'time not set'
            : undefined,
        warmUp: chat.warmUp
          ? `${chat.warmUp.actions.filter((a) => a.doneAt).length} of ${chat.warmUp.actions.length} steps`
          : undefined,
        nextCard: next
          ? {
              id: next.id,
              kind: SUGGESTION_KIND_LABELS[next.kind].label,
              // what the row says is next, with the person in it ("Find a time with Maya"); a stage Orbit read from
              // an email asks the student to confirm it
              title:
                next.kind === 'confirm_stage'
                  ? `Confirm ${person.firstName}'s stage`
                  : nextStepTitle(next.kind, person.firstName),
              href: `/inbox?card=${next.id}`,
            }
          : undefined,
        href: `/people/${person.id}`,
      };
    });
    const counts: Record<string, number> = {};
    for (const c of chats)
      if (byId.get(c.personId) && !keptOutOfSuggestions(byId.get(c.personId)))
        counts[c.stage] = (counts[c.stage] ?? 0) + 1;
    const byCompany =
      input.view === 'companies'
        ? Object.values(
            list.reduce<Record<string, { company: string; isTarget: boolean; chats: typeof list }>>(
              (acc, r) => {
                const k = normalizeCompany(r.company) || 'other';
                acc[k] ??= { company: r.company ?? 'No company', isTarget: r.isTarget, chats: [] };
                acc[k].chats.push(r);
                return acc;
              },
              {},
            ),
          )
        : undefined;
    const view = input.view ?? 'board';
    // the People page: its board, or its list for the table (companies has its own view there too)
    const href = `/people?view=${view === 'table' ? 'list' : view}${input.quietOnly ? '&quiet=1' : ''}`;
    // said plainly: "3 chats are in Replied", "2 chats have gone quiet", "22 chats in your pipeline"
    const n = plural(total, 'chat');
    const are = total === 1 ? 'is' : 'are';
    const what = input.quietOnly
      ? `${n} ${total === 1 ? 'has' : 'have'} gone quiet${input.stage ? ` in ${STAGE_LABELS[input.stage]}` : ''}`
      : input.stage
        ? `${n} ${are} in ${STAGE_LABELS[input.stage]}`
        : `${n} in your pipeline`;
    const summary = total
      ? `${what}${total > list.length ? `, showing ${list.length}` : ''}.`
      : input.quietOnly && !input.stage
        ? chats.some((c) => c.lastOutboundAt)
          ? 'Nobody has gone quiet yet.'
          : 'Nobody has gone quiet, because you have not written to anyone yet. Ask what to do first.'
        : 'No chats match that.';
    // the stage counts belong on the whole pipeline, not on one stage or the quiet ones
    const ui = { rows: list, counts, byCompany, view, total, whole: !input.stage && !input.quietOnly };
    const model = {
      total,
      counts: Object.fromEntries(
        Object.entries(counts).map(([k, v]) => [STAGE_LABELS[k as CoffeeChat['stage']], v]),
      ),
      activeStages: ACTIVE_STAGES.map((s) => STAGE_LABELS[s]),
      chats: byCompany ?? list,
    };
    return ok('pipeline', ui, model, summary, href);
  },
  toModel,
});

// ---------- search_people ----------

export const searchPeople = defineTool({
  name: 'search_people',
  kind: 'read',
  description:
    'Call this first whenever the student names a person, so you have their id for the other tools, and for simple lists: who their closest ties are, their alumni, people with a chat, people at target companies, or hidden people. Returns ranked matches (exact name first, then prefix, then company or title). If several people match a name, ask the student which one before writing anything. Who fits a description (a role, a kind of company such as YC, a school, a place, a topic) goes to search_network instead.',
  input: z.object({
    query: z
      .string()
      .optional()
      .describe('A name, first name, company or title. Empty lists the closest people.'),
    filter: z
      .enum(['all', 'alumni', 'strong', 'chats', 'targets', 'talked', 'not_talked', 'hidden'])
      .optional()
      .describe(
        "Everyone, alumni of the student's school, close ties (closeness at least 0.6), people with a chat, people at target companies, talked to or not, or hidden people.",
      ),
    sort: z
      .enum(['strength', 'recent', 'name'])
      .optional()
      .describe('By closeness (default), most recent touch, or name.'),
    limit: z.number().int().min(1).max(50).optional().describe('At most this many people (default 8).'),
  }),
  capabilities: ['palette_search', 'nav_go', 'map_select_person'],
  progress: 'Searching your people',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const [people, chats, targets] = await Promise.all([
      userRows<Person>(db.people, userId),
      userRows<CoffeeChat>(db.chats, userId),
      db.targetCompanies.where('userId').equals(userId).toArray(),
    ]);
    const limit = input.limit ?? 8;
    const activeChat = new Map(chats.filter((c) => c.stage !== 'archived').map((c) => [c.personId, c]));
    const filter = input.filter ?? 'all';
    const list =
      filter === 'all' && !input.sort
        ? rankPeople(people, input.query ?? '', limit)
        : filterPeople(people, {
            query: input.query,
            filter,
            sort: input.sort,
            activeChat: new Set(activeChat.keys()),
            targetNames: new Set(targets.map((t) => t.nameRaw.toLowerCase())),
            ...(filter === 'talked' || filter === 'not_talked'
              ? talkedSets(contactsFrom(people, chats))
              : {}),
          }).slice(0, limit);
    const q = input.query?.trim();
    // a name ("Lena", "Ana P") asks which person; a company or title ("W26", "Stripe") is a list, not a pick
    const nameQuery = !!q && looksLikeName(q, list);
    // plan 37: a name that fits several people is a question back, never a guess; a pick earlier in this
    // conversation answers it
    if (q && nameQuery && filter === 'all' && !input.sort) {
      const named = namedBy(q, list);
      const picked = (await resolutionsFor(ctx.conversationId)).find(
        (r) => r.about === 'person' && r.term === resolutionTerm('person', q),
      );
      const settled = picked && people.find((p) => p.id === picked.id && !p.hiddenAt);
      if (settled) list.splice(0, list.length, settled);
      else if (named.length > 1 && !named.some((p) => p.displayName.toLowerCase() === q.toLowerCase()))
        return clarifyResult(
          'person',
          q,
          named.slice(0, 6).map((p) => ({
            id: p.id,
            label: p.displayName,
            sub: [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' at ') || undefined,
          })),
        );
    }
    const rows = list.map((p) => {
      const chat = activeChat.get(p.id);
      return {
        ...personRef(p),
        relationship: p.relationshipType === 'unknown' ? undefined : RELATIONSHIP_LABELS[p.relationshipType],
        alum: !!p.isAlumni,
        closeness: localScore(p).score,
        lastTouch: fmtDay(lastTouch(p), ctx),
        stage: chat ? STAGE_LABELS[chat.stage] : undefined,
        chatId: chat?.id,
        hidden: !!p.hiddenAt,
      };
    });
    const summary = rows.length
      ? `${plural(rows.length, 'person', 'people')} match${rows.length === 1 ? 'es' : ''}${q ? ` "${q}"` : ''}${rows.length > 1 && nameQuery ? '. Check which one is meant before acting.' : '.'}`
      : q
        ? `Nobody named or at "${q}" is in Orbit yet.`
        : 'Nobody is in Orbit yet.';
    // the line under each name on the card is who they say they are (their headline); the model reads it marked as
    // their own words
    const headlines = list.map((p) => p.headline?.replace(/\s+/g, ' ').trim() || undefined);
    return ok(
      'people',
      {
        people: rows.map((r, i) => (headlines[i] ? { ...r, headline: headlines[i] } : r)),
        query: q,
        filter,
        nameQuery,
      },
      {
        people: rows.map((r, i) =>
          headlines[i] ? { ...r, headline: wrapped(ctx, 'linkedin', headlines[i], 160) } : r,
        ),
        ambiguous: rows.length > 1 && nameQuery,
      },
      summary,
      '/people?view=list',
    );
  },
  toModel,
});

/** The people a name query names: the whole name, the first name, or the start of the name ("Lena", "Lena N"). */
export function namedBy<P extends Pick<Person, 'displayName' | 'firstName'>>(q: string, people: P[]): P[] {
  const s = q.trim().toLowerCase().replace(/\s+/g, ' ');
  return people.filter((p) => {
    const name = p.displayName.toLowerCase();
    return (
      name === s ||
      p.firstName.toLowerCase() === s ||
      name.startsWith(`${s} `) ||
      (s.includes(' ') && name.startsWith(s))
    );
  });
}

/** A query that names a person: its first word is a given name, or it starts someone's name. */
export function looksLikeName(q: string, people: readonly Pick<Person, 'displayName'>[]): boolean {
  const lower = q.toLowerCase();
  const first = lower.split(/\s+/)[0] ?? '';
  if (first.length > 1 && isGivenName(first)) return true;
  return people.some((p) => {
    const name = p.displayName.toLowerCase();
    return name.startsWith(lower) || name.split(/\s+/).some((w) => w.length > 1 && w === first);
  });
}

// ---------- get_person ----------

const PERSON_SECTIONS = [
  'facts',
  'timeline',
  'conversation',
  'prep',
  'drafts',
  'connections',
  'notes',
  'promises',
] as const;

export const getPerson = defineTool({
  name: 'get_person',
  kind: 'read',
  description:
    'Call this when the student asks about one person: who they are, what Orbit knows about them, when they last talked, their chat stage and booked time, what they wrote and what the student wrote back (conversation: the latest email and LinkedIn messages, for drafting; to show the student what someone said, "what did she say?", use show_conversation instead), their drafts, who they know, their warm-up, their promises, or prep for a chat with them (goal, ask, questions, logistics, a 30 second intro, and with prep what their research brief says they did lately and its openers). Needs a personId from search_people. Facts and prep help most with writing. Prep asks: the app prints the questions; never list.',
  input: z.object({
    personId: z.string().describe('The person id (from search_people).'),
    include: z
      .array(z.enum(PERSON_SECTIONS))
      .optional()
      .describe(
        'Sections to include: facts, timeline, conversation (the latest messages both ways, email and LinkedIn), prep, drafts, connections (who they know), notes, promises. Default: facts and drafts.',
      ),
  }),
  capabilities: [
    'person_prep_view',
    'research_call_prep',
    'person_open_linkedin',
    'person_email_link',
    'person_continue_draft',
    'map_hover',
  ],
  progress: 'Reading their page',
  async execute(input, ctx) {
    const person = await requirePerson(ctx, input.personId);
    const want = new Set(input.include ?? ['facts', 'drafts']);
    const [chats, facts, tps, items, drafts, events, notes, waiting] = await Promise.all([
      db.chats.where('personId').equals(person.id).toArray(),
      db.facts
        .where('personId')
        .equals(person.id)
        .filter((f) => !f.deletedAt)
        .toArray(),
      db.touchpoints.where('personId').equals(person.id).toArray(),
      db.actionItems.where('personId').equals(person.id).toArray(),
      db.outbound.where('personId').equals(person.id).toArray(),
      eventsWith(ctx.user.id, person.id).then((all) => all.filter((e) => e.status !== 'cancelled')),
      notesAbout(ctx.user.id, person.id),
      db.suggestions
        .where('personId')
        .equals(person.id)
        .filter((s) => s.status === 'pending')
        .toArray(),
    ]);
    const chat = chats.find((c) => c.stage !== 'archived') ?? chats[0];
    const nextEvent = events
      .filter((e) => new Date(e.endAt) > ctx.now)
      .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
    const live = person.summary
      ? undefined
      : personSummary({ user: ctx.user, person, facts, touchpoints: tps, now: ctx.now });
    const header = {
      ...personRef(person),
      headline: person.headline,
      location: person.location,
      school: person.school,
      alum: !!person.isAlumni,
      email: mailAddress(person),
      mailto: person.primaryEmail ? `mailto:${mailAddress(person)}` : undefined,
      linkedinUrl: person.linkedinUrl,
      relationship: RELATIONSHIP_LABELS[person.relationshipType],
      closeness: localScore(person).score,
      // what has passed between them, dated: "In touch Sep 14", "You wrote Oct 3. No reply seen"
      lastTouch: contactWords(contactOf(person, chats), ctx.now) ?? fmtDay(lastTouch(person), ctx),
      hidden: !!person.hiddenAt,
      tags: person.tags,
      stage: chat ? STAGE_LABELS[chat.stage] : undefined,
      chat: chat ? chatRef(chat) : undefined,
      nextMeeting: nextEvent
        ? fmtWhen(nextEvent.startAt, ctx)
        : chat?.stage === 'scheduled'
          ? 'booked, time not set'
          : undefined,
      summary: wrapped(ctx, 'summary', person.summary ?? live?.summary, 600),
      talkingPoints: (person.summary ? person.talkingPoints : live?.talkingPoints)?.map((t) =>
        wrapped(ctx, 'talking_point', t, 200),
      ),
      warmUp: chat?.warmUp
        ? {
            chatId: chat.id,
            readyAt: fmtDay(chat.warmUp.readyAt, ctx),
            // Orbit runs the steps from the student's LinkedIn (running), has finished them (done), or stopped and
            // handed the rest back (stopped); unset: the student does each step
            ...(chat.warmUp.auto ? { orbitRunsIt: chat.warmUp.auto.status } : {}),
            steps: chat.warmUp.actions.map((a) => ({
              actionId: a.id,
              kind: a.kind,
              label: a.label,
              url: a.url,
              dueAt: fmtDay(a.dueAt, ctx),
              done: !!a.doneAt,
              skipped: !!a.skippedAt,
            })),
          }
        : undefined,
      cards: waiting.map((s) => ({ ...cardRef(s, person), kindLabel: SUGGESTION_KIND_LABELS[s.kind].label })),
    };
    const out: Record<string, unknown> = { ...header };
    if (want.has('facts')) {
      const conflicts = conflictingFacts(facts);
      out.facts = facts.map((f) => ({
        id: f.id,
        type: f.type,
        typeLabel: FACT_TYPE_LABELS[f.type],
        text: wrapped(ctx, 'fact', f.text, 300),
        source: f.sourceTable,
        when: fmtDay(f.occurredAt, ctx),
        conflictsWith: conflicts.get(f.id) ? wrapped(ctx, 'fact', conflicts.get(f.id), 200) : undefined,
      }));
    }
    if (want.has('timeline')) {
      const tl = [
        ...tps.map((t) => ({
          at: t.occurredAt,
          kind: t.kind,
          text: wrapped(ctx, 'touchpoint', t.summary ?? TOUCHPOINT_LABELS[t.kind], 200),
        })),
        ...drafts
          .filter(
            (d) => d.status === 'sent' && !tps.some((t) => t.refTable === 'outbound' && t.refId === d.id),
          )
          .map((d) => ({ at: d.sentAt!, kind: 'sent', text: `${MESSAGE_KIND_LABELS[d.kind]} sent` })),
      ]
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, PERSON_TIMELINE)
        .map((t) => ({ ...t, when: fmtWhen(t.at, ctx) }));
      out.timeline = tl;
    }
    // the messages themselves, every channel Orbit reads (plan 25): email and LinkedIn
    if (want.has('conversation'))
      out.conversation = (await conversationWith(ctx.user.id, person.id))
        .slice(-PERSON_MESSAGES)
        .map((m) => ({
          from: m.out ? 'student' : person.firstName,
          channel: m.channel === 'linkedin' ? 'LinkedIn' : 'email',
          when: fmtWhen(m.at, ctx),
          subject: m.subject ? wrapped(ctx, 'email', m.subject, 160) : undefined,
          text: wrapped(
            ctx,
            m.channel === 'linkedin' ? 'linkedin_message' : 'email',
            m.text,
            PERSON_MESSAGE_CHARS,
          ),
          sending: m.pending || undefined,
        }));
    if (want.has('drafts'))
      out.drafts = drafts
        .filter((d) => d.status !== 'cancelled')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 10)
        .map((d) => draftRef(d, person));
    if (want.has('promises'))
      out.promises = items
        .filter((i) => i.status === 'open')
        .map((i) => ({
          actionItemId: i.id,
          text: wrapped(ctx, 'promise', promiseText(i.text, person.firstName), 200),
          dueAt: fmtDay(i.dueAt, ctx),
        }));
    if (want.has('notes'))
      out.notes = notes
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .slice(0, 5)
        .map((n) => ({
          noteId: n.id,
          when: fmtDay(n.occurredAt, ctx),
          source: n.source,
          summary: wrapped(ctx, 'note', n.summary ?? n.rawText, 500),
        }));
    if (want.has('connections')) {
      const edges = withoutRetiredTies(
        await db.edges.where('personAId').equals(person.id).or('personBId').equals(person.id).toArray(),
      );
      const ids = edges.map((e) => (e.personAId === person.id ? e.personBId : e.personAId));
      const others = await peopleById(ids);
      out.connections = edges
        .map((e) => ({ edge: e, other: others.get(e.personAId === person.id ? e.personBId : e.personAId) }))
        .filter((x) => x.other && !x.other.hiddenAt)
        .sort((a, b) => b.edge.weight - a.edge.weight)
        .slice(0, 15)
        .map((x) => ({
          ...personRef(x.other!),
          tie: Math.round(x.edge.weight * 100) / 100,
          how: wrapped(ctx, 'edge', x.edge.evidence.text, 160),
        }));
    }
    if (want.has('prep')) {
      const goals = await db.goals.get(ctx.user.id);
      const plan = buildPrep({
        user: ctx.user,
        goals: goals ?? undefined,
        person,
        facts,
        chats,
        event: nextEvent,
        resumeFacets: await currentResumeFacets(ctx.user.id),
        now: ctx.now,
      });
      out.prep = {
        ...plan,
        picked: chat?.prepQuestions ?? [],
        chatId: chat?.id,
        canPick: !!chat,
        suggestedNamesWelcome: !!(
          chat?.completedAt || ['completed', 'followed_up', 'nurturing'].includes(chat?.stage ?? '')
        ),
      };
      // what the research brief says they have been up to, and its openers (never started from here)
      const brief = await localDossier(person.id);
      if (brief && (brief.status === 'ready' || brief.status === 'partial')) {
        const v = dossierView(brief);
        out.research = {
          lately: v.recently
            .slice(0, 3)
            .map((c) => ({ text: wrapped(ctx, 'dossier', c.text, 300), date: c.date })),
          openers: v.openers
            .filter((o) => o.support !== 'partial')
            .map((o) => wrapped(ctx, 'dossier', o.text, 300)),
          company: v.company.slice(0, 3).map((c) => wrapped(ctx, 'dossier', c.text, 300)),
          sources: v.sources.length,
        };
      } else out.research = { none: true, where: 'the Deep research button on their About tab' };
    }
    const next = await nextMessageKind(ctx.user, person.id, ctx.now);
    out.nextMessage =
      'kind' in next ? { kind: next.kind, label: MESSAGE_KIND_LABELS[next.kind] } : { wait: next.wait };
    const summary = `${person.displayName}${person.currentTitle ? `, ${person.currentTitle}` : ''}${person.currentOrganizationRaw ? ` at ${person.currentOrganizationRaw}` : ''}. ${chat ? `Chat stage: ${STAGE_LABELS[chat.stage]}.` : 'No chat yet.'} ${plural(ownFacts(facts).length, 'fact')} on record.`;
    return ok(
      'person',
      { ...out, person, chat, facts, drafts, events },
      out,
      summary,
      `/people/${person.id}`,
    );
  },
  toModel,
});

// ---------- list_drafts / get_draft ----------

const DRAFT_LISTS = ['to_send', 'can_wait', 'started', 'opened', 'snoozed', 'sent', 'all'] as const;

export const listDrafts = defineTool({
  name: 'list_drafts',
  kind: 'read',
  description:
    'Call this when the student asks what drafts they have, what waits on an "I sent it", what is snoozed or sent, or one person\'s drafts. Ids work with get_draft, update_draft_body and send_draft. Lists: to_send (worth sending today), can_wait, started (begun by the student), opened (handed to the mail app or LinkedIn, unconfirmed, plus failed sends), snoozed, sent.',
  input: z.object({
    list: z.enum(DRAFT_LISTS).optional().describe('Which list (default to_send plus started).'),
    personId: z.string().optional().describe('Only drafts to this person.'),
    limit: z.number().int().min(1).max(50).optional().describe('At most this many (default 20).'),
    draftIds: z.array(z.string()).optional().describe('Only these draft ids.'),
    sendAll: z
      .boolean()
      .optional()
      .describe(
        PACING_ENABLED ? '"Send them all": show the Schedule plan.' : '"Send them all": open Send all.',
      ),
  }),
  capabilities: ['drafts_read_lists', 'badge_pending_count', 'draft_unsnooze'],
  progress: 'Looking at your drafts',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const [suggestions, outbound, briefs, people, batches] = await Promise.all([
      userRows<Suggestion>(db.suggestions, userId),
      userRows<OutboundMessage>(db.outbound, userId),
      db.briefs.where('userId').equals(userId).toArray(),
      userRows<Person>(db.people, userId),
      db.batches.where('userId').equals(userId).toArray(),
    ]);
    const byId = new Map(people.map((p) => [p.id, p]));
    // the lists and the count come from the one definition of what is waiting (engine/waiting.ts)
    const waiting = waitingFrom({
      suggestions,
      outbound,
      latest: newestCardsBrief(briefs),
      batches,
      people: byId,
      now: ctx.now,
    });
    const { cards: forToday, later, started } = waiting;
    const inFlight = outbound
      .filter((o) => ['queued', 'sending', 'handed_off', 'failed'].includes(o.status))
      .sort((a, b) => (b.queuedAt ?? b.createdAt).localeCompare(a.queuedAt ?? a.createdAt));
    const snoozed = suggestions
      .filter((s) => s.status === 'snoozed')
      .sort((a, b) => (a.snoozedUntil ?? '').localeCompare(b.snoozedUntil ?? ''));
    const sent = outbound
      .filter((o) => o.status === 'sent')
      .sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''));
    const limit = input.limit ?? 20;
    const pid = input.personId;
    const byPerson = <T extends { personId?: string }>(xs: T[]) =>
      pid ? xs.filter((x) => x.personId === pid) : xs;
    const cardRow = (s: Suggestion) => {
      const d = s.outboundMessageId ? outbound.find((o) => o.id === s.outboundMessageId) : undefined;
      return {
        card: {
          ...cardRef(s, s.personId ? byId.get(s.personId) : undefined),
          kindLabel: SUGGESTION_KIND_LABELS[s.kind].label,
          snoozedUntil: fmtDay(s.snoozedUntil, ctx),
        },
        draft: d ? draftRef(d, byId.get(d.personId)) : undefined,
      };
    };
    const draftRow = (o: OutboundMessage) => ({
      ...draftRef(o, byId.get(o.personId)),
      sentAt: fmtWhen(o.sentAt, ctx),
      handoffVia: o.handoffVia,
      error: o.error,
      startedAt: fmtDay(o.createdAt, ctx),
    });
    // the drafts on a card just shown, to send all of them: the same list, the plan open on the card
    if (input.draftIds?.length) {
      const asked = new Set(input.draftIds.slice(0, 50));
      const rows = outbound
        .filter(
          (o) => asked.has(o.id) && ['draft', 'failed', 'queued', 'sent', 'handed_off'].includes(o.status),
        )
        .map(draftRow);
      const open = outbound.filter((o) => asked.has(o.id) && (o.status === 'draft' || o.status === 'failed'));
      const out = { started: rows, sendAll: !!input.sendAll };
      return ok(
        'drafts',
        out,
        out,
        open.length
          ? `${open.length === 1 ? 'One draft' : `${open.length} drafts`} ready. Nothing goes until you press ${PACING_ENABLED ? 'Schedule' : 'Send'}.`
          : 'Nothing left to send on that card.',
        '/inbox',
      );
    }
    const list = input.list ?? 'to_send';
    const sections: Record<string, unknown[]> = {};
    if (list === 'to_send' || list === 'all') {
      sections.toSend = byPerson(forToday).slice(0, limit).map(cardRow);
      sections.started = byPerson(started).slice(0, limit).map(draftRow);
    }
    if (list === 'can_wait' || list === 'all')
      sections.canWait = byPerson(later).slice(0, limit).map(cardRow);
    if (list === 'started') sections.started = byPerson(started).slice(0, limit).map(draftRow);
    // the messages waiting on "I sent it" are part of the badge's number, so the default list shows them too
    if (list === 'to_send') sections.opened = byPerson(waiting.handedOff).slice(0, limit).map(draftRow);
    if (list === 'opened' || list === 'all')
      sections.opened = byPerson(inFlight).slice(0, limit).map(draftRow);
    if (list === 'snoozed' || list === 'all')
      sections.snoozed = byPerson(snoozed).slice(0, limit).map(cardRow);
    if (list === 'sent' || list === 'all') sections.sent = byPerson(sent).slice(0, limit).map(draftRow);
    const counts = {
      toSend: forToday.length,
      canWait: later.length,
      started: started.length,
      opened: inFlight.length,
      snoozed: snoozed.length,
      sent: sent.length,
      badge: waiting.count,
      batches: waiting.batches.length,
      decisions: waiting.decisions.length,
    };
    const parts = Object.entries(sections).map(
      ([k, v]) => `${v.length} ${k === 'toSend' ? 'to send' : k === 'canWait' ? 'that can wait' : k}`,
    );
    // the default list says the badge's number in the shared words; the other lists name their own parts
    const toSendLine = waitingLine({ messages: waiting.count, batches: waiting.batches.length });
    const summary =
      list === 'to_send' && !pid
        ? toSendLine
          ? `${toSendLine.replace(/^./, (c) => c.toUpperCase())}.`
          : 'Nothing is waiting to send.'
        : parts.length
          ? `Drafts: ${parts.join(', ')}.`
          : 'No drafts in that list.';
    const all = { ...sections, counts, ...(input.sendAll ? { sendAll: true } : {}) };
    return ok('drafts', all, all, summary, '/inbox');
  },
  toModel,
});

export const getDraft = defineTool({
  name: 'get_draft',
  kind: 'read',
  description:
    'Call this when the student wants to read a draft, asks what a message says, wants the subject or the text to copy, asks whether it goes as a reply or a new email, why it cannot be sent, what the draft check flags, or where a handed-off message opens again. Returns the full text, the envelope, the review issues, the send rule verdict, the needs-input prompts and the hand-off link.',
  input: z.object({
    draftId: z.string().describe('The draft id (from list_drafts, get_person or a card).'),
  }),
  capabilities: [
    'card_review_draft',
    'draft_open_again',
    'draft_copy_again',
    'draft_copy_subject',
    'draft_read_envelope',
    'draft_read_review_issues',
    'draft_read_send_rules',
    'draft_attach_resume_ack',
  ],
  progress: 'Reading the draft',
  async execute(input, ctx) {
    const draft = await requireDraft(ctx, input.draftId);
    const person = await db.people.get(draft.personId);
    const body = draft.bodyFinal ?? draft.bodyDraft;
    const [env, issues, allowed, linkedinFacts, direct, link] = await Promise.all([
      draftEnvelope(draft),
      reviewDraft(ctx.user, draft, body, draft.subject),
      checkSendAllowed(ctx.user.id, draft.personId, draft.channel, draft.kind, ctx.now, {
        chatId: draft.chatId,
        excludeMessageId: draft.id,
      }),
      // the one LinkedIn rule's facts: their conversations there and Orbit's chats (core linkedin/reach.ts)
      linkedinFactsForMany(draft.userId, [draft.personId]).then((m) => m.get(draft.personId) ?? {}),
      googleSendActive(ctx.user.id),
      handoffLink(ctx.user, draft.id),
    ]);
    const connectionNote = isConnectionNote(draft, person, linkedinFacts);
    const card = draft.suggestionId ? await db.suggestions.get(draft.suggestionId) : undefined;
    const detail = {
      ...draftRef(draft, person),
      body,
      suggestedBody: draft.bodyFinal ? draft.bodyDraft : undefined,
      words: wordsIn(body),
      maxWords: MAX_WORDS[draft.kind],
      chars: body.length,
      linkedinConnectionNote: connectionNote,
      to: draft.toEmail,
      bcc: draft.bccEmails,
      envelope: env.threaded
        ? `Goes as a reply in your email thread${env.subject ? ` (${env.subject})` : ''}.`
        : draft.channel === 'gmail'
          ? `Opens as a new email${env.subject ? ` with the subject "${env.subject}"` : ', subject still needed'}.`
          : connectionNote
            ? 'Goes as a LinkedIn connection note (200 characters at most).'
            : 'Goes as a LinkedIn message.',
      threaded: env.threaded,
      sendsDirectly: draft.channel === 'gmail' && direct,
      howItSends:
        draft.channel === 'gmail'
          ? direct
            ? 'Gmail sends it after a 10 second undo window.'
            : 'Opens in the mail app; the student confirms with I sent it.'
          : 'Copied and opened on LinkedIn; the student confirms with I sent it.',
      issues: issues.map((i) => ({ code: i.code, text: i.text, blocking: i.blocking })),
      sendAllowed: allowed.allowed,
      sendBlockedBecause: allowed.reason,
      needsInput: draft.needsInput,
      mentionsAttachment: draft.needsInput?.includes('resume') ?? false,
      holdUntil: fmtDay(draft.holdUntil, ctx),
      generatedBy: draft.generatedBy,
      card: card ? { id: card.id, kind: card.kind, reason: card.reasonText } : undefined,
      handoffUrl: link?.url,
      handoffVia: link?.via ?? draft.handoffVia,
      error: draft.error,
    };
    const who = person?.displayName ?? 'them';
    const summary = `${MESSAGE_KIND_LABELS[draft.kind]} to ${who}, ${detail.status}${detail.needsInput?.length ? `, still needs ${detail.needsInput.join(', ')}` : ''}${!allowed.allowed ? `. Sending is blocked: ${allowed.reason}` : ''}.`;
    return ok('draft', { ...detail, draft, person }, detail, summary, `/inbox?draft=${draft.id}`);
  },
  toModel,
});

// ---------- find_routes ----------

function pathView(
  path: {
    hops: {
      fromId: string;
      toId: string;
      weight: number;
      type: string;
      text: string;
      band?: string;
      fading?: boolean;
    }[];
    score: number;
    band: 'strong' | 'possible' | 'long_shot';
  },
  people: Map<string, Person>,
  ctx: ToolContext,
) {
  return {
    band: path.band,
    bandLabel: REACH_BAND_LABELS[path.band],
    score: Math.round(path.score * 100) / 100,
    cold: isColdDirect(path as never),
    // a route that rests on a LinkedIn mutual under the bar is a weaker route, and says so
    ...((path as { weak?: boolean }).weak ? { weak: true } : {}),
    hops: path.hops.map((h) => ({
      from: h.fromId === 'user' ? 'you' : people.get(h.fromId)?.displayName,
      to: people.get(h.toId)?.displayName,
      toId: h.toId,
      toLinkedin: people.get(h.toId)?.linkedinUrl,
      tie: Math.round(h.weight * 100) / 100,
      // what the hop rests on (linkedin_mutual, colleague, ...)
      kind: h.type,
      how: wrapped(ctx, 'edge', h.text, 160),
      // how well the pair knows each other and whether it went quiet: the card says it as the Map does
      ...(h.band ? { band: h.band } : {}),
      ...(h.fading ? { fading: true } : {}),
    })),
    firstHopId: path.hops[0]?.toId,
    firstHop: path.hops[0] ? people.get(path.hops[0].toId)?.displayName : undefined,
  };
}

/**
 * "You already know Daniel Okafor. You wrote to Daniel 9 days ago and have not heard back.": the student asked for an
 * intro to someone they know, so the first thing said is that, and where the chat stands.
 */
export function alreadyKnow(
  person: Pick<Person, 'displayName' | 'firstName'>,
  chat: { lastOutboundAt?: string; lastInboundAt?: string } | undefined,
  now: Date,
): string {
  const first = person.firstName || person.displayName.split(' ')[0] || person.displayName;
  const when = (iso: string) => {
    const d = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 86_400_000));
    return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
  };
  const out = chat?.lastOutboundAt;
  const inn = chat?.lastInboundAt;
  const lead = `You already know ${person.displayName}.`;
  if (out && (!inn || inn < out))
    return `${lead} You wrote to ${first} ${when(out)} and have not heard back.`;
  if (inn) return `${lead} ${first} wrote ${when(inn)} and is waiting for your answer.`;
  return lead;
}

/** Routes to one person: ranked on Orbit's server with an account, else from this browser's copy of the graph. */
export async function routesToPerson(ctx: ToolContext, personId: string): Promise<ResultEnvelope> {
  const userId = ctx.user.id;
  if (isServerUser(userId)) {
    // account mode: orbit-api ranks routes by the chance the intro happens, with LinkedIn mutuals and Village
    const target = await requirePerson(ctx, personId);
    const r = await findPathsOnServer(ctx.user, { personId });
    if (r.ok) return serverRoutes(ctx, target, r.value);
    if (r.reason !== 'network' && r.reason !== 'unconfigured') throw new Error(r.message);
    // the server cannot be reached: Orbit's own routes from this browser's copy still answer
  }
  {
    const target = await requirePerson(ctx, personId);
    const paths = await reachPerson(userId, personId, 3);
    const people = await peopleById(paths.flatMap((p) => p.hops.map((h) => h.toId)));
    people.set(target.id, target);
    const routes = paths.map((p) => pathView(p, people, ctx));
    const direct = routes.find((r) => r.hops.length === 1);
    // Village's warm intro paths (the sample student's come from the demo graph) next to Orbit's own routes
    const warmIntros = await warmIntrosFor(ctx.user, { person: target }, { signal: ctx.signal });
    // someone the student already knows: said first, with where the chat stands, and the intro routes under it (the
    // direct tie is not a "route" to list beside the people who could introduce them)
    const chat = direct
      ? (
          await db.chats
            .where('personId')
            .equals(target.id)
            .filter((c) => c.userId === userId)
            .toArray()
        ).sort((a, b) => (b.lastOutboundAt ?? b.updatedAt).localeCompare(a.lastOutboundAt ?? a.updatedAt))[0]
      : undefined;
    const known =
      direct && (!direct.cold || chat?.lastOutboundAt || chat?.lastInboundAt)
        ? alreadyKnow(target, chat, ctx.now)
        : undefined;
    const others = routes.filter((r) => r !== direct);
    const shown = known && others.length ? others : routes;
    const through = others
      .map((r) => r.firstHop)
      .filter((n): n is string => !!n)
      .slice(0, 3);
    const summary = `${
      known && others.length
        ? `${known} ${plural(others.length, 'way')} in through someone else: ${through.join(', ')}.`
        : known
          ? known
          : routes.length
            ? `${plural(routes.length, 'route')} to ${target.displayName}${direct?.cold ? '. You know them only slightly, so an intro through someone who knows them is likelier to get a reply' : ''}.`
            : `No route to ${target.displayName} through people you know yet.`
    }${warmIntroLine(warmIntros)}`;
    return ok(
      'routes',
      {
        target: personRef(target),
        routes: shown,
        warmIntros,
        why: WARMER_ROUTES_WHY,
        ...(known ? { said: known } : {}),
        // the student's own tie, by its number: Warm or better, the card writes to them first and the routes are other
        // ways in; a fainter one left out of the routes above (they wrote before) is one more route on the card
        ...(direct && (!direct.cold || !shown.includes(direct))
          ? { direct: { score: Math.round(direct.score * 100) } }
          : {}),
      },
      {
        target: personRef(target),
        routes,
        warmIntros: warmIntros.length ? warmIntros.map((w) => warmIntroForModel(w, ctx)) : undefined,
        note: direct?.cold ? WARMER_ROUTES_WHY : undefined,
        alreadyKnown: known,
      },
      summary,
      `/map?reach=${target.id}`,
    );
  }
}

/**
 * Routes to several people at once (the people picked on a list): one card with the best way in to each, and the
 * same compact answer per person the single lookup gives.
 */
export async function routesToMany(ctx: ToolContext, ids: string[]): Promise<ResultEnvelope> {
  const unique = [...new Set(ids)].slice(0, 10);
  if (unique.length === 1) return routesToPerson(ctx, unique[0]!);
  const envs: ResultEnvelope[] = new Array(unique.length);
  // a few at a time, each person shown the moment their routes are back (the panel is already open on them); an
  // answer that fails for one person says so on that person, and the rest still come back
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const i = next++;
      const id = unique[i]!;
      let env: ResultEnvelope;
      try {
        env = await routesToPerson(ctx, id);
      } catch (e) {
        const person = await db.people.get(id);
        if (!person) throw e;
        env = ok(
          'routes',
          { target: personRef(person), routes: [], failed: true },
          { target: personRef(person), routes: [], failed: true },
          `Could not look up the routes to ${person.displayName} just now.`,
          `/people/${person.id}`,
        );
      }
      envs[i] = env;
      publishPartial(ctx.toolUseId, i, env);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, unique.length) }, worker));
  const line = (e: ResultEnvelope) => {
    const ui = (
      e.data as Packed<{
        target?: { name?: string };
        routes?: { firstHop?: string; bandLabel?: string; hops?: unknown[] }[];
        failed?: boolean;
      }>
    ).ui;
    const name = ui.target?.name ?? 'someone';
    if (ui.failed) return `${name}: could not be looked up just now`;
    const best = ui.routes?.[0];
    // one hop is the student's own tie: they know this person, no introduction needed
    if (best && (best.hops?.length ?? 0) <= 1) return `${name}: you know them, write directly`;
    if (best?.firstHop) return `${name}: through ${best.firstHop} (${(best.bandLabel ?? '').toLowerCase()})`;
    return /^You know/.test(e.summary) ? `${name}: you know them, write directly` : `${name}: no route yet`;
  };
  return ok(
    'routes_many',
    { people: envs.map((e) => (e.data as Packed).ui) },
    { people: envs.map((e) => toModel(e.data)) },
    `Routes to ${unique.length} people. ${envs.map(line).join('. ')}.`,
    envs[0]?.href,
  );
}

/** One sentence on the warm intros found, naming the warmest: empty when there are none. */
function warmIntroLine(intros: WarmIntro[]): string {
  const best = intros[0];
  if (!best) return '';
  return ` ${intros.length === 1 ? 'One warm intro' : `${plural(intros.length, 'warm intro')}`} too, the best through ${best.introducer.name} (${best.warmthWord}).`;
}

/** A warm intro as the model reads it: warmth in a word, and Village's text wrapped as third-party content. */
function warmIntroForModel(w: WarmIntro, ctx: ToolContext) {
  return {
    introducer: wrapped(ctx, 'village', w.introducer.name, 120),
    introducerId: w.introducer.personId,
    warmth: w.warmthWord,
    hops: wrapped(ctx, 'village', w.hops.join(' > '), 300),
    note: wrapped(ctx, 'village', w.note, 240),
    targetPersonId: w.targetPersonId,
  };
}

/** find_routes in account mode: the server's routes with their chance in words, reasons and ids for ask_for_intro. */
function serverRoutes(ctx: ToolContext, target: Person, res: PathsFindResponse) {
  // someone the student knows: their warm routes when there are any, and saying they can write directly
  if (res.direct && !res.paths.length)
    return ok(
      'routes',
      {
        target: personRef(target),
        routes: [],
        direct: { score: res.direct.score, band: res.direct.band, text: res.direct.text },
      },
      {
        target: personRef(target),
        direct: { score: res.direct.score, band: res.direct.band, text: res.direct.text },
      },
      `You know ${target.displayName} directly (${res.direct.score}, ${res.direct.band}), so write to them yourself; no intro needed.`,
      `/people/${target.id}`,
    );
  const routes = res.paths.slice(0, 5).map(serverPathView);
  const quiet = res.unconfigured?.length
    ? ' Some sources are not set up yet, so a route may be missing.'
    : '';
  if (!routes.length)
    return ok(
      'routes',
      { target: personRef(target), routes: [] },
      { target: personRef(target), routes: [], fallback: res.fallback ?? 'cold' },
      `No warm route to ${target.displayName} that is likely to work. A short, specific cold note is the better move; I can draft one.${quiet}`,
      `/people/${target.id}`,
    );
  const best = routes[0]!;
  // plan 29 §A5: a route whose first hop is a friend on Orbit is asked of the friend, never drafted to the person
  const viaFriend = new Map(res.paths.map((p) => [p.id, friendRouteOf(p)] as const).filter((x) => !!x[1]));
  const bestFriend = viaFriend.get(best.id);
  return ok(
    'routes',
    {
      target: personRef(target),
      routes,
      ...(res.direct
        ? { direct: { score: res.direct.score, band: res.direct.band, text: res.direct.text } }
        : {}),
    },
    {
      target: personRef(target),
      routes: routes.map((r) => {
        const f = viaFriend.get(r.id);
        return {
          pathId: r.id,
          chance: r.bandLabel,
          through: r.names.slice(1, -1),
          firstHopId: r.firstHopId,
          reason: wrapped(ctx, 'route', r.reason, 300),
          otherWays: r.otherWays,
          ...(f
            ? {
                viaFriend: { name: f.friend.name, userId: f.friend.userId, knows: f.phrase },
                next: 'ask_friend_for_intro with the friend and the message to send them, word for word; never a draft to the person',
              }
            : {}),
        };
      }),
      sources: res.sources,
      ...(res.direct
        ? { direct: { score: res.direct.score, band: res.direct.band, text: res.direct.text } }
        : {}),
      next: 'ask_for_intro with a pathId drafts the request; it never sends',
    },
    `${res.direct ? `You know ${target.displayName} directly (${res.direct.score}, ${res.direct.band}), and ` : ''}${plural(routes.length, 'route')} to ${target.displayName}. Best: through ${best.firstHop}${bestFriend ? `, a friend on Orbit who ${bestFriend.phrase}` : ''} (${best.bandLabel.toLowerCase()}).${viaFriend.size ? ' A route through a friend is asked of the friend, with a note they forward.' : ''}${quiet}`,
    `/people/${target.id}`,
  );
}

export const findRoutes = defineTool({
  name: 'find_routes',
  kind: 'read',
  description:
    'Call this when the student asks how to reach someone, who could introduce them, for a warm intro to a person or a company, who they know at a company, which former employees of a company they know, or wants a company page. Give a personId for routes to a person (each names the first hop to ask) or a company name for the people there now, former employees and two-hop routes, with Village intro paths when connected. An unclear query returns candidates. With an Orbit account, routes are ranked likely, possible or long shot, each with a reason and a pathId for ask_for_intro; a route through a friend (viaFriend) goes to ask_friend_for_intro.',
  input: z.object({
    personId: z.string().optional().describe('Routes to this person (from search_people).'),
    personIds: z
      .array(z.string().min(1))
      .min(1)
      .max(10)
      .optional()
      .describe(
        'Routes to several people the student picked at once (ids from search_people, find_people or add_sourced).',
      ),
    company: z
      .string()
      .optional()
      .describe('A company name (or organization id): who the student knows there.'),
    query: z
      .string()
      .optional()
      .describe('Free text when it is unclear whether a person or a company is meant; returns candidates.'),
    intro: z
      .boolean()
      .optional()
      .describe('true for a warm intro or ways in to a company, not who they know.'),
  }),
  capabilities: [
    'map_search',
    'map_reach_person',
    'map_reach_company',
    'routes_many',
    'map_pick_route',
    'company_page',
    'map_open_target_company',
    'map_open_cluster',
    'discover_see_intro',
    'discover_find_intro_on_map',
    'person_find_intro',
    'map_find_path_button',
    'map_exit_reach',
    'map_escape',
    'warm_intro_paths',
    'warm_intros_company',
  ],
  progress: 'Finding routes',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    if (input.personIds?.length) return routesToMany(ctx, input.personIds);
    let personId = input.personId;
    let company = input.company?.trim() || undefined;
    // plan 37: a name that fits several companies the student knows people at is a question, never a guess
    const named = !personId ? (company ?? input.query?.trim()) : undefined;
    if (named) {
      const ref = await resolveCompanyRef(userId, named, ctx.conversationId);
      if (ref.kind === 'many')
        return clarifyResult(
          'company',
          ref.term,
          ref.options.map((o) => ({ id: o.id, label: o.label, sub: o.sub })),
        );
      if (ref.kind === 'one') company = ref.id;
    }
    if (!personId && !company) {
      const q = input.query?.trim();
      if (!q) throw new Error('Say who or which company to reach.');
      const [people, orgs] = await Promise.all([userRows<Person>(db.people, userId), allCompanies()]);
      const cands = rankReachTargets(q, people, orgs);
      if (!cands.length)
        return ok(
          'routes',
          { candidates: [] },
          { candidates: [] },
          `No one by that name or company in your network yet.`,
          '/map?reach=1',
        );
      if (!isUnambiguous(cands))
        return ok(
          'routes',
          { candidates: cands },
          { candidates: cands, ambiguous: true },
          `Several things match "${q}". Ask which one is meant.`,
          '/map?reach=1',
        );
      if (cands[0]!.kind === 'person') personId = cands[0]!.id;
      else company = cands[0]!.id;
    }
    if (personId) return routesToPerson(ctx, personId);
    const reach: CompanyReach = await reachCompany(userId, company!, ctx.now);
    const tc = reach.org
      ? await db.targetCompanies
          .where('userId')
          .equals(userId)
          .filter(
            (t) =>
              t.organizationId === reach.org!.id || normalizeCompany(t.nameRaw) === reach.org!.nameNormalized,
          )
          .first()
      : undefined;
    const all = new Map<string, Person>();
    for (const d of reach.direct) all.set(d.person.id, d.person);
    for (const s of reach.saved) all.set(s.person.id, s.person);
    for (const f of reach.former) all.set(f.person.id, f.person);
    for (const t of reach.twoHop)
      for (const h of t.path.hops) {
        const p = await db.people.get(h.toId);
        if (p) all.set(p.id, p);
      }
    // the five best ways in, and the full names of the people they go through: who fits what the student wants leads
    // (a recruiter, an alum, the function they are going for), never the one the file happens to list first, and
    // never someone with no title
    const rctx = rankContext({ goals: await db.goals.get(userId), school: ctx.user.school });
    const ranked = rankWays(reach.people, rctx, strongRoute);
    const best = ranked.slice(0, 5);
    const place = new Map(ranked.map((c, i) => [c.person.id, i]));
    const thereNow = [...reach.direct].sort(
      (a, b) => (place.get(a.person.id) ?? 99) - (place.get(b.person.id) ?? 99),
    );
    const viaIds = best.flatMap((c) => (c.route.via ? [c.route.via.id] : []));
    const viaPeople = new Map<string, Person>();
    for (const p of viaIds.length ? await db.people.bulkGet(viaIds) : []) if (p) viaPeople.set(p.id, p);
    // a name typed in lower case ("google") is said the way a name is written when the data has no spelling of it
    const name = reach.org?.name ?? asWritten(company!);
    // a company Orbit has nothing on: no organization, nobody known there, not a target, and not a name it carries
    const known =
      !!reach.org ||
      !!tc ||
      reach.direct.length + reach.former.length + reach.saved.length + reach.people.length > 0 ||
      !!kindOfOrg(name) ||
      keysFor(name).length > 1;
    // no warm path: Orbit looks on LinkedIn by itself, through the same kept lookup the card under the answer reads
    // (once a week per company, one search a chat turn at most); nobody is added by looking
    // weak ways in (every route a long shot, no one known, no alum) count as none: the best people there to write to
    // directly lead, and the faint way stays as a long shot under them
    const waysIn = warmPathStrength(reach);
    const faint = waysIn === 'weak' ? longShots(reach) : [];
    const linkedIn =
      waysIn === 'strong'
        ? undefined
        : await companyFindsForTurn(ctx.user, name, `${ctx.conversationId}|${ctx.said ?? ''}`, ctx.now).catch(
            () => undefined,
          );
    const warmIntros = await warmIntrosFor(ctx.user, { company: name }, { signal: ctx.signal });
    // plan 29 §A5: the people friends on Orbit know there, each a route the friend forwards
    const throughFriends = (await friendRoutes(ctx.user, { company: name })).map((r) => ({
      pathId: r.pathId,
      name: r.target.name,
      personId: r.target.personId,
      friend: r.friend.name,
      friendUserId: r.friend.userId,
      how: `${r.friend.first} ${r.phrase}`,
      chance: Math.round(r.p * 100),
    }));
    const view = {
      company: name,
      organizationId: reach.org?.id,
      industry: reach.org?.industry,
      target: tc ? { id: tc.id, status: TARGET_STATUS_LABELS[tc.status], priority: tc.priority } : undefined,
      thereNow: thereNow.slice(0, 15).map((d) => ({
        ...personRef(d.person),
        closeness: localScore(d.person).score,
        alum: !!d.person.isAlumni,
      })),
      former: reach.former.slice(0, 10).map((f) => ({ ...personRef(f.person), leftOn: f.endedAt })),
      // there, but only saved to contact: never said to be someone the student knows
      savedToContact: reach.saved.slice(0, 15).map((s) => ({ ...personRef(s.person), knowsThem: false })),
      viaSomeoneYouKnow: reach.twoHop.map((t) => ({
        target: personRef(t.target),
        route: pathView(t.path, all, ctx),
      })),
      // plan 23 §4.2: the five best ways in, by team, as the company page lists them (the page has the rest)
      bestWaysIn: best.map((c) => ({
        ...personRef(c.person),
        team: COMPANY_TEAM_LABELS[c.team],
        route: c.route.kind,
        score: Math.round(c.route.score * 100),
        how: c.route.line,
        why: fitFor(c.person, rctx)?.why,
        // who to ask when the way in is through someone, by their full name
        via: c.route.via
          ? { id: c.route.via.id, name: viaPeople.get(c.route.via.id)?.displayName ?? c.route.via.name }
          : undefined,
      })),
      teams: Object.fromEntries(
        [...new Set(reach.people.map((c) => c.team))].map((t) => [
          COMPANY_TEAM_LABELS[t],
          reach.people.filter((c) => c.team === t).length,
        ]),
      ),
    };
    const friendsLine = throughFriends.length
      ? ` Through friends: ${throughFriends.map((t) => `${t.name} (${t.how})`).join(', ')}; ask the friend, never the person.`
      : '';
    const direct = linkedIn && waysIn === 'weak' ? weakLead(name, linkedIn.people, faint) : undefined;
    const unknownLine = `Orbit does not know a company called ${name}. Nobody you know works there and it is not one of your targets. Check the spelling.`;
    const summary = !known
      ? `${unknownLine}${linkedIn ? linkedInLine(name, linkedIn.lookup, linkedIn.people) : ''}`
      : input.intro
        ? introLine(name, reach, rctx)
        : (direct ??
          `${name}: ${reach.direct.length ? `${plural(reach.direct.length, 'person', 'people')} you know there now` : 'nobody you know there now'}, ${plural(reach.former.length, 'former employee')} you know${reach.saved.length ? `; ${plural(reach.saved.length, 'person', 'people')} there saved to contact (${reach.saved.map((s) => s.person.displayName).join(', ')}), not someone you know yet` : ''}${reach.twoHop.length ? `, ${plural(reach.twoHop.length, 'route')} through someone closer` : ''}.${friendsLine}${warmIntroLine(warmIntros)}${linkedIn ? linkedInLine(name, linkedIn.lookup, linkedIn.people) : ''}`);
    // what the card is about: ways in (an ask for an intro) or who the student knows; and whether Orbit has the company
    const about = { known, ...(input.intro && known ? { focus: 'intro' as const } : {}) };
    return ok(
      'company',
      {
        ...view,
        ...about,
        warmIntros,
        throughFriends,
        ...(waysIn === 'weak' ? { waysIn, longShots: faint } : {}),
      },
      {
        ...view,
        ...about,
        ...(linkedIn ? { onLinkedIn: linkedInForModel(linkedIn.lookup, linkedIn.people) } : {}),
        ...(waysIn === 'weak' ? { waysIn: 'weak: every way in is a long shot', longShots: faint } : {}),
        throughFriends: throughFriends.length ? throughFriends : undefined,
        warmIntros: warmIntros.length ? warmIntros.map((w) => warmIntroForModel(w, ctx)) : undefined,
      },
      summary,
      reach.org ? `/companies/${reach.org.id}` : `/map?reach=1&company=${encodeURIComponent(name)}`,
    );
  },
  toModel,
});

/** A name typed in lower case, said the way a name is written: "jane street" is "Jane Street". Others are left alone. */
function asWritten(typed: string): string {
  const t = typed.trim();
  return t === t.toLowerCase()
    ? t.replace(/(^|[\s-])([a-z])/g, (_m, a: string, c: string) => a + c.toUpperCase())
    : t;
}

/**
 * The answer to "who can introduce me to someone at Jane Street": the best way in first, then how many more run through
 * someone the student knows. Who is best is who fits what the student wants (rankWays): a recruiter, an alum, someone in
 * the function they are going for, ahead of a person who is only listed first, and a contact with no title never leads.
 * Nobody known there and nobody reaching it is said plainly. When everyone is known only slightly it says so once and
 * names who to start with and why, not "the warmest way in".
 */
export function introLine(
  name: string,
  reach: Pick<CompanyReach, 'people' | 'direct'>,
  rctx: RankContext = rankContext({}),
): string {
  const ways = rankWays(reach.people, rctx, strongRoute);
  const top = ways[0];
  if (!top || top.route.kind === 'cold')
    return `There is no warm way in to ${name} yet. Nobody you know works there, and nobody you know knows someone who does.`;
  const through = ways.filter((w) => w.route.kind === 'warm').length;
  const more = through
    ? ` There ${through === 1 ? 'is' : 'are'} also ${plural(through, 'way')} in through someone you know.`
    : '';
  const why = fitFor(top.person, rctx)?.why;
  const because = why ? ` ${why}.` : '';
  if (top.route.kind === 'direct') {
    const n = reach.direct.length;
    const first = top.person.firstName || top.person.displayName;
    if (!strongRoute(top.route)) {
      // nobody known well: said once, then who to start with and why
      const faint = ways.filter((w) => w.route.kind === 'direct').length;
      const all = faint > 1 ? `You know ${allOf(faint)} only slightly. ` : '';
      return `${all}Start with ${top.person.displayName}${why ? `: ${why}` : ''}.${more}`;
    }
    return `${n > 1 ? `You know ${plural(n, 'person', 'people')} at ${name}. ` : ''}The warmest way in is ${top.person.displayName}: write to ${first} first.${because}${more}`;
  }
  return `You don't know anyone at ${name} well enough to write to, but ${top.route.via?.name ?? 'someone you know'} can introduce you to ${top.person.displayName}.${because}${more}`;
}

/**
 * The answer when every way in is faint and LinkedIn found people there: one sentence that says so, who leads, and the
 * long shot after. Undefined when nobody new was found (the usual answer says what happened).
 */
function weakLead(name: string, people: CompanyFind[], faint: string[]): string | undefined {
  const fresh = people.filter((p) => !p.personId);
  if (!fresh.length) return undefined;
  const top = fresh
    .slice(0, 3)
    .map((p) => (p.title ? `${p.name} (${p.title})` : p.name))
    .join(', ');
  const shot = faint[0] ? ` ${faint[0]}.` : '';
  return `No strong way in, so here are the best people at ${name} to write to directly: ${top}. None are in your People until you pick one.${shot}`;
}

/** What the company lookup on LinkedIn found, as a sentence of the answer. */
function linkedInLine(name: string, _lookup: CompanyLookup, people: CompanyFind[]): string {
  const fresh = people.filter((p) => !p.personId);
  if (fresh.length)
    return ` Orbit found ${plural(fresh.length, 'person', 'people')} at ${name} on LinkedIn, best fit first: ${fresh
      .slice(0, 3)
      .map((p) => (p.title ? `${p.name} (${p.title})` : p.name))
      .join(', ')}. None are in your People until you pick one.`;
  // nobody found: the company card draws that line itself, under the summary, so saying it here too repeated it
  return '';
}

/** The same, for the model: who, with their role and how far out, never added to People by looking. */
function linkedInForModel(lookup: CompanyLookup, people: CompanyFind[]) {
  return {
    status: lookup.status,
    people: people.slice(0, 8).map((p) => ({
      name: p.name,
      title: p.title,
      degree: p.distance,
      alum: p.alum || undefined,
      inPeople: !!p.personId || undefined,
      linkedin: p.profileUrl,
    })),
    note: 'Found on LinkedIn by Orbit. Nobody is in People until the student acts on a row of the card.',
  };
}

// ---------- get_intro_web ----------

export const getIntroWeb = defineTool({
  name: 'get_intro_web',
  kind: 'read',
  description:
    'Call this when the student asks who introduced them to whom, which chats came from introductions or referrals, or wants the introductions around one person or company. Returns the recorded introduction chains as sentences, built only from real records (email introductions, referrers, people someone suggested).',
  input: z.object({
    query: z.string().optional().describe('A person name or company to narrow the chains to.'),
  }),
  capabilities: [
    'map_intro_web',
    'map_web_search',
    'map_story_hover',
    'map_story_open',
    'map_filter',
    'map_drag_turn',
    'map_keyboard',
  ],
  progress: 'Reading your introductions',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const [people, edges, threads, chats, facts] = await Promise.all([
      userRows<Person>(db.people, userId),
      db.edges.where('userId').equals(userId).toArray().then(withoutRetiredTies),
      db.threads.where('userId').equals(userId).toArray(),
      userRows<CoffeeChat>(db.chats, userId),
      db.facts
        .where('userId')
        .equals(userId)
        .filter((f) => f.sourceTable === 'suggested_by')
        .toArray(),
    ]);
    const byId = new Map(people.map((p) => [p.id, p]));
    const web = buildIntroWeb({ people, edges, threads, chats, facts });
    const nameOf = (id: string) => byId.get(id)?.displayName ?? 'someone';
    let stories = introStories(web, nameOf);
    const q = input.query?.trim().toLowerCase();
    if (q) {
      const match = (id: string) => {
        const p = byId.get(id);
        return (
          !!p &&
          (p.displayName.toLowerCase().includes(q) ||
            (p.currentOrganizationRaw ?? '').toLowerCase().includes(q))
        );
      };
      const ids = [...web.members].filter(match);
      stories = stories.filter((s) => ids.some((id) => s.text.includes(nameOf(id))));
      if (!stories.length && ids.length)
        stories = ids
          .map((id) => ({
            rootId: web.root.get(id) ?? id,
            focusId: id,
            text: describeIntroChain(web, id, nameOf),
          }))
          .filter((s) => s.text);
    }
    const out = stories.map((s) => ({
      text: s.text,
      focusPersonId: s.focusId,
      href: `/people/${s.focusId}`,
    }));
    const summary = out.length
      ? `${plural(out.length, 'introduction chain')} on record.`
      : q
        ? `No introductions on record around "${input.query}".`
        : 'No introductions on record yet.';
    return ok(
      'routes',
      { stories: out, members: web.members.size },
      { chains: out, people: web.members.size },
      summary,
      '/map',
    );
  },
  toModel,
});

// ---------- list_recommendations ----------

export const listRecommendations = defineTool({
  name: 'list_recommendations',
  kind: 'read',
  description:
    "Call this when the student asks who they should meet next, why someone is recommended, for their saved recommendations, the match or reach score of a person, or to search their network for someone to write to. Returns Discover's list: person, reasons, match and reach out of 100, whether a warm-up is advised and who could introduce them.",
  input: z.object({
    status: z
      .enum(['new', 'saved', 'dismissed', 'all'])
      .optional()
      .describe('Which recommendations (default new and saved, saved first).'),
    query: z
      .string()
      .optional()
      .describe('Search the whole network by name, company or title instead of the ranked list.'),
    limit: z.number().int().min(1).max(50).optional().describe('At most this many (default 12).'),
  }),
  capabilities: ['discover_start'],
  progress: 'Looking at Discover',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const [recs, people] = await Promise.all([
      db.recommendations.where('userId').equals(userId).toArray(),
      userRows<Person>(db.people, userId),
    ]);
    const byId = new Map(people.map((p) => [p.id, p]));
    const limit = input.limit ?? 12;
    if (input.query?.trim()) {
      const s = input.query.trim().toLowerCase();
      const hits = people
        .filter(
          (p) =>
            p.isHuman &&
            !p.hiddenAt &&
            !isColdPitch(p) &&
            (p.displayName.toLowerCase().includes(s) ||
              (p.currentOrganizationRaw ?? '').toLowerCase().includes(s) ||
              (p.currentTitle ?? '').toLowerCase().includes(s)),
        )
        .slice(0, limit)
        .map((p) => ({ ...personRef(p), closeness: localScore(p).score }));
      return ok(
        'people',
        { people: hits },
        { people: hits },
        hits.length
          ? `${plural(hits.length, 'person', 'people')} in your network match "${input.query}".`
          : `Nobody in your network matches "${input.query}".`,
        '/discover',
      );
    }
    const status = input.status ?? 'all';
    const chosen = recs
      .filter((r) => (status === 'all' ? r.status === 'new' || r.status === 'saved' : r.status === status))
      .sort((a, b) => (b.status === 'saved' ? 1 : 0) - (a.status === 'saved' ? 1 : 0) || b.score - a.score)
      // never a cold pitch, even a pick made before Orbit knew
      .filter((r) => byId.has(r.personId) && !keptOutOfSuggestions(byId.get(r.personId)))
      .slice(0, limit);
    // the same why as their Discover card: one sentence, then the reasons, read from the person as Orbit knows them now
    const pointCtx = chosen.length
      ? await loadPointContext(
          ctx.user,
          chosen.map((r) => r.personId),
          new Date(),
          people,
        )
      : undefined;
    const list = chosen.map((r) => {
      const p = byId.get(r.personId)!;
      const cold = isColdRecommendation(p, r);
      const introId = introducerIdFor(r);
      const intro = introId ? byId.get(introId) : undefined;
      const signals = pointCtx
        ? whySignalsFor(p, r, { ...pointCtx, dossier: pointCtx.dossiers.get(p.id) }, intro)
        : undefined;
      const why = signals ? whyThem(signals, { filler: false }) : [];
      // everyone the student could go through: who would introduce them, then the people they know well who know them
      const via = new Map<string, { id: string; name: string }>();
      if (intro && !intro.hiddenAt) via.set(intro.id, { id: intro.id, name: intro.displayName });
      for (const m of signals?.mutuals?.people ?? [])
        if (m.id && !via.has(m.id)) via.set(m.id, { id: m.id, name: m.name });
      const card = whyCard(why, p.firstName);
      const summaryLine = card.summary;
      const reasons = why.length ? card.bullets.map((x) => x.text) : r.reasons.slice(0, 3).map((x) => x.text);
      return {
        recommendationId: r.id,
        ...personRef(p),
        alum: !!p.isAlumni,
        status: r.status,
        ...(summaryLine ? { why: summaryLine } : {}),
        reasons,
        match: Math.round(r.fitScore * 100),
        reach: Math.round(r.reachScore * 100),
        cold,
        warmUpAdvised: cold && !introId,
        introducer: intro?.displayName,
        introducerId: introId,
        via: [...via.values()],
        dismissedReason: r.dismissedReason,
      };
    });
    // the reasons can carry a subject line from their mail: the model reads them wrapped
    const forModel = list.map(({ via: _card, ...x }) => ({
      ...x,
      why: x.why ? wrapped(ctx, 'reason', x.why, 400) : undefined,
      reasons: x.reasons.map((t) => wrapped(ctx, 'reason', t, 300)),
    }));
    const summary = list.length
      ? `${plural(list.length, 'recommendation')}${status !== 'all' ? ` (${status})` : ''} on Discover.`
      : 'No recommendations in that list.';
    return ok(
      'people',
      { ...(status === 'dismissed' ? {} : { title: 'People to meet' }), recommendations: list },
      { recommendations: forModel },
      summary,
      '/discover',
    );
  },
  toModel,
});

// ---------- notes ----------

export const listNotes = defineTool({
  name: 'list_notes',
  kind: 'read',
  description:
    'Call this when the student asks what someone said last time, for their notes from a chat, or to read one note. Returns notes with who they were filed with, when, their summary and (for one note) the full text and what Orbit took from it.',
  input: z.object({
    personId: z.string().optional().describe('Notes filed with this person.'),
    noteId: z.string().optional().describe('One note in full.'),
    limit: z.number().int().min(1).max(50).optional().describe('At most this many (default 10).'),
  }),
  capabilities: ['note_set_person', 'note_set_when', 'note_set_source'],
  progress: 'Reading your notes',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const people = await peopleById(
      (await db.notes.where('userId').equals(userId).toArray()).flatMap((n) => n.personIds),
    );
    if (input.noteId) {
      const n = await db.notes.get(input.noteId);
      if (!n || n.userId !== userId) throw new Error('Orbit has no note with that id.');
      const [facts, items] = await Promise.all([
        db.facts
          .where('userId')
          .equals(userId)
          .filter((f) => f.sourceId === n.id && !f.deletedAt)
          .toArray(),
        db.actionItems
          .where('userId')
          .equals(userId)
          .filter((a) => a.sourceId === n.id)
          .toArray(),
      ]);
      const view = {
        noteId: n.id,
        when: fmtWhen(n.occurredAt, ctx),
        source: n.source,
        matchStatus: n.matchStatus,
        people: n.personIds
          .map((id) => people.get(id))
          .filter(Boolean)
          .map((p) => personRef(p!)),
        summary: wrapped(ctx, 'note', n.summary, 600),
        text: wrapped(ctx, 'note', n.rawText, NOTE_CHARS),
        facts: facts.map((f) => ({ id: f.id, type: f.type, text: wrapped(ctx, 'fact', f.text, 200) })),
        promises: items.map((a) => ({
          actionItemId: a.id,
          text: wrapped(ctx, 'promise', a.text, 200),
          dueAt: fmtDay(a.dueAt, ctx),
          status: a.status,
        })),
      };
      return ok(
        'note',
        view,
        view,
        `Note from ${view.when}${view.people.length ? ` with ${view.people.map((p) => p.name).join(', ')}` : ''}: ${plural(facts.length, 'fact')} and ${plural(items.length, 'promise')} taken from it.`,
        n.personIds[0] ? `/people/${n.personIds[0]}?tab=facts` : '/inbox',
      );
    }
    let notes = await db.notes.where('userId').equals(userId).toArray();
    if (input.personId) notes = notes.filter((n) => n.personIds.includes(input.personId!));
    notes = notes.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, input.limit ?? 10);
    const rows = notes.map((n) => ({
      noteId: n.id,
      when: fmtWhen(n.occurredAt, ctx),
      source: n.source,
      matchStatus: n.matchStatus,
      people: n.personIds.map((id) => people.get(id)?.displayName).filter(Boolean),
      summary: wrapped(ctx, 'note', n.summary ?? n.rawText, 300),
    }));
    return ok(
      'note',
      { notes: rows },
      { notes: rows },
      rows.length ? `${plural(rows.length, 'note')} on record.` : 'No notes yet.',
      input.personId ? `/people/${input.personId}?tab=facts` : '/notes/new',
    );
  },
  toModel,
});

export const previewNoteMatchTool = defineTool({
  name: 'preview_note_match',
  kind: 'read',
  description:
    "Call this before add_note when the student has not said who a note is about, to see who Orbit would file it with from the names in the text and the recent calendar. Returns one person, several candidates (ask the student which), or none. Pass the result's personId to add_note.",
  input: z.object({
    text: z.string().min(1).describe('The note text as the student gave it.'),
    when: z.string().optional().describe('When the conversation happened, ISO 8601; default now.'),
  }),
  capabilities: ['note_match_preview'],
  progress: 'Checking who this note is about',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const people = await userRows<Person>(db.people, userId);
    const at = input.when ? new Date(input.when) : ctx.now;
    const recentEvents = await db.events
      .where('userId')
      .equals(userId)
      .filter(
        (e) =>
          e.status !== 'cancelled' &&
          e.attendeePersonIds.length > 0 &&
          new Date(e.startAt) <= ctx.now &&
          ctx.now.getTime() - new Date(e.startAt).getTime() < 3 * DAY,
      )
      .toArray();
    const byId = new Map(people.map((p) => [p.id, p]));
    const nearby = recentEvents
      .filter((e) => Math.abs(new Date(e.startAt).getTime() - at.getTime()) < 3 * 3_600_000)
      .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
    const calendarPerson = nearby ? byId.get(nearby.attendeePersonIds[0]!) : undefined;
    const recent = recentEvents
      .flatMap((e) => e.attendeePersonIds.map((id) => byId.get(id)))
      .filter((p): p is Person => !!p);
    const preview = previewNoteMatch(input.text, people, ctx.user, calendarPerson, recent);
    const view =
      preview.kind === 'person'
        ? { match: 'person' as const, person: personRef(preview.person), why: preview.why }
        : preview.kind === 'several'
          ? {
              match: 'several' as const,
              candidates: preview.people.map(personRef),
              label: namedPeopleLabel(preview.people),
            }
          : { match: 'none' as const };
    const summary =
      preview.kind === 'person'
        ? `This note would be filed with ${preview.person.displayName} (${preview.why === 'named' ? 'named in it' : preview.why === 'calendar' ? 'on the calendar then' : 'a recent chat'}).`
        : preview.kind === 'several'
          ? `It could be with ${namedPeopleLabel(preview.people)}. Ask which.`
          : 'Orbit cannot tell who this note is with. Ask the student.';
    return ok('note', view, view, summary, '/notes/new');
  },
  toModel,
});

// ---------- settings, usage, stages, pages ----------

const SETTINGS_SECTIONS = [
  'profile',
  'goals',
  'integrations',
  'style',
  'limits',
  'privacy',
  'onboarding',
  'all',
] as const;

export const getSettings = defineTool({
  name: 'get_settings',
  kind: 'read',
  description:
    'Call this when the student asks about their profile, goals, target companies, writing style, weekly goal, daily limits, scheduling link, warm-up settings, which integrations are connected (Google, LinkedIn import, resume on file, Claude key), what Orbit stores, their setup progress, or whether they are in the demo. Returns the current values by section.',
  input: z.object({
    section: z.enum(SETTINGS_SECTIONS).optional().describe('One section, or all (default).'),
  }),
  capabilities: ['settings_read', 'settings_section_nav', 'resume_facet_toggle'],
  progress: 'Reading your settings',
  async execute(input, ctx) {
    const userId = ctx.user.id;
    const section = input.section ?? 'all';
    const want = (s: string) => section === 'all' || section === s;
    const out: Record<string, unknown> = {};
    const user = (await db.users.get(userId)) ?? ctx.user;
    if (want('profile'))
      out.profile = {
        fullName: user.fullName,
        email: user.email,
        school: user.school,
        schoolDomain: user.schoolDomain,
        graduationYear: user.graduationYear,
        degree: user.degree,
        majors: user.majors,
        currentCity: user.currentCity,
        linkedinUrl: user.linkedinUrl,
        timezone: user.timezone,
        href: '/settings/profile',
      };
    if (want('goals')) {
      const [goals, targets] = await Promise.all([
        db.goals.get(userId),
        db.targetCompanies.where('userId').equals(userId).toArray(),
      ]);
      out.goals = goals
        ? {
            cycleLabel: goals.cycleLabel,
            functions: goals.targetFunctions.map((f) => ({ code: f, label: FUNCTION_LABELS[f] ?? f })),
            targetRoles: goals.targetRoles,
            targetIndustries: goals.targetIndustries,
            targetLocations: goals.targetLocations,
            ambition: goals.ambition,
            // their answers in their own words (plan 24): what they are going for, their story, their rules
            ...ownWordsOf(goals),
            href: '/settings/goals',
          }
        : undefined;
      out.targetCompanies = targets.map((t) => ({
        id: t.id,
        name: t.nameRaw,
        priority: t.priority,
        priorityLabel: t.priority === 1 ? 'Top priority' : t.priority === 2 ? 'Normal' : 'Low',
        status: t.status,
        statusLabel: TARGET_STATUS_LABELS[t.status],
        deadline: t.deadline,
      }));
    }
    if (want('style')) {
      const [settings, style] = await Promise.all([db.settings.get(userId), db.styles.get(userId)]);
      out.style = {
        tonePreset: settings?.tonePreset ?? 'warm',
        learnedFromSentMail: style ? style.card.builtFromCount : 0,
        href: '/settings/style',
      };
    }
    if (want('limits')) {
      const settings = await db.settings.get(userId);
      out.limits = settings
        ? {
            weeklyOutreachTarget: settings.weeklyOutreachTarget,
            dailySendCapGmail: settings.dailySendCapGmail,
            dailySendCapLinkedin: settings.dailySendCapLinkedin,
            maxBumps: settings.maxBumps,
            warmUpEnabled: settings.warmUpEnabled,
            warmUpAuto: settings.warmUpAuto !== false,
            schedulingLink: settings.schedulingLink,
            briefTimeLocal: settings.briefTimeLocal,
            dismissedHints: settings.dismissedHints ?? [],
            href: '/settings/goals#weekly-target',
          }
        : undefined;
    }
    if (want('integrations')) {
      const [accounts, resumes] = await Promise.all([
        db.integrations.where('userId').equals(userId).toArray(),
        db.resumes.where('userId').equals(userId).toArray(),
      ]);
      const google = accounts.find((a) => a.provider === 'google');
      const li = accounts.find((a) => a.provider === 'linkedin_csv' || broughtByExtension(a));
      const live = await linkedInLiveStatus(ctx.user, ctx.now);
      const resume = resumes
        .filter((r) => r.isCurrent)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      const facets = resume ? await db.resumeFacets.where('resumeId').equals(resume.id).toArray() : [];
      const prefs = readPrefs();
      out.integrations = {
        googleAvailable: !!googleClientId(),
        google: google
          ? {
              status: google.status,
              account: google.externalAccountId,
              lastSync: fmtWhen(google.lastSyncedAt, ctx),
              signedIn: !!currentGoogleToken(),
              error: google.lastError,
            }
          : undefined,
        linkedinImport: li
          ? {
              connections: (li.syncState as { rows?: number }).rows ?? 0,
              importedOn: fmtDay(li.lastSyncedAt ?? li.connectedAt, ctx),
            }
          : undefined,
        linkedinLive: {
          available: live.available,
          connected: live.connected,
          status: live.status,
          connections: live.rows,
          lastSync: fmtWhen(live.lastSyncedAt, ctx),
          error: live.error,
        },
        warmIntros: { on: villageAvailable(ctx.user), offered: villageOffered(ctx.user), from: 'Village' },
        resume: resume
          ? {
              filename: resume.filename,
              addedOn: fmtDay(resume.createdAt, ctx),
              facets: facets.map((f) => ({
                id: f.id,
                kind: f.kind,
                title: f.title,
                organization: f.organizationName,
                used: !f.excluded,
              })),
            }
          : undefined,
        claude: {
          keySaved: hasSavedKey(prefs),
          sharedAccess: sharedClaudeAvailable(),
          model: CHAT_MODEL,
          features: llmFeatures(prefs),
        },
        problems: accounts
          .filter((a) => a.status === 'needs_reauth' || a.status === 'error')
          .map((a) => ({ provider: a.provider, error: a.lastError })),
        href: '/settings/integrations',
      };
    }
    if (want('privacy'))
      out.privacy = {
        exportIncludes:
          'people, chats, notes, facts, drafts, what you sent, and any synced email text and calendar events; never the Anthropic key',
        href: '/settings/privacy',
      };
    if (want('onboarding'))
      out.onboarding = {
        step: user.onboardingStep,
        completed: !!user.onboardingCompletedAt,
        href: user.onboardingCompletedAt
          ? '/'
          : `/onboarding/${stepAddress(Math.max(2, user.onboardingStep))}`,
      };
    out.isDemo = userId === DEMO_USER_ID;
    const summary = section === 'all' ? 'Your settings, by section.' : `Your ${section} settings.`;
    return ok(
      'settings',
      out,
      out,
      summary,
      section === 'all' ? '/settings' : `/settings/${section === 'onboarding' ? 'profile' : section}`,
    );
  },
  toModel,
});

export const getUsage = defineTool({
  name: 'get_usage',
  kind: 'read',
  description:
    'Call this when the student asks how much of their daily Claude budget is used, what the limits are, whether a key is saved, what Claude may read, or about the last Claude error.',
  input: z.object({}),
  capabilities: ['claude_caps_set'],
  progress: 'Checking Claude usage',
  async execute(_input, ctx) {
    const prefs = readPrefs();
    const usage = todaysLlmUsage(prefs, ctx.now);
    const view = {
      keySaved: hasLlm(),
      model: CHAT_MODEL,
      features: llmFeatures(prefs),
      today: { requests: usage.requests, tokens: usage.inputTokens + usage.outputTokens },
      caps: {
        requestsPerDay: dailyLlmCaps(prefs).requests,
        tokensPerDay: dailyLlmCaps(prefs).tokens,
      },
      lastError: prefs.lastLlmError
        ? { at: fmtWhen(prefs.lastLlmError.at, ctx), message: prefs.lastLlmError.message }
        : undefined,
    };
    // said in words, not as a field: the card lists every field it is given
    const summary = keyRejected(prefs)
      ? 'The saved key was turned down by Anthropic, so Orbit is not using it. Remove it or paste a new one.'
      : view.keySaved
        ? `Today: ${view.today.requests} of ${view.caps.requestsPerDay} requests and ${view.today.tokens.toLocaleString('en-US')} of ${view.caps.tokensPerDay.toLocaleString('en-US')} tokens.`
        : 'No Claude key is saved. Orbit writes every draft on its own.';
    return ok('settings', view, view, summary, '/settings/integrations#ai-usage');
  },
  toModel,
});

export const explainStage = defineTool({
  name: 'explain_stage',
  kind: 'read',
  description:
    'Call this when the student asks what a pipeline stage means, what the stages are, what "Thanked" or "Staying in touch" is, or what happens after a move. Returns each stage with its one-sentence meaning and whether it is active or closed.',
  input: z.object({
    stage: z.enum(STAGES).optional().describe('One stage; all of them when left out.'),
  }),
  capabilities: ['nav_go'],
  progress: 'Explaining the stages',
  async execute(input) {
    const list = (input.stage ? [input.stage] : STAGE_ORDER).map((s) => ({
      stage: s,
      label: STAGE_LABELS[s],
      meaning: STAGE_HELP[s],
      closed: CLOSED_STAGES.includes(s),
    }));
    const summary = input.stage
      ? `${STAGE_LABELS[input.stage]}: ${STAGE_HELP[input.stage]}`
      : `The pipeline has ${ACTIVE_STAGES.length} active stages and ${CLOSED_STAGES.length} closed ones.`;
    return ok('text', { stages: list }, { stages: list }, summary, '/people?view=board');
  },
  toModel,
});

export const lookupPlaybook = defineTool({
  name: 'lookup_playbook',
  kind: 'read',
  description:
    'Call this when the student asks how a process works or what is normal and the playbook block in your context does not cover it: how VC or quant or consulting recruiting works, what a superday or a SAFE is, how a seed round or a first sales call works, how to find a co-founder or ask a professor to collaborate, networking etiquette. Returns one playbook section in plain prose; answer from it in your own words, only the part that matters for this student. Not for current dates, deadlines or news: those go to web_search.',
  input: z.object({
    topic: z
      .string()
      .describe(
        'The topic in the student\'s words ("what is a superday") or a section id (ib, vc-job, quant, cofounder, glossary).',
      ),
  }),
  capabilities: ['playbook_lookup'],
  progress: 'Checking the playbook',
  async execute(input, ctx) {
    const s = findPlaybookSection(input.topic);
    if (!s) {
      const topics = KNOWLEDGE_IDS.join(', ');
      return ok(
        'text',
        { topics: KNOWLEDGE_IDS },
        { topics: KNOWLEDGE_IDS },
        `The playbook has no section on that. It covers: ${topics}.`,
      );
    }
    const view = { id: s.id, title: s.title, body: s.body };
    // the thread draws this lookup as one quiet line; the words that answer the question come with it (the router
    // says the short version itself, the model puts the section in the student's words)
    const summary = `Playbook: ${s.title}.`;
    return ok('text', view, view, summary);
  },
  toModel,
});

export { shortVersion };

const PAGES = {
  people: '/people',
  person: '/people/:id',
  company: '/companies/:id',
  map: '/map',
  friends: '/friends',
  reach: '/map?reach=1',
  discover: '/discover',
  // plan 44: roles that fit (only while Roles is on for the student)
  roles: '/roles',
  drafts: '/inbox',
  scheduled: '/inbox?tab=scheduled',
  // the calls and coffee chats with people
  conversations: '/chats',
  send_many: '/send',
  add_note: '/notes/new',
  settings: '/settings',
  settings_profile: '/settings/profile',
  settings_goals: '/settings/goals',
  settings_integrations: '/settings/integrations',
  settings_style: '/settings/style',
  settings_limits: '/settings/goals#weekly-target',
  settings_privacy: '/settings/privacy',
  landing: '/',
  // older names a model or a saved chat may still use: Today's cards are in Drafts, the Pipeline is the People board
  today: '/inbox',
  pipeline: '/people?view=board',
} as const;

/** What a setting holds right now, in a few words, where Orbit can say ("No resume yet", "Connected"). */
async function settingNow(userId: string, id: string): Promise<string | undefined> {
  if (id === 'resume') {
    const all = await db.resumes.where('userId').equals(userId).toArray();
    const r = all.find((x) => x.isCurrent) ?? all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return r ? `On file: ${r.filename}` : 'No resume yet';
  }
  const provider: Record<string, string[]> = {
    calendly: ['calendly'],
    calcom: ['calcom'],
    fathom: ['fathom'],
    granola: ['granola'],
    fireflies: ['fireflies'],
    wispr: ['wispr'],
    linkedin: ['linkedin_live', 'linkedin_csv', 'linkedin_extension'],
    google: ['google'],
    notetaker: ['fathom', 'granola', 'fireflies', 'wispr'],
  };
  if (provider[id]) {
    const rows = await db.integrations.where('userId').equals(userId).toArray();
    const on = rows.some((i) => provider[id]!.includes(i.provider) && i.status !== 'revoked');
    return on ? 'Connected' : 'Not connected yet';
  }
  if (id === 'booking-link') {
    const link = (await db.settings.get(userId))?.schedulingLink;
    return link ? `Now ${link.replace(/^https?:\/\//, '')}` : 'No link yet';
  }
  return undefined;
}

export const openPage = defineTool({
  name: 'open_page',
  kind: 'read',
  description:
    'Call this when the student wants to change, add, connect or find a setting (pass `setting`), or asks to go to, open or show a page of the app (People with its board, list and companies views, a person, a company, the Map, reach mode, Discover, Roles, Drafts, Add note, a Settings section, the landing page), or to change a view the page itself holds (a People view, a Map filter). Returns the "Open in app" link; nothing else changes.',
  input: z.object({
    page: z
      .enum(Object.keys(PAGES) as [keyof typeof PAGES, ...(keyof typeof PAGES)[]])
      .describe('Which page.'),
    id: z.string().optional().describe('The person or organization id for a person or company page.'),
    tab: z.enum(['timeline', 'facts', 'connections', 'prep']).optional().describe('A person page tab.'),
    view: z
      .enum(['board', 'list', 'companies', 'table'])
      .optional()
      .describe('A People view: board (chats by stage), list (everyone), companies. table means list.'),
    filter: z
      .enum(['everyone', 'targets', 'alumni', 'pipeline', 'recent', 'introductions'])
      .optional()
      .describe('A Map filter. For quiet chats on People, use quiet.'),
    quiet: z.boolean().optional().describe('People: only chats that went quiet.'),
    personId: z
      .string()
      .optional()
      .describe(
        "Map reach mode for this person, or Drafts focused on this person's newest card, or Add note for this person.",
      ),
    cardId: z.string().optional().describe('Drafts focused on this card.'),
    company: z.string().optional().describe('Map reach mode for this company name.'),
    setting: z
      .enum(SETTING_IDS)
      .optional()
      .describe('One setting, as a card with a button straight to it (page is then ignored).'),
  }),
  capabilities: [
    'nav_go',
    'settings_section_nav',
    // a setting named without its new value goes to the card for it
    'limits_scheduling_link',
    'onboarding_prefs',
    'pipeline_view_switch',
    'map_filter',
    'map_find_path_button',
    'person_add_note',
    'person_find_intro',
    'discover_find_intro_on_map',
    'demo_back_to_demo',
    'demo_banner_keep_exploring',
    'map_exit_reach',
    'map_escape',
    'landing_get_started',
  ],
  progress: 'Opening the page',
  async execute(input, ctx) {
    const spot = settingById(input.setting);
    if (spot) {
      const href = settingHref(spot);
      const now = await settingNow(ctx.user.id, spot.id).catch(() => undefined);
      const data = {
        id: spot.id,
        label: spot.label,
        section: SECTION_NAMES[spot.section],
        what: spot.what,
        now,
        href,
      };
      return ok(
        'setting',
        data,
        data,
        `${spot.label} is in Settings, ${SECTION_NAMES[spot.section]}.${now ? ` ${now}.` : ''} The card has the button.`,
        href,
      );
    }
    // plan 44: Roles is a page only while it is on for the student
    if (input.page === 'roles' && !featureOn('roles', ctx.user.id))
      throw new Error('Roles is not on for you yet. Orbit turns it on for everyone at once.');
    let href: string = PAGES[input.page];
    if (input.page === 'person')
      href = `/people/${input.id ?? input.personId ?? ''}${input.tab ? `?tab=${input.tab}` : ''}`;
    if (input.page === 'company') href = `/companies/${input.id ?? ''}`;
    // "today" and "pipeline" are the older names of Drafts and the People board
    const page = input.page === 'today' ? 'drafts' : input.page === 'pipeline' ? 'people' : input.page;
    if (page === 'people' && (input.view || input.quiet || input.page === 'pipeline')) {
      const params = new URLSearchParams();
      const view =
        input.view === 'table' ? 'list' : (input.view ?? (input.page === 'pipeline' ? 'board' : undefined));
      if (view) params.set('view', view);
      if (input.quiet) params.set('quiet', '1');
      href = `/people${params.size ? `?${params}` : ''}`;
    }
    if (input.page === 'map' || input.page === 'reach') {
      const params = new URLSearchParams();
      if (input.personId) params.set('reach', input.personId);
      else if (input.company || input.page === 'reach') params.set('reach', '1');
      if (input.company) params.set('company', input.company);
      if (input.filter && input.filter !== 'everyone') params.set('filter', input.filter);
      href = `/map${params.size ? `?${params}` : ''}`;
    }
    if (page === 'drafts' && (input.cardId || input.personId))
      href = `/inbox?${input.cardId ? `card=${input.cardId}` : `person=${input.personId}`}`;
    if (page === 'add_note' && input.personId) href = `/people/${input.personId}?note=1`;
    const label = page.replace(/_/g, ' ');
    return autoOpen(ok('text', { href, page }, { href, page }, `Open ${label} in the app.`, href));
  },
  toModel,
});

export const draftWarmupComment = defineTool({
  name: 'draft_warmup_comment',
  kind: 'read',
  description:
    "Call this when the student asks for a LinkedIn comment for a warm-up step, or help commenting on someone's post. Needs what the post says (at least a short clause); an optional line of the student's own experience makes it specific. Returns the comment text to copy; nothing is posted.",
  input: z.object({
    postClaim: z
      .string()
      .min(8)
      .describe('What the post said, in a clause ("new analysts should ship something in week one").'),
    ownExperience: z
      .string()
      .optional()
      .describe("One line of the student's own related experience, optional."),
    seed: z.string().optional().describe('Any string: a different seed gives a different wording.'),
  }),
  capabilities: ['card_warmup_comment_draft'],
  progress: 'Writing a comment',
  async execute(input) {
    const r = draftWarmUpComment(input.postClaim, {
      seed: input.seed ?? input.postClaim.length.toString(),
      ownExperience: input.ownExperience || undefined,
    });
    return ok(
      'text',
      { comment: r.text },
      { comment: r.text },
      r.text
        ? 'A comment to paste under their post. Read it once before posting.'
        : 'Say what the post is about first.',
      '/inbox',
    );
  },
  toModel,
});

export const readTools: AnyTool[] = [
  getTodayBrief,
  listPipeline,
  searchPeople,
  getPerson,
  listDrafts,
  getDraft,
  findRoutes,
  getIntroWeb,
  listRecommendations,
  listNotes,
  previewNoteMatchTool,
  getSettings,
  getUsage,
  explainStage,
  lookupPlaybook,
  openPage,
  draftWarmupComment,
];

// re-exported for the write tools' summaries
export { clip, lastInboundOf, liveChatOf };
