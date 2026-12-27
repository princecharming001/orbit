/**
 * The Send box: what a student approves when a message goes out from an assistant's chat.
 *
 * `openSend` fixes the drafts in the box and the exact words of each, and makes a one-time code. The code goes to the
 * box alone, never to the assistant, so the assistant can open a box but cannot press Send. Pressing it (`pressSend`)
 * works once, for 15 minutes, for the student it was made for. A message whose words, address, copy or files changed
 * since the box was shown is not sent: it comes back as `changed` for another look. A second press answers with what
 * the first one did. The off switches (switches.ts) are read here, on the press and before each message, so they hold
 * on Orbit's own page and in the middle of a batch too.
 *
 * Everything the app enforces on a send (safe amounts, do not contact, who may be written to) is the same code
 * (sending/send.ts). Nothing here adds a limit of its own.
 */
import { emailHeldError, isSafeAmount, linkedinSendError } from '@orbit/core/safety/sendWords';
import type { ServerDraft } from '@orbit/core/server/api';
import type { Behind } from '../behind.ts';
import { type DraftRow, loadDraft, toServerDraft } from '../compose/drafts.ts';
import { isUuid, randomToken, sha256Hex } from '../crypto.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../http.ts';
import { copyOf, envelopeHash, filesOf, type Receiver } from '../sending/envelope.ts';
import { approveAndSend } from '../sending/send.ts';
import type { Services } from '../services.ts';
import { recordDraftEdit } from '../voice/voice.ts';
import { connectOff, switchedOff } from './switches.ts';

export const SEND_TTL_MS = 15 * 60_000;
/** The most messages one approval covers, as many as the app's own Send many handles in one go. */
export const MAX_BATCH = 100;
/** The longest subject a send takes (sending/send.ts). */
export const MAX_SUBJECT = 200;

export type SendVia = 'chat' | 'page';
export type SendState = 'open' | 'sending' | 'done' | 'cancelled' | 'expired';
export interface SendItem {
  draftId: string;
  /** the words the box showed */
  hash: string;
  /** who it goes to and what goes with it, as the box showed them */
  envelope: string;
}
export interface SendResult {
  draftId: string;
  /** `changed`: the message, or where it goes, is not what the box showed. `refused`: Orbit would not send it, `error` says why */
  status: 'sent' | 'scheduled' | 'sending' | 'changed' | 'refused' | 'failed';
  error?: string;
  /** why, in the student's words */
  message?: string;
  /** held at today's safe amount: the student may press again to go past it */
  past?: true;
}
export interface SendView {
  id: string;
  state: SendState;
  sendAt: string | null;
  expiresAt: string;
  items: SendItem[];
  results: SendResult[];
}

type Row = {
  id: string;
  user_id: string;
  app_id: string | null;
  items: SendItem[];
  results: SendResult[];
  send_at: Date | string | null;
  approved_at: Date | string | null;
  progress_at: Date | string | null;
  past_safe: boolean;
  state: Exclude<SendState, 'expired'>;
  expires_at: Date | string;
};

const hashOf = (d: Pick<DraftRow, 'channel' | 'subject' | 'body'>) =>
  sha256Hex(JSON.stringify([d.channel, d.subject ?? '', d.body]));

/** These drafts with who each one goes to, read together. */
async function loadWithReceiver(
  db: Db,
  userId: string,
  ids: string[],
): Promise<Map<string, { d: DraftRow; to: Receiver }>> {
  const rows = await db.sql<DraftRow & { receiver: Receiver }>`
    select d.*, jsonb_build_object('primary_email', p.primary_email, 'linkedin_slug', p.linkedin_slug,
                                   'linkedin_member_id', p.linkedin_member_id) as receiver
      from orbit.drafts d left join orbit.people p on p.id = d.person_id
     where d.user_id = ${userId}::uuid and d.id = any(${ids}::uuid[])`;
  return new Map(rows.map(({ receiver, ...d }) => [d.id, { d: d as unknown as DraftRow, to: receiver }]));
}

/** Why nothing may go out from here right now (the off switches), in the student's words; undefined when it may. */
async function stopped(
  db: Db,
  now: () => Date,
  a: { userId: string; appId?: string | null; linkedin: boolean },
): Promise<string | undefined> {
  const [app] = a.appId
    ? await db.sql<{ client_id: string; gone: boolean }>`
        select client_id, disconnected_at is not null and not exists (
                 select 1 from orbit.connected_apps b
                  where b.user_id = a.user_id and b.client_id = a.client_id and b.disconnected_at is null) as gone
          from orbit.connected_apps a where id = ${a.appId}::uuid`
    : [];
  if (app?.gone)
    return 'Orbit was disconnected from this app, so this was not sent. The draft is kept in Orbit.';
  const off = await connectOff(db, () => now().getTime());
  if (!off.size) return undefined;
  const who = { userId: a.userId, clientId: app?.client_id };
  if (switchedOff(off, { ...who, tool: 'approve_send', needs: ['sending'] }))
    return 'Sending from here is paused for the moment. Drafts are kept in Orbit.';
  return a.linkedin ? switchedOff(off, { ...who, needs: ['linkedin'] }) : undefined;
}

function view(r: Row, now: Date): SendView {
  const expired = r.state === 'open' && new Date(r.expires_at).getTime() <= now.getTime();
  return {
    id: r.id,
    state: expired ? 'expired' : r.state,
    sendAt: r.send_at ? new Date(r.send_at).toISOString() : null,
    expiresAt: new Date(r.expires_at).toISOString(),
    items: r.items,
    results: r.results ?? [],
  };
}

export async function openSend(
  db: Db,
  a: {
    userId: string;
    appId?: string;
    draftIds: string[];
    /** a later time for all of them; only for email and only for members, whose queue the worker runs */
    sendAt?: Date;
    member: boolean;
    now: Date;
  },
): Promise<SendView & { code: string; drafts: ServerDraft[] }> {
  const ids = [...new Set(a.draftIds)];
  if (!ids.length || !ids.every(isUuid)) throw new HttpError(400, 'bad_request', 'draft ids are required');
  if (ids.length > MAX_BATCH)
    throw new HttpError(400, 'too_many', `one approval covers at most ${MAX_BATCH} messages`);
  const byId = await loadWithReceiver(db, a.userId, ids);
  const drafts = ids.map((id) => {
    const d = byId.get(id)?.d;
    if (!d) throw new HttpError(404, 'not_found', 'no such draft');
    const open =
      ['draft', 'failed'].includes(d.status) || (d.status === 'cancelled' && d.cancel_reason === 'user');
    if (!open) throw new HttpError(409, 'not_sendable', `one of these drafts is already ${d.status}`);
    return d;
  });
  const no = await stopped(db, () => a.now, {
    ...a,
    linkedin: drafts.some((d) => d.channel === 'linkedin'),
  });
  if (no) throw new HttpError(409, 'switched_off', no);
  if (a.sendAt) {
    if (drafts.some((d) => d.channel !== 'gmail'))
      throw new HttpError(
        409,
        'email_only',
        'Only email can be sent at a later time. LinkedIn messages go now.',
      );
    if (!a.member)
      throw new HttpError(
        402,
        'membership_required',
        'Sending later is part of the Orbit membership. Send now works.',
      );
    if (a.sendAt.getTime() < a.now.getTime() + 2 * 60_000)
      throw new HttpError(400, 'too_soon', 'Pick a later time, or send now.');
    if (a.sendAt.getTime() > a.now.getTime() + 366 * 86_400_000)
      throw new HttpError(400, 'too_late', 'Pick a time within a year.');
  }
  const code = randomToken();
  const items: SendItem[] = await Promise.all(
    drafts.map(async (d) => ({
      draftId: d.id,
      hash: await hashOf(d),
      envelope: await envelopeHash(d, byId.get(d.id)!.to),
    })),
  );
  const [row] = await db.sql<Row>`
    insert into orbit_private.connect_sends (user_id, app_id, code_hash, items, send_at, expires_at)
    values (${a.userId}::uuid, ${a.appId ?? null}::uuid, ${await sha256Hex(code)}, ${JSON.stringify(items)}::jsonb,
            ${a.sendAt ?? null}::timestamptz, ${new Date(a.now.getTime() + SEND_TTL_MS)}::timestamptz)
    returning *`;
  return { ...view(row!, a.now), code, drafts: drafts.map(toServerDraft) };
}

/** Which box: by its one-time code (the box in the chat) or by its id (Orbit's own page, signed in). */
export type SendKey = { code: string } | { id: string };

async function find(db: Db, userId: string, key: SendKey): Promise<Row> {
  let row: Row | undefined;
  if ('code' in key) {
    const hash = await sha256Hex(key.code);
    [row] = await db.sql<Row>`
      select * from orbit_private.connect_sends where code_hash = ${hash} and user_id = ${userId}::uuid`;
  } else if (isUuid(key.id)) {
    [row] = await db.sql<Row>`
      select * from orbit_private.connect_sends where id = ${key.id}::uuid and user_id = ${userId}::uuid`;
  }
  if (!row) throw new HttpError(404, 'send_not_found', 'This Send box is no longer open. Ask for a new one.');
  return row;
}

export async function getSend(db: Db, userId: string, key: SendKey, now: Date): Promise<SendView> {
  return view(await find(db, userId, key), now);
}

export async function cancelSend(db: Db, userId: string, key: SendKey, now: Date): Promise<SendView> {
  const r = await find(db, userId, key);
  const [done] = await db.sql<Row>`
    update orbit_private.connect_sends set state = 'cancelled', finished_at = ${now}::timestamptz
     where id = ${r.id}::uuid and state = 'open' returning *`;
  return view(done ?? (await find(db, userId, { id: r.id })), now);
}

/** Without the characters Postgres refuses: a NUL, or half of an emoji. */
const sane = (s: string) => s.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '');

/** The student changed the words in the box: saved to the draft, and the box now stands for them (never for another address). */
export async function editSend(
  db: Db,
  userId: string,
  key: SendKey,
  edit: { draftId: string; body: string; subject?: string | null },
  now: Date,
): Promise<SendView> {
  const r = await find(db, userId, key);
  const closed = () =>
    new HttpError(409, 'send_closed', 'This Send box is no longer open. Ask for a new one.');
  if (view(r, now).state !== 'open' || !r.items.some((i) => i.draftId === edit.draftId)) throw closed();
  const body = sane(edit.body).replace(/\r\n?/g, '\n').trim();
  if (!body) throw new HttpError(400, 'empty', 'The message is empty.');
  if (body.length > 20_000) throw new HttpError(400, 'too_long', 'The message is too long.');
  const setSubject = edit.subject !== undefined && edit.subject !== null;
  const subject = sane(edit.subject ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SUBJECT);
  return db.begin(async (tx) => {
    const [d] = await tx.sql<DraftRow>`
      update orbit.drafts set body = ${body},
             subject = case when ${setSubject}::boolean and channel = 'gmail' then ${subject}::text else subject end
       where id = ${edit.draftId}::uuid and user_id = ${userId}::uuid
         and (status in ('draft', 'failed') or (status = 'cancelled' and cancel_reason = 'user'))
      returning *`;
    if (!d) throw closed();
    await recordDraftEdit(tx, d);
    const hash = await hashOf(d);
    const [done] = await tx.sql<Row>`
      update orbit_private.connect_sends set items = (
               select jsonb_agg(case when i->>'draftId' = ${d.id}
                                     then i || jsonb_build_object('hash', ${hash}::text) else i end
                                order by n)
                 from jsonb_array_elements(items) with ordinality as t(i, n))
       where id = ${r.id}::uuid and state = 'open' returning *`;
    if (!done) throw closed();
    return view(done, now);
  });
}

/**
 * Send. The box is claimed first, in one conditional update, so two presses never send twice. One message is waited
 * for; more than one go out behind the answer, and the box reads the results as they come (`pollSend`).
 * `pastSafe`: the student pressed the separate button that goes past the safe amount for today, on an open box or on
 * one that just finished with messages held there.
 */
export async function pressSend(
  s: Services,
  userId: string,
  key: SendKey,
  opts: { via: SendVia; pastSafe?: boolean; behind?: Behind },
): Promise<SendView> {
  const now = s.now();
  const found = await find(s.db, userId, key);
  const no = await stopped(s.db, s.now, { userId, appId: found.app_id, linkedin: false });
  if (no) throw new HttpError(409, 'switched_off', no);
  const [claimed] = await s.db.sql<Row>`
    update orbit_private.connect_sends
       set state = 'sending', via = ${opts.via}, approved_at = ${now}::timestamptz, progress_at = ${now}::timestamptz,
           past_safe = ${opts.pastSafe === true}::boolean
     where id = ${found.id}::uuid and state = 'open' and expires_at > ${now}::timestamptz returning *`;
  // the separate press that goes past the safe amount: only the messages held there, and only while the box is fresh
  if (!claimed && opts.pastSafe && found.state === 'done' && !found.past_safe && !found.send_at) {
    const kept = (found.results ?? []).filter((x) => !x.past);
    const [again] =
      kept.length === (found.results ?? []).length
        ? []
        : await s.db.sql<Row>`
            update orbit_private.connect_sends
               set state = 'sending', past_safe = true, results = ${JSON.stringify(kept)}::jsonb, finished_at = null,
                   approved_at = ${now}::timestamptz, progress_at = ${now}::timestamptz
             where id = ${found.id}::uuid and state = 'done' and past_safe = false
               and finished_at > ${new Date(now.getTime() - SEND_TTL_MS)}::timestamptz returning *`;
    if (again) return carryOn(s, userId, again, opts.behind);
  }
  if (!claimed) return view(await find(s.db, userId, { id: found.id }), now);
  return carryOn(s, userId, claimed, opts.behind);
}

/** How long a batch may show no progress before another request picks it up. */
const STALLED_MS = 90_000;
/** After this long what is left of a batch is not sent any more: the student's press was too long ago. */
const RESUME_MS = 60 * 60_000;

/** Where a box stands. A batch whose server stopped halfway goes on from the message it had reached. */
export async function pollSend(
  s: Services,
  userId: string,
  key: SendKey,
  behind?: Behind,
): Promise<SendView> {
  const r = await find(s.db, userId, key);
  const now = s.now();
  const last = r.progress_at ? new Date(r.progress_at).getTime() : 0;
  if (r.state === 'done' && r.results?.some((x) => x.status === 'sending'))
    return view(await settle(s.db, userId, r), now);
  if (r.state !== 'sending' || now.getTime() - last < STALLED_MS) return view(r, now);
  const [claimed] = await s.db.sql<Row>`
    update orbit_private.connect_sends set progress_at = ${now}::timestamptz
     where id = ${r.id}::uuid and state = 'sending'
       and progress_at <= ${new Date(now.getTime() - STALLED_MS)}::timestamptz returning *`;
  if (!claimed) return view(await find(s.db, userId, { id: r.id }), now);
  return carryOn(s, userId, claimed, behind);
}

/** A finished box with a message that was still going out from another one: how that ended, once it has. */
async function settle(db: Db, userId: string, r: Row): Promise<Row> {
  const results: SendResult[] = [];
  for (const x of r.results ?? []) {
    if (x.status !== 'sending') results.push(x);
    else {
      const [d] = await db.sql<{ status: string }>`
        select status from orbit.drafts where id = ${x.draftId}::uuid and user_id = ${userId}::uuid`;
      results.push(
        d && d.status !== 'sending' ? resultOf(toServerDraft(await loadDraft(db, userId, x.draftId))) : x,
      );
    }
  }
  if (results.every((x, i) => x === r.results![i])) return r;
  await db.sql`
    update orbit_private.connect_sends set results = ${JSON.stringify(results)}::jsonb
     where id = ${r.id}::uuid and state = 'done'`;
  return { ...r, results };
}

/** Every batch whose server stopped halfway, taken up again. The connector asks once a minute (apps/mcp/src/watch.ts). */
export async function resumeStalled(s: Services, behind: Behind): Promise<number> {
  const rows = await s.db.sql<{ id: string; user_id: string }>`
    select id, user_id from orbit_private.connect_sends
     where state = 'sending' and progress_at <= ${new Date(s.now().getTime() - STALLED_MS)}::timestamptz
     order by progress_at limit 20`;
  for (const r of rows) await pollSend(s, r.user_id, { id: r.id }, behind);
  return rows.length;
}

async function carryOn(s: Services, userId: string, r: Row, behind: Behind | undefined): Promise<SendView> {
  if (r.items.length > 1 && behind) {
    behind(sendAll(s, userId, r));
    return view(r, s.now());
  }
  await sendAll(s, userId, r);
  return view(await find(s.db, userId, { id: r.id }), s.now());
}

async function sendAll(s: Services, userId: string, r: Row): Promise<void> {
  const done = new Set((r.results ?? []).map((x) => x.draftId));
  const channels = await channelsOf(s.db, userId, r);
  // LinkedIn messages go with a person's pauses between them, as Send to many does
  let tapped = (r.results ?? []).some((x) => x.status === 'sent' && channels.get(x.draftId) === 'linkedin');
  for (const item of r.items) {
    if (done.has(item.draftId)) continue;
    const linkedin = channels.get(item.draftId) === 'linkedin';
    if (linkedin && tapped) await pause(s);
    const no = await stopped(s.db, s.now, { userId, appId: r.app_id, linkedin });
    if (linkedin && !no) tapped = true;
    const late = s.now().getTime() - new Date(r.approved_at ?? s.now()).getTime() > RESUME_MS;
    const result: SendResult = late
      ? { draftId: item.draftId, status: 'failed', error: 'interrupted' }
      : no
        ? { draftId: item.draftId, status: 'refused', error: 'switched_off', message: no }
        : await sendOne(s, userId, r, item);
    await s.db.sql`
      update orbit_private.connect_sends
         set results = (select coalesce(jsonb_agg(x order by n), '[]'::jsonb)
                          from jsonb_array_elements(results) with ordinality as t(x, n)
                         where x->>'draftId' <> ${item.draftId}) || ${JSON.stringify([result])}::jsonb,
             progress_at = ${s.now()}::timestamptz
       where id = ${r.id}::uuid`;
  }
  await s.db.sql`
    update orbit_private.connect_sends set state = 'done', finished_at = ${s.now()}::timestamptz
     where id = ${r.id}::uuid`;
}

async function channelsOf(db: Db, userId: string, r: Row): Promise<Map<string, string>> {
  const rows = await db.sql<{ id: string; channel: string }>`
    select id, channel from orbit.drafts
     where user_id = ${userId}::uuid and id = any(${r.items.map((i) => i.draftId)}::uuid[])`;
  return new Map(rows.map((x) => [x.id, x.channel]));
}

const pause = (s: Services) => s.sleep(Math.round(5_000 + s.random() * 7_000));

async function sendOne(s: Services, userId: string, r: Row, item: SendItem): Promise<SendResult> {
  const { draftId } = item;
  try {
    const it = (await loadWithReceiver(s.db, userId, [draftId])).get(draftId);
    if (!it) throw new HttpError(404, 'not_found', 'This draft was deleted.');
    const { d, to } = it;
    if (['sent', 'approved', 'scheduled'].includes(d.status)) return resultOf(toServerDraft(d));
    // it is going out from another box or from the app: how that ends is what this one says too
    if (d.status === 'sending') {
      let now = d;
      for (let i = 0; i < 15 && now.status === 'sending'; i++) {
        await s.sleep(1_000);
        now = await loadDraft(s.db, userId, draftId);
      }
      return resultOf(toServerDraft(now));
    }
    // it failed on this same press, just before the server stopped: it may have gone, so it is not tried again
    if (d.status === 'failed' && r.approved_at && new Date(d.updated_at) > new Date(r.approved_at))
      return resultOf(toServerDraft(d));
    if ((await hashOf(d)) !== item.hash || (await envelopeHash(d, to)) !== item.envelope)
      return { draftId, status: 'changed' };
    // with `behind` the approval also stores a job that sends it, should this server stop before it went
    const work: Promise<unknown>[] = [];
    await approveAndSend(
      s,
      userId,
      {
        draftId,
        confirm: true,
        // the words the box showed: a change saved between the check above and here is written over, not sent
        body: d.body,
        ...(d.channel === 'gmail' && d.subject !== null ? { subject: d.subject } : {}),
        ...(r.send_at ? { sendAt: new Date(r.send_at).toISOString(), pickedTime: true } : {}),
        ...(r.past_safe ? { pastSafe: true } : {}),
      },
      (p) => void work.push(p),
      item.envelope,
    );
    await Promise.allSettled(work);
    return resultOf(toServerDraft(await loadDraft(s.db, userId, draftId)));
  } catch (e) {
    if (e instanceof HttpError)
      return {
        draftId,
        status: 'refused',
        error: e.code,
        // the app's own words for this one quote the draft, and nothing a message says is kept here
        message: e.code === 'needs_input' ? 'It has a blank to fill in first.' : e.message,
      };
    console.error('[orbit connect send]', e instanceof Error ? e.name : 'error');
    return { draftId, status: 'failed', error: 'failed', message: 'That did not work. Try again.' };
  }
}

function resultOf(d: ServerDraft): SendResult {
  if (d.status === 'sent') return { draftId: d.id, status: 'sent' };
  if (d.status === 'sending') return { draftId: d.id, status: 'sending' };
  // still approved: it goes at its time, or by itself once what held it up is over (a busy Gmail, a pause)
  if (d.status === 'approved' || d.status === 'scheduled')
    return {
      draftId: d.id,
      status: 'scheduled',
      ...(d.error
        ? { error: d.error, message: 'It could not go just now. Orbit will send it by itself.' }
        : {}),
    };
  const words = d.channel === 'linkedin' ? linkedinSendError : emailHeldError;
  // a message stopped right before it went carries its reason as a cancel, as the app reads it
  const why = d.error ?? d.cancelReason;
  if (why === 'receiver_changed') return { draftId: d.id, status: 'changed' };
  return {
    draftId: d.id,
    status: 'failed',
    ...(why ? { error: why } : {}),
    message: words(why),
    ...(isSafeAmount(why) ? { past: true as const } : {}),
  };
}

// ---- what a box shows ----------------------------------------------------------------------------------------------

export interface SendCard {
  draftId: string;
  personId: string;
  name: string;
  /** "Recruiter, Stripe" */
  about: string;
  channel: ServerDraft['channel'];
  /** where it goes: the email address, or "linkedin.com/in/ana-ruiz" */
  to: string | null;
  /** who gets a copy */
  cc: string | null;
  /** the names of the files that go with it */
  files: string[];
  kind: string;
  subject: string | null;
  body: string;
  status: ServerDraft['status'];
}

/** The drafts of a box with who each one is to, in the box's order. */
export async function sendCards(db: Db, userId: string, draftIds: readonly string[]): Promise<SendCard[]> {
  const rows = await db.sql<{
    id: string;
    person_id: string;
    name: string;
    title: string | null;
    org: string | null;
    channel: ServerDraft['channel'];
    kind: string;
    subject: string | null;
    body: string;
    status: ServerDraft['status'];
    primary_email: string | null;
    linkedin_slug: string | null;
    via: unknown;
    attachments: unknown;
  }>`
    select d.id, d.person_id, p.display_name as name, p.title, coalesce(o.name, p.org_raw) as org, d.channel, d.kind,
           d.subject, d.body, d.status, p.primary_email, p.linkedin_slug, d.via, d.attachments
      from orbit.drafts d
      join orbit.people p on p.id = d.person_id
      left join orbit.organizations o on o.id = p.org_id
     where d.user_id = ${userId}::uuid and d.id = any(${[...draftIds]}::uuid[])`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return draftIds.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    const email = r.channel === 'gmail';
    return [
      {
        draftId: r.id,
        personId: r.person_id,
        name: r.name,
        about: [r.title, r.org].filter(Boolean).join(', '),
        channel: r.channel,
        to: email ? r.primary_email : r.linkedin_slug && `linkedin.com/in/${r.linkedin_slug}`,
        cc: email ? copyOf(r) : null,
        files: filesOf(r).map((f) => f.name),
        kind: r.kind,
        subject: r.subject,
        body: r.body,
        status: r.status,
      },
    ];
  });
}
