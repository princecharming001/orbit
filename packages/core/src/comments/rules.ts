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
  /(comment\s*["'“”‘’]?[\w .+-]{1,24}["'“”‘’]?\s*(?:and|&|to)\s*(?:i(?:'|’)?ll|i will|get|receive)\s*(?:send|dm|share|drop)|comment (?:your|ur) (?:email|id|mail)|topmate|waitlist|\bfollow (?:me|my page|this page)\b|\brepost (?:this|to)\b|\blpa\b|\bctc\b|\bpackage of\b|\bfree (?:resume|template|course|pdf|guide)\b|started hiring yesterday|link in (?:my )?bio|join (?:my|our) (?:telegram|whatsapp|discord) (?:group|channel)|t\.me\/|wa\.me\/|chat\.whatsapp\.com)/i;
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
  return [hire + '.', tail[ask]].filter(Boolean).join(' ');
}

export function judgePost(c: CommentCandidate, o: JudgeOptions): CommentVerdict {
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
  if (CANDIDATE.test(text) && !/\b(we(?:'|’)?re|we are|my team|our team|i(?:'|’)?m hiring)\b/i.test(text))
    return drop('candidate', ask);
  if (ADVICE.test(text) && !hiring) return drop('advice', ask);
  if (SEASON_DEAD.test(text) && !SEASON_LIVE.test(text) && !YEARS_LIVE.test(text)) return drop('stale', ask);
  if (!hiring) return drop('no_signal', ask);
  if (!early) return drop('not_early_career', ask);
  if (c.author.company && !TEAM_VOICE.test(text) && !DM.test(text) && !REFER.test(text))
    return drop('company_page', ask);

  let score = 30;
  signals.hiring = true;
  signals.early = true;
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
    summary: summaryOf(text, ask),
    ...(company ? { company } : {}),
    ...(role ? { role } : {}),
    signals,
  };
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
