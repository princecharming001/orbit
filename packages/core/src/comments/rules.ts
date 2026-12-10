/**
 * Plan 46: the free rules that judge a post (no model, no network). A post is kept when a person who can hire is
 * telling readers about an early-career role that is still open, in words a reader can answer, and dropped for the
 * reasons the research found: candidates asking for roles, "comment X and I'll send the link" lead-gen, copied spam,
 * career advice, seasons that are over, old or crowded posts, reposts and company pages that only announce.
 *
 * `judgePost` returns the verdict, the score, what the post asks of a reader, and one plain line for the card.
 */
import { COMMENT_CAPS } from './caps';
import type { CommentAsk, CommentCandidate, CommentDrop, CommentVerdict } from './types';

const DAY = 86_400_000;

// ---- ids ---------------------------------------------------------------------------------------------------------

/** LinkedIn's numeric activity id from a post URL or urn, when it names one. */
export function activityIdOf(s: string | undefined | null): string | undefined {
  if (!s) return undefined;
  const m =
    /activity[-:](\d{15,20})/.exec(s) ??
    /urn:li:(?:activity|share|ugcPost):(\d{15,20})/.exec(s) ??
    /-(?:share|ugcPost)-(\d{15,20})-/.exec(s) ??
    /^(\d{16,20})$/.exec(s.trim());
  return m?.[1];
}

/** When a post was made, from its activity id (the top bits are milliseconds since 2010-ish: id >> 22). */
export function postedAtFromActivityId(id: string | undefined): Date | undefined {
  if (!id || !/^\d{15,20}$/.test(id)) return undefined;
  try {
    const ms = Number(BigInt(id) >> 22n);
    return ms > 1_300_000_000_000 && ms < 4_000_000_000_000 ? new Date(ms) : undefined;
  } catch {
    return undefined;
  }
}

/** A short key for a post's words, the same for copied posts: lower case, no links, digits or punctuation. */
export function textKey(text: string): string {
  const t = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ':' + t.length;
}

// ---- words -------------------------------------------------------------------------------------------------------

const HIRING =
  /\b(we(?:'|’)?re|we are|i(?:'|’)?m|i am|is|are|now|currently|officially)\s+(?:actively\s+)?hiring\b|\bnow hiring\b|\bhiring (?:for|a|an|our|interns?|summer|spring|fall|winter|new grads?|students?)\b|\bjoin (?:my|our) team\b|\bopen(?:ing)?s? for\b|\bapplications? (?:are )?(?:now )?open\b|\brecruiting\b|\blooking for (?:\w+\s+){0,3}(?:interns?|co-?ops?|students?|new grads?|analysts?)\b/i;
const EARLY =
  /\b(interns?|internships?|co-?ops?|new[- ]grads?|new graduates?|early[- ]career|entry[- ]level|university (?:recruiting|hiring|talent)|campus (?:recruiting|hiring)|graduate (?:program|scheme|analyst)|summer analysts?|apprentice(?:ship)?s?|class of 20\d\d|undergrad(?:uate)?s?|rotational program)\b/i;
const TEAM_VOICE =
  /\b(my team|our team|join my|my group|my org|on my team|i(?:'|’)?m hiring|i am hiring|i(?:'|’)?m looking for|reporting to me|work with me)\b/i;
const REFER =
  /\b(i can refer|happy to refer|can refer you|referr?al(?:s)? (?:available|possible)|i(?:'|’)?ll refer|will refer)\b/i;
const DM =
  /\b(dm me|message me|send me (?:a )?(?:dm|message|your (?:resume|cv))|reach out to me|email me|ping me|dm (?:your|with)|inbox me)\b/i;
const APPLY =
  /\b(apply (?:at|here|now|below|via|through|on)|link (?:is )?(?:in|below)|link in (?:the )?comments?|application link|apply(?:ing)? (?:at|through) the link|careers? (?:page|site))\b/i;
const COMMENT_ASK =
  /\b(comment (?:below|here|"?interested"?)|drop a comment|let me know in the comments|comment if you)\b/i;
const YEARS_LIVE = /\b(2027|2028)\b/;
const SEASON_LIVE =
  /\b(summer|spring|winter|fall|autumn)\s+(?:of\s+)?(2027|2028)\b|\b(2027|2028)\s+(summer|spring|winter|fall)\b|\bclass of (2027|2028)\b|\bcohort 202[78]\b/i;
const SEASON_DEAD =
  /\b(summer|spring|fall|autumn|winter)\s+(?:of\s+)?(2024|2025|2026)\b|\bclass of (2024|2025|2026)\b/i;

const CANDIDATE =
  /(#?open ?to ?work|\bi(?:'|’)?m (?:currently )?(?:looking|searching|seeking)\b|\bi am (?:currently )?(?:looking|searching|seeking)\b|\bseeking (?:an? )?(?:internship|opportunit|role|position|placement|summer)|\blooking for (?:an? |my )?(?:\w+\s+){0,3}(?:internship|placement|opportunit|role|position|co-?op)\b|\bcalling on my network\b|\bany(?:one)? (?:hiring|know of|have|aware)|\bplease (?:refer|help|share)|\bmy (?:last|first) day\b|\bi (?:just )?(?:got|received|accepted|landed|secured)\b|\bthrilled to (?:announce|share) that i|\bhappy to announce that i)/i;
const BAIT =
  /(topmate|waitlist|\bfollow (?:me|my page|this page)\b|\brepost (?:this|to)\b|♻️|\blpa\b|\bctc\b|\bpackage of\b|\bfree (?:resume|template|course|pdf|guide)\b|\b(?:guide|template|pdf|cheat ?sheet|roadmap|notes|interview questions|list of (?:companies|jobs))\b[^.]{0,40}\b(?:comment|drop|dm)\b|\b(?:comment|drop|dm)\b[^.]{0,40}\b(?:guide|template|pdf|cheat ?sheet|roadmap|interview questions|list of (?:companies|jobs))\b|started hiring yesterday|link in (?:my )?bio|join (?:my|our) (?:telegram|whatsapp|discord) (?:group|channel)|t\.me\/|wa\.me\/|chat\.whatsapp\.com|\b(?:faang|maang)\b|top (?:mncs|companies) (?:are )?hiring|urgent(?:ly)? hiring|\bguaranteed\b|100% placement|registration fee|(?:connect|follow) (?:with )?me (?:so|to) (?:i can|receive|get))/i;
/**
 * "Comment X and I'll send it" and "drop your email below": engagement bait from most authors, kept only when a
 * recruiter or hiring manager names a real early-career role and gives a way to apply (`realAsk`).
 */
const COMMENT_BAIT =
  /comment\s*["'“”‘’]?[\w .+-]{1,24}["'“”‘’]?\s*(?:and|&|to)\s*(?:i(?:'|’)?ll|i will|get|receive)\s*(?:send|dm|share|drop|reach out|message)|(?:comment|drop|share|leave|post)\s+(?:your|ur)\s+(?:e-?mail|mail|email id|id|cv|resume)\b|\bcomment\s*["'“”‘’]?interested["'“”‘’]?/i;
/** A way to apply that a real hiring post gives: a jobs site, a careers page, a job id, or plain words. */
const APPLY_PATH =
  /(greenhouse\.io|lever\.co|myworkdayjobs\.com|ashbyhq\.com|smartrecruiters\.com|icims\.com|jobvite\.com|workable\.com|\bcareers?\.|\bjobs\.|lnkd\.in|\b(?:req(?:uisition)?|job)\s*(?:id|#|number)\s*[:#]?\s*[a-z0-9-]{4,}|\bapply (?:here|at|via|through|now|below|on)\b|application link|link (?:is )?(?:in|below))/i;
/** A recruiting event aimed at students: a fair, an info session, a campus visit, a coffee chat. */
const EVENT =
  /\b(career fair|job fair|info(?:rmation)? sessions?|campus (?:visit|tour|event)|coffee chats?|office hours|recruiting event|meet (?:the|our) team|i(?:'|’)?ll be at|we(?:'|’)?ll be at|see you at|stop by (?:our|the) booth|virtual (?:event|session))\b/i;
const ADVICE =
  /\b(how to (?:land|get|find|crack|ace|build)|tips? (?:for|to|on)|(?:\d+|three|five|seven|ten) (?:tips|ways|mistakes|lessons|things)|hiring (?:season )?starts? in|my (?:advice|journey|story)|lessons? (?:i|from)|here(?:'|’)?s (?:how|what|why)|stop (?:doing|applying)|unpopular opinion)\b/i;

const ROLE_WORDS: [RegExp, string][] = [
  [
    /\b(software|swe|full[- ]?stack|backend|front[- ]?end|mobile|ios|android|platform|infrastructure|devops|security)\b/i,
    'software',
  ],
  [
    /\b(machine learning|ml|ai|applied scientist|research scientist|deep learning|nlp|computer vision|llms?)\b/i,
    'machine learning',
  ],
  [/\bresearch(?:er)?\b/i, 'research'],
  [/\b(data (?:science|scientist|analyst|analytics|engineer)|analytics|business intelligence)\b/i, 'data'],
  [/\b(product (?:management|manager)|\bapm\b)\b/i, 'product'],
  [/\b(design|ux|ui|brand)\b/i, 'design'],
  [/\b(marketing|growth|content|social media|communications|pr)\b/i, 'marketing'],
  [
    /\b(investment banking|banking|equity research|trading|private equity|finance|financial|quant)\b/i,
    'finance',
  ],
  [/\b(consulting|strategy)\b/i, 'consulting'],
  [/\b(sales|business development|account)\b/i, 'sales'],
  [
    /\b(hardware|electrical|mechanical|embedded|firmware|chip|semiconductor|manufacturing|civil)\b/i,
    'engineering',
  ],
  [/\b(operations|supply chain|logistics)\b/i, 'operations'],
  [/\b(policy|nonprofit|public health|legal|paralegal)\b/i, 'policy'],
];
const LEVEL_WORDS: [RegExp, string][] = [
  [/\bco-?ops?\b/i, 'co-op'],
  [/\b(new[- ]grads?|new graduates?|graduate (?:program|scheme))\b/i, 'new grad'],
  [/\bsummer analysts?\b/i, 'summer analyst'],
  [/\b(interns?|internships?)\b/i, 'intern'],
  [/\b(early[- ]career|entry[- ]level)\b/i, 'early-career'],
  [/\bapprentice(?:ship)?s?\b/i, 'apprentice'],
];

/** The author's company and role, read from a headline such as "Engineering Manager at Netflix | Hiring" or "Recruiter @ AWS". */
export function headlineCompany(headline: string | undefined | null): { role?: string; company?: string } {
  if (!headline) return {};
  const first = headline.split(/[|•·]/)[0]!.trim();
  const m =
    /^(.{2,70}?)\s+(?:at|@)\s+(.{2,60}?)(?:\s*[,(&].*)?$/i.exec(first) ??
    /^(.{2,70}?)\s*,\s*(.{2,40})$/.exec(first);
  if (m) {
    const role = m[1]!.trim();
    const company = m[2]!.replace(/[.\s]+$/, '').trim();
    if (company && !/\b(student|seeking|looking|open to)\b/i.test(company)) return { role, company };
  }
  if (/\b(student|seeking|looking for|open to work)\b/i.test(first)) return {};
  const at = /(?:\bat\b|@)\s+([A-Z][\w&.\- ]{1,40})/.exec(headline);
  return at ? { company: at[1]!.trim() } : {};
}

/** A headline of someone who runs hiring: recruiters, campus teams, managers, founders. */
const RECRUITER_HEAD =
  /\b(recruit(?:er|ing|ment)|talent acquisition|talent partner|university (?:relations|recruiting)|campus|early careers?|hiring manager|manager|director|head of|founder|co-?founder|cto|ceo|vp)\b/i;

const HIRER =
  /\b(recruit(?:er|ing|ment)|talent|sourcer|campus|university relations|people|hr|human resources|hiring manager|manager|director|head of|lead|vp|vice president|founder|co-?founder|ceo|cto|coo|chief|principal|staff|senior|sr\.?|engineer|scientist|partner|professor)\b/i;

// ---- the verdict -------------------------------------------------------------------------------------------------

export interface JudgeOptions {
  now: Date;
  /** the student's own slug or name: never comment on their own posts */
  ownSlug?: string;
  ownName?: string;
  /** the student's own words for what to look for (adds to the score when a post matches) */
  focus?: string;
  /** the companies the student wants (their goals): a post by someone there is worth a comment even when no one is hiring */
  targets?: readonly string[];
  /** the roles the student wants: a post by someone doing that work ranks higher */
  roles?: readonly string[];
}

const drop = (
  why: CommentDrop,
  ask: CommentAsk,
  signals: CommentVerdict['signals'] = {},
): CommentVerdict => ({
  keep: false,
  score: 0,
  drop: why,
  ask,
  summary: '',
  signals,
});

export function askOf(text: string): CommentAsk {
  if (REFER.test(text)) return 'refer';
  if (COMMENT_BAIT.test(text)) return 'comment';
  if (DM.test(text)) return 'dm';
  if (APPLY.test(text)) return 'apply';
  if (COMMENT_ASK.test(text)) return 'comment';
  return 'none';
}

const SEASON_WORDS =
  /\b(summer|spring|winter|fall|autumn)\s+(?:of\s+)?(2027|2028)\b|\b(2027|2028)\s+(summer|spring|winter|fall)\b/i;

/** One plain line: what the post is asking for ("Hiring summer 2027 software interns. Asks for a DM with a resume."). */
export function summaryOf(text: string, ask: CommentAsk): string {
  const role = ROLE_WORDS.find(([re]) => re.test(text))?.[1];
  const level = LEVEL_WORDS.find(([re]) => re.test(text))?.[1] ?? 'early-career';
  const sm = SEASON_WORDS.exec(text);
  const season = sm ? (sm[1] ? `${sm[1]!.toLowerCase()} ${sm[2]}` : `${sm[4]!.toLowerCase()} ${sm[3]}`) : '';
  const what = [season, role, level === 'early-career' ? 'early-career roles' : `${level}s`]
    .filter(Boolean)
    .join(' ');
  const hire = `Hiring ${what}`;
  const tail: Record<CommentAsk, string> = {
    dm: 'Asks you to DM your resume.',
    apply: 'Points to an application link.',
    refer: 'Offers to refer you.',
    comment: 'Asks for a comment.',
    none: '',
  };
  if (!HIRING.test(text) && EVENT.test(text))
    return [`Recruiting event for ${level === 'early-career' ? 'students' : `${level}s`}.`, tail[ask]]
      .filter(Boolean)
      .join(' ');
  return [hire + '.', tail[ask]].filter(Boolean).join(' ');
}

function judgeHiring(c: CommentCandidate, o: JudgeOptions): CommentVerdict {
  const text = c.text.replace(/\s+/g, ' ').trim();
  const ask = askOf(text);
  const signals: CommentVerdict['signals'] = {};
  const own = (o.ownSlug && c.author.slug === o.ownSlug) || (o.ownName && c.author.name === o.ownName);
  if (own) return drop('own', ask);
  if (c.isRepost) return drop('repost', ask);
  if (text.length < COMMENT_CAPS.minPostChars) return drop('short', ask);

  const at = c.at ? new Date(c.at) : (postedAtFromActivityId(c.activityId) ?? undefined);
  const ageDays = at ? (o.now.getTime() - at.getTime()) / DAY : undefined;
  if (ageDays !== undefined && ageDays > COMMENT_CAPS.maxPostAgeDays)
    return drop('old', ask, { ageDays: Math.round(ageDays * 10) / 10 });
  if ((c.comments ?? 0) >= COMMENT_CAPS.maxPostComments)
    return drop('crowded', ask, { comments: c.comments ?? 0 });

  // a bare "we're hiring" outranks the bait words only when the bait is not the post's whole point
  if (BAIT.test(text)) return drop('bait', ask);
  const hiring = HIRING.test(text);
  const early = EARLY.test(text);
  const recruiter = !!c.author.headline && RECRUITER_HEAD.test(c.author.headline);
  // a recruiter's fair, info session or coffee chat for students is as good a door as a hiring post
  const event = !hiring && early && recruiter && EVENT.test(text);
  // "comment interested" or "drop your email": only from a recruiter or manager naming a live role with a way in
  const commentAsk = COMMENT_BAIT.test(text);
  if (commentAsk && !(hiring && early && recruiter && (APPLY_PATH.test(text) || SEASON_LIVE.test(text))))
    return drop('bait', ask);
  if (CANDIDATE.test(text) && !/\b(we(?:'|’)?re|we are|my team|our team|i(?:'|’)?m hiring)\b/i.test(text))
    return drop('candidate', ask);
  if (ADVICE.test(text) && !hiring) return drop('advice', ask);
  if (SEASON_DEAD.test(text) && !SEASON_LIVE.test(text) && !YEARS_LIVE.test(text)) return drop('stale', ask);
  if (!hiring && !event) return drop('no_signal', ask);
  if (!early) return drop('not_early_career', ask);
  if (c.author.company && !TEAM_VOICE.test(text) && !DM.test(text) && !REFER.test(text))
    return drop('company_page', ask);

  let score = 30;
  if (hiring) signals.hiring = true;
  signals.early = true;
  if (event) {
    score += 6;
    signals.event = true;
  }
  if (commentAsk) {
    // the author asked for comments: one that says something real stands out among the "interested" replies
    score += 6;
    signals.commentAsk = true;
  }
  if (SEASON_LIVE.test(text)) {
    score += 12;
    signals.season = true;
  } else if (YEARS_LIVE.test(text)) {
    score += 8;
    signals.year = true;
  }
  if (TEAM_VOICE.test(text)) {
    score += 10;
    signals.teamVoice = true;
  }
  if (REFER.test(text)) {
    score += 8;
    signals.refer = true;
  }
  if (ask === 'dm' || ask === 'refer') score += 4;
  const { role, company } = headlineCompany(c.author.headline);
  if (c.author.headline && HIRER.test(c.author.headline)) {
    score += 8;
    signals.hirer = true;
  }
  if (c.author.company) score -= 8;
  if (ageDays !== undefined) {
    if (ageDays < 1) score += 12;
    else if (ageDays < 3) score += 7;
    else if (ageDays < 4.5) score += 2;
    signals.ageDays = Math.round(ageDays * 10) / 10;
  }
  const n = c.comments ?? undefined;
  if (n !== undefined) {
    if (n <= 3) score += 12;
    else if (n <= 10) score += 7;
    else if (n <= 30) score += 2;
    else score -= 6;
    signals.comments = n;
  }
  if (c.reactions !== undefined && c.reactions >= 15) score += 3;
  if (o.focus) {
    const words = o.focus
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length >= 4);
    const hit = words.filter((w) => text.toLowerCase().includes(w));
    if (hit.length) {
      score += Math.min(10, hit.length * 5);
      signals.focus = hit.join(' ');
    }
  }
  score = Math.max(1, Math.min(100, Math.round(score)));
  return {
    keep: true,
    score,
    ask,
    kind: 'hiring',
    summary: summaryOf(text, ask),
    ...(company ? { company } : {}),
    ...(role ? { role } : {}),
    signals,
  };
}

// ---- someone at a company the student wants ---------------------------------------------------------------------

/** A company name as compared: lower case, no punctuation, no "inc" or "the". */
const companyKey = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|the|group|plc|gmbh)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const SUFFIX_WORD =
  /^(inc|llc|ltd|corp|co|company|labs?|technologies|technology|tech|ai|hq|group|io|app|global)$/;

/** The same company: equal names, or one plus words like Inc or Labs ("Stripe Inc"), never "Triumph Motorcycles". */
export function sameCompany(a: string, b: string): boolean {
  const x = companyKey(a);
  const y = companyKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return (
    long.startsWith(`${short} `) &&
    long
      .slice(short.length + 1)
      .split(' ')
      .every((w) => SUFFIX_WORD.test(w))
  );
}

/**
 * Which of the student's target companies a post's author works at: the one the search filtered on, else the first
 * target their headline names ("PM at Stripe", "Recruiter @ Google DeepMind"). A target of two letters never matches.
 */
export function targetOf(c: CommentCandidate, targets: readonly string[] | undefined): string | undefined {
  if (c.viaTarget) return c.viaTarget;
  if (!targets?.length || !c.author.headline) return undefined;
  const head = ` ${companyKey(c.author.headline)} `;
  const named = headlineCompany(c.author.headline).company;
  for (const t of targets) {
    const k = companyKey(t);
    if (k.length < 3) continue;
    if (named) {
      if (sameCompany(named, t)) return t;
      continue;
    }
    if (head.includes(` ${k} `)) return t;
  }
  return undefined;
}

/** Someone telling the world they want a job: never a post to comment on, whoever writes it. */
const OPEN_TO_WORK =
  /(#?open ?to ?work|\blooking (?:for|to connect with people (?:in|who)) [^.]{0,40}internships?\b|\bi(?:'|’)?m (?:currently )?(?:looking|searching|seeking) (?:for )?(?:a |an |my )?(?:new )?(?:role|job|position|opportunit|internship)|\bcalling on my network\b|\bplease (?:refer|help me)|\bmy (?:last|final) day\b|\blaid off\b)/i;
const SHIPPED =
  /\b((?:we|i|our team|my team|team) (?:just |finally |recently )?(?:launched|shipped|released|built|rolled out|open[- ]sourced)|just (?:launched|shipped|released)|(?:is|are) now (?:live|available)|went live|introducing|excited to (?:launch|announce|introduce)|we(?:'|’)re launching)\b/i;
const EVENTISH =
  /\b(event|conference|summit|talk|panel|keynote|webinar|meetup|hackathon|workshop|demo day|offsite)\b/i;
const NEW_ROLE =
  /\b(joined|joining|new role|new position|started (?:a |my )?(?:new )?(?:role|position|job)|first (?:day|week|month) at|promoted)\b/i;
const LESSONS =
  /\b(learned|learnings|lessons?|reflect(?:ing|ion)?|looking back|takeaways?|(?:one|two|three|\d+) years? (?:at|on|in))\b/i;

/** One plain line for an insider's post: who they are and what it is about ("PM at Stripe, on a launch."). */
export function insiderSummary(text: string, role: string | undefined, target: string): string {
  const who = role ? `${role} at ${target}` : `Works at ${target}`;
  const about = SHIPPED.test(text)
    ? 'on something their team shipped'
    : EVENTISH.test(text)
      ? 'on an event'
      : NEW_ROLE.test(text)
        ? 'on starting a new role'
        : LESSONS.test(text)
          ? "on what they've learned"
          : 'on their work';
  return `${who}, ${about}.`;
}

/**
 * Plan 46 v2: a post by someone at a company the student wants, about their work (a launch, their team, an event, what
 * they learned, a new role). Kept even when nobody is hiring: a thoughtful comment there is how a student gets known
 * before they ask. Dropped for the same reasons as any post (own, repost, old, crowded, bait), for company pages, and
 * for anyone asking for a job.
 */
function judgeInsider(c: CommentCandidate, o: JudgeOptions, target: string): CommentVerdict {
  const text = c.text.replace(/\s+/g, ' ').trim();
  const ask = askOf(text);
  const signals: CommentVerdict['signals'] = { target };
  if (c.author.company) return drop('company_page', ask, signals);
  if (!c.author.name?.trim()) return drop('no_author', ask, signals);
  if (!looksEnglish(text)) return drop('not_english', ask, signals);
  // LinkedIn's company filter is loose: the headline must not put them somewhere else, or call them a student
  const there = worksAt(c.author.headline, target);
  if (there === 'elsewhere') return drop('not_there', ask, signals);
  if (text.length < COMMENT_CAPS.minInsiderChars) return drop('short', ask, signals);
  if (OPEN_TO_WORK.test(text)) return drop('candidate', ask, signals);
  if (BAIT.test(text) || COMMENT_BAIT.test(text)) return drop('bait', ask, signals);
  const at = c.at ? new Date(c.at) : (postedAtFromActivityId(c.activityId) ?? undefined);
  const ageDays = at ? (o.now.getTime() - at.getTime()) / DAY : undefined;
  let score = 34 + 14;
  if (there === 'unsure') score -= 8;
  const fit = roleFit(c.author.headline, o.roles);
  if (fit === 'same') {
    score += 8;
    signals.roleFit = true;
  } else if (fit === 'far') score -= 8;
  if (SHIPPED.test(text)) {
    score += 6;
    signals.shipped = true;
  }
  if (TEAM_VOICE.test(text) || /\b(our team|my team|we)\b/i.test(text)) {
    score += 4;
    signals.teamVoice = true;
  }
  if (EARLY.test(text)) {
    score += 6;
    signals.early = true;
  }
  if (text.includes('?')) score += 2;
  if (text.length >= 200 && text.length <= 1600) score += 4;
  if (ageDays !== undefined) {
    if (ageDays < 1) score += 10;
    else if (ageDays < 3) score += 6;
    else if (ageDays < 4.5) score += 2;
    signals.ageDays = Math.round(ageDays * 10) / 10;
  }
  const n = c.comments ?? undefined;
  if (n !== undefined) {
    if (n <= 3) score += 10;
    else if (n <= 10) score += 6;
    else if (n <= 30) score += 2;
    else score -= 6;
    signals.comments = n;
  }
  if (c.reactions !== undefined && c.reactions >= 15) score += 3;
  if (o.focus) {
    const words = o.focus
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length >= 4 && !companyKey(target).includes(w));
    const hit = words.filter((w) => text.toLowerCase().includes(w));
    if (hit.length) {
      score += Math.min(8, hit.length * 4);
      signals.focus = hit.join(' ');
    }
  }
  const { role } = headlineCompany(c.author.headline);
  score = Math.max(1, Math.min(96, Math.round(score)));
  return {
    keep: true,
    score,
    ask,
    kind: 'insider',
    summary: insiderSummary(text, role, target),
    company: target,
    ...(role ? { role } : {}),
    signals,
  };
}

/** Enough of the commonest English words to read as English: a comment is written in English. */
export function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z\u00c0-\u024f']+/g) ?? [];
  if (words.length < 8) return true;
  const common = new Set(
    'the a an and or to of in on for with is are was were it this that we i my our you your at as be have has from by about'.split(
      ' ',
    ),
  );
  const hits = words.filter((w) => common.has(w)).length;
  return hits / words.length >= 0.12;
}

/**
 * Whether a headline puts its author at the target: `there` when it names the target, `elsewhere` when it names another
 * company or calls them a student or a job seeker, `unsure` when it names no company (many headlines don't).
 */
export function worksAt(headline: string | undefined, target: string): 'there' | 'elsewhere' | 'unsure' {
  if (!headline?.trim()) return 'unsure';
  const k = companyKey(target);
  const named = headlineCompany(headline).company;
  if (named) {
    if (sameCompany(named, target)) return 'there';
  } else if (` ${companyKey(headline)} `.includes(` ${k} `)) return 'there';
  if (
    /\b(student|undergrad|graduate of|aspiring|seeking|looking for|open to work|intern(?:ship)? at)\b/i.test(
      headline,
    )
  )
    return 'elsewhere';
  if (named && !` ${companyKey(headline)} `.includes(` ${k} `)) return 'elsewhere';
  return 'unsure';
}

const FAR_ROLES =
  /\b(account executive|sales|business development|bdr|sdr|partner(?:ships)?|alliances|channel|copywriter|warehouse|associate|customer success|account manager|marketing)\b/i;

/** How close the author's work is to what the student wants: the same kind, far from it (sales for a PM), or neither. */
export function roleFit(
  headline: string | undefined,
  roles: readonly string[] | undefined,
): 'same' | 'far' | 'other' {
  if (!headline) return 'other';
  const want = roleWord(roles ?? []);
  const theirs = roleWord([headline]);
  if (want && theirs === want) return 'same';
  if (FAR_ROLES.test(headline) && !(want && FAR_ROLES.test(want))) return 'far';
  return 'other';
}

/** Drops that an insider's post gets past: it need not hire, be early-career, or skip advice and news. */
const INSIDER_OK: readonly CommentDrop[] = [
  'no_signal',
  'not_early_career',
  'advice',
  'candidate',
  'stale',
  'company_page',
];

/**
 * The verdict on one post. Someone hiring for early-career roles is judged as before (and ranks higher at a target
 * company); a post that is not that but comes from someone at a target company is judged as an insider's post.
 */
export function judgePost(c: CommentCandidate, o: JudgeOptions): CommentVerdict {
  // a post with no name on it is a group or a job list: nobody to get known by
  if (!c.author.name?.trim()) return drop('no_author', askOf(c.text), {});
  const target = targetOf(c, o.targets);
  const h = judgeHiring(c, o);
  if (h.keep) {
    if (!target) return h;
    return {
      ...h,
      score: Math.min(100, h.score + 15),
      company: target,
      signals: { ...h.signals, target },
    };
  }
  if (target && h.drop && INSIDER_OK.includes(h.drop)) return judgeInsider(c, o, target);
  return h;
}

/**
 * LinkedIn's search sometimes gives a post's opening twice: the cut preview, then the whole text from its start
 * ("I've joined Stripe as... atI've joined Stripe as..."). This keeps the whole text once.
 */
export function cleanPostText(text: string): string {
  const t = text.trim();
  const head = t.slice(0, 24);
  if (head.length < 24) return t;
  const at = t.indexOf(head, 24);
  if (at > 0 && t.slice(at).startsWith(t.slice(0, Math.min(at, 200)))) return t.slice(at);
  return t;
}

/** Posts whose words are the same under different authors are copied spam: the keys that appear under 2 or more. */
export function spamKeys(posts: { text: string; authorId?: string; authorName?: string }[]): Set<string> {
  const by = new Map<string, Set<string>>();
  for (const p of posts) {
    const k = textKey(p.text);
    const who = p.authorId ?? p.authorName ?? '';
    const set = by.get(k) ?? new Set<string>();
    set.add(who);
    by.set(k, set);
  }
  const out = new Set<string>();
  for (const [k, who] of by) if (who.size >= 2) out.add(k);
  return out;
}

/** The searches Orbit runs, newest wording first. The student's own focus line is added to the front when they have one. */
export const COMMENT_SEARCHES = [
  `"we're hiring" intern "summer 2027"`,
  `hiring "summer 2027" internship "DM me"`,
  `"my team" hiring interns 2027`,
  `"I can refer" internship 2027`,
  `hiring new grad "class of 2027" "my team"`,
  `"spring 2027" OR "winter 2027" co-op hiring`,
  `"university recruiting" 2027 hiring`,
  `"link in comments" internship 2027 hiring`,
  `"fall 2027" internship hiring`,
  `"now hiring" "early career" 2027`,
  `"career fair" OR "info session" internship 2027 recruiter`,
  `"comment" "interested" internship 2027 "apply"`,
] as const;

/**
 * The searches for one look: the student's focus first, then the built-in ones from `start`, wrapping round. A focus of
 * several entries ("data science, New York, Stripe") gives one entry to each look in turn: LinkedIn reads every word of
 * a search as required, so all of them at once would find almost nothing.
 */
export function searchesFor(
  look: number,
  focus: string | undefined,
  n: number = COMMENT_CAPS.searchesPerLook,
): string[] {
  const out: string[] = [];
  const entries = (focus ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const f = entries.length ? entries[Math.abs(look) % entries.length]! : '';
  if (f) out.push(`hiring intern 2027 ${f}`.slice(0, 120));
  for (let i = 0; out.length < n && i < COMMENT_SEARCHES.length; i++)
    out.push(COMMENT_SEARCHES[(look * n + i) % COMMENT_SEARCHES.length]!);
  return out.slice(0, n);
}

// ---- the searches, v2 ---------------------------------------------------------------------------------------------

/**
 * One search a look runs. `authorCompany` holds LinkedIn company ids and `target` the company they stand for (set only
 * then: a post that merely names a company is not by someone there).
 */
export interface CommentSearch {
  keywords: string;
  authorCompany?: string[];
  authorKeywords?: string;
  target?: string;
  /** what the search is for, kept with each post it finds */
  label: string;
}

/** "University of California, Berkeley" is Berkeley, "Stanford University" Stanford: the words alumni use. */
export function schoolWord(school: string | undefined | null): string | undefined {
  const t = (school ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  const after = t.includes(',') ? t.split(',').pop()!.trim() : t;
  const w = after
    .replace(/\b(the|university|college|institute|school)\b( of)?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return w.length >= 3 ? w : after;
}

/** The word for a role a student named, as people at a company write it in their posts. */
function roleWord(roles: readonly string[]): string | undefined {
  for (const r of roles) {
    const t = r.toLowerCase();
    if (/\b(pm|apm|product)\b/.test(t)) return 'product';
    if (/\b(data|analytics|analyst)\b/.test(t)) return 'data';
    if (/\b(machine learning|ml|ai)\b/.test(t)) return 'AI';
    if (/\b(software|swe|engineer|developer|backend|frontend)\b/.test(t)) return 'engineering';
    if (/\b(design|ux|ui)\b/.test(t)) return 'design';
    if (/\b(research)\b/.test(t)) return 'research';
    if (/\b(marketing|growth)\b/.test(t)) return 'marketing';
    if (/\b(finance|banking|investment)\b/.test(t)) return 'finance';
    if (/\b(consult|strategy)\b/.test(t)) return 'strategy';
  }
  return undefined;
}

const WORK_WORDS = 'team OR launched OR shipped OR building OR learned';
const EARLY_WORDS = 'intern OR interns OR internship OR "new grad" OR "early career"';

/**
 * The searches for one look (plan 46 v2). The student's target companies first, one company per search and a new one
 * each look: what people there say about their work, then whether their teams take interns. Then the student's
 * school (alumni talking about internships and their teams), then one of the built-in hiring searches with their role.
 * A company LinkedIn gave no id for is searched by its name in the words instead.
 */
export function planSearches(o: {
  look: number;
  companies: readonly { name: string; id?: string }[];
  school?: string | null;
  roles?: readonly string[];
  focus?: string;
  n?: number;
}): CommentSearch[] {
  const n = o.n ?? COMMENT_CAPS.searchesPerLook;
  const out: CommentSearch[] = [];
  const role = roleWord([...(o.roles ?? []), ...(o.focus ?? '').split(',')]);
  const work = role ? `${role} OR ${WORK_WORDS}` : WORK_WORDS;
  const cos = o.companies.filter((c) => c.name.trim());
  const at = (i: number) => cos[(Math.abs(o.look) * 2 + i) % cos.length]!;
  const byCompany = (c: { name: string; id?: string }, words: string, label: string): CommentSearch =>
    c.id
      ? { keywords: words, authorCompany: [c.id], target: c.name, label }
      : { keywords: `"${c.name}" ${words.split(' OR ')[0]}`, label };
  if (cos.length) {
    out.push(byCompany(at(0), work, 'insider'));
    out.push(byCompany(cos.length > 1 ? at(1) : at(0), EARLY_WORDS, 'insider_early'));
  }
  const school = schoolWord(o.school);
  if (school && out.length < n)
    out.push({
      keywords: 'intern OR internship OR hiring OR "my team"',
      authorKeywords: school,
      label: 'alumni',
    });
  for (const q of searchesFor(o.look, o.focus, n)) {
    if (out.length >= n) break;
    out.push({ keywords: q, label: 'hiring' });
  }
  return out.slice(0, n);
}
