import type {
  Affiliation,
  AuditEntry,
  FeedbackEvent,
  MeetingNote,
  Notification,
  Person,
  TieStrength,
  Touchpoint,
} from '@orbit/core';
import {
  buildTieHistory,
  CONNECTOR_RULE_VERSION,
  connectorEvidenceOf,
  connectorFieldsOf,
  fitCalibration,
  gatherRapport,
  keepTouch,
  knowEachOther,
  newId,
  type OptionalSource,
  pairsFromEdges,
  qualifyConnector,
  type RapportSource,
  type TieCalibration,
  type TieHistory,
  type TieHistoryInput,
  type TieRapport,
  tieStrength,
  warmthValue,
  withoutRetiredTies,
} from '@orbit/core';
import { pacer } from '../engine/breathe';
import { inUseNow } from '../engine/sources';
import { isServerUser } from '../integrations/orbitApi';
import { notesAbout } from './reads';
import { scoreLater } from './replay';
import { db } from './schema';

// who is signed in: db/currentUser.ts, apart from this file so the first screen can ask without the rest of it
export { CURRENT_USER_KEY, getCurrentUserId, setCurrentUserId } from './currentUser';

export async function audit(userId: string, action: string, extra: Partial<AuditEntry> = {}): Promise<void> {
  await db.audit.add({
    id: newId('aud'),
    userId,
    actor: 'user',
    action,
    metadata: {},
    createdAt: new Date().toISOString(),
    ...extra,
  });
}

export async function feedback(
  userId: string,
  kind: FeedbackEvent['kind'],
  extra: Partial<FeedbackEvent> = {},
): Promise<void> {
  await db.feedback.add({ id: newId('fb'), userId, kind, createdAt: new Date().toISOString(), ...extra });
}

export async function notify(
  userId: string,
  kind: Notification['kind'],
  title: string,
  body?: string,
  link?: string,
): Promise<void> {
  await db.notifications.add({
    id: newId('ntf'),
    userId,
    kind,
    title,
    body,
    link,
    createdAt: new Date().toISOString(),
  });
}

/** Insert a touchpoint if not already present for (person, ref). Returns true when inserted. */
export async function addTouchpoint(tp: Omit<Touchpoint, 'id'>): Promise<boolean> {
  const existing = await db.touchpoints
    .where('[personId+refTable+refId]')
    .equals([tp.personId, tp.refTable, tp.refId])
    .first();
  if (existing) return false;
  await db.touchpoints.add({ id: newId('tp'), ...tp });
  return true;
}

/** What the tie score needs to know about the student: their school and city, and where they have worked. */
interface TieContext {
  user?: { school?: string; currentCity?: string };
  userEmployers: { name: string; startDate?: string; endDate?: string }[];
}

async function loadTieContext(userId: string): Promise<TieContext> {
  const [user, resumes] = await Promise.all([
    db.users.get(userId),
    db.resumes.where('userId').equals(userId).toArray(),
  ]);
  const current = resumes.find((r) => r.isCurrent) ?? resumes[0];
  const facets = current ? await db.resumeFacets.where('resumeId').equals(current.id).toArray() : [];
  return {
    user: user ? { school: user.school, currentCity: user.currentCity } : undefined,
    userEmployers: facets
      .filter((f) => f.kind === 'experience' && !f.excluded && f.organizationName)
      .map((f) => ({ name: f.organizationName!, startDate: f.startDate, endDate: f.endDate })),
  };
}

/** The touches that count: an optional source's only while it is in use (plan 43 §3.2). */
const counted = (tps: Touchpoint[], inUse: ReadonlySet<OptionalSource>) =>
  tps.filter((t) => keepTouch(t.kind, inUse));

/** Warmth of the student's notes about each person (f13), from the notes' extractions. */
function noteWarmthByPerson(notes: MeetingNote[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const n of notes) {
    if (!n.extraction || n.matchStatus === 'rejected' || n.matchStatus === 'unmatched') continue;
    for (const pid of n.personIds) {
      const arr = out.get(pid) ?? [];
      arr.push(warmthValue(n.extraction.warmth));
      out.set(pid, arr);
    }
  }
  return out;
}

/**
 * Reply readings for f16 (plan 27), per person: their Gmail and LinkedIn messages (the reading stored at ingest,
 * replaced by the classifier's when it ran), and comments on the student's posts. Shared filter: their own words only, no machine mail, no groups larger than three.
 */
async function rapportByPerson(
  userId: string,
  touchpoints: Touchpoint[],
  only?: string,
): Promise<Map<string, TieRapport[]>> {
  const out = new Map<string, TieRapport[]>();
  const settings = await db.settings.get(userId);
  if (settings?.readReplyTone === false) return out;
  const messages = await (only
    ? db.messages.where('fromPersonId').equals(only)
    : db.messages.where('userId').equals(userId)
  )
    .filter((m) => !!m.fromPersonId && m.direction === 'inbound' && !!m.extraction?.rapport)
    .toArray();
  // only the threads behind these replies, for their size
  const threads = await db.threads.bulkGet([...new Set(messages.map((m) => m.threadId))]);
  const sources = new Map<string, RapportSource[]>();
  const add = (pid: string, r: RapportSource) => {
    const arr = sources.get(pid) ?? [];
    arr.push(r);
    sources.set(pid, arr);
  };
  const participants = new Map(
    threads.filter((t) => !!t).map((t) => [t!.id, Math.max(2, t!.participantPersonIds.length + 1)]),
  );
  for (const m of messages) {
    if (!m.fromPersonId || m.direction !== 'inbound' || !m.extraction?.rapport) continue;
    add(m.fromPersonId, {
      at: m.sentAt,
      inbound: true,
      automated: m.isAutomated,
      participants: participants.get(m.threadId) ?? 2,
      channel: m.channel === 'linkedin' ? 'linkedin' : 'email',
      reading: m.extraction.rapport,
      fromEmail: m.fromEmail,
    });
  }
  for (const t of touchpoints)
    if (t.kind === 'linkedin_comment_in' && t.rapport)
      add(t.personId, {
        at: t.occurredAt,
        inbound: true,
        automated: false,
        participants: 2,
        channel: 'comment',
        reading: t.rapport,
      });
  for (const [pid, rows] of sources) out.set(pid, gatherRapport(rows));
  return out;
}

/** The student's own closeness ratings, as tieStrength takes them. */
async function labelsFor(userId: string): Promise<Map<string, TieHistory['label']>> {
  const rows = await db.tieLabels.where('userId').equals(userId).toArray();
  return new Map(rows.map((l) => [l.personId, { closeness: l.closeness, at: l.updatedAt }]));
}

const calibrationKey = (userId: string) => `tie-calibration:${userId}`;

/**
 * What scoring a tie writes on the person: the score, and the warm-connector pool entry beside it (graph/connectors.ts),
 * so the pool is stored and every warm-path consumer reads it instead of working it out again. Someone no longer in the
 * pool has the entry cleared.
 */
function tieFields(
  r: TieStrength,
): Pick<
  Person,
  | 'strength'
  | 'strengthBreakdown'
  | 'tieScore'
  | 'tieBand'
  | 'tieExplanation'
  | 'contact'
  | 'connectorReason'
  | 'connectorStrength'
  | 'connectorAt'
> {
  return {
    strength: r.strength,
    strengthBreakdown: r.breakdown,
    tieScore: r.tie.score,
    tieBand: r.tie.band,
    tieExplanation: r.tie.explanation,
    contact: r.contact,
    ...connectorFieldsOf(r.connector),
  };
}

const poolKey = (userId: string) => `warmConnectors:rule:${userId}`;

/**
 * Whether this browser's warm-connector pool was built under the current rule (local mode; an account's pool is the
 * server's). False after an update that changed the rule, until the next full rescore builds it again.
 */
export async function connectorPoolCurrent(userId: string): Promise<boolean> {
  if (isServerUser(userId)) return true;
  return (await db.kv.get(poolKey(userId)))?.value === CONNECTOR_RULE_VERSION;
}

/**
 * Rescore one person after new contact (plan 16 §3: strength = tie score / 100). The structural feature (how close
 * the student is to this person's contacts) is the nightly run's: the mutuals it kept are reused, not recomputed.
 */
export async function recomputePersonStrength(
  personId: string,
  now = new Date(),
  shared?: SharedTieInput,
): Promise<Person | undefined> {
  const person = await db.people.get(personId);
  if (!person) return undefined;
  if (scoreLater(personId, now)) return person;
  // account mode: orbit-api scores from the whole mailbox; this browser only holds a slice of it
  if (isServerUser(person.userId)) return person;
  const { input, calibration, touches } = await tieInputOf(person, shared);
  const r = tieStrength(input, now, calibration);
  const last = r.breakdown.lastInteractionAt;
  const fields = { ...tieFields(r), lastInteractionAt: last, interactionCount: touches };
  await db.people.update(personId, { ...fields, updatedAt: now.toISOString() });
  return { ...person, ...fields };
}

/** Rescore several people one after another: what they share (the student's resume, the sources in use) is read once. */
export async function recomputePeopleStrength(personIds: Iterable<string>, now = new Date()): Promise<void> {
  const shared: SharedTieInput = {};
  for (const id of new Set(personIds)) await recomputePersonStrength(id, now, shared);
}

/**
 * Build one person's warm-connector entry again without rescoring them (local mode): after a closeness rating, which
 * is evidence for the pool (4 or 5 of 5) but whose effect on the score waits for the daily rescore, so the page can
 * still say what the model thought.
 */
export async function recomputePersonConnector(personId: string, now = new Date()): Promise<void> {
  const person = await db.people.get(personId);
  if (!person || isServerUser(person.userId)) return;
  const { input } = await tieInputOf(person);
  const connector = qualifyConnector(connectorEvidenceOf(input, buildTieHistory(input), now), now);
  await db.people.update(personId, connectorFieldsOf(connector));
}

/** What scoring reads that is the same for everyone of one student's; filled by the first person scored. */
interface SharedTieInput {
  userId?: string;
  inUse?: Awaited<ReturnType<typeof inUseNow>>;
  ctx?: TieContext;
}

/** What scoring one person reads: their touches (sources in use), jobs, notes, rating, replies and the calibration. */
async function tieInputOf(
  person: Person,
  shared: SharedTieInput = {},
): Promise<{ input: TieHistoryInput; calibration?: TieCalibration; touches: number }> {
  const personId = person.id;
  if (shared.userId !== person.userId) {
    shared.userId = person.userId;
    shared.inUse = await inUseNow(person.userId);
    shared.ctx = await loadTieContext(person.userId);
  }
  const inUse = shared.inUse!;
  const [all, affiliations, ctx, notes, label, calibration] = await Promise.all([
    db.touchpoints.where('personId').equals(personId).toArray(),
    db.affiliations.where('personId').equals(personId).toArray(),
    shared.ctx!,
    notesAbout(person.userId, personId),
    db.tieLabels.get(personId),
    db.kv.get(calibrationKey(person.userId)),
  ]);
  const tps = counted(all, inUse);
  const rapport = (await rapportByPerson(person.userId, tps, personId)).get(personId);
  const mutuals = person.strengthBreakdown?.tieScore?.mutuals ?? [];
  return {
    input: {
      person,
      touchpoints: tps,
      affiliations,
      ...ctx,
      noteWarmth: noteWarmthByPerson(notes).get(personId) ?? [],
      mutualScores: mutuals.map((m) => m.score),
      mutualNames: mutuals.map((m) => m.name),
      ...(label ? { label: { closeness: label.closeness, at: label.updatedAt } } : {}),
      ...(rapport?.length ? { rapport } : {}),
    },
    calibration: calibration?.value as TieCalibration | undefined,
    touches: tps.length,
  };
}

/**
 * Rescore everyone (the daily run). The structural feature reads the strengths the previous run left: the mean of
 * the five strongest contacts this person is known to know (they wrote, met or were introduced; not colleagues alone).
 */
export async function recomputeAllStrengths(userId: string, now = new Date()): Promise<void> {
  if (isServerUser(userId)) return;
  const inUse = await inUseNow(userId);
  const [people, all, affs, edges, notes, ctx] = await Promise.all([
    db.people.where('userId').equals(userId).toArray(),
    db.touchpoints.where('userId').equals(userId).toArray(),
    db.affiliations.where('userId').equals(userId).toArray(),
    db.edges.where('userId').equals(userId).toArray().then(withoutRetiredTies),
    db.notes.where('userId').equals(userId).toArray(),
    loadTieContext(userId),
  ]);
  const tps = counted(all, inUse);
  const byPerson = new Map<string, Touchpoint[]>();
  for (const t of tps) {
    const arr = byPerson.get(t.personId) ?? [];
    arr.push(t);
    byPerson.set(t.personId, arr);
  }
  const affsByPerson = new Map<string, Affiliation[]>();
  for (const a of affs) {
    const arr = affsByPerson.get(a.personId) ?? [];
    arr.push(a);
    affsByPerson.set(a.personId, arr);
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  const neighbours = new Map<string, Set<string>>();
  for (const pair of pairsFromEdges(edges).values()) {
    if (!knowEachOther(pair)) continue;
    for (const [x, y] of [
      [pair.aId, pair.bId],
      [pair.bId, pair.aId],
    ] as const) {
      const set = neighbours.get(x) ?? new Set<string>();
      set.add(y);
      neighbours.set(x, set);
    }
  }
  const warmth = noteWarmthByPerson(notes);
  const [rapport, labels] = await Promise.all([rapportByPerson(userId, tps), labelsFor(userId)]);
  const score = (p: Person, calibration?: TieCalibration) => {
    const mutuals = [...(neighbours.get(p.id) ?? [])]
      .map((id) => byId.get(id))
      .filter((m): m is Person => !!m && m.isHuman && !m.hiddenAt && m.strength > 0)
      .map((m) => ({ name: m.displayName, score: Math.round(m.strength * 100) }));
    const label = labels.get(p.id);
    const readings = rapport.get(p.id);
    return tieStrength(
      {
        person: p,
        touchpoints: byPerson.get(p.id) ?? [],
        affiliations: affsByPerson.get(p.id) ?? [],
        ...ctx,
        noteWarmth: warmth.get(p.id) ?? [],
        mutualScores: mutuals.map((m) => m.score),
        mutualNames: mutuals.map((m) => m.name),
        ...(label ? { label } : {}),
        ...(readings?.length ? { rapport: readings } : {}),
      },
      now,
      calibration,
    );
  };
  // the student's ratings calibrate everyone (§3.5): fit on the model's own z for the people they rated
  const calibration = fitCalibration(
    people
      .filter((p) => labels.has(p.id))
      .map((p) => ({ z: score(p).tie.z, closeness: labels.get(p.id)!.closeness })),
  );
  await db.kv.put({ key: calibrationKey(userId), value: calibration ?? null });
  const pace = pacer();
  const updates: { id: string; changes: Partial<Person> }[] = [];
  for (const p of people) {
    // everyone is scored: a stretch at a time, so the page answers while it runs
    if (pace.due()) await pace.rest();
    const r = score(p, calibration);
    updates.push({
      id: p.id,
      changes: {
        ...tieFields(r),
        lastInteractionAt: r.breakdown.lastInteractionAt,
        interactionCount: (byPerson.get(p.id) ?? []).length,
      },
    });
  }
  // most people score the same as yesterday: only the ones that moved are written
  const moved = updates.filter(({ id, changes }) => {
    const before = byId.get(id)! as unknown as Record<string, unknown>;
    return Object.entries(changes).some(([k, v]) => JSON.stringify(before[k]) !== JSON.stringify(v));
  });
  if (moved.length)
    await db.transaction('rw', db.people, async () => {
      const now = await db.people.bulkGet(moved.map((u) => u.id));
      // someone scored by themselves while this ran (a note saved just now) keeps that newer score
      const still = moved.filter((u, i) => {
        const before = byId.get(u.id)!;
        const at = now[i];
        return !!at && at.tieScore === before.tieScore && at.lastInteractionAt === before.lastInteractionAt;
      });
      // a few hundred at a time, in one transaction: the lists hear of it once, and no single write holds the page
      for (let i = 0; i < still.length; i += 250)
        await db.people.bulkUpdate(still.slice(i, i + 250).map((u) => ({ key: u.id, changes: u.changes })));
    });
  // the whole pool was built just now, under this rule
  await db.kv.put({ key: poolKey(userId), value: CONNECTOR_RULE_VERSION });
}
