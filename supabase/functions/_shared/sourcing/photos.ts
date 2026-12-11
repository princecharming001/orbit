/**
 * Photos for people saved from a search or the chat (POST /source/add, POST /source/connect).
 *
 * A person saved that way has a LinkedIn profile (a public name, sometimes a member id) and usually no photo: Exa
 * gives none, and the browser's photo queue (apps/web/src/engine/photoQueue.ts) asks LinkedIn slowly and only about
 * people a screen has shown. So saving such a person queues one `people.photo` job, which reads their plain LinkedIn
 * profile once through the student's own connected account on the server (orbit-worker handlers/photos.ts) and
 * writes photo_url, and linkedin_member_id when Orbit had none.
 *
 * Nothing is queued without the student's own active LinkedIn link (the job would have nothing to read with), and the
 * job is queued once per person: orbit.enqueue drops a second `people.photo:<person>` while one is queued or ran in
 * the last day, and the job does nothing for someone who has a photo by the time it runs.
 *
 * `people.photo_backfill` is the one-time pass for people saved before this existed: for one student (its userId),
 * or with no userId for every student with an active LinkedIn link (one backfill job each), it queues the same
 * `people.photo` job for up to BACKFILL_PER_USER of their saved people with a LinkedIn profile and no photo, spaced
 * BACKFILL_GAP_SEC apart. Nothing schedules it: the owner starts it (POST /admin/photos/backfill, or
 * `select orbit.enqueue('orbit_enrich', '{"kind":"people.photo_backfill","userId":null,"payload":{}}'::jsonb)`).
 */
import type { Db } from '../db.ts';
import type { Queue } from '../queue.ts';

export const PHOTO_JOB = 'people.photo';
export const PHOTO_BACKFILL_JOB = 'people.photo_backfill';
/** Saved people one backfill run queues a photo job for, per student (the photo share of a day's reads is 30). */
export const BACKFILL_PER_USER = 25;
/** Seconds between two of one student's backfill jobs, so their reads are spread out as the browser's are. */
export const BACKFILL_GAP_SEC = 90;
/** Someone whose photo job finished this recently is not queued again by a backfill (LinkedIn had no picture). */
export const BACKFILL_RETRY_DAYS = 14;

export const photoDedupeKey = (personId: string) => `${PHOTO_JOB}:${personId}`;

/**
 * The photo a LinkedIn search listed for a candidate, when it can be kept as it is: a LinkedIn media link from a
 * Unipile search (an Exa result's image is the page's picture, often LinkedIn's own placeholder) that does not expire
 * within a day. Saving it costs no read.
 */
export function searchPhotoOf(
  c: { photoUrl?: string; sources?: readonly string[] },
  now: Date,
): string | undefined {
  if (!c.photoUrl || !c.sources?.includes('unipile')) return undefined;
  try {
    const u = new URL(c.photoUrl);
    if (u.protocol !== 'https:' || u.hostname !== 'media.licdn.com') return undefined;
    const e = Number(u.searchParams.get('e'));
    if (!Number.isFinite(e) || e * 1000 < now.getTime() + 86_400_000) return undefined;
    return c.photoUrl;
  } catch {
    return undefined;
  }
}

/**
 * After a save (addSourced): the search's own photo when it can be kept, else the photo job. Never fails the save.
 * `linkedin` is the student's account id, looked up once by the caller (null: not linked, nothing is queued).
 */
export async function photoAfterSave(
  db: Db,
  queue: Queue,
  userId: string,
  personId: string,
  candidate: { photoUrl?: string; sources?: readonly string[] },
  now: Date,
  linkedin: string | null,
): Promise<void> {
  try {
    const listed = searchPhotoOf(candidate, now);
    if (listed) {
      const set = await db.sql`
        update orbit.people set photo_url = ${listed}, updated_at = now()
         where id = ${personId}::uuid and user_id = ${userId}::uuid and (photo_url is null or photo_url = '')
        returning id`;
      if (set.length) return;
    }
    await queueSavedPhoto(db, queue, userId, personId, { linkedin });
  } catch {
    // a photo is never worth losing the save over
  }
}

/** The student's LinkedIn account id when their link is active, else undefined. */
export async function activeLinkedIn(db: Db, userId: string): Promise<string | undefined> {
  const [a] = await db.sql<{ external_account_id: string | null }>`
    select external_account_id from orbit.integration_accounts
     where user_id = ${userId}::uuid and provider = 'linkedin' and status = 'active'
       and external_account_id is not null
     limit 1`;
  return a?.external_account_id ?? undefined;
}

/** Whether a person has a LinkedIn profile to read and no photo (live, not the student, not merged away). */
export async function wantsSavedPhoto(db: Db, userId: string, personId: string): Promise<boolean> {
  const [p] = await db.sql<{ ok: boolean }>`
    select true as ok from orbit.people
     where id = ${personId}::uuid and user_id = ${userId}::uuid and deleted_at is null and merged_into is null
       and not is_self and (photo_url is null or photo_url = '')
       and (linkedin_slug is not null or linkedin_member_id is not null)`;
  return !!p?.ok;
}

/**
 * Queue the photo job for one person just saved, when it is wanted: they have a LinkedIn profile and no photo, and the
 * student's LinkedIn is linked. The message id, or null when nothing was queued (not wanted, or already queued).
 */
export async function queueSavedPhoto(
  db: Db,
  queue: Queue,
  userId: string,
  personId: string,
  opts: { delaySec?: number; linkedin?: string | null } = {},
): Promise<number | null> {
  const account = opts.linkedin === undefined ? await activeLinkedIn(db, userId) : opts.linkedin;
  if (!account) return null;
  if (!(await wantsSavedPhoto(db, userId, personId))) return null;
  return queue.enqueue(
    { kind: PHOTO_JOB, userId, payload: { personId }, dedupeKey: photoDedupeKey(personId) },
    { delaySec: opts.delaySec },
  );
}

/**
 * The backfill for one student: their people saved from a search or the chat (an added recommendation names them, or
 * Exa found them) with a LinkedIn profile and no photo, newest first, at most `cap`, none whose photo job finished in
 * the last BACKFILL_RETRY_DAYS (one that was refused for now, or skipped, is queued again). How many were queued.
 */
export async function queueSavedPhotoBackfill(
  db: Db,
  queue: Queue,
  userId: string,
  cap = BACKFILL_PER_USER,
): Promise<number> {
  const account = await activeLinkedIn(db, userId);
  if (!account) return 0;
  const rows = await db.sql<{ id: string }>`
    select p.id from orbit.people p
     where p.user_id = ${userId}::uuid and p.deleted_at is null and p.merged_into is null and not p.is_self
       and p.hidden_at is null and (p.photo_url is null or p.photo_url = '')
       and (p.linkedin_slug is not null or p.linkedin_member_id is not null)
       and ('exa' = any(p.sources)
         or exists (select 1 from orbit.recommendations r
                     where r.user_id = p.user_id and r.person_id = p.id and r.status = 'added'))
       and not exists (select 1 from orbit.job_runs j
                        where j.dedupe_key = ${`${PHOTO_JOB}:`}::text || p.id::text and j.status = 'ok'
                          and j.finished_at > now() - make_interval(days => ${BACKFILL_RETRY_DAYS}))
     order by p.created_at desc, p.id
     limit ${Math.max(0, Math.floor(cap))}`;
  let queued = 0;
  for (const r of rows) {
    const id = await queueSavedPhoto(db, queue, userId, r.id, {
      linkedin: account,
      delaySec: queued * BACKFILL_GAP_SEC,
    });
    if (id != null) queued++;
  }
  return queued;
}

/** Every student with an active LinkedIn link: one backfill job each (the run with no userId). How many. */
export async function queueBackfillForEveryone(db: Db, queue: Queue, day: string): Promise<number> {
  const users = await db.sql<{ user_id: string }>`
    select distinct a.user_id::text as user_id from orbit.integration_accounts a
      join orbit.users u on u.id = a.user_id and u.deleted_at is null
     where a.provider = 'linkedin' and a.status = 'active' and a.external_account_id is not null
     order by 1`;
  let n = 0;
  for (const u of users) {
    const id = await queue.enqueue({
      kind: PHOTO_BACKFILL_JOB,
      userId: u.user_id,
      payload: {},
      dedupeKey: `${PHOTO_BACKFILL_JOB}:${u.user_id}:${day}`,
    });
    if (id != null) n++;
  }
  return n;
}
