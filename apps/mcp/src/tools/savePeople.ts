import { createPerson } from '../../../../supabase/functions/_shared/paths/find.ts';
import { ensureChat, knownPersonFor } from '../../../../supabase/functions/_shared/sourcing/run.ts';
import { linkedinOk, type PersonCard, personCard } from '../cards/people.ts';
import { HttpError } from '../db.ts';
import { byName } from '../network/find.ts';
import { clean, joined, line } from '../text.ts';
import { tool } from '../tool.ts';

interface NewPerson {
  name: string;
  title?: string;
  company?: string;
  email?: string;
  linkedin_url?: string;
  place?: string;
}

export const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export const savePeople = tool<{ people: NewPerson[] }>({
  name: 'save_people',
  title: 'Add people',
  description:
    "Add people to the student's Orbit, ready to write to. Call it only when the student asks to add or write to them. Someone already in Orbit is not added twice. Pass an email only if the student gave it or it is on a page you read; never guess one.",
  input: {
    type: 'object',
    properties: {
      people: {
        type: 'array',
        minItems: 1,
        maxItems: 25,
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 200, description: 'Full name.' },
            title: { type: 'string', maxLength: 300 },
            company: { type: 'string', maxLength: 300 },
            email: { type: 'string', maxLength: 320 },
            linkedin_url: { type: 'string', maxLength: 500, description: 'Their LinkedIn profile link.' },
            place: { type: 'string', maxLength: 200 },
          },
          required: ['name'],
          additionalProperties: false,
        },
      },
    },
    required: ['people'],
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, idempotent: true },
  card: 'people',
  async run(c, a) {
    const done: { id: string; name: string; added: boolean; left: string[] }[] = [];
    const maybe: string[] = [];
    // one after another: two of them may be the same person
    for (const p of a.people) {
      const left: string[] = [];
      const name = line(p.name, 200);
      if (!name) continue;
      const email = p.email?.trim();
      const url = p.linkedin_url?.trim();
      if (email && !EMAIL.test(email)) left.push('the email address does not look right');
      if (url && !linkedinOk(url)) left.push('the LinkedIn link is not a profile');
      const it = {
        name,
        title: line(p.title, 300) || undefined,
        org: line(p.company, 300) || undefined,
        email: email && EMAIL.test(email) ? clean(email) : undefined,
        linkedinUrl: linkedinOk(url) ? url : undefined,
        location: line(p.place, 200) || undefined,
      };
      const known = await knownPersonFor(c.db, c.userId, {
        key: '',
        entity: 'person',
        sources: [],
        externalIds: {},
        ...it,
      });
      // no job and no profile: it could be someone here already, and Orbit cannot tell which
      if (!known && !it.linkedinUrl && !it.org) {
        const same = byName(await c.world(), name).filter(
          (x) => x.displayName.trim().toLowerCase() === name.toLowerCase(),
        );
        if (same.length) {
          maybe.push(`${name}: may be ${same.map((x) => `id ${x.id}`).join(' or ')}. Not added again.`);
          continue;
        }
      }
      const id = known ?? (await createPerson(c.db, c.userId, it, 'manual'));
      if (known) {
        // what was missing on them is filled in; nothing they already have is changed
        await c.db.sql`
          update orbit.people set title = coalesce(title, ${it.title ?? null}), org_raw = coalesce(org_raw, ${it.org ?? null}),
                 location = coalesce(location, ${it.location ?? null}),
                 primary_email = coalesce(primary_email, ${it.email?.toLowerCase() ?? null}),
                 linkedin_url = coalesce(linkedin_url, ${it.linkedinUrl ?? null})
           where id = ${id}::uuid and user_id = ${c.userId}::uuid
             and ((title is null and ${it.title ?? null}::text is not null)
               or (org_raw is null and ${it.org ?? null}::text is not null)
               or (location is null and ${it.location ?? null}::text is not null)
               or (primary_email is null and ${it.email ?? null}::text is not null)
               or (linkedin_url is null and ${it.linkedinUrl ?? null}::text is not null))`;
        if (it.email)
          await c.db.sql`
            insert into orbit.person_identities (user_id, person_id, kind, value_norm, value_raw, source)
            values (${c.userId}::uuid, ${id}::uuid, 'email', ${it.email.toLowerCase()}, ${it.email}, 'manual')
            on conflict (user_id, kind, value_norm) do nothing`;
      }
      // in the app, a person added is a card at To contact; one already on the board stays where they are
      const [open] = await c.db.sql`
        select 1 from orbit.chats where user_id = ${c.userId}::uuid and person_id = ${id}::uuid and archived_at is null limit 1`;
      if (!open)
        await ensureChat(c.db, c.userId, id, null, c.now(), { source: 'manual', reason: 'add_person' });
      done.push({ id, name, added: !known, left });
    }
    if (!done.length && !maybe.length)
      throw new HttpError(400, 'bad_request', 'Give the name of each person.');
    c.changed();
    const w = await c.world();
    return {
      text: joined(
        ...done.map((d) =>
          joined(
            `- ${d.name}: ${d.added ? 'added' : 'already in Orbit, anything missing was filled in'} (id ${d.id})`,
            d.left.length > 0 && `  Not saved: ${d.left.join('; ')}.`,
          ),
        ),
        maybe.length > 0 &&
          `Already someone with that name:\n${maybe.map((m) => `- ${m}`).join('\n')}\nIf it is them, update_person adds their email. For another person, give their company or LinkedIn link.`,
        done.length > 0 && 'To write to them, look them up, call save_research, then get_writing_context.',
      ),
      card: {
        people: done
          .map((d) => w.people.get(d.id))
          .filter((p): p is NonNullable<typeof p> => !!p)
          .map((p): PersonCard => personCard(p, w)),
      },
    };
  },
});
