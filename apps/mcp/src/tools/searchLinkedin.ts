import type { UnipileFound } from '../../../../supabase/functions/_shared/providers/unipileSync.ts';
import { linkedinOk, type PersonCard, photoOk } from '../cards/people.ts';
import { HttpError } from '../db.ts';
import { joined, line } from '../text.ts';
import { tool } from '../tool.ts';

interface Found {
  ok: boolean;
  reason?: 'not_connected' | 'unconfigured' | 'limit' | 'error';
  people?: UnipileFound[];
  cursor?: string;
}

const DEGREE = ['', '1st', '2nd', '3rd'];

export const searchLinkedin = tool<{ words?: string; company?: string; cursor?: string }>({
  name: 'search_linkedin',
  title: 'Search LinkedIn',
  description:
    "Search LinkedIn for people outside the student's network, from their own LinkedIn account. Give a name, or a role with a company. Results are not saved: save_people keeps the ones the student wants. Uses one of the student's daily LinkedIn searches, so check search_people first.",
  input: {
    type: 'object',
    properties: {
      words: { type: 'string', maxLength: 120, description: 'A name, or a role ("product manager").' },
      company: { type: 'string', maxLength: 120, description: 'The company they work at.' },
      cursor: { type: 'string', maxLength: 2000, description: 'From an earlier answer, for more people.' },
    },
    additionalProperties: false,
  },
  scope: 'read',
  needs: ['linkedin'],
  hints: { readOnly: true, openWorld: true },
  card: 'people',
  async run(c, a) {
    if (!a.words && !a.company) throw new HttpError(400, 'bad_request', 'Give words, a company, or both.');
    await c.needMember('Searching LinkedIn');
    const r = await c.route<Found>('/linkedin/search', {
      q: a.words,
      company: a.company,
      cursor: a.cursor,
    });
    if (!r.ok) {
      const why = {
        not_connected: `LinkedIn is not connected. The student can connect it at ${c.deps.appUrl}/settings`,
        unconfigured: 'LinkedIn search is not available right now.',
        limit: "Today's LinkedIn searches are used up. They come back within a day.",
        error: 'LinkedIn did not answer. Try once more in a minute.',
      }[r.reason ?? 'error'];
      throw new HttpError(409, r.reason ?? 'error', why);
    }
    const people = r.people ?? [];
    if (!people.length) return { text: 'LinkedIn found nobody for that. Try fewer words.' };
    // someone already in the student's network is named with their Orbit id
    const w = await c.world();
    const known = new Map(
      [...w.people.values()].filter((p) => p.linkedinMemberId).map((p) => [p.linkedinMemberId!, p.id]),
    );
    const url = (p: UnipileFound) => (linkedinOk(p.profileUrl) ? p.profileUrl.split('?')[0] : undefined);
    return {
      text: joined(
        `${people.length} on LinkedIn:`,
        ...people.map((p) => {
          const id = known.get(p.memberId);
          return `- ${line(p.name, 80)}, ${line(p.headline, 160) || 'no headline'}${p.location ? `, ${line(p.location, 60)}` : ''}${p.distance ? `, ${DEGREE[p.distance] ?? ''}` : ''}${p.mutualCount ? `, ${p.mutualCount} mutual` : ''}. ${id ? `Already in Orbit (id ${id})` : `Not in Orbit${url(p) ? `, ${url(p)}` : ''}`}`;
        }),
        r.cursor && `More with cursor ${r.cursor}`,
      ),
      card: {
        people: people.map((p): PersonCard => {
          const link = url(p);
          return {
            id: known.get(p.memberId) ?? '',
            name: line(p.name, 80),
            role: line(p.headline, 140),
            note: [p.distance ? DEGREE[p.distance] : '', p.mutualCount ? `${p.mutualCount} mutual` : '']
              .filter(Boolean)
              .join(', '),
            ...(photoOk(p.pictureUrl) ? { photo: p.pictureUrl } : {}),
            ...(link ? { linkedin: link } : {}),
            ...(p.location ? { place: line(p.location, 60) } : {}),
          };
        }),
      },
    };
  },
});
