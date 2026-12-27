import { contactLine } from '@orbit/core';
import { personCard } from '../cards/people.ts';
import { findPerson, nameOf, roleOf } from '../network/find.ts';
import { day, joined, line, THEIRS_NOTE, theirs } from '../text.ts';
import { tool } from '../tool.ts';
import { timeZoneOf } from '../when.ts';

interface Dossier {
  who?: string;
  now?: string | { role?: string; org?: string };
  recently?: unknown[];
  in_common?: unknown[];
  openers?: unknown[];
  careful?: unknown[];
}

/** A line of research, whatever shape the writer of it used. */
const said = (x: unknown): string => {
  if (typeof x === 'string') return line(x, 300);
  const o = (x ?? {}) as Record<string, unknown>;
  return line(String(o.text ?? o.claim ?? o.what ?? ''), 300);
};

export const getPerson = tool<{ person: string; detail?: boolean }>({
  name: 'get_person',
  title: 'Get a person',
  description:
    'Everything Orbit knows about one person: job, how the student knows them, last contact, facts from their messages, notes, saved research, reminders and unsent drafts. Set detail for past jobs, schools and their About text.',
  input: {
    type: 'object',
    properties: {
      person: { type: 'string', maxLength: 120, description: 'Their name or id.' },
      detail: { type: 'boolean', description: 'true: also past jobs, schools and About. Default false.' },
    },
    required: ['person'],
    additionalProperties: false,
  },
  scope: 'read',
  hints: { readOnly: true },
  card: 'people',
  async run(c, a) {
    const { person: p, world: w } = await findPerson(c, a.person);
    const uid = c.userId;
    const [noMail, tz] = await Promise.all([c.paused('reading_email'), timeZoneOf(c)]);
    const [[row], facts, notes, [dossier], reminders, drafts, [read], jobs] = await Promise.all([
      c.db.sql<{
        do_not_contact: boolean;
        notes: string | null;
        summary: string | null;
        school: string | null;
      }>`
        select do_not_contact, notes, summary, school from orbit.people where id = ${p.id}::uuid and user_id = ${uid}::uuid`,
      noMail
        ? []
        : c.db.sql<{ text: string; occurred_at: Date | null }>`
        select text, occurred_at from orbit.facts
         where user_id = ${uid}::uuid and person_id = ${p.id}::uuid and deleted_at is null
         order by occurred_at desc nulls last limit ${a.detail ? 25 : 8}`,
      c.db.sql<{ title: string | null; raw_text: string | null; occurred_at: Date | null }>`
        select title, raw_text, occurred_at from orbit.notes
         where user_id = ${uid}::uuid and person_ids @> array[${p.id}]::uuid[]
         order by coalesce(occurred_at, created_at) desc limit ${a.detail ? 5 : 2}`,
      c.db.sql<{ content: Dossier | null; updated_at: Date; expires_at: Date | null }>`
        select content, updated_at, expires_at from orbit.dossiers
         where user_id = ${uid}::uuid and person_id = ${p.id}::uuid and status in ('ready', 'partial')
         order by updated_at desc limit 1`,
      c.db.sql<{ text: string; due_at: Date | null }>`
        select text, due_at from orbit.action_items
         where user_id = ${uid}::uuid and person_id = ${p.id}::uuid and status = 'open' and deleted_at is null
         order by due_at nulls last limit 5`,
      c.db.sql<{ id: string; kind: string; channel: string; status: string }>`
        select id, kind, channel, status from orbit.drafts
         where user_id = ${uid}::uuid and person_id = ${p.id}::uuid and status in ('draft', 'approved', 'scheduled', 'failed')
         order by updated_at desc limit 3`,
      a.detail
        ? c.db.sql<{ about: string | null }>`
            select about from orbit.profile_reads
             where user_id = ${uid}::uuid and person_id = ${p.id}::uuid and status = 'ok'`
        : Promise.resolve([] as { about: string | null }[]),
      a.detail
        ? c.db.sql<{
            kind: string;
            title: string | null;
            degree: string | null;
            field: string | null;
            org: string | null;
            start_date: Date | null;
            end_date: Date | null;
            is_current: boolean;
          }>`
            select a.kind, a.title, a.degree, a.field, coalesce(o.name, a.org_raw) as org, a.start_date, a.end_date,
                   a.is_current
              from orbit.affiliations a left join orbit.organizations o on o.id = a.org_id
             where a.user_id = ${uid}::uuid and a.person_id = ${p.id}::uuid
             order by a.is_current desc, a.start_date desc nulls last limit 15`
        : Promise.resolve([]),
    ]);
    const rel = w.ctx.rel(p.id);
    const now = c.now();
    const contact = contactLine(rel?.contact, now);
    const year = (d: Date | null) => (d ? String(new Date(d).getUTCFullYear()) : '');
    const span = (j: { start_date: Date | null; end_date: Date | null; is_current: boolean }) => {
      const s = [year(j.start_date), j.is_current ? 'now' : year(j.end_date)].filter(Boolean).join(' to ');
      return s ? ` (${s})` : '';
    };
    const d = dossier?.content;
    const stage = w.stages.get(p.id);
    const list = (title: string, xs: unknown[] | undefined, n = 4) => {
      const out = (Array.isArray(xs) ? xs : []).map(said).filter(Boolean).slice(0, n);
      return out.length ? `${title}: ${out.join('; ')}` : '';
    };
    const text = joined(
      `${nameOf(p)} (id ${p.id})`,
      roleOf(p, w),
      joined(
        p.location && `Place: ${line(p.location, 80)}`,
        row?.school && `School: ${line(row.school, 80)}`,
        p.linkedinUrl && `LinkedIn: ${line(p.linkedinUrl, 200)}`,
        `Can be written to by: ${[p.primaryEmail && 'email', p.linkedinMemberId && 'LinkedIn'].filter(Boolean).join(' and ') || 'nothing on file yet'}`,
      ),
      `Closeness: ${rel?.band ?? 'unknown'}. ${contact}`,
      stage && `Stage: ${stage.replace(/_/g, ' ')}`,
      row?.do_not_contact && 'They asked not to be contacted. Do not write to them.',
      p.headline && `Headline: ${line(p.headline, 200)}`,
      row?.notes && `The student's notes: ${line(row.notes, 600)}`,
      notes.length > 0 &&
        `Notes from calls and meetings:\n${notes
          .map((n) =>
            theirs(joined(day(n.occurred_at, now, tz), n.title, line(n.raw_text, a.detail ? 1200 : 400))),
          )
          .join('\n')}`,
      facts.length > 0 &&
        `From their messages:\n${theirs(facts.map((f) => `- ${line(f.text, 240)}${f.occurred_at ? ` (${day(f.occurred_at, now, tz)})` : ''}`).join('\n'), 4000)}`,
      d &&
        `Research from ${day(dossier!.updated_at, now, tz)}${dossier!.expires_at && new Date(dossier!.expires_at) < now ? ' (old, worth checking again)' : ''}:\n${theirs(
          joined(
            d.who && line(d.who, 400),
            d.now &&
              line(
                typeof d.now === 'string' ? d.now : [d.now.role, d.now.org].filter(Boolean).join(' at '),
                400,
              ),
            list('Openers', d.openers, 3),
            list('Recently', d.recently),
            list('In common', d.in_common),
            list('Careful', d.careful),
          ),
          2500,
        )}`,
      jobs.length > 0 &&
        `Jobs and schools:\n${jobs
          .map(
            (j) =>
              `- ${line([j.title ?? j.degree, j.field, j.org].filter(Boolean).join(', '), 160)}${span(j)}`,
          )
          .join('\n')}`,
      read?.about && `About, in their words:\n${theirs(read.about, 1500)}`,
      reminders.length > 0 &&
        `Reminders:\n${reminders.map((r) => `- ${line(r.text, 200)}${r.due_at ? ` (due ${day(r.due_at, now, tz)})` : ''}`).join('\n')}`,
      drafts.length > 0 &&
        `Not sent yet:\n${drafts.map((x) => `- ${x.kind.replace(/_/g, ' ')} by ${x.channel === 'gmail' ? 'email' : 'LinkedIn'}, ${x.status} (draft id ${x.id})`).join('\n')}`,
      !d && 'No research saved. Look them up with your own web search and keep it with save_research.',
      (facts.length > 0 || notes.length > 0 || !!d || !!read?.about) && THEIRS_NOTE,
    );
    return { text, card: { people: [personCard(p, w, contact)] } };
  },
});
