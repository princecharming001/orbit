import type { PathsFindResponse, PathTarget } from '@orbit/core/server/api';
import { type PersonCard, personCard } from '../cards/people.ts';
import { HttpError } from '../db.ts';
import { byName, findPerson, nameOf } from '../network/find.ts';
import { joined, line } from '../text.ts';
import { tool } from '../tool.ts';

const CHANCE = { high: 'good chance', medium: 'fair chance', low: 'long shot' } as const;

export const findIntro = tool<{ person?: string; company?: string; linkedin_url?: string }>({
  name: 'find_intro',
  title: 'Find an introduction',
  description:
    "Who in the student's network could introduce them to a person or to someone at a company, best route first. Use it before writing a cold message. To ask for the introduction, call get_writing_context with kind intro_request.",
  input: {
    type: 'object',
    properties: {
      person: {
        type: 'string',
        maxLength: 120,
        description: 'Who they want to meet: a name or id in Orbit.',
      },
      company: { type: 'string', maxLength: 120, description: 'Or a company they want to reach.' },
      linkedin_url: {
        type: 'string',
        maxLength: 300,
        description: 'Or the LinkedIn profile of someone who is not in Orbit.',
      },
    },
    additionalProperties: false,
  },
  scope: 'read',
  needs: ['linkedin'],
  hints: { readOnly: true },
  card: 'people',
  async run(c, a) {
    const w = await c.world();
    let target: PathTarget;
    let to: string;
    if (a.person) {
      const { person } = await findPerson(c, a.person, w);
      target = { personId: person.id };
      to = nameOf(person);
    } else if (a.linkedin_url) {
      if (!/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^\s/?#]+/i.test(a.linkedin_url))
        throw new HttpError(400, 'bad_request', 'That is not a LinkedIn profile link.');
      target = { linkedinUrl: a.linkedin_url };
      to = 'them';
    } else if (a.company) {
      target = { company: a.company };
      to = line(a.company, 60);
    } else throw new HttpError(400, 'bad_request', 'Give a person, a company or a LinkedIn profile link.');
    const r = await c.route<PathsFindResponse>('/paths/find', { target });
    const name = (id: string, names: Record<string, string>) => line(names[id] ?? '', 80) || 'someone';
    const card = r.paths
      .map((p): PersonCard | undefined => {
        const first = w.people.get(p.firstHopId);
        return first ? personCard(first, w, line(p.reasonText, 140)) : undefined;
      })
      .filter((x): x is PersonCard => !!x);
    return {
      text: joined(
        r.direct && `The student already knows ${to}: ${line(r.direct.text, 200)}. They can write directly.`,
        r.paths.length > 0 && `Routes to ${to}, best first:`,
        ...r.paths.map((p) =>
          joined(
            `- ${p.nodes.map((n) => (n === 'user' ? 'the student' : `${name(n, p.names)}${n === p.firstHopId ? ` (id ${n})` : ''}`)).join(' > ')}. ${CHANCE[p.band]}${p.weak ? ', a weaker route' : ''}.`,
            `  ${line(p.reasonText, 300)}`,
          ),
        ),
        !r.paths.length &&
          !r.direct &&
          `Nobody in the student's network leads to ${to}. A direct message is the way.`,
        r.mutualsPending &&
          'LinkedIn mutual connections are still being checked; ask again later for more routes.',
        a.company &&
          !r.paths.length &&
          byName(w, a.company).length === 0 &&
          'search_people with companies lists anyone they know there; search_linkedin finds people who work there.',
      ),
      ...(card.length ? { card: { people: card } } : {}),
    };
  },
});
