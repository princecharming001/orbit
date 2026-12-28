/**
 * The owner's dashboard (Settings, Admin):
 *   POST /admin/overview {days: 7 | 30 | 90, others?: boolean} → AdminOverview. 404 for anyone but the owner.
 *
 * Days are UTC, because the chat's spend is only kept as a total per UTC day (public.orbit_proxy_spend). `daily` covers
 * the period asked for and the one before it, so the page can say how each number moved. `others` leaves the owner's
 * own use out of everything but the health of the jobs. Counts, dollars, names and emails only: no message, chat or
 * note is ever read here.
 */
import type { AdminDay, AdminOverview, AdminStudent } from '@orbit/core/server/api';
import { z } from 'zod/v4';
import { badRequest, HttpError, json, readJson } from '../../_shared/http.ts';
import type { Ctx, Route } from '../api.ts';
import { isOwner } from './admin.ts';

const AskS = z
  .object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]), others: z.boolean().optional() })
  .strict();

const DAY = 86_400_000;
/** the most students listed, those seen last first */
export const ADMIN_STUDENTS = 100;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

async function overview(ctx: Ctx): Promise<Response> {
  if (!isOwner(ctx)) throw new HttpError(404, 'not_found', 'not found');
  const parsed = AskS.safeParse(await readJson(ctx.req));
  if (!parsed.success) throw badRequest('days is 7, 30 or 90');
  const { days } = parsed.data;
  // the account left out, or null for everyone
  const not = parsed.data.others ? ctx.userId! : null;
  const now = ctx.now();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = iso(today - (days - 1) * DAY);
  const before = iso(today - (2 * days - 1) * DAY);
  const month = iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const since = month < before ? month : before;
  const sql = ctx.db.sql;

  const [spend, counts, active, students, funnel, jobs, rest, reconnect] = await Promise.all([
    sql<{ day: string; provider: string; operation: string; usd: number; calls: number }>`
      select to_char(x.day, 'YYYY-MM-DD') as day, x.provider, x.operation,
             sum(x.usd)::float8 as usd, sum(x.calls)::int as calls
        from (
          select (l.created_at at time zone 'utc')::date as day, l.provider, l.operation, l.cost_usd as usd, 1 as calls
            from orbit.usage_ledger l
           where l.created_at >= ${since}::date::timestamp at time zone 'utc'
             and (${not}::uuid is null or l.user_id is distinct from ${not}::uuid)
          union all
          -- everyone's chat is one row a day; without the owner it is the other students' own rows
          select right(s.subject, 10)::date, 'anthropic', 'chat', s.usd, s.requests
            from public.orbit_proxy_spend s
           where case when ${not}::uuid is null then s.subject ~ '^global:\\d{4}-\\d{2}-\\d{2}$'
                      else s.subject ~ '^user:[0-9a-f-]{36}:\\d{4}-\\d{2}-\\d{2}$'
                           and substr(s.subject, 6, 36) <> ${not}::text end
          union all
          select (r.created_at at time zone 'utc')::date, 'anthropic', 'research', r.cost_usd, 1
            from public.orbit_research_runs r where ${not}::uuid is null
        ) x
       where x.day >= ${since}::date
       group by 1, 2, 3 having sum(x.usd) > 0`,
    sql<{ day: string; what: 'signups' | 'sent' | 'replied' | 'asked' | 'feedback'; n: number }>`
      select to_char((e.at at time zone 'utc')::date, 'YYYY-MM-DD') as day, e.what, count(*)::int as n
        from (
          select created_at as at, 'signups' as what, id as user_id from orbit.users where deleted_at is null
          union all select sent_at, 'sent', user_id from orbit.drafts where status = 'sent'
          union all select replied_at, 'replied', user_id from orbit.drafts where status = 'sent'
          union all select said_at, 'feedback', user_id from orbit.feedback
          -- a tool's result is stored as the student's turn too: only what they typed counts
          union all select created_at, 'asked', user_id from orbit.chat_messages
                     where role = 'user' and not coalesce(content @> '[{"type":"tool_result"}]'::jsonb, false)
        ) e
       where e.at >= ${before}::date::timestamp at time zone 'utc'
         and (${not}::uuid is null or e.user_id <> ${not}::uuid)
       group by 1, 2`,
    // a day someone changed something or asked something; the null day is the whole period, true for this one
    sql<{ day: string | null; now: boolean; n: number }>`
      with seen as (
        select distinct (a.created_at at time zone 'utc')::date as day, a.user_id from orbit.audit_log a
         where a.actor = 'user' and a.user_id is not null
           and a.created_at >= ${before}::date::timestamp at time zone 'utc'
        union
        select distinct (c.created_at at time zone 'utc')::date, c.user_id from orbit.chat_messages c
         where c.role = 'user' and c.created_at >= ${before}::date::timestamp at time zone 'utc'
      ), kept as (
        select s.day, s.day >= ${from}::date as current, s.user_id
          from seen s join orbit.users u on u.id = s.user_id and u.deleted_at is null
         where ${not}::uuid is null or s.user_id <> ${not}::uuid
      )
      select to_char(day, 'YYYY-MM-DD') as day, current as now, count(distinct user_id)::int as n
        from kept group by grouping sets ((day, current), (current))`,
    sql<{
      id: string;
      name: string | null;
      email: string;
      joined: string | Date;
      seen: string | Date | null;
      usd: number;
      sent: number;
      asked: number;
      linkedin: boolean;
      google: boolean;
      paying: boolean;
    }>`
      select u.id, u.full_name as name, u.email, u.created_at as joined, u.last_seen_at as seen,
             (coalesce((select sum(l.cost_usd) from orbit.usage_ledger l where l.user_id = u.id
                         and l.created_at >= ${from}::date::timestamp at time zone 'utc'), 0)
              + coalesce((select sum(s.usd) from public.orbit_proxy_spend s
                           where s.subject in (select 'user:' || u.id::text || ':' || to_char(d, 'YYYY-MM-DD')
                                                 from generate_series(${from}::date, ${iso(today)}::date,
                                                                      interval '1 day') d)), 0))::float8 as usd,
             (select count(*)::int from orbit.drafts d where d.user_id = u.id and d.status = 'sent'
                 and d.sent_at >= ${from}::date::timestamp at time zone 'utc') as sent,
             (select count(*)::int from orbit.chat_messages c where c.user_id = u.id and c.role = 'user'
                 and not coalesce(c.content @> '[{"type":"tool_result"}]'::jsonb, false)
                 and c.created_at >= ${from}::date::timestamp at time zone 'utc') as asked,
             exists (select 1 from orbit.integration_accounts a where a.user_id = u.id and a.provider = 'linkedin'
                       and a.status = 'active') as linkedin,
             exists (select 1 from orbit.integration_accounts a where a.user_id = u.id and a.provider = 'google'
                       and a.status = 'active') as google,
             exists (select 1 from orbit.memberships m where m.user_id = u.id and m.status = 'paid'
                       and m.revoked_at is null) as paying
        from orbit.users u
       where u.deleted_at is null and (${not}::uuid is null or u.id <> ${not}::uuid)
       order by u.last_seen_at desc nulls last, u.created_at desc limit ${ADMIN_STUDENTS}`,
    sql<Omit<AdminOverview['funnel'], never> & { monthly: number }>`
      select count(*)::int as "signedUp",
             count(*) filter (where exists (select 1 from orbit.integration_accounts a where a.user_id = u.id
                                 and a.provider in ('google', 'linkedin', 'linkedin_extension')
                                 and a.status = 'active'))::int as connected,
             count(*) filter (where exists (select 1 from orbit.drafts d where d.user_id = u.id
                                 and d.status = 'sent'))::int as sent,
             count(*) filter (where exists (select 1 from orbit.drafts d where d.user_id = u.id
                                 and d.status = 'sent' and d.replied_at is not null))::int as replied,
             count(m.user_id)::int as paying,
             coalesce(sum(p.cents::numeric / p.months), 0)::float8 as monthly
        from orbit.users u
        left join orbit.memberships m on m.user_id = u.id and m.status = 'paid' and m.revoked_at is null
        left join orbit.membership_plans p on p.id = m.plan
       where u.deleted_at is null and (${not}::uuid is null or u.id <> ${not}::uuid)`,
    sql<{ kind: string; runs: number; errors: number; last: string | null }>`
      select kind, count(*)::int as runs, count(*) filter (where status = 'error')::int as errors,
             left((array_agg(error order by started_at desc) filter (where status = 'error'))[1], 200) as last
        from orbit.job_runs where started_at > ${now.toISOString()}::timestamptz - interval '1 day' group by kind`,
    sql<{ open: number }>`select count(*)::int as open from orbit.feedback where done_at is null`,
    sql<{ name: string | null; email: string; provider: string }>`
      select u.full_name as name, u.email, a.provider
        from orbit.integration_accounts a join orbit.users u on u.id = a.user_id and u.deleted_at is null
       where a.status in ('needs_reauth', 'error') order by a.updated_at desc limit 20`,
  ]);

  const daily = new Map<string, AdminDay>();
  for (let i = 2 * days - 1; i >= 0; i--) {
    const day = iso(today - i * DAY);
    daily.set(day, { day, usd: 0, active: 0, signups: 0, sent: 0, replied: 0, asked: 0, feedback: 0 });
  }
  let monthUsd = 0;
  for (const r of spend) {
    if (r.day >= month) monthUsd += r.usd;
    const d = daily.get(r.day);
    if (d) d.usd += r.usd;
  }
  for (const r of counts) {
    const d = daily.get(r.day);
    if (d) d[r.what] = r.n;
  }
  for (const r of active) {
    const d = r.day && daily.get(r.day);
    if (d) d.active = r.n;
  }
  const whole = (current: boolean) => active.find((r) => r.day === null && r.now === current)?.n ?? 0;
  const { monthly = 0, ...steps } = funnel[0]!;
  const at = (v: string | Date) => new Date(v).toISOString();
  const out: AdminOverview = {
    days,
    from,
    daily: [...daily.values()],
    active: { now: whole(true), before: whole(false) },
    spend: spend.filter((r) => r.day >= from),
    monthUsd,
    monthlyCents: Math.round(monthly),
    funnel: steps,
    students: students.map(
      (s): AdminStudent => ({
        ...s,
        name: s.name?.trim() || s.email,
        joined: at(s.joined),
        seen: s.seen ? at(s.seen) : null,
      }),
    ),
    openFeedback: rest[0]?.open ?? 0,
    jobs: {
      runs: jobs.reduce((n, j) => n + j.runs, 0),
      failing: jobs
        .filter((j) => j.errors > 0)
        .sort((a, b) => b.errors - a.errors)
        .map(({ kind, errors, last }) => ({ kind, errors, last: last ?? '' })),
    },
    reconnect: reconnect.map((r) => ({
      name: r.name?.trim() || r.email,
      email: r.email,
      provider: r.provider,
    })),
  };
  return json(200, out);
}

export const overviewRoutes: Record<string, Route> = {
  '/admin/overview': { method: 'POST', auth: true, run: overview },
};
