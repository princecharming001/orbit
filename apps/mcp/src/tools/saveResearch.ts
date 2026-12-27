import { HttpError } from '../db.ts';
import { findPerson, nameOf } from '../network/find.ts';
import { joined, line } from '../text.ts';
import { tool } from '../tool.ts';

type About = 'recent' | 'in_common' | 'opener' | 'careful';
interface Finding {
  text: string;
  url: string;
  about?: About;
  date?: string;
}
interface Item {
  text: string;
  source_ids: string[];
  date?: string | null;
  kind?: string;
}
interface Source {
  id: string;
  kind: string;
  url: string;
  title?: string;
  published?: string | null;
}
type Content = Record<string, unknown> & {
  recently?: Item[];
  in_common?: Item[];
  openers?: Item[];
  careful?: (Item | string)[];
};

const FIELD: Record<About, 'recently' | 'in_common' | 'openers' | 'careful'> = {
  recent: 'recently',
  in_common: 'in_common',
  opener: 'openers',
  careful: 'careful',
};
const EMPTY = {
  who: '',
  now: { role: '', org: '', since: null, source_ids: [] },
  recently: [],
  in_common: [],
  history: { first_contact: null, last_contact: null, summary: null },
  openers: [],
  careful: [],
  confidence: 'medium',
};
/** The most of one kind kept; the newest finding pushes out the oldest. */
const KEEP = 12;

export const saveResearch = tool<{
  person: string;
  summary?: string;
  role?: string;
  company?: string;
  findings: Finding[];
}>({
  name: 'save_research',
  title: 'Save research',
  description:
    'Keep what you found about a person with your own web search, each fact with the link it came from. It shows on their page in Orbit and is what messages to them are written from. Save only what the page says about this exact person, not someone with the same name. No health, religion, politics or family.',
  input: {
    type: 'object',
    properties: {
      person: { type: 'string', maxLength: 120, description: 'Name or id.' },
      summary: { type: 'string', maxLength: 600, description: 'Who they are, in one or two sentences.' },
      role: { type: 'string', maxLength: 200, description: 'Their job now, if a page says so.' },
      company: { type: 'string', maxLength: 200, description: 'Where they work now, if a page says so.' },
      findings: {
        type: 'array',
        minItems: 1,
        maxItems: 15,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 3, maxLength: 500, description: 'One fact, in one sentence.' },
            url: { type: 'string', maxLength: 1000, description: 'The page that says it.' },
            about: {
              type: 'string',
              enum: ['recent', 'in_common', 'opener', 'careful'],
              description:
                'recent: something they did (default). in_common: shared with the student. opener: a good way to start. careful: something to avoid.',
            },
            date: { type: 'string', maxLength: 20, description: 'When it happened, if known (2026-11).' },
          },
          required: ['text', 'url'],
          additionalProperties: false,
        },
      },
    },
    required: ['person', 'findings'],
    additionalProperties: false,
  },
  scope: 'draft',
  hints: { readOnly: false, idempotent: true },
  async run(c, a) {
    const { person: p } = await findPerson(c, a.person);
    const bad = a.findings.filter((f) => !web(f.url));
    if (bad.length)
      throw new HttpError(
        400,
        'bad_request',
        `Each finding needs the web link it came from: ${bad.map((f) => `"${line(f.text, 60)}"`).join(', ')}.`,
      );
    const saved = await c.db.begin(async (tx) => {
      // two saves for one person at once are joined, not one over the other
      await tx.sql`select pg_advisory_xact_lock(hashtextextended(${`orbit.dossier:${c.userId}:${p.id}`}, 0))`;
      const [row] = await tx.sql<{ content: Content | null; sources: Source[] | null; status: string }>`
        select content, sources, status from orbit.dossiers
         where user_id = ${c.userId}::uuid and person_id = ${p.id}::uuid`;
      const usable = row && ['ready', 'partial'].includes(row.status);
      const content: Content = { ...EMPTY, ...(usable ? row.content : {}) };
      const sources: Source[] = usable && Array.isArray(row.sources) ? [...row.sources] : [];
      const idOf = (url: string): string => {
        const u = web(url)!;
        const have = sources.find((s) => s.url === u);
        if (have) return have.id;
        let n = sources.length + 1;
        while (sources.some((s) => s.id === `W${n}`)) n++;
        sources.push({ id: `W${n}`, kind: 'web', url: u });
        return `W${n}`;
      };
      let added = 0;
      for (const f of a.findings) {
        const field = FIELD[f.about ?? 'recent'];
        const text = line(f.text, 500);
        const list = (Array.isArray(content[field]) ? content[field] : []) as (Item | string)[];
        if (list.some((x) => (typeof x === 'string' ? x : x.text).toLowerCase() === text.toLowerCase()))
          continue;
        const item: Item = {
          text,
          source_ids: [idOf(f.url)],
          ...(field === 'recently' ? { date: line(f.date, 20) || null } : {}),
          ...(field === 'in_common' ? { kind: 'interest' } : {}),
        };
        content[field] = [item, ...list].slice(0, KEEP) as never;
        added++;
      }
      if (a.summary) content.who = line(a.summary, 600);
      if (a.role || a.company) {
        const was = (typeof content.now === 'object' ? content.now : null) as {
          role?: string;
          org?: string;
        } | null;
        const org = line(a.company, 200) || (was?.org ?? '');
        // a new company with no role given leaves the old company's role behind
        const same = org.toLowerCase() === (was?.org ?? '').toLowerCase();
        content.now = {
          role: line(a.role, 200) || (same ? (was?.role ?? '') : ''),
          org,
          since: null,
          source_ids: [idOf(a.findings[0]!.url)],
        };
      }
      const now = c.now();
      await tx.sql`
        insert into orbit.dossiers (user_id, person_id, status, content, sources, model, prompt_version, created_at,
                                    expires_at)
        values (${c.userId}::uuid, ${p.id}::uuid, 'ready', ${JSON.stringify(content)}::jsonb,
                ${JSON.stringify(sources)}::jsonb, 'assistant', 'connect-1', ${now}::timestamptz,
                ${new Date(now.getTime() + 90 * 86_400_000)}::timestamptz)
        on conflict (user_id, person_id) do update set
          status = 'ready', content = excluded.content, sources = excluded.sources, error = null, candidates = null,
          created_at = excluded.created_at, expires_at = excluded.expires_at,
          model = coalesce(orbit.dossiers.model, excluded.model)`;
      await tx.sql`
        insert into orbit.audit_log (user_id, actor, action, target_table, target_id, details)
        values (${c.userId}::uuid, 'agent', 'research.save', 'dossiers', ${p.id}, ${{ added }}::jsonb)`;
      return added;
    });
    return {
      text: joined(
        saved
          ? `Saved ${saved} ${saved === 1 ? 'finding' : 'findings'} about ${nameOf(p)} (id ${p.id}).`
          : `Orbit already had all of that about ${nameOf(p)} (id ${p.id}).`,
        'get_writing_context has them now, each with its id.',
      ),
    };
  },
});

function web(url: string): string | undefined {
  try {
    const u = new URL(url.trim());
    if (!['https:', 'http:'].includes(u.protocol) || !u.hostname.includes('.') || u.username)
      return undefined;
    u.hash = '';
    return u.href;
  } catch {
    return undefined;
  }
}
