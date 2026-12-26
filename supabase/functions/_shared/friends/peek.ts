/**
 * The landing page's live search over the networks of the students who turned it on (users.settings.public_search).
 *
 * `orbit.peek_people` is built from the friends' projection, so it can hold nobody who is not already cleared for
 * sharing, and carries a job, a company and tags: no name, link, address or photo. The answer says what kinds of
 * people are within reach and how many ways there are to them. Which students those are is never said.
 */
import type { CompanyFact } from '@orbit/core/search/companies';
import { orgKey } from '@orbit/core/search/companies';
import { type PeekGroup, peekTags, peekTitle, readPeek } from '@orbit/core/search/peek';
import type { PeekResponse } from '@orbit/core/server/api';
import { sha256Hex } from '../crypto.ts';
import type { Db } from '../db.ts';
import { suppressionKeys } from '../research/suppress.ts';

export const PEEK_ROWS = 5;
/** "100+": past this the page says no more than that */
export const PEEK_COUNT_MAX = 100;
const COMPANY_MAX = 80;

/** One tag as a tsquery lexeme: quoted, so nothing typed is ever read as an operator. */
const lexeme = (t: string) => {
  const starts = t.endsWith('*');
  const word = (starts ? t.slice(0, -1) : t).replace(/\\/g, '').replace(/'/g, "''");
  return `'${word}'${starts ? ':*' : ''}`;
};
export const peekTsquery = (g: PeekGroup) => g.map(lexeme).join(' | ');

/** Whether a job or company line gives the person away: it holds one of their names ("Jane Doe Photography"). */
function saysName(line: string, name: string): boolean {
  const words = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .split(/[^\p{L}\p{N}]+/u);
  const said = new Set(words(line));
  return words(name).some((w) => w.length > 2 && said.has(w));
}

/** Rebuilds one student's rows, or takes them all out when they have not turned the search on. */
export async function refreshPeekPeople(db: Db, ownerId: string): Promise<number> {
  const [on] = await db.sql<{ ok: boolean }>`select orbit.peek_shared(${ownerId}::uuid) as ok`;
  if (!on?.ok) {
    await dropPeekPeople(db, ownerId);
    return 0;
  }
  const rows = await db.sql<{
    person_id: string;
    display_name: string;
    title: string | null;
    company: string | null;
    company_domain: string | null;
    school: string | null;
    linkedin_member_id: string | null;
    linkedin_slug: string | null;
    email_hash: string | null;
    emails: string[] | null;
  }>`
    select s.person_id, s.display_name, s.title, s.company, s.company_domain, s.school, s.linkedin_member_id,
           s.linkedin_slug, s.email_hash,
           (select array_agg(i.value_norm) from orbit.person_identities i
             where i.user_id = s.owner_user_id and i.person_id = s.person_id and i.kind = 'email') as emails
      from orbit.friend_shares s where s.owner_user_id = ${ownerId}::uuid`;
  const said = rows.flatMap((r) => {
    const title = peekTitle(r.title);
    const company = r.company?.trim();
    if (!title || !company || company.length > COMPANY_MAX) return [];
    if (!orgKey(company) || saysName(`${title} ${company}`, r.display_name)) return [];
    return [{ ...r, title, company }];
  });
  const facts = await factsFor(db, [...new Set(said.map((r) => orgKey(r.company)))]);
  const out = await Promise.all(
    said.map(async (r) => ({
      person_id: r.person_id,
      who: await sha256Hex(`orbit-peek:${r.linkedin_slug ?? r.linkedin_member_id ?? r.email_hash}`),
      title: r.title,
      company: r.company,
      company_domain: r.company_domain,
      tags: peekTags(r, facts.get(orgKey(r.company))),
      keys: await suppressionKeys({
        name: r.display_name,
        slug: r.linkedin_slug ?? undefined,
        emails: r.emails ?? [],
        orgs: [r.company],
      }),
    })),
  );
  const gone = new Set(
    (
      await db.sql<{ key: string }>`
        select key from public.orbit_research_suppressions where key = any(${out.flatMap((r) => r.keys)}::text[])`
    ).map((r) => r.key),
  );
  const keep = out.filter((r) => !r.keys.some((k) => gone.has(k)));
  await db.begin(async (tx) => {
    await tx.sql`
      delete from orbit.peek_people
       where owner_user_id = ${ownerId}::uuid and person_id <> all(${keep.map((r) => r.person_id)}::uuid[])`;
    for (let i = 0; i < keep.length; i += 1000)
      await tx.query(
        `insert into orbit.peek_people (owner_user_id, person_id, who, title, company, company_domain, tags,
                                        opt_out_keys)
         select $1::uuid, (r ->> 'person_id')::uuid, r ->> 'who', r ->> 'title', r ->> 'company',
                r ->> 'company_domain',
                array_to_tsvector(array(select jsonb_array_elements_text(r -> 'tags'))),
                array(select jsonb_array_elements_text(r -> 'keys'))
           from jsonb_array_elements($2::jsonb) r
           join orbit.friend_shares s on s.owner_user_id = $1::uuid and s.person_id = (r ->> 'person_id')::uuid
         on conflict (owner_user_id, person_id) do update set
           who = excluded.who, title = excluded.title, company = excluded.company,
           company_domain = excluded.company_domain, tags = excluded.tags, opt_out_keys = excluded.opt_out_keys
         where (peek_people.who, peek_people.title, peek_people.company, peek_people.company_domain, peek_people.tags,
                peek_people.opt_out_keys)
               is distinct from (excluded.who, excluded.title, excluded.company, excluded.company_domain,
                                 excluded.tags, excluded.opt_out_keys)`,
        [ownerId, JSON.stringify(keep.slice(i, i + 1000))],
      );
  });
  return keep.length;
}

/** The student turned it off: nobody they know is in the search from this moment. */
export async function dropPeekPeople(db: Db, ownerId: string): Promise<void> {
  await db.sql`delete from orbit.peek_people where owner_user_id = ${ownerId}::uuid`;
}

/** What is on file about these companies. A name that is also an everyday word is left out: it may be another one. */
async function factsFor(db: Db, keys: string[]): Promise<Map<string, CompanyFact>> {
  const rows = await db.sql<{
    key: string;
    name: string;
    yc_batch: string | null;
    team_size: number | null;
    industries: string[] | null;
    kind: CompanyFact['kind'] | null;
    source: CompanyFact['source'];
  }>`
    select key, name, yc_batch, team_size, industries, kind, source from orbit_private.company_facts
     where key = any(${keys}::text[]) and not ambiguous_name`;
  const out = new Map<string, CompanyFact>();
  for (const r of rows) {
    const cur = out.get(r.key);
    out.set(r.key, {
      key: r.key,
      name: r.name,
      source: r.source,
      ycBatch: cur?.ycBatch ?? r.yc_batch ?? undefined,
      teamSize: cur?.teamSize ?? r.team_size ?? undefined,
      kind: cur?.kind ?? r.kind ?? undefined,
      industries: [...(cur?.industries ?? []), ...(r.industries ?? [])],
    });
  }
  return out;
}

/** Answers one question. `on` is false while no student has turned the search on: the page shows its sample then. */
export async function peek(db: Db, text: string): Promise<PeekResponse> {
  const q = readPeek(text);
  const rows = q.groups.length
    ? await db.sql<{
        title: string;
        company: string;
        company_domain: string | null;
        ways: number;
        total: number;
        exact: boolean;
      }>`
        select title, company, company_domain, ways, total, exact
          from orbit.peek(${q.groups.map(peekTsquery)}::text[], ${peekTsquery(q.words)}, ${PEEK_ROWS},
                          ${PEEK_COUNT_MAX})`
    : [];
  if (!rows.length) {
    const [any] = await db.sql<{ ok: boolean }>`select exists (select 1 from orbit.peek_people) as ok`;
    return { on: !!any?.ok, exact: true, total: 0, more: false, people: [] };
  }
  const total = Number(rows[0]!.total);
  return {
    on: true,
    exact: rows[0]!.exact,
    total,
    more: total >= PEEK_COUNT_MAX,
    people: rows.map((r) => ({
      title: r.title,
      company: r.company,
      domain: r.company_domain,
      ways: Number(r.ways),
    })),
  };
}
