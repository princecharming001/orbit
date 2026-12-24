import type { CoffeeChat, DemoDataset, User } from '@orbit/core';
import { buildDemoDataset, businessDay, TOUCHPOINT_WEIGHTS } from '@orbit/core';
import { inMemory } from '../db/memoryStage';
import { replay } from '../db/replay';
import { recomputeAllStrengths, recomputePersonStrength, setCurrentUserId } from '../db/repo';
import { db, wipeDatabase } from '../db/schema';
import {
  generateBrief,
  recommendationsRefresh,
  refreshPersonSummary,
  withoutImmediateSuggestions,
} from './brief';
import { refreshColdPitches } from './coldPitch';
import { storeLinkedInChat } from './conversation';
import { DEMO_STUDENT_FACE, withDemoFaces } from './demoFaces';
import { demoResumeFile } from './demoResume';
import { resumeFile } from './files';
import { recomputeEdges } from './graph';
import { ingestEmails, ingestEvents, type RawEmail, type RawEvent } from './ingest';
import { ingestNote } from './notes';
import { suggestDuplicateMerges } from './people';
import { applyStage, runTimedStageRules } from './stages';

const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * One step of the demo's history. Mail, calendar and notes are replayed through the real pipeline in the order
 * they happened, each step on its own clock, so stages, their timestamps and the timers come from the engine
 * exactly as if the student had been using Orbit all season.
 */
interface Step {
  at: number;
  order: number;
  run: (clock: Date) => Promise<void>;
}

/** The seed as a timeline: emails, invites and moves, meetings ending, notes, daily timers, confirmed declines. */
function timeline(user: User, ds: DemoDataset, now: Date): Step[] {
  const steps: Step[] = [];
  const extThread = new Map(ds.threads.map((t) => [t.id, t.externalThreadId]));
  for (const m of ds.messages) {
    const raw: RawEmail = {
      externalMessageId: m.externalMessageId,
      externalThreadId: extThread.get(m.threadId)!,
      from: m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail,
      to: m.toEmails.filter(Boolean),
      cc: m.ccEmails.filter(Boolean),
      subject: m.subject,
      sentAt: m.sentAt,
      bodyText: m.bodyText,
      headers: { ...m.headers, 'message-id': `<${m.externalMessageId}@demo>` },
    };
    steps.push({
      at: Date.parse(m.sentAt),
      order: 0,
      run: async (clock) => {
        await ingestEmails(user, [raw], { useLlm: false, now: clock });
      },
    });
  }
  const finalEvent = new Map(ds.events.map((e) => [e.externalEventId, e]));
  const rawEvent = (externalEventId: string, startAt: string, endAt: string): RawEvent => {
    const e = finalEvent.get(externalEventId)!;
    return {
      externalEventId,
      title: e.title,
      startAt,
      endAt,
      status: e.status,
      attendees: e.attendees,
      conferenceUrl: e.conferenceUrl,
    };
  };
  for (const c of ds.calendarChanges)
    steps.push({
      at: Date.parse(c.at),
      order: 1,
      run: async (clock) => {
        await ingestEvents(user, [rawEvent(c.externalEventId, c.startAt, c.endAt)], clock);
      },
    });
  // the calendar sync that first sees each meeting as over (the pipeline waits 15 minutes past the end)
  for (const e of ds.events) {
    const seen = Date.parse(e.endAt) + 16 * MINUTE;
    if (seen > now.getTime()) continue;
    steps.push({
      at: seen,
      order: 1,
      run: async (clock) => {
        await ingestEvents(user, [rawEvent(e.externalEventId, e.startAt, e.endAt)], clock);
      },
    });
  }
  for (const n of ds.notes)
    steps.push({
      at: Date.parse(n.createdAt),
      order: 2,
      run: async (clock) => {
        await ingestNote(
          user,
          {
            text: n.rawText,
            source: n.source,
            personIds: n.personIds,
            occurredAt: n.occurredAt,
            title: n.title,
            externalId: n.externalId,
          },
          clock,
        );
      },
    });
  // The daily maintenance that ran while the student used Orbit: two weeks after a thank-you, the timer moves
  // the chat to nurturing.
  for (const c of ds.chats) {
    if (!c.followedUpAt) continue;
    const due = Date.parse(c.followedUpAt) + 14 * DAY + 60 * MINUTE;
    if (due > now.getTime()) continue;
    steps.push({
      at: due,
      order: 3,
      run: async (clock) => {
        await runTimedStageRules(user.id, ds.settings.maxBumps, clock);
      },
    });
  }
  // Declines the student confirmed at the time (the pipeline only ever proposes a decline).
  for (const c of ds.chats.filter((x) => x.stage === 'declined'))
    steps.push({
      at: Date.parse(c.stageEnteredAt),
      order: 4,
      run: async (clock) => {
        await confirmProposedStage(c, clock);
      },
    });
  return steps.sort((a, b) => a.at - b.at || a.order - b.order);
}

/** Accept the pipeline's proposal for this person's chat at `clock`, as the confirmation card would have. */
async function confirmProposedStage(seedChat: CoffeeChat, clock: Date): Promise<void> {
  const chat = await db.chats.where('personId').equals(seedChat.personId).first();
  if (!chat) return;
  const proposal = await db.stageEvents
    .where('chatId')
    .equals(chat.id)
    .filter((e) => e.status === 'proposed' && e.toStage === seedChat.stage)
    .first();
  if (!proposal) return;
  await db.stageEvents.update(proposal.id, { status: 'confirmed', decidedAt: clock.toISOString() });
  await applyStage(chat, seedChat.stage, 'user', `confirmed:${proposal.reason}`, { now: clock });
}

// the demo profile's id and the confirmation before it replaces someone's data: engine/demoUser.ts, apart from this
// file so the landing page can use them without the engine
export { DEMO_USER_ID, demoResetPrompt } from './demoUser';

interface DemoOpts {
  reset?: boolean;
  onProgress?: (msg: string) => void;
  now?: Date;
  /**
   * The app opens as soon as the demo is ready, and the disk gets it behind the page: called with that write. Without
   * it, the demo is on disk when `loadDemo` answers.
   */
  onSaving?: (saved: Promise<void>) => void;
  /** score everyone and look for the same person twice after each step, as an account does: what the test compares with */
  everyStep?: boolean;
}

/**
 * The demo, built. With `reset` the database is emptied first and the season is replayed over tables in memory, then
 * written to disk once (db/memoryStage.ts): the same steps and the same result, without thousands of trips to the
 * browser's database. Without `reset` it is built straight in the database, beside what is there.
 */
export async function loadDemo(opts: DemoOpts = {}): Promise<User> {
  if (!opts.reset) return build(opts);
  return inMemory(db, wipeDatabase, () => build(opts), opts.onSaving);
}

/** What the engine asks for on the way, asked for together at the start: otherwise the replay waits for one after another. */
function parts(): void {
  for (const part of [
    import('./linkedinActivity'),
    import('./warmupSend'),
    import('./externalRoutes'),
    import('./funnels'),
  ])
    part.catch(() => undefined); // the step that needs it says so
}

async function build(opts: DemoOpts): Promise<User> {
  parts();
  const log = opts.onProgress ?? (() => {});
  // over memory nothing waits for the disk any more, so the page is given a turn now and then to draw its progress
  let drewAt = performance.now();
  const breathe = async () => {
    if (performance.now() - drewAt < 100) return;
    await new Promise((r) => setTimeout(r));
    drewAt = performance.now();
  };
  const now = opts.now ?? new Date();
  const ds = buildDemoDataset({ now });
  const user = ds.user;
  user.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || user.timezone; // seeded times are in the browser's clock
  // made-up people, with generated portraits
  user.avatarUrl = DEMO_STUDENT_FACE;
  withDemoFaces(ds.people);
  log('Setting up a made-up student, Alex');
  await db.users.put(user);
  await db.settings.put(ds.settings);
  await db.goals.put(ds.goals);
  await db.targetCompanies.bulkPut(ds.targetCompanies);
  await db.resumes.put(ds.resume);
  await db.resumeFacets.bulkPut(ds.resumeFacets);
  // the resume kept as a file, so the demo drafts that say it is attached carry it and can be sent
  if (!(await resumeFile(user.id)))
    await db.files.put(demoResumeFile(user, ds.resume.filename, ds.resumeFacets, now.toISOString()));
  await db.organizations.bulkPut(ds.organizations);
  // no research is made ahead: a sample brief appears when the student presses Deep research on a person's About tab
  const connected = ds.people.filter((p) => p.linkedinConnectedOn);
  await db.integrations.put({
    id: 'int_demo',
    userId: user.id,
    provider: 'demo',
    status: 'active',
    scopes: [],
    syncState: {},
    connectedAt: user.createdAt,
    lastSyncedAt: now.toISOString(),
  });
  await db.integrations.put({
    id: 'int_li',
    userId: user.id,
    provider: 'linkedin_csv',
    status: 'active',
    scopes: [],
    syncState: { rows: connected.length },
    connectedAt: user.createdAt,
    lastSyncedAt: user.createdAt,
  });
  await setCurrentUserId(user.id);
  log('Adding sample LinkedIn connections');
  await db.people.bulkPut(ds.people);
  await db.affiliations.bulkPut(ds.affiliations);
  for (const p of connected)
    await db.touchpoints.put({
      id: `tp_li_${p.id}`,
      userId: user.id,
      personId: p.id,
      kind: 'linkedin_connected',
      occurredAt: `${p.linkedinConnectedOn}T12:00:00.000Z`,
      refTable: 'linkedin_csv',
      refId: p.id,
      summary: 'Connected on LinkedIn',
      weight: 0.2,
    });
  // The warm-up has no mail behind it yet, so it is the one chat seeded directly.
  for (const c of ds.chats.filter((x) => x.stage === 'warming')) await db.chats.put(c);

  log('Playing back a sample season of emails and chats');
  const seen = new Set(await db.notifications.toCollection().primaryKeys());
  // what the engine notified about before the previous business day is not news today (on a Monday, Friday's is)
  const newsSince = businessDay(now, -1, 0).getTime();
  const steps = timeline(user, ds, now);
  const emails = steps.filter((s) => s.order === 0).length; // order 0 is the mail (see timeline)
  let played = 0;
  // the immediate rules are not asked after each step: every card they raise is deleted below (SH-03)
  const playBack = () =>
    withoutImmediateSuggestions(async () => {
      for (const s of steps) {
        await s.run(new Date(s.at));
        await breathe();
        const fresh = (await db.notifications.toCollection().primaryKeys()).filter((id) => !seen.has(id));
        if (s.at < newsSince) await db.notifications.bulkDelete(fresh);
        else for (const id of fresh) seen.add(id);
        // a count for the long step, every five emails so the pill is not read out afresh on each one
        if (s.order === 0 && ++played % 5 === 0 && played < emails)
          log(`Playing back ${played} of ${emails} emails`);
      }
    });
  if (opts.everyStep) await playBack();
  else {
    // how close each person is, and whether two are the same one, are worked out once, from the whole season
    for (const [id, at] of await replay(playBack)) await recomputePersonStrength(id, at);
    await suggestDuplicateMerges(user.id, now);
  }
  // Suggestions raised along the way (an introduction question, for one) belonged to their moment. Today's come from
  // the welcome brief below, computed on the final state with every note's facts in place.
  const replayed = await db.suggestions.where('userId').equals(user.id).toArray();
  await db.outbound.bulkDelete(replayed.map((s) => s.outboundMessageId).filter((id): id is string => !!id));
  await db.suggestions.bulkDelete(replayed.map((s) => s.id));

  // the LinkedIn messages Orbit would have read live, on the people's Messages tabs (plan 25), and the touches the
  // LinkedIn reader records for them (a day each way), so they count in closeness and the warm-connector pool
  const { recordDmTouches } = await import('./linkedinActivity');
  for (const c of ds.linkedinChats) {
    const person = ds.people.find((p) => p.id === c.personId);
    if (!person) continue;
    await storeLinkedInChat(user, person, c.chatId, c.messages, now);
    await recordDmTouches(user.id, person, c.messages);
  }
  // comments and reactions on LinkedIn posts, as the reader records them (plan 17 B): ids and dates, no words
  for (const e of ds.postEngagement) {
    const person = ds.people.find((p) => p.id === e.personId);
    if (!person) continue;
    const kind = `linkedin_${e.kind}` as const;
    await db.touchpoints.put({
      id: `tp_${e.id}`,
      userId: user.id,
      personId: person.id,
      kind,
      occurredAt: e.at,
      refTable: 'linkedin_posts',
      refId: `${e.kind}:${e.id}`,
      summary:
        e.kind === 'comment_in'
          ? `${person.firstName} commented on your post`
          : e.kind === 'comment_out'
            ? `You commented on ${person.firstName}'s post`
            : `${person.firstName} reacted to your post`,
      weight: TOUCHPOINT_WEIGHTS[kind],
    });
  }
  // the sample cold pitch is marked before anything ranks the network (engine/coldPitch.ts)
  await refreshColdPitches(user.id, now);

  log('Drawing the sample network');
  await recomputeAllStrengths(user.id, now);
  await recomputeEdges(user.id);
  log('Finding people to meet');
  await recommendationsRefresh(user, now);
  for (const c of ds.chats) await refreshPersonSummary(user, c.personId);
  log("Writing today's list");
  await generateBrief(user, 'welcome', now);
  return user;
}
