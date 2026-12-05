import { type MatchablePerson, rankPerson } from './people-match';

/**
 * Small readings the no-key router uses to tell what a message is NOT: a name, a company, a place. They exist so that a
 * message nothing matched is never taken for a person's name ("who is waiting on me" is not someone called "waiting on
 * me"), a company typed with a slipped letter is offered back as the company it is close to, and a string with no
 * letters in it is never offered as a company to target.
 */

/** Everyday words and the words of Orbit's own asks: a remainder that holds one is a description, not a name. */
const NOT_NAME_WORDS = new Set(
  'closest best strongest nearest waiting wait expecting paths path routes route intros intro introductions introduction warm cold people person everyone anyone someone somebody nobody all any my me mine our the a an in at on for of with from and or to by is are was were do does did know knew met network contacts contact connections friends strangers mentor mentors advisor advisors candidates customers clients faculty collaborators alumni alums pipeline stage stages status drafts draft notes note today tomorrow week month year quiet recent new old latest top first last next more less most least other others rest same here there this that these those it them him her he she they we you i what who which when where why how engineers engineer pms designers recruiters consultants bankers investors founders analysts managers students interns professors researchers'.split(
    ' ',
  ),
);

const CJK = /[぀-ヿ㐀-鿿가-힯]/u;

/**
 * Whether what is left of "find X" or "who is X" could be someone's name: one to four words of letters, none of them
 * an everyday word or the word of a kind of person, and no mix of scripts. Anything else is a request Orbit did not
 * understand, and it says so rather than reporting that nobody has that name.
 */
export function looksLikeName(rest: string): boolean {
  const t = rest.trim();
  if (!t || !/\p{L}/u.test(t)) return false;
  if (CJK.test(t)) return t.length <= 4 && !/[A-Za-z0-9\s]/.test(t);
  if (/[()[\]{}<>*@#$%^&=+|\\/~`"?!;:]/.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length > 4) return false;
  return words.every((w) => {
    const bare = w.toLowerCase().replace(/[.,']/g, '');
    return /^[\p{L}][\p{L}.'-]*$/u.test(w) && !NOT_NAME_WORDS.has(bare);
  });
}

/** The company a message names, cleaned of the brackets, quotes and stars a slip leaves around it. */
export function cleanTarget(raw: string): string {
  return raw
    .replace(/^[\s"'“‘([{*<]+/, '')
    .replace(/[\s"'”’)\]}*>]+$/, '')
    .trim();
}

/** A company or organization name Orbit can look up: letters in it, and nothing that is not part of a name. */
export function usableCompany(name: string): boolean {
  const t = name.trim();
  return /\p{L}/u.test(t) && !/[()[\]{}<>*\\|^$~`]/.test(t) && !CJK.test(t) && t.length <= 60;
}

/** "Datadog and Linear", "Anthropic, Stripe and Ramp": the companies in one message, or one when it names one. */
export function splitCompanies(target: string, known: readonly string[]): string[] {
  const whole = target.trim();
  if (known.some((c) => c.toLowerCase() === whole.toLowerCase())) return [whole];
  const parts = whole
    .split(/\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+|\s*&\s*/i)
    .map(cleanTarget)
    .filter(Boolean);
  if (parts.length < 2 || parts.length > 4) return [whole];
  // each part is a company on its own: a known one, or a short run of capitalized words
  const ok = parts.every(
    (p) =>
      known.some((c) => c.toLowerCase() === p.toLowerCase()) ||
      (usableCompany(p) && /^[A-Z0-9]/.test(p) && p.split(/\s+/).length <= 3),
  );
  return ok ? parts : [whole];
}

/** Edit distance with a swap of two letters counted as one slip ("stirpe" for "stripe"). */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array.from({ length: b.length }, () => 0),
  ]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]!;
}

/**
 * The known company a typed name is a slip of ("strpe" for Stripe), when it is not one itself. Four letters or more, one
 * slipped letter (two for a long name), and never a name that starts another known company.
 */
export function nearCompany(typed: string, known: readonly string[]): string | undefined {
  const t = cleanTarget(typed).toLowerCase();
  if (t.length < 4 || !/^[a-z0-9 .&'-]+$/.test(t)) return undefined;
  if (known.some((c) => c.toLowerCase() === t || c.toLowerCase().startsWith(`${t} `))) return undefined;
  let best: { name: string; d: number } | undefined;
  for (const c of known) {
    // the whole name, and the way it is said for short: "Goldman" for Goldman Sachs, "Bain" for Bain & Company
    for (const k of namesOf(c)) {
      const d = distance(t, k);
      const allowed = k.length >= 8 ? 2 : 1;
      if (d <= allowed && d > 0 && (!best || d < best.d)) best = { name: c, d };
    }
  }
  return best?.name;
}

/** A company's name in lower case, and its first word when that is a name on its own ("goldman sachs": "goldman"). */
function namesOf(company: string): string[] {
  const k = company.toLowerCase();
  const first = k.split(/[\s&,]+/)[0] ?? '';
  return first.length >= 4 && first !== k ? [k, first] : [k];
}

/**
 * The known company a typed name is, said short or whole ("goldman", "bain", "mckinsey" for Goldman Sachs, Bain &
 * Company, McKinsey & Company), or undefined. Several companies starting with the word is no answer here: the company
 * lookup asks which one.
 */
export function aliasOfCompany(typed: string, known: readonly string[]): string | undefined {
  const t = cleanTarget(typed).toLowerCase();
  if (t.length < 3) return undefined;
  const exact = known.find((c) => c.toLowerCase() === t);
  if (exact) return exact;
  const short = known.filter((c) => namesOf(c).includes(t) || c.toLowerCase().startsWith(`${t} `));
  return short.length === 1 ? short[0] : undefined;
}

/** The known company a message names as a whole word (next to Chinese letters too), for the chip that leads the fallback. */
export function companyIn(text: string, known: readonly string[]): string | undefined {
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...known]
    .sort((a, b) => b.length - a.length)
    .find((c) => c.length >= 3 && new RegExp(`(?<![A-Za-z0-9])${esc(c)}(?![A-Za-z0-9])`, 'i').test(text));
}

/**
 * Candidates for "Which Priya?": the name they share. "Priya follow-up" with two Priyas asks about Priya, never about
 * a person called "Priya follow-up".
 */
export function sharedName(typed: string, candidates: readonly MatchablePerson[]): string | undefined {
  const words = typed.split(/[^\p{L}'-]+/u).filter((w) => w.length >= 2);
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const nameWords = (p: MatchablePerson) => fold(p.displayName).split(/[^a-z'-]+/);
  const hit = words.find((w) => {
    const f = fold(w);
    return candidates.length > 0 && candidates.every((p) => nameWords(p).some((n) => n.startsWith(f)));
  });
  if (!hit) return undefined;
  const asName = candidates[0]!.displayName.split(/\s+/).find((n) => fold(n).startsWith(fold(hit)));
  return asName ?? hit;
}

/** Candidates that match by name, not only by the company or title they hold. */
export function byName(typed: string, candidates: readonly MatchablePerson[]): MatchablePerson[] {
  return candidates.filter((p) => rankPerson(p, typed) < 4);
}

/** "who is waiting on me", "who do I owe a reply": the people whose message is unanswered. */
export function asksWhoIsWaiting(lower: string): boolean {
  return (
    // "what is waiting on me", "what's on my plate", "what do I owe": the same list, asked about things
    /^what(?:'s| is| are)? (?:still )?(?:waiting|pending|outstanding) (?:on|for) me(?: today)?$/.test(
      lower,
    ) ||
    /^what(?:'s| is)? on my plate(?: today)?$|^what do i (?:still )?owe(?: people)?$|^what needs me(?: today)?$/.test(
      lower,
    ) ||
    /^(?:who(?:'s| is| are)?|which people|is anyone|does anyone|anyone|how many people(?: are)?|how many)\s*(?:is |are )?(?:waiting|expecting|needs?|needing|wants?)\b.*\b(?:on me|for me|from me|me to|my (?:reply|answer|response)|(?:a |the )?(?:reply|response|answer)|to hear)\b$/.test(
      lower,
    ) ||
    /^who do i owe (?:a |an )?(?:reply|response|answer|message)$/.test(lower) ||
    /^who am i (?:keeping waiting|leaving hanging|ignoring)$/.test(lower) ||
    /^(?:who|which people) (?:is|are) (?:still )?waiting (?:on|for) (?:me|my)\b/.test(lower)
  );
}

/** "who is the closest", "my closest people": the strongest ties, with no list to pick from. */
export function asksClosest(lower: string): boolean {
  return /^(?:who(?:'s| is| are) (?:my |the )?(?:closest|strongest|best)(?: (?:people|ones|contacts|connections|ties|to me))?|(?:(?:show|list|see)(?: me)? )?(?:my |the )?(?:closest|strongest) (?:people|contacts|connections|ties)|who do i know (?:the )?best)$/.test(
    lower,
  );
}

/** "send all my drafts", "send to everyone": sending many at once happens with buttons, one tap each. */
export function asksSendMany(lower: string): boolean {
  return /^(?:send|approve|ship|fire off|blast)\s+(?:out\s+)?(?:(?:all|every|each|the rest)(?: of)?(?: my| the| these| those)?\s*(?:drafts?|messages?|emails?|notes?|them|of them|one)?|everything|to (?:everyone|everybody|all|all of them|all of my people|everyone on (?:the|my) list)|(?:all )?my (?:drafts|messages|emails)(?: at once)?|them all|(?:the )?drafts? (?:to )?(?:all|everyone)|to many)(?:\s+(?:now|at once|in one go|together))?$/.test(
    lower,
  );
}

/**
 * The company a "find people at Goldman Sachs" or "find investors at Sequoia" names, or undefined. Only what could be a
 * company: letters, no bracket or star, and not "my network" or a place in a sentence ("at the moment").
 */
export function organizationIn(text: string, known: readonly string[] = []): string | undefined {
  const m = /\b(?:at|from)\s+(.+?)(?:\s+(?:who|that|in|and|working|doing|for)\b.*)?[?.]*$/i.exec(text.trim());
  const name = m ? cleanTarget(m[1]!) : '';
  if (
    !name ||
    !usableCompany(name) ||
    /^(?:my|the|a|an|this|that|these|those|our|your|least|most|once|all)\b/i.test(name)
  )
    return undefined;
  // typed in lower case it is a company only when it is one the student has people at ("dental clinics" is not)
  const canonical = known.find((c) => c.toLowerCase() === name.toLowerCase());
  if (canonical) return canonical;
  return /^[A-Z0-9]/.test(name) ? name : undefined;
}

/**
 * The glossary line that defines a word ("Superday: a bank's final round..."): its label, the words before the colon,
 * holds the term ("Networking call or coffee chat", "OA (online assessment)", "Req or requisition").
 */
export function glossaryLine(body: string, term: string): string | undefined {
  const t = term.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inLabel = new RegExp(`(?<![a-z0-9])${escaped}s?(?![a-z0-9])`);
  return body
    .split(/(?<=[.?!])\s+/)
    .map((x) => x.trim())
    .find((x) => {
      const colon = x.indexOf(':');
      return colon > 0 && colon <= 60 && inLabel.test(x.slice(0, colon).toLowerCase());
    });
}

/** Whether the glossary defines a word. */
export function definesTerm(body: string, term: string): boolean {
  return !!glossaryLine(body, term);
}

/** The first paragraph's opening sentences, within a few dozen words: the playbook's short version, said in words. */
export function shortVersion(body: string, maxWords = 42, term?: string): string {
  // a glossary line is "Term: what it means." sentence after sentence: a question about one word gets that sentence
  if (term) {
    const found = glossaryLine(body, term);
    if (found)
      return found
        .split(/\s+/)
        .slice(0, maxWords + 8)
        .join(' ');
  }
  const para =
    body
      .split(/\n\s*\n/)
      .find((p) => p.trim())
      ?.trim() ?? body.trim();
  const sentences = para.split(/(?<=[.?!])\s+/);
  let out = '';
  for (const sentence of sentences) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.split(/\s+/).length > maxWords) break;
    out = next;
  }
  return out || `${sentences[0]!.split(/\s+/).slice(0, maxWords).join(' ')}.`;
}

/** The word a question asks the meaning of: "what is a superday" gives "superday", "what does OA mean" gives "OA". */
export function termAsked(text: string): string | undefined {
  const m =
    /^(?:what(?:'s| is| are)|whats|define|what does)\s+(?:an?\s+|the\s+)?(.+?)(?:\s+mean)?\s*\??$/i.exec(
      text.trim(),
    );
  const term = m?.[1]?.trim();
  return term && term.split(/\s+/).length <= 4 ? term : undefined;
}

/**
 * A question about the student's own numbers or settings ("what is my weekly target", "what are my research briefs
 * left"), which the playbook's how-it-works answers never cover.
 */
export const STATE_QUESTION =
  /\b(?:my|mine)\b.*\b(?:targets?|limits?|caps?|left|remaining|settings?|goals?|tone|budget|allowance|count)\b|\bhow many\b.*\b(?:do i have|i have|left)\b/i;
