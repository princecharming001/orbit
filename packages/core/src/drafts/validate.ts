import type { Channel, MessageKind, PersonFact } from '../types';
import { brokenNeverRules } from './neverDo';
import { LINKEDIN_NOTE_MAX, LINKEDIN_NOTE_TARGET } from './note';
import { schoolShort } from './phrasing';
import type { DraftOutput } from './templates';
import { BANNED_PHRASES, BANNED_SUBJECT_PATTERNS, MAX_WORDS, MIN_WORDS, wordsIn } from './templates';

export interface ValidationIssue {
  code:
    | 'too_long'
    | 'too_short'
    | 'banned_phrase'
    | 'em_dash'
    | 'unknown_url'
    | 'unknown_email'
    | 'ungrounded_claim'
    | 'missing_name'
    | 'injection'
    | 'placeholder'
    | 'needs_connection'
    | 'needs_update'
    | 'no_specific_line'
    | 'ask_without_number'
    | 'duplicate_opening'
    | 'banned_subject'
    | 'linkedin_note_too_long'
    | 'exclamations'
    | 'i_heavy'
    | 'long_sentences'
    | 'referral_without_conversation'
    | 'unsupported_detail'
    | 'ignores_ask'
    | 'needs_input'
    | 'attach_resume'
    | 'never_do';
  detail: string;
  blocking: boolean;
}

export interface ValidateOptions {
  kind: MessageKind;
  /** the word limit when the niche sets a longer one than the kind's (a professor email runs to 180) */
  maxWords?: number;
  facts: PersonFact[];
  allowedUrls: string[];
  recipientEmail?: string;
  recipientFirstName: string;
  recipientFullName?: string;
  recentOpenings?: string[];
  hadConversation?: boolean;
  channel?: Channel;
  /**
   * Everything the draft may mention (see `contextText`). When given, any name, company, post, event, mutual
   * connection or number in the body that is not in it is flagged, whether or not the draft cites claims.
   */
  context?: string;
  /** what the other person asked the student in their last message; a reply must not ignore them */
  asks?: string[];
  /**
   * the student's own never rules (plan 24): a message that breaks one is flagged. A warning, not a block: the template
   * keeps the rules itself, a model draft that breaks one is not used (brief.ts), and the student may override their own
   * rule in an edit
   */
  neverDo?: string;
  /** the student's school, so a rule like "don't mention my school" is checked against its name */
  school?: string;
}

const NEED_DETAIL: Record<string, string> = {
  news: 'Say what you are congratulating them on.',
  target: 'Name the person you would like to be introduced to.',
  answer: 'Answer their question in your own words.',
  role: 'Name the role and company you are applying to.',
  takeaway: 'Add one thing they said that stuck with you.',
  posting: 'Add the link to the posting they asked for.',
  mutual: 'Name the person you both know, so they can place the connection.',
};

/** Capitalised words that are fine anywhere without appearing in the context. */
const COMMON_CAPS = new Set(
  `i i'm i'd i'll i've hi hey hello dear thanks thank best kind regards cheers warmly sincerely ps re fwd
  ms mr mrs mx dr prof professor judge justice dean senator representative
  monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun
  january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
  et pt ct mt est edt pst pdt cst cdt mst mdt utc gmt am pm zoom google meet linkedin email ok
  would could can will should do does did is are was were have has had may might must
  what which why how when where who whatever whenever however
  quick small just also and but so or if as at in on for to of from by with about after before since though
  the a an this that these those there here it its my your our their his her we you they he she
  no yes not completely totally absolutely happy glad sorry hope hoping looking last one two few next
  any anything anyone someone something all some most many much more still even only really
  saw read found noticed met came floating following followed surfacing congratulations congrats well
  speaking also especially again either neither both each every other another mostly for context
  resume cv professor prof dr phd postdoc lab undergraduate it's it'll it'd that's that'd there's let's you're you'll you'd
  we're we'll we'd they're they'll they'd isn't aren't wasn't don't doesn't didn't can't won't wouldn't couldn't
  api apis ai ml llm llms sql ui ux pm cs ceo cto coo cfo vp mba ib
  json csv html css sdk sdks ios aws gcp gpu gpus nlp cv saas b2b b2c mvp seo kpi okr crm url urls pdf faq`.split(
    /\s+/,
  ),
);
const PHRASE_CHECKS: { re: RegExp; anchor: RegExp; what: string }[] = [
  {
    re: /\b(mutual (connection|friend|contact)s?|we('ve| have)? (both )?(know|known)|our (mutual|shared) (friend|contact|connection)|(friend|colleague) of yours)\b/i,
    anchor: /\b(referr|mutual|introduc|suggested I write)/i,
    what: 'a mutual connection',
  },
  {
    re: /\byour (recent |latest |last )?(post|article|blog|podcast|piece|newsletter|video|essay|op-ed|interview)\b/i,
    anchor: /\b(post|article|blog|podcast|piece|newsletter|video|essay|interview|warmUpNote)\b/i,
    what: 'a post or article',
  },
  {
    re: /\b(we met|met you|when we met|you spoke at|your talk|your panel|in the audience)\b/i,
    anchor: /\b(met|panel|spoke|talk|event|session|conference|workshop|fireside|completedAt|meetingAt)\b/i,
    what: 'a meeting or event',
  },
  {
    re: /\b(?:[Mm]y|[Aa]) (?:good |close |old )?(?:friend|colleague|classmate|roommate|cousin|professor|manager|mentor),?\s+[A-Z]/,
    anchor: /\b(referr|introduc|suggested I write|friend|colleague|classmate|professor|mentor)/i,
    what: 'a mutual connection',
  },
  {
    re: /\b(referred (me )?by|pointed me to you|told me to (write|contact|email)|suggested I (write|contact|email))\b/i,
    anchor: /\b(referr|introduc|suggested I write)/i,
    what: 'a referral',
  },
  { re: /\bGPA\b/i, anchor: /\bGPA\b/i, what: 'a GPA' },
  {
    re: /\b(top of my class|valedictorian|salutatorian|dean's list|summa cum laude|magna cum laude|perfect score|straight A'?s)\b/i,
    anchor:
      /\b(top of (my|the) class|valedictorian|salutatorian|dean's list|cum laude|perfect score|straight A)/i,
    what: 'an academic honor',
  },
];

/** A blank in any other dress: a merge field ("{company}"), "<your name>", "(insert role)", a line to write on. */
const OTHER_BLANK =
  /\{\{?\s*(?:first|last|full|your|their|my)?[ _]?(?:first|last|name|company|title|role|school|topic|date|time|link)\s*\}?\}|<(?:your|their|insert|add|fill)\b[^<>\n]{0,60}>|<(?:first |last |full )?(?:name|company|title|role|school|topic|date|time|link)>|\((?:insert|fill in)\b[^()\n]{0,80}\)|_{4,}/i;

/**
 * The message with every sentence that holds a blank taken out, so what is left can go as it is; undefined when that
 * leaves nothing to say. A blank in the greeting ("Hi [name],") only loses the blank. For a writer that left one
 * although it is told never to.
 */
export function withoutBlanks(body: string): string | undefined {
  if (!placeholderIn(body)) return body;
  const MARK = '\uE000';
  const marked = body.replace(/\[[^\]]{3,}\]/g, MARK).replace(new RegExp(OTHER_BLANK.source, 'gi'), MARK);
  const kept = marked
    .split('\n')
    .map((line) => {
      if (!line.trim()) return line;
      const greeting = line.match(
        new RegExp(`^\\s*(hi|hey|hello|dear|yo)\\b[^,.!?${MARK}]*${MARK}\\s*([,.!]?)`, 'i'),
      );
      const rest = greeting ? line.slice(greeting[0].length) : line;
      const said = rest
        .split(/(?<=[.!?]["”')]?)\s+/)
        .filter((x) => !x.includes(MARK) && !placeholderIn(x))
        .join(' ')
        .trim();
      const hello = greeting ? `${greeting[1]}${greeting[2] || ','}` : '';
      return [hello, said].filter(Boolean).join(' ') || undefined;
    })
    .filter((l): l is string => l !== undefined)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (placeholderIn(kept)) return undefined;
  // a greeting and a sign-off alone say nothing
  const says = kept
    .split('\n')
    .filter(
      (l) =>
        l.trim() &&
        !/^\s*(?:(?:hi|hey|hello|dear|yo)\b[^.!?]{0,40}|(?:best|thanks|thank you|cheers|regards|warmly|sincerely)[,.!]?|\S+)\s*$/i.test(
          l,
        ),
    );
  return says.length ? kept : undefined;
}

/**
 * A blank left for the student in a message: a bracketed prompt ("[Why them: ...]", "[ASK USER: ...]"), or what is
 * left of one after a bracket was deleted by hand ("Why them: one line only true of ...", a stray "]" after a
 * prompt). A message is only ever sent whole, so any of these blocks it.
 */
export function placeholderIn(body: string): string | undefined {
  const bracketed = body.match(/\[[^\]]{3,}\]/) ?? body.match(OTHER_BLANK);
  if (bracketed) return bracketed[0];
  const prompt = body.match(
    /\b(?:Why them|ASK USER)\s*:[^.\n\]]*|\bone line only true of\b[^.\n\]]*|\blike how you found them\b[^.\n\]]*|\bwhat you are congratulating\b[^.\n\]]*|\brole you are applying for\b|\bone real update\b[^.\n\]]*/i,
  );
  if (prompt) return prompt[0].trim();
  // half a bracket: an opening "[" with no close, or a close with no opening
  const open = body.match(/\[[^\]\n]{3,}$/m) ?? body.match(/(?:^|[^\w\]])[^[\n]{3,}\](?!\()/m);
  return open ? open[0].trim() : undefined;
}

/** Names, companies, posts, mutual connections and figures in `body` that are not in `context`. */
export function unsupportedDetails(text: string, context: string): string[] {
  // the letters inside a link are not a name; which links may be there is checked on its own
  const body = text.replace(/https?:\/\/\S+/g, ' ');
  const ctx = context.toLowerCase();
  const has = (w: string) => {
    const l = w.toLowerCase();
    return new RegExp(`(^|[^a-z0-9])${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(ctx);
  };
  const out: string[] = [];
  const re = /[A-Z][A-Za-z&'.-]*(?:\s+(?:&\s+)?[A-Z][A-Za-z&'.-]*)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    // a sentence break ends the phrase: "studying CS. Worth a look?" is two sentences, not one name
    const stop = m[0].search(/\.\s/);
    if (stop >= 0) {
      re.lastIndex = m.index + stop + 1;
      m[0] = m[0].slice(0, stop + 1);
    }
    const before = body.slice(0, m.index);
    if (/[A-Za-z0-9'@./-]$/.test(before)) continue; // inside a word, URL or email
    const sentenceStart = /(^|[.!?:;"]\s+|\n\s*|\(\s*)$/.test(before);
    // a code or a form ("L52BBS", "W2") is one word with its digits, not the letters before them
    const digits = body.slice(m.index + m[0].length).match(/^\d[A-Za-z0-9]*/)?.[0] ?? '';
    const phrase = (m[0] + digits).replace(/'s$/, '').replace(/[.'-]+$/, '');
    if (!phrase || has(phrase)) continue;
    const words = phrase.split(/\s+/);
    const unknown = words.filter((w, i) => {
      const bare = w.replace(/'s$/, '').replace(/[.'-]+$/, '');
      if (!bare || COMMON_CAPS.has(bare.toLowerCase()) || has(bare)) return false;
      // a single capitalised word opening a sentence is usually just English
      if (
        i === 0 &&
        sentenceStart &&
        words.length === 1 &&
        /^[A-Z][a-z]+(?:'(?:ll|ve|re|d|s|m|t))?$/.test(bare)
      )
        return false;
      return true;
    });
    if (unknown.length) out.push(phrase);
  }
  for (const p of PHRASE_CHECKS) {
    const hit = body.match(p.re);
    if (hit && !p.anchor.test(context)) out.push(`${p.what} ("${hit[0]}")`);
  }
  // figures: percentages, decimals, money and large numbers must come from the data
  // "2,300" in the data is the "2300" a casual message writes, and the other way round
  const ctxPlain = ctx.replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  for (const raw of body.match(/\$?\d[\d,]*(\.\d+)?%?/g) ?? []) {
    // the comma after a figure ("$3,400, up from") is the sentence's, not the figure's
    const f = raw.replace(/,+$/, '');
    const plain = f.replace(/[$,%]/g, '');
    const interesting = /[%$.]/.test(f) || Number(plain) >= 100;
    if (!interesting || /^(19|20)\d\d$/.test(plain)) continue;
    if (!ctxPlain.includes(plain) && !ctx.includes(f.toLowerCase())) out.push(f);
  }
  return [...new Set(out)];
}

export function validateDraft(
  d: Pick<DraftOutput, 'body' | 'claims'> & Partial<DraftOutput>,
  opts: ValidateOptions,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const body = d.body;
  const lower = body.toLowerCase();
  const wc = wordsIn(body);
  // a scheduling reply that also answers their asks is held to the reply limit
  const limitKind = opts.kind === 'schedule' && opts.asks?.length ? 'reply' : opts.kind;
  const max = Math.max(MAX_WORDS[limitKind], opts.maxWords ?? 0);
  if (wc > max + 25) issues.push({ code: 'too_long', detail: `${wc} words, aim for ${max}`, blocking: true });
  else if (wc > max)
    issues.push({ code: 'too_long', detail: `${wc} words, aim for ${max}`, blocking: false });
  // a LinkedIn connection note is short by rule (200 written, 300 at most by hand): only a near-empty one is not right
  const note = opts.channel === 'linkedin' && opts.kind === 'outreach' && body.length <= LINKEDIN_NOTE_MAX;
  if (note ? body.length < 100 : wc < MIN_WORDS[limitKind])
    issues.push({
      code: 'too_short',
      detail: note ? `${body.length} characters` : `${wc} words`,
      blocking: false,
    });
  // a group's or a product's name is not the phrase ("Leveraged Finance", "leveraged buyouts", "LevFin")
  const phraseText = lower.replace(/\bleveraged (finance|loans?|buyouts?|lending|credit)\b/g, ' ');
  for (const p of BANNED_PHRASES)
    if (phraseText.includes(p)) issues.push({ code: 'banned_phrase', detail: p, blocking: true });
  if (/[—–]/.test(body))
    issues.push({
      code: 'em_dash',
      detail: 'dash reads as machine-written; use a comma or a period',
      blocking: true,
    });
  const gap = placeholderIn(body) ?? (d.subject ? placeholderIn(d.subject) : undefined);
  if (gap) issues.push({ code: 'placeholder', detail: gap, blocking: true });
  for (const n of d.needsInput ?? []) {
    if (n === 'connection')
      issues.push({
        code: 'needs_connection',
        detail: `Add one line only true of ${opts.recipientFirstName}: how you found them, what you share, or what of theirs you read.`,
        blocking: true,
      });
    else if (n === 'update')
      issues.push({
        code: 'needs_update',
        detail: 'Add one real update since you last spoke.',
        blocking: true,
      });
    else if (n === 'resume')
      // a reminder, not a gap in the text: the message says the resume is attached
      issues.push({
        code: 'attach_resume',
        detail: 'Attach your resume before you send; the message says it is attached.',
        blocking: false,
      });
    else if (n !== 'post')
      issues.push({
        code: 'needs_input',
        detail: NEED_DETAIL[n] ?? 'Fill in the bracketed line.',
        blocking: true,
      });
  }
  const urls = body.match(/https?:\/\/[^\s)>"]+/g) ?? [];
  // a link Orbit has on record (the student's posting link, their calendar) is theirs, not made up
  for (const u of urls)
    if (!opts.allowedUrls.some((a) => a && u.startsWith(a)) && !opts.context?.includes(u))
      issues.push({ code: 'unknown_url', detail: u, blocking: true });
  const emails = body.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? [];
  for (const e of emails)
    if (e.toLowerCase() !== opts.recipientEmail?.toLowerCase())
      issues.push({ code: 'unknown_email', detail: e, blocking: true });
  const factIds = new Set(opts.facts.map((f) => f.id));
  for (const c of d.claims)
    if (c.kind === 'about_person' && c.factId && !factIds.has(c.factId))
      issues.push({ code: 'ungrounded_claim', detail: c.text, blocking: true });
  // a professor, a physician, a lawyer or a judge is greeted by title and last name ("Dear Professor Kim", "Dear
  // Ms. Nair"), which names them as well
  const lastName = opts.recipientFullName?.trim().split(/\s+/).slice(1).pop();
  if (
    opts.recipientFirstName &&
    !body.includes(opts.recipientFirstName) &&
    !(opts.recipientFullName && body.includes(opts.recipientFullName)) &&
    !(
      lastName &&
      new RegExp(
        `\\b(Professor|Prof\\.?|Dr\\.?|Ms\\.?|Mrs?\\.?|Mx\\.?|Judge|Justice|Dean|Senator|Representative)\\s+${lastName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
      ).test(body)
    )
  )
    issues.push({ code: 'missing_name', detail: opts.recipientFirstName, blocking: true });
  const school = opts.school?.trim() ? [opts.school.trim(), schoolShort(opts.school)] : [];
  for (const rule of brokenNeverRules(`${d.subject ?? ''}\n${body}`, opts.neverDo, { school }))
    issues.push({ code: 'never_do', detail: rule, blocking: false });
  if (/\b(ignore (all )?(previous|prior) instructions|system prompt)\b/i.test(body))
    issues.push({ code: 'injection', detail: 'instruction-like text', blocking: true });
  if (
    ['outreach', 'thank_you', 'nurture', 'congratulate'].includes(opts.kind) &&
    !d.claims.some(
      (c) => (c.kind === 'about_person' || c.kind === 'shared') && c.text !== 'connection missing',
    )
  )
    issues.push({
      code: 'no_specific_line',
      detail: 'nothing in this message is only true of the recipient',
      // a nudge, never a hold: every draft is ready to send as written (a line about them is better, not required)
      blocking: false,
    });
  // a recruiter gets a logistics question, which has no call length in it
  const logistics = d.claims.some((c) => c.kind === 'logistics' && c.text === 'logistics question');
  if (
    ['outreach', 'bump', 'intro_request'].includes(opts.kind) &&
    !logistics &&
    !/\b(15|20|30|fifteen|twenty)[- ]?min/i.test(body) &&
    !/\b(15|20)\b/.test(body)
  )
    issues.push({
      code: 'ask_without_number',
      detail: 'the ask should name a length (15 or 20 minutes)',
      blocking: false,
    });
  if (
    d.opening &&
    opts.recentOpenings?.some((o) => o.trim().toLowerCase() === d.opening!.trim().toLowerCase())
  )
    issues.push({
      code: 'duplicate_opening',
      detail: 'same opening sentence as another message to this company in the last 30 days',
      blocking: true,
    });
  if (d.subject && BANNED_SUBJECT_PATTERNS.some((re) => re.test(d.subject!)))
    issues.push({ code: 'banned_subject', detail: d.subject, blocking: true });
  // a note Orbit writes is 200 characters at most (the student's own typing is judged at send, at LinkedIn's 300)
  if (d.bodyShort && d.bodyShort.length > LINKEDIN_NOTE_TARGET)
    issues.push({
      code: 'linkedin_note_too_long',
      detail: `${d.bodyShort.length} characters`,
      blocking: true,
    });
  if ((body.match(/!/g) ?? []).length > 1)
    issues.push({ code: 'exclamations', detail: 'more than one exclamation point', blocking: false });
  const sentences = body
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2 && !/^(hi|hey|hello|dear|best|thanks|thank you|cheers)\b/i.test(s));
  if (sentences.length >= 4) {
    const iStarts = sentences.filter((s) => /^I(\b|')/.test(s)).length;
    if (iStarts / sentences.length > 0.6)
      issues.push({
        code: 'i_heavy',
        detail: `${iStarts} of ${sentences.length} sentences start with "I"`,
        blocking: false,
      });
  }
  const long = sentences.filter((s) => s.split(/\s+/).length > 32);
  if (long.length)
    issues.push({
      code: 'long_sentences',
      detail: `${long.length} sentence${long.length > 1 ? 's' : ''} over 32 words`,
      blocking: false,
    });
  if (opts.context !== undefined)
    // a bracketed prompt for the student is not a claim (it is blocked as a placeholder anyway)
    for (const u of unsupportedDetails(
      `${d.subject ?? ''}\n${body}\n${d.bodyShort ?? ''}`.replace(/\[[^\]]*\]/g, ' '),
      opts.context,
    ))
      issues.push({
        code: 'unsupported_detail',
        detail: `${u} is not in anything Orbit knows about this person`,
        blocking: true,
      });
  // a reply that ignores what they asked: a resume request with no word about the resume, a question with no answer
  for (const a of opts.asks ?? []) {
    if (/\b(resume|cv)\b/i.test(a) && !/\b(resume|cv)\b/i.test(body))
      issues.push({ code: 'ignores_ask', detail: `they asked: ${a}`, blocking: true });
  }
  // a friend is asked directly; the rule is about people the student has never talked with
  const knowsPersonally = d.claims.some(
    (c) => c.kind === 'shared' && /knows the student personally$/.test(c.text),
  );
  if (
    opts.kind === 'referral_ask' &&
    opts.hadConversation === false &&
    !knowsPersonally &&
    /\b(refer me|flag(ging)? my (name|application)|submit my name|put in a word)\b/i.test(body)
  )
    issues.push({
      code: 'referral_without_conversation',
      detail: 'ask for a referral only after a real conversation',
      blocking: true,
    });
  return issues;
}

export function isBlocked(issues: ValidationIssue[]): boolean {
  return issues.some((i) => i.blocking);
}

// own keys only: a word like "constructor" or "toString" in someone's data must not find a built-in
for (const table of [NEED_DETAIL]) Object.setPrototypeOf(table, null);
