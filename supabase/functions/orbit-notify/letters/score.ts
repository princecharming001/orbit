/**
 * The Profile page's numbers worked out on the server, for the emails about them: the same record of messages and
 * meetings (_shared/profileRecord.ts), the same rows, the same rules in core. The page counts in the browser's days;
 * here every time is moved onto the student's own clock first, so a message sent at 11pm counts for that day.
 */

import {
  type MedalProgress,
  type PersonalElo,
  type ProfileInput,
  type ProfileStats,
  personalElo,
  profileStats,
  profileSummary,
  withoutSelf,
} from '@orbit/core/profile/index';
import type { TouchpointKind } from '@orbit/core/types';
import type { Db } from '../../_shared/db.ts';
import { profileRecord } from '../../_shared/profileRecord.ts';
import { sourcesFor } from '../../_shared/sources/states.ts';
import type { Clock } from './clock.ts';

const KINDS: readonly TouchpointKind[] = [
  'email_in',
  'email_out',
  'linkedin_in',
  'linkedin_out',
  'meeting',
  'linkedin_out',
  'linkedin_out',
];
const CLOCKS: Record<number, 'accepted' | 'unsure'> = { 5: 'accepted', 6: 'unsure' };

export interface Standing {
  elo: PersonalElo;
  stats: ProfileStats;
  medals: MedalProgress[];
  /** a time as the numbers above hold it, back to a real one */
  real(t: number): number;
}

type T = string | Date | null | undefined;

export async function standingOf(db: Db, userId: string, clock: Clock, now: Date): Promise<Standing> {
  // core reads days with the machine's own clock: move each time so that clock shows the student's
  const here = (t: number) => {
    const w = clock.wall(t);
    return w + new Date(w).getTimezoneOffset() * 60_000;
  };
  const shift = here(now.getTime()) - now.getTime();
  const at = (v: T): string | undefined => {
    if (!v) return undefined;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? new Date(here(t)).toISOString() : undefined;
  };
  const sec = (s: number) => new Date(here(s * 1000)).toISOString();
  const src = await sourcesFor(db, userId, []);
  const [record, [user], people, chats, drafts, stages, intros] = await Promise.all([
    profileRecord(db, userId, src),
    db.sql<{ created_at: T; school: string | null; full_name: string | null; weekly: number | null }>`
      select created_at, school, full_name, (settings->>'weekly_target')::numeric::int as weekly
        from orbit.users where id = ${userId}::uuid`,
    db.query<{
      id: string;
      display_name: string;
      hidden_at: T;
      title: string | null;
      org: string | null;
      school: string | null;
      is_alumni: boolean | null;
      linkedin_connected_on: T;
      first_seen_at: T;
      score: number | null;
      band: string | null;
    }>(
      `select p.id, p.display_name, p.hidden_at, p.title, coalesce(o.name, p.org_raw) as org, p.school, p.is_alumni,
              p.linkedin_connected_on, p.first_seen_at, t.score, t.band
         from orbit.people p left join orbit.organizations o on o.id = p.org_id
         left join orbit.tie_scores t on t.user_id = p.user_id and t.person_id = p.id
        where p.user_id = $1::uuid and p.deleted_at is null and p.merged_into is null and p.listed
          and orbit.person_in_use(p.sources, p.source_account, $2::text[])`,
      [userId, src.hidden],
    ),
    db.sql<{
      id: string;
      person_id: string;
      data: {
        completedAt?: string;
        connectionRequestedAt?: string;
        warmUp?: { actions?: { kind: string; doneAt?: string }[] };
      } | null;
    }>`
      select id, person_id, data from orbit.chats where user_id = ${userId}::uuid and person_id is not null`,
    db.sql<{ person_id: string; kind: string; status: string; sent_at: T }>`
      select person_id, kind, status, sent_at from orbit.drafts
       where user_id = ${userId}::uuid and person_id is not null and status = 'sent'`,
    db.sql<{ chat_id: string; to_stage: string; status: string; created_at: T }>`
      select chat_id, to_stage, status, created_at from orbit.stage_events where user_id = ${userId}::uuid`,
    db.sql<{ target_person_id: string | null; status: string; outcome_at: T; asked_at: T; created_at: T }>`
      select target_person_id, status, outcome_at, asked_at, created_at
        from orbit.intro_requests where user_id = ${userId}::uuid`,
  ]);
  const first = new Map(record.people);
  const input = withoutSelf(
    {
      now: new Date(here(now.getTime())),
      user: {
        createdAt: at(user?.created_at),
        school: user?.school ?? undefined,
        name: user?.full_name ?? '',
      },
      people: people.map((p) => ({
        id: p.id,
        name: p.display_name,
        isHuman: true,
        hiddenAt: at(p.hidden_at),
        tieScore: p.score ?? undefined,
        tieBand: p.band ?? undefined,
        title: p.title ?? undefined,
        org: p.org ?? undefined,
        school: p.school ?? undefined,
        isAlumni: !!p.is_alumni,
        connectedOn: at(p.linkedin_connected_on),
        firstSeenAt: at(p.first_seen_at),
        firstContactAt: first.has(p.id) ? sec(first.get(p.id)!) : undefined,
      })),
      chats: chats.map((c) => ({
        id: c.id,
        personId: c.person_id,
        completedAt: at(c.data?.completedAt),
      })),
      events: [],
      outbound: drafts.map((d) => ({
        personId: d.person_id,
        kind: d.kind as ProfileInput['outbound'][number]['kind'],
        status: d.status,
        sentAt: at(d.sent_at),
      })),
      touchpoints: record.touches.flatMap(([who, code, s]) => {
        const personId = record.people[who]?.[0];
        const kind = KINDS[code];
        if (!personId || !kind) return [];
        const clockIs = CLOCKS[code];
        return [{ personId, kind, occurredAt: sec(s), ...(clockIs && { clock: clockIs }) }];
      }),
      activity: record.activity.map(([meeting, s]) => ({ at: sec(s), meeting: meeting === 1 })),
      stageEvents: stages.map((e) => ({
        chatId: e.chat_id,
        toStage: e.to_stage,
        status: e.status as ProfileInput['stageEvents'][number]['status'],
        createdAt: at(e.created_at)!,
      })),
      introRequests: intros.map((r) => ({
        targetPersonId: r.target_person_id ?? undefined,
        status: r.status,
        outcomeAt: at(r.outcome_at),
        askedAt: at(r.asked_at) ?? at(r.created_at),
      })),
      friendAsksForwarded: 0,
      connectRequests: chats.flatMap((c) => at(c.data?.connectionRequestedAt) ?? []),
      warmupSteps: chats.flatMap((c) =>
        (c.data?.warmUp?.actions ?? [])
          .filter((a) => !!a.doneAt && a.kind !== 'connect' && a.kind !== 'message')
          .flatMap((a) => at(a.doneAt) ?? []),
      ),
      targetCompanies: [],
      weeklyTarget: user?.weekly ?? 4,
      linkedinConnected: true,
      gmailConnected: true,
      goalsWritten: true,
      resumeOnFile: true,
    },
    record.self,
  );
  const stats = profileStats(input);
  return {
    elo: personalElo(input, stats),
    stats,
    medals: profileSummary(input, stats).medals,
    real: (t) => t - shift,
  };
}
