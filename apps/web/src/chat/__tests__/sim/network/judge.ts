/**
 * The reader the harness gives the search in place of Claude. Nothing leaves the machine: a test file swaps the two
 * functions the search reads through, once, at its top:
 *
 *   vi.mock('../../../../integrations/anthropic', async (orig) => (await import('./judge')).withScriptedJudge(orig));
 *
 * Modes:
 *   none      no reader, as when the shared model cannot be reached
 *   scripted  a word matcher with the reader's own manners, not a copy of its judgement:
 *               - a question reads "<job> at <company>" or is one of the student's criteria. Each side holds when the
 *                 person's own text has all the words of one of its "or" parts, or a usual spelling (SPELLED below);
 *               - every side holds: yes, quoting the line that says it;
 *               - the person has text and the job (or the criterion) is not in it: no, quoting their headline;
 *               - the job is there and only the company is not said, or the question is only about a kind of company
 *                 (startup, big tech, a YC company) and no word says it: unknown, as the text does not rule it out;
 *               - the person has no text: unknown.
 *             Their name never counts as text. It knows nothing about any company, so it finds fewer people than the
 *             real reader does on an ask about kinds of company.
 */
import type * as Anthropic from '../../../../integrations/anthropic';

export type JudgeMode = 'none' | 'scripted';

let mode: JudgeMode = 'none';
/** people read and calls made since the last reset */
let reads = { people: 0, calls: 0, passes: 0 };

export function setJudge(next: JudgeMode): void {
  mode = next;
  reads = { people: 0, calls: 0, passes: 0 };
}
export const judgeReads = () => ({ ...reads });

export async function withScriptedJudge(orig: () => Promise<unknown>): Promise<typeof Anthropic> {
  const real = (await orig()) as typeof Anthropic;
  return {
    ...real,
    claudeReachable: (feature, shared) => mode === 'scripted' && feature === 'chat' && shared === 'judge',
    llmSearchJudge: (async (
      system: string,
      buildUser: (wrap: (tag: string, text: string) => string) => string,
    ) =>
      mode === 'scripted'
        ? answer(
            system,
            buildUser((_tag, text) => text),
          )
        : undefined) as unknown as typeof Anthropic.llmSearchJudge,
  };
}

/** Other ways a profile says a kind of work, a kind of company or a field. */
const SPELLED: Record<string, RegExp> = {
  founder: /\b(co-?)?founder\b/i,
  engineering: /\b(engineer|swe|developer)\b/i,
  'data ml': /\b(data scientist|data science|machine learning|ml|data analyst|ai engineer)\b/i,
  'people recruiting': /\b(recruit\w*|talent|sourcer)\b/i,
  product: /\b(product manager|pm)\b/i,
  investing: /\b(investor|investing|venture|vc)\b/i,
  design: /\b(designer|design)\b/i,
  consulting: /\b(consultant|consulting)\b/i,
  'big tech': /\b(google|meta|apple|amazon|microsoft|nvidia|stripe|databricks|openai|netflix)\b/i,
  startup: /\b(startup|stealth|founding|yc|y combinator)\b/i,
  'vc firm': /\b(venture|ventures|vc|capital partners)\b/i,
  'a yc company': /\b(yc|y combinator)\b/i,
  ai: /\b(ai|artificial intelligence|machine learning|ml)\b/i,
};
Object.setPrototypeOf(SPELLED, null);

/** Kinds of company: a name alone rarely says which one it is, so a profile without the word rules nothing out. */
const COMPANY_KIND = /^(big tech|startup|bank|vc firm|consulting|pe|hedge fund|a yc company)$/i;

const FILLER = new Set(
  'a an the is are was who which that works work working formerly ever right now at in of for or and has have been their'.split(
    ' ',
  ),
);
const contentWords = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w && !FILLER.has(w));
/** "engineers" finds "Engineer", "recruiting" finds "Recruiter": words meet on their first six letters. */
const stem = (w: string) => (w.length > 6 ? w.slice(0, 6) : w.replace(/s$/, ''));

const hasAll = (line: string, part: string) => {
  const has = contentWords(line).map(stem);
  const want = contentWords(part).map(stem);
  return want.length > 0 && want.every((w) => has.includes(w));
};

/** The first line that says one side of a question; undefined when none does. */
function lineFor(lines: readonly string[], side: string): string | undefined {
  const parts = side
    .toLowerCase()
    .replace(/^(formerly|ever)\s+/, '')
    .split(' or ')
    .map((p) => p.trim());
  return lines.find((l) => parts.some((p) => SPELLED[p]?.test(l) || hasAll(l, p)));
}

/** At most fifteen words, character for character. */
const quoteOf = (line: string) =>
  line
    .split(/(?<=\s)/)
    .slice(0, 14)
    .join('')
    .trim();

interface Answer {
  question: string;
  answer: 'yes' | 'no' | 'unknown';
  quote: string | null;
}

/** One question about one person, from the lines they (not their name) say. */
export function readOne(question: string, lines: readonly string[]): Omit<Answer, 'question'> {
  if (!lines.length) return { answer: 'unknown', quote: null };
  const [job, ...rest] = question.split(' at ');
  const where = rest.join(' at ') || undefined;
  // "works at Google" asks only where they work
  const jobLine = /^(formerly |ever )?works$/i.test(job!) ? undefined : lineFor(lines, job!);
  const jobAsked = !/^(formerly |ever )?works$/i.test(job!);
  const no = { answer: 'no' as const, quote: quoteOf(lines[0]!) };
  if (jobAsked && !jobLine) return no;
  if (!where) return { answer: 'yes', quote: quoteOf(jobLine!) };
  const whereLine = lineFor(lines, where);
  if (whereLine) return { answer: 'yes', quote: quoteOf(jobLine ?? whereLine) };
  return jobAsked || COMPANY_KIND.test(where) ? { answer: 'unknown', quote: null } : no;
}

function answer(system: string, text: string): unknown {
  reads.calls++;
  if (system.startsWith('You make a first pass')) {
    reads.passes++;
    // the criteria are the "- " lines before the people
    const criteria = [...text.matchAll(/^- (.+)$/gm)].map((m) => m[1]!);
    const keep = [...text.matchAll(/^(P\d+): (?:name: [^|]*\|?)?(.*)$/gm)]
      .filter((m) => criteria.every((c) => lineFor([m[2]!], c)))
      .map((m) => m[1]!);
    return { keep };
  }
  const blocks = text.split(/\n(?=P\d+ \(answer [^)]*\):\n)/);
  const questions = new Map([...blocks[0]!.matchAll(/^(Q\d+): (.+)$/gm)].map((m) => [m[1]!, m[2]!]));
  return {
    people: blocks.slice(1).map((b) => {
      reads.people++;
      const head = /^(P\d+) \(answer ([^)]*)\):\n/.exec(b)!;
      const lines = b
        .slice(head[0].length)
        .split('\n')
        .filter((l) => l.trim() && !l.startsWith('Name: '))
        .map((l) => l.replace(/^[A-Z][A-Za-z' ]*(?: \((?:now|before|incoming)\))?: /, ''));
      return {
        person: head[1]!,
        answers: head[2]!
          .split(', ')
          .map((q): Answer => ({ question: q, ...readOne(questions.get(q)!, lines) })),
      };
    }),
  };
}
