/**
 * The one rule for a LinkedIn connection note Orbit writes: at most 200 characters, always, on every path.
 *
 * LinkedIn cuts a free account's note at 200 characters (Premium allows 300), so a note Orbit drafts longer than that
 * cannot be sent as it stands. Every place that writes a note (the templates, the model's short version, the chat's
 * edits, a full message that turns out to go as a note, Reset in the editor) passes its text through
 * `fitConnectionNote`. The student may still type a longer note by hand: the editor counts it and the send is refused
 * past `LINKEDIN_NOTE_MAX`.
 *
 * Characters are counted the way LinkedIn and the editor's counter count them: UTF-16 length (`text.length`).
 */

/** LinkedIn's hard cap on a connection note (Premium). Only a note the student typed by hand may run this long. */
export const LINKEDIN_NOTE_MAX = 300;
/** Free accounts are cut at 200 characters: the ceiling for every note Orbit writes, and what the counter shows. */
export const LINKEDIN_NOTE_TARGET = 200;

export interface FittedNote {
  text: string;
  /**
   * What had to go to fit: `nothing`, `extras` (a courtesy closer, the sign-off, a softener, an aside in brackets), or
   * `content` (a sentence or a clause that said something). When content went, the full message belongs in the
   * follow-up for after they accept.
   */
  lost: 'nothing' | 'extras' | 'content';
}

type Role = 'body' | 'ask' | 'closer' | 'signoff';
interface Unit {
  text: string;
  /** what stood before it: a space inside a paragraph, a line break between lines */
  sep: ' ' | '\n';
  role: Role;
}

/** Words a period follows without ending the sentence ("Dr. Chen", "e.g. the", "15 min. call"). */
const ABBREVIATION =
  /(?:^|[\s(])(?:mr|mrs|ms|mx|dr|prof|st|jr|sr|vs|etc|e\.g|i\.e|inc|ltd|co|corp|no|u\.s|a\.m|p\.m|ph\.d|approx|min|mins|hr|hrs|[b-hj-z])\.$/i;

/** The sentences of a note, in order, with what separated them. */
function sentencesOf(text: string): { text: string; sep: ' ' | '\n' }[] {
  const out: { text: string; sep: ' ' | '\n' }[] = [];
  for (const line of text.split(/\s*\n+\s*/)) {
    if (!line.trim()) continue;
    let from = 0;
    let first = true;
    const push = (s: string) => {
      const t = s.trim();
      if (!t) return;
      out.push({ text: t, sep: first ? '\n' : ' ' });
      first = false;
    };
    const end = /[.?!]+["'”’)\]]*\s+/g;
    for (let m = end.exec(line); m; m = end.exec(line)) {
      const stop = m.index + m[0].trimEnd().length;
      if (ABBREVIATION.test(line.slice(from, stop))) continue;
      push(line.slice(from, stop));
      from = m.index + m[0].length;
    }
    push(line.slice(from));
  }
  return out;
}

const GREETING_WORD = /^(?:hi|hey|hello|dear|good (?:morning|afternoon|evening))\b/i;

/** "Hi Robert," at the head of the first sentence, and what is left of that sentence. */
function splitGreeting(first: string): { greeting: string; rest: string } {
  if (!GREETING_WORD.test(first)) return { greeting: '', rest: first };
  const mark = first.slice(0, 48).search(/[,!:]/);
  if (mark >= 0) return { greeting: first.slice(0, mark + 1), rest: first.slice(mark + 1).trim() };
  // "Hi Robert." on its own: the whole sentence is the greeting
  return first.split(/\s+/).length <= 5 ? { greeting: first, rest: '' } : { greeting: '', rest: first };
}

const SIGN_WORD =
  /^(?:thanks so much|thanks again|thank you so much|many thanks|with thanks|best regards|kind regards|warm regards|all the best|talk soon|take care|thank you|thanks|best|cheers|regards|warmly|sincerely|respectfully|gratefully)\b/i;
const NAME_WORDS = /^(?:[-–—~]\s*)?[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){0,2}$/u;

/** "Thanks, Anish", "Best,", "Thank you." with nothing after it. */
function isSignWord(text: string): boolean {
  const m = text.match(SIGN_WORD);
  if (!m) return false;
  const rest = text
    .slice(m[0].length)
    .replace(/^[,!.\s]+/, '')
    .replace(/[.!]+$/, '');
  return !rest || NAME_WORDS.test(rest);
}

/** A bare name under the note: "Anish", "Anish K", "- Anish". */
function isBareName(text: string): boolean {
  return !/[.?!]$/.test(text) && text.split(/\s+/).length <= 3 && NAME_WORDS.test(text);
}

/** Courtesy that carries nothing the reader needs: the first thing to go. Never a question. */
const CLOSERS: RegExp[] = [
  /^(?:(?:it|that)(?:'s| is) )?(?:totally |completely |absolutely |perfectly |entirely )?(?:fine|ok|okay|understandable|understood)(?: (?:if|either|by|with|too)\b.{0,40})?[.!]*$/i,
  /^(?:if not,? )?no (?:worries|pressure|rush|problem|obligation)\b.{0,50}$/i,
  /^if not,? (?:totally fine|that(?:'s| is) fine|all good)\b.{0,30}$/i,
  /^(?:i )?(?:totally |completely |fully )?understand (?:if|that|you|how)\b.{0,70}$/i,
  /^(?:i )?(?:know|realize|appreciate) (?:that )?you(?:'re| are)? (?:very |super |really )?(?:busy|have a lot)\b.{0,60}$/i,
  /^(?:i(?:'m| am) )?happy to (?:work around|fit|chat whenever|talk whenever|keep it)\b.{0,50}$/i,
  /^a few lines here would be\b.{0,40}$/i,
  /^thank(?:s| you)(?: so much| very much| a lot| again)?(?: in advance)?(?: for (?:your |the |any )?(?:time|help|consideration|reading|considering|thoughts)[^.?!]{0,30})?[.!]*$/i,
  /^(?:i(?:'d| would) )?(?:really |greatly |truly )?appreciate (?:it|your time|your help|any|the)\b.{0,50}$/i,
  /^(?:it |that )?would (?:really )?mean a lot\b.{0,30}$/i,
  /^(?:i )?hope (?:you(?:'re| are) (?:doing|well|having|enjoying|staying|keeping)|you had|this (?:finds|message finds|note finds)|all is|your (?:week|day|summer|fall|spring|winter|semester))\b.{0,50}$/i,
  /^(?:i(?:'m| am) )?look(?:ing)? forward to (?:hearing|connecting|chatting|talking|your)\b.{0,40}$/i,
  /^either way,?.{0,60}$/i,
  /^have a (?:great|good|nice|wonderful)\b.{0,30}$/i,
  /^(?:feel free to ignore|no need to (?:reply|respond))\b.{0,40}$/i,
];
const isCloser = (text: string) => !text.includes('?') && CLOSERS.some((re) => re.test(text));

/** A sentence that asks for something without a question mark ("I'd love 15 minutes to hear how you got there."). */
const ASKS =
  /\b(?:would love|'d love|love to|hoping to|hope to|wondering if|open to|could we|can we|would you|could you|\d+ ?min(?:ute)?s?|a (?:quick |short |brief )?(?:call|chat)|grab (?:a )?(?:coffee|time)|connect)\b/i;

/** When the ask could happen, said loosely ("in the next couple of weeks"): the ask stands without it. */
const LOOSE_TIMING: RegExp[] = [
  /,? (?:some ?time )?(?:in|over|within|during) the (?:next|coming) (?:couple(?: of)?|few|two|three|\d) (?:weeks|days|months)/i,
  /,? (?:some ?time )?(?:this|next) (?:week|month)(?: or (?:the )?next)?(?=[?.,]|$)/i,
  /,? (?:at some point|some ?time soon|sometime)(?=[ ?.,]|$)/i,
  /,? when(?:ever)? you (?:have|get) (?:a|the|some) (?:moment|chance|minute|second|time)/i,
  /(?:^|,? )if you (?:have|had) (?:the |any |a )?(?:time|moment|minute)\b,?/i,
  /,? whenever (?:works|is convenient|is easiest|suits)(?: best)?(?: for you)?/i,
  /,? at your convenience/i,
];
/** Words that pad any sentence. */
const PADDING: RegExp[] = [
  /\b(?:really|very|truly|genuinely|super|definitely) (?=\p{L})/iu,
  /\bquick (?=\d|call|chat|question|coffee|zoom)/i,
  /\bjust (?=wanted|reaching|checking|following)/i,
];

/** Where the topic of an ask starts ("... a 15 min call | on how your team decides what to build?"). */
const ASK_TAIL =
  / (?:on|about|regarding|around|to (?:talk|chat|hear|learn|discuss|ask|get|pick|share|tell|walk|go)|so (?:that )?i (?:can|could|may)|and (?:hear|learn|talk|ask)|where|for (?:a few|some|any) (?:questions|advice|thoughts|pointers))\b/gi;
/** What makes the head of a cut ask still an ask. */
const ASK_ANCHOR =
  /\b(?:call|chat|minutes?|mins?|coffee|conversation|talk|connect|speak|zoom|meet|questions?|advice)\b/i;

/** Where a clause starts that the sentence stands without. */
const CLAUSE =
  /\s+[—–-]\s+|[;:]\s+|,\s+(?:and|but|so|which|who|where|because|since|while|though|although|as|after|before|when|plus)\b|,\s+/gi;
/** A word that joins two clauses with no comma before it ("... since high school and I am applying ..."). */
const JOIN = /\s(?:and|but|because|which|where|while|although|though)\s/gi;
/** A head that opens like this waits for the clause after it ("After reading your post, ..."). */
const WAITS_FOR_MORE =
  /^(?:after|before|when|while|since|because|if|as|although|though|given|having|being|once|unless|until)\b/i;
/** Words a cut must not end on. */
const DANGLING =
  /[\s,;:([—–-]+(?:and|or|but|so|to|the|a|an|of|in|on|at|for|with|from|by|about|that|which|who|as|if|is|are|was|were|be|my|your|our|their|his|her|its|this|these|those|i|i'm|i've|i'd|you|we|would|could|can|will|how|what|when|where|why|because|since|while|than|then|into|over|not|also|just|very|really)$/i;

/** Sentence starts that read as well in lower case after "Hi Robert,". Names and "I" keep their capital. */
const LOWER_AFTER_GREETING =
  /^(?:Would|Could|Can|Do|Does|Did|Are|Is|Was|We|My|Your|You|The|A|An|It|It's|Hope|Saw|Just|Really|Curious|Quick|Fellow|Congrats|Congratulations|Thanks|Thank|Loved|Love|Enjoyed|Read|Noticed|Been|Also|Any|Happy|Excited|Wanted|Reaching|Got|As|After|Since|When|While|If|So|Our|Both|This|That|There|Here|What|How|Who|Which|Where|Why|May|Might|Will|Should|Have|Has|Had|One|Some|Most|Many|Still|Currently|Recently|Last|Came|Found|Heard|Looking|Hoping|Trying|Working|Building|Studying|Applying|Writing|Following)\b/;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** A sentence put back together after words came out of it. */
function tidy(text: string, wasCapital: boolean): string {
  let t = text
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.?!;:])/g, '$1')
    .replace(/,([.?!])/g, '$1')
    .replace(/^[,;:\s]+/, '')
    .trim();
  if (wasCapital && t) t = t.charAt(0).toUpperCase() + t.slice(1);
  return t;
}
const isCapital = (s: string) => /^\p{Lu}/u.test(s);

/** The sentence without what follows `at`, ending as it ended before (a question stays a question). */
function headOf(text: string, at: number): string {
  const mark = /[?]["'”’)\]]*$/.test(text) ? '?' : '.';
  return `${text
    .slice(0, at)
    .replace(/[\s,;:([—–-]+$/, '')
    .replace(/[.?!]+$/, '')}${mark}`;
}

/**
 * A sentence cut to `room` characters at the last place it still reads whole: a clause boundary when one is near, else
 * a word, never mid-word, never ending on "and" or "to", never with an ellipsis.
 */
function cutSentence(text: string, room: number): string {
  if (text.length <= room) return text;
  if (room <= 1) return '';
  const mark = /[?]["'”’)\]]*$/.test(text) ? '?' : '.';
  let cut = text.slice(0, room - 1);
  // the cut fell inside a word: back to the space before it
  if (/\S/.test(text.charAt(room - 1))) {
    const space = cut.search(/\s\S*$/);
    if (space > 0) cut = cut.slice(0, space);
    // no space at all (one unbroken run): cut where the room ends, never through half of a character pair
    else if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  }
  // a clause that ends near the cut reads whole: stop there (at a comma, or before "and", "because", "which")
  const joins = [...cut.matchAll(JOIN)].map((m) => m.index);
  const clause = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf('; '), joins.at(-1) ?? -1);
  if (clause > cut.length * 0.5 && !WAITS_FOR_MORE.test(cut)) cut = cut.slice(0, clause);
  for (let before = ''; before !== cut; ) {
    before = cut;
    cut = cut.replace(DANGLING, '').replace(/[\s,;:([—–-]+$/, '');
  }
  cut = cut.replace(/[.?!]+$/, '');
  return cut ? `${cut}${mark}` : '';
}

/**
 * A connection note of at most `max` characters that still reads as a whole note. The greeting, the line that says
 * who the student is (or the tie) and the ask stay; what is needed least goes first: courtesy closers ("Totally fine
 * if not."), the sign-off ("Thanks, Anish": LinkedIn shows the sender's name), softeners ("in the next couple of
 * weeks"), asides in brackets, sentences after the ask, sentences past the first two, the topic on the end of the ask,
 * the second line, then a clause of the first line. Nothing is cut mid-word or mid-sentence and nothing ends with an
 * ellipsis. A note already short enough comes back untouched.
 */
export function fitConnectionNoteParts(text: string, max: number = LINKEDIN_NOTE_TARGET): FittedNote {
  if (text.length <= max) return { text, lost: 'nothing' };
  const sentences = sentencesOf(text.replace(/\r\n?/g, '\n').trim());
  if (!sentences.length) return { text: '', lost: 'content' };
  const { greeting, rest } = splitGreeting(sentences[0]!.text);
  const units: Unit[] = sentences
    .map((s, i) => ({ ...(i === 0 ? { text: rest, sep: ' ' as const } : s), role: 'body' as Role }))
    .filter((u) => u.text);
  // a first sentence that was only the greeting: the next one keeps the line break it had
  if (!rest && units[0]) units[0].sep = sentences[1]?.sep ?? ' ';

  // the sign-off: "Thanks, Anish" or "Thanks," then "Anish", or a bare name, under everything else
  const last = units.length - 1;
  if (last >= 1) {
    if (isSignWord(units[last]!.text)) units[last]!.role = 'signoff';
    else if (isBareName(units[last]!.text) && /[.?!]["'”’)\]]*$|,$/.test(units[last - 1]!.text)) {
      units[last]!.role = 'signoff';
      if (last >= 2 && isSignWord(units[last - 1]!.text)) units[last - 1]!.role = 'signoff';
    }
  }
  for (const u of units) if (u.role === 'body' && isCloser(u.text)) u.role = 'closer';
  const content = units.filter((u) => u.role === 'body');
  const ask =
    [...content].reverse().find((u) => u.text.includes('?')) ??
    [...content].reverse().find((u) => ASKS.test(u.text));
  if (ask) ask.role = 'ask';

  let lost: FittedNote['lost'] = 'nothing';
  const render = (): string => {
    let out = greeting;
    for (const u of units) {
      if (!out) {
        out = u.text;
        continue;
      }
      // a sentence that moves up behind "Hi Robert," reads on from the comma
      const joined =
        out === greeting && u.sep === ' ' && greeting.endsWith(',') && LOWER_AFTER_GREETING.test(u.text)
          ? u.text.charAt(0).toLowerCase() + u.text.slice(1)
          : u.text;
      out += u.sep + joined;
    }
    return out.trim();
  };
  const fits = () => render().length <= max;
  // the ask as written and each shorter way to say it, the longest first (filled in when its topic has to go)
  let askForms: string[] = [];
  const done = (): FittedNote => {
    // room freed by a later cut goes back to the ask: the longest form that fits
    if (ask)
      for (const form of askForms) {
        const short = ask.text;
        ask.text = form;
        if (fits()) break;
        ask.text = short;
      }
    return { text: render(), lost };
  };
  const drop = (u: Unit) => units.splice(units.indexOf(u), 1);
  if (fits()) return done();

  // 1. courtesy closers, the last first
  lost = 'extras';
  for (const u of units.filter((x) => x.role === 'closer').reverse()) {
    drop(u);
    if (fits()) return done();
  }
  // 2. the sign-off
  for (const u of units.filter((x) => x.role === 'signoff')) drop(u);
  if (fits()) return done();
  // 3. loose timing on the ask, then padding anywhere, one at a time
  const without = (u: Unit, re: RegExp): boolean => {
    const next = tidy(u.text.replace(re, ''), isCapital(u.text));
    if (next === u.text || words(next) < 3) return false;
    u.text = next;
    return true;
  };
  if (ask) for (const re of LOOSE_TIMING) if (without(ask, re) && fits()) return done();
  for (const re of PADDING) for (const u of units) if (without(u, re) && fits()) return done();
  // 4. asides in brackets, the last first
  for (const u of [...units].reverse())
    for (let at = u.text.lastIndexOf('('); at >= 0; at = u.text.lastIndexOf('(')) {
      const aside = u.text.slice(at).match(/^\([^()]*\)/);
      if (!aside) break;
      const next = tidy(
        `${u.text.slice(0, at).trimEnd()}${u.text.slice(at + aside[0].length)}`,
        isCapital(u.text),
      );
      if (words(next) < 3) break;
      u.text = next;
      if (fits()) return done();
    }

  // from here on something that said something goes
  lost = 'content';
  const body = () => units.filter((u) => u.role === 'body');
  // 5. what follows the ask, when a line before it says who is writing
  if (ask && units.indexOf(body()[0] ?? ask) < units.indexOf(ask))
    for (const u of units.slice(units.indexOf(ask) + 1).reverse()) {
      drop(u);
      if (fits()) return done();
    }
  // 6. sentences past the first two, the last first: who is writing and one more line stay for now
  for (const u of body().slice(2).reverse()) {
    drop(u);
    if (fits()) return done();
  }
  // 7. the topic on the end of the ask: the longest head that fits, else the shortest that is still an ask
  if (ask) {
    const whole = ask.text;
    const heads = [...whole.matchAll(ASK_TAIL)]
      .map((m) => headOf(whole, m.index))
      .filter((h) => ASK_ANCHOR.test(h) && words(h) >= 4)
      .reverse();
    askForms = [whole, ...heads];
    for (const h of heads) {
      ask.text = h;
      if (fits()) return done();
    }
  }
  // then the second line: the first line stays
  for (const u of body().slice(1).reverse()) {
    drop(u);
    if (fits()) return done();
  }
  // 8. a clause off the end of the first line
  const lead = body()[0];
  if (lead) {
    const whole = lead.text;
    const heads = [...whole.matchAll(CLAUSE)]
      .map((m) => headOf(whole, m.index))
      .filter(
        (h) => words(h) >= 3 && !WAITS_FOR_MORE.test(h) && !DANGLING.test(h.replace(/[.?!]+$/, '')),
      );
    for (const h of heads.reverse()) {
      lead.text = h;
      if (fits()) return done();
    }
    // 9. with an ask to keep, the first line goes; alone, it is cut below
    if (ask) {
      drop(lead);
      if (fits()) return done();
    }
  }
  // 10. one sentence is left and it is still too long: cut it where it still reads whole
  askForms = [];
  const only = units[units.length - 1];
  if (only) {
    const cut = cutSentence(only.text, max - (render().length - only.text.length));
    if (cut) only.text = cut;
    else drop(only);
  }
  if (fits()) return done();
  return { text: cutSentence(render(), max), lost };
}

/** `fitConnectionNoteParts` when only the note is wanted: Orbit's note, at most 200 characters. */
export function fitConnectionNote(text: string, max: number = LINKEDIN_NOTE_TARGET): string {
  return fitConnectionNoteParts(text, max).text;
}
