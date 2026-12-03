/**
 * Adding someone by hand, in the student's words (V-6, NU-4, V-16d): the answer to "Where did you meet Jordan?" as one
 * short note ("Met at the Cornell career fair"), and a bare "Sam Patel at Stripe" as the answer to "Who did you meet?".
 */

/** "add someone I met", "new person", "log a contact": the ask that is answered with a name next */
export const ADD_SOMEONE =
  /^(?:(?:add|new|log) (?:someone|somebody|a person|a contact|a new person|(?:your|my) first (?:person|contact|connection))(?: (?:i|we) (?:met|know|talked to|spoke to))?|(?:i )?(?:met|know) (?:someone|somebody)(?: new)?)$/;

/** the words of a place a student met someone, said without a verb: "the career fair", "class", "online" */
const PLACE =
  /^(?:a |an |the |my )?(?:career fair|class|club|event|conference|hackathon|info session|panel|mixer|dinner|party|internship|coffee chat|alumni (?:event|panel)|campus|office hours|online|linkedin|networking)\b.{0,100}$/;

/** the reply to "Where did you meet X?", read from the words alone (the card it follows is checked by the caller) */
export function isWhereMetAnswer(lower: string): boolean {
  return (
    /^where did (?:we|i) meet\b/.test(lower) ||
    /^(?:at|in|from|through|thru|via|during|after|over|on|while)\s+\S.{0,120}$/.test(lower) ||
    /^(?:we |i )?met\b.{0,120}$/.test(lower) ||
    PLACE.test(lower)
  );
}

/** a statement that is about meeting the person on screen ("we met at the club fair", "I met her at the fair") */
export function isMetStatement(lower: string): boolean {
  return (
    /^where did (?:we|i) meet\b/.test(lower) ||
    /^we met\b.{0,120}$/.test(lower) ||
    /^i met (?:him|her|them)\b.{0,120}$/.test(lower)
  );
}

/**
 * What the student said, as a note about how they met: "at the career fair" is "Met at the career fair", "we met
 * through class" is "Met through class", "Online" is "Met online", a bare "Hartwell club fair" is "Met at Hartwell
 * club fair". The student's own capital letters stay; a pronoun ("him") is never left in.
 */
export function metNote(raw: string): string {
  let s = raw
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/^where did (?:we|i) meet(?: (?:him|her|them))?\s*[?,:-]*\s*/i, '')
    .replace(/^(?:well,?|so,?|um,?|it was|it's)\s+/i, '')
    .replace(/^(?:(?:we|i) )?met\b(?: (?:him|her|them)\b)?\s*/i, '')
    .trim();
  if (!s) return 'Met here';
  s = s.slice(0, 140);
  const lower = s.toLowerCase();
  const prep = lower.match(/^(at|in|through|thru|via|during|after|over|on|while|from)\s/);
  let body: string;
  if (prep) {
    const word = prep[1] === 'thru' || prep[1] === 'from' ? 'through' : prep[1];
    body = `${word} ${s.slice(prep[0].length).trim()}`;
  } else if (/^online\b/.test(lower)) body = `${s.charAt(0).toLowerCase()}${s.slice(1)}`;
  else if (/^linkedin\b/.test(lower)) body = `on ${s}`;
  else if (/^(?:the |a |an |my )?(?:class|lecture|seminar|course)\b/.test(lower))
    body = `in ${s.replace(/^(?:the|a|an) /i, '')}`;
  else body = `at ${s}`;
  return `Met ${body}`;
}

/** words that are an answer, a command or a feeling, never a person's name */
const NOT_A_NAME = new Set([
  'yes',
  'no',
  'ok',
  'okay',
  'sure',
  'maybe',
  'later',
  'skip',
  'cancel',
  'stop',
  'help',
  'undo',
  'hi',
  'hello',
  'hey',
  'hmm',
  'thanks',
  'thank',
  'nothing',
  'never',
  'nevermind',
  'nope',
  'nah',
  'pass',
  'none',
  'today',
  'tomorrow',
]);
const COMMAND_WORD =
  /^(?:add|write|show|find|draft|list|open|who|what|when|where|why|how|can|could|please|send|move|mark|delete|remove|tell|give|make|let|my|the|a|an|i|we|it|this|that)$/i;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const LINKEDIN = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+\/?/i;

export interface NewPerson {
  name: string;
  company?: string;
  email?: string;
  linkedinUrl?: string;
}

/**
 * "Sam Patel", "Sam Patel at Stripe", "sam patel from stripe, sam@stripe.com": the answer to "Who did you meet?".
 * A name alone has to be capitalised; a lower-case one needs its "at Company" so a stray word is never a person.
 */
export function bareNewPerson(raw: string): NewPerson | undefined {
  let rest = raw.trim().replace(/[.]+$/, '');
  if (!rest || rest.length > 90 || /[?:;!]/.test(rest)) return undefined;
  const email = rest.match(EMAIL)?.[0];
  const url = rest.match(LINKEDIN)?.[0];
  for (const x of [email, url]) if (x) rest = rest.replace(x, ' ');
  rest = rest.replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  const at = rest.match(/^(.+?)\s+(?:at|from|@)\s+(.+)$/i);
  const name = (at ? at[1]! : rest).trim();
  const company = at?.[2]?.trim().replace(/[.]+$/, '');
  const words = name.split(' ');
  if (words.length > 4 || words.some((w) => !/^[\p{L}][\p{L}'.-]*$/u.test(w))) return undefined;
  if (COMMAND_WORD.test(words[0]!) || NOT_A_NAME.has(name.toLowerCase())) return undefined;
  if (words.length === 1 && words[0]!.length < 2) return undefined;
  if (!at && !words.every((w) => /^\p{Lu}/u.test(w))) return undefined;
  if (company && (company.split(' ').length > 5 || /^(?:the|a|an)$/i.test(company))) return undefined;
  const proper = name.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());
  return {
    name: proper,
    ...(company ? { company } : {}),
    ...(email ? { email } : {}),
    ...(url ? { linkedinUrl: url.startsWith('http') ? url : `https://${url}` } : {}),
  };
}
