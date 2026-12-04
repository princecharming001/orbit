import type { RouterContext, RouterIntent } from './router';
import type { MoreHelpers } from './routerMore';
import { compileSearch } from './searchCompile';

/**
 * What a new student types on the first day, answered by rules (audit F-4): "what should I do first", "who are my
 * recruiters", "who do I have at Google", "who didn't write back". Each lands on a tool that already answers it, so the
 * answer is the same as the buttons give; the first step is the one Today names (engine/firstStep.ts), never a second
 * opinion. Only exact shapes are claimed, so a phrase another rule reads keeps going to that rule.
 */
type Via = MoreHelpers['viaTool'];

const tidy = (lower: string) =>
  lower
    .replace(/[’`]/g, "'")
    .replace(/[?!.,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * "what should I do first", "who do I start with", "get me started". "Where do I start" and "how do I start" are
 * Orbi's own (smallTalk.ts answers them by what is waiting), so they are left to it.
 */
const FIRST_STEP: RegExp[] = [
  /^(?:ok(?:ay)?,? |so |hey,? )?what (?:should|do|can|shall|would) i do(?: (?:first|now))?$/,
  /^(?:what(?:'s| is)|whats) (?:my|the) first (?:step|move|thing(?: to do)?|task)$/,
  /^(?:what(?:'s| is)|whats) the first thing (?:i should|to) do$/,
  /^who (?:should|do|can) i (?:start|begin) with(?: first)?$/,
  /^who (?:should|do|can) i (?:message|write to|email|contact|reach out to|talk to|dm) first$/,
  /^how (?:do|can|should) i get started(?: here)?$/,
  /^(?:get me started|help me (?:start|get started|begin)|let'?s get started|i(?:'m| am) new here)$/,
];

/** "who are my recruiters", "who recruits at Stripe": the people who recruit, at one company or anywhere. */
const RECRUITERS =
  /^(?:who (?:are|is) (?:all )?(?:of )?(?:my|the) recruiters?(?: i know)?|who recruits|who is recruiting|who(?:'s| is) a recruiter)(?: (?:at|for|from) (.+))?$/;

/** Said the way a student says it when somebody has not answered. */
const QUIET_FRAME = /^(?:who|which (?:people|chats|ones)|anyone|anybody|did anyone)\b/;
const QUIET_WORDS =
  /\bignor\w*|\bghost\w*|(?:\b(?:has|have|had|is|are|was|were|did|does|do|could|would)n'?t|\bnot|\bnever|\bno)\s+(?:\w+\s+)?(?:repl\w*|respon\w*|answer\w*|writ\w* back|wrote back|got\w* back|get back|heard)|\bstopped (?:repl|respon|answer|writ)\w*|\b(?:gone|going) (?:cold|silent|dark)\b/;
const QUIET_NOT_ABOUT = /\b(?:at|from|in|about|named|with|for)\b/;

/** "do I have anyone at Google", "any contacts at Stripe": who the student knows at a company they already have. */
const CONTACTS =
  /^(?:do i have|have i got|who do i have|who have i got|any contacts|any connections|any of my contacts|does anyone i know work|do any of my (?:contacts|connections) work|are there any (?:contacts|connections)|which of my (?:contacts|connections) work)(?: (?:anyone|anybody|someone|somebody|contacts?|connections?|people))?(?: i know)? (?:at|in|from|for) (.+)$/i;

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(?:inc|llc|ltd|corp|corporation|company|co)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, '');

export function routeFirstDay(
  text: string,
  lower: string,
  ctx: Pick<RouterContext, 'companies' | 'people'>,
  viaTool: Via,
): RouterIntent | undefined {
  const t = tidy(lower);
  if (!t) return undefined;

  // the first step is what Today names: the brief raises it and says who and why. With nobody in the account yet there is
  // nobody to name: bringing in the LinkedIn file is the first step
  if (FIRST_STEP.some((re) => re.test(t))) {
    if (ctx.people.some((p) => p.isHuman && !p.hiddenAt))
      return viaTool('get_today_brief', {}, undefined, 'show today');
    return viaTool(
      'show_setup',
      { what: 'linkedin' },
      "Easiest first step is your LinkedIn connections. Drop the export here when you're ready.",
      'show the LinkedIn setup',
    );
  }

  const rec = RECRUITERS.exec(t);
  if (rec) {
    const spec = compileSearch(rec[1] ? `recruiters at ${rec[1]}` : 'my recruiters');
    if (spec)
      return viaTool(
        'search_network_spec',
        spec as unknown as Record<string, unknown>,
        undefined,
        'search your network',
      );
  }

  if (QUIET_FRAME.test(t) && QUIET_WORDS.test(t) && !QUIET_NOT_ABOUT.test(t) && t.split(' ').length <= 7)
    return viaTool('list_pipeline', { quietOnly: true }, undefined, 'list who went quiet');

  // the company as the student's list has it, else as typed when it reads like a name (a short run of words)
  const con = CONTACTS.exec(tidy(text));
  if (con) {
    const typed = con[1]!.trim();
    const want = squash(typed);
    const known = want ? ctx.companies.find((c) => squash(c) === want) : undefined;
    const company = known ?? (typed.split(' ').length <= 3 && /^[A-Z0-9]/.test(typed) ? typed : undefined);
    if (company) return viaTool('find_routes', { company }, undefined, 'find who you know there');
  }
  return undefined;
}
