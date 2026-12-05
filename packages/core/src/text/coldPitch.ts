/**
 * Cold pitches: people who write to the student to sell something (an agency, a tool, lead generation, a dev shop,
 * coaching, crypto, a "quick call?" sequence, a LinkedIn sponsored message). Orbit is for the student's own network,
 * so these people are never suggested anywhere: no follow-up, no draft, no Discover card, no warm path, no Send to
 * many pick. They stay findable by name, last.
 *
 * `marketerVerdict` (text/marketer.ts) only ever looked at people the student never wrote to, never put on the
 * pipeline and never answered, and it hid them. A pitcher the student answered with "Thanks, not interested", or one
 * whose LinkedIn chat became a pipeline card, slipped past it and came back as a follow-up. This reads the whole
 * conversation instead, and keeps the guard on who started it and whether there was a real exchange:
 *
 * - never someone the student wrote to first, met, rated as close, tagged, noted or added by hand;
 * - never someone with a real back-and-forth (a reply from the student longer than a brush-off, or three of them);
 * - a pitch needs the words to say it is selling. A sales title, a "15 minutes?", an InMail, a pitch sent right after
 *   the connection was accepted, the same opening sent by other people, or a run of bumps nobody answered only add
 *   weight: on their own, they are what real people do too. A sponsored message, a mailing tool's unsubscribe
 *   header, a discount, a promise of leads or an income opportunity settles it alone.
 *
 * Rule-based and conservative: the costly mistake is setting aside someone real.
 */
import type { ColdPitchMark, Person } from '../types';
import { DECISIVE, PUSHING, SELLING } from './marketer';

export interface PitchMessage {
  /** 'in' from them, 'out' from the student */
  direction: 'in' | 'out';
  /** subject and body as written; only the first few thousand characters are read */
  text: string;
  /** ISO time */
  at: string;
  /** a LinkedIn InMail (Unipile chat content_type `inmail`) */
  inmail?: boolean;
  /** a LinkedIn sponsored message: an ad (Unipile content_type `sponsored`) */
  sponsored?: boolean;
  /** the mail carried a List-Unsubscribe header */
  unsubscribe?: boolean;
}

export interface ColdPitchInput {
  /** every message either way with this person, any channel */
  messages: PitchMessage[];
  title?: string;
  headline?: string;
  /** they met, or the student wrote a note about them */
  met?: boolean;
  /** the student marked them as close or warm: a closeness rating, a tag, notes, a relationship, put on the pipeline by hand */
  warm?: boolean;
  /** when the LinkedIn connection was accepted (ISO) */
  connectedAt?: string;
  /** how many other people sent the same opening message (see `openingKey`) */
  sameOpeningElsewhere?: number;
}

export interface ColdPitchVerdict {
  pitch: boolean;
  /** some signs, not enough: a cheap model check may look, never a rule alone */
  unsure: boolean;
  /** what says so, in plain words, most telling first */
  reasons: string[];
  /** their own words say they are selling something (one sign or more), whether or not that was enough to flag */
  sells?: boolean;
}

const READ = 4000;
const NONE: ColdPitchVerdict = { pitch: false, unsure: false, reasons: [] };

/** Settles it alone, beside the marketer rule's own decisive ones. */
const DECISIVE_MORE: [RegExp, string][] = [
  [
    /\b(be your own boss|work from home opportunit(y|ies)|unlimited (earning|income) potential|residual income|passive income|financial freedom|side hustle|no experience (needed|required)|earn (up to )?\$\s?\d)/i,
    'Offers an income opportunity',
  ],
  [
    /\b(crypto|bitcoin|forex|nft|token (presale|sale)|trading signals|web3 project)\b[^.!?\n]{0,80}\b(invest|returns?|profits?|opportunity|earn|signals|presale|whitelist)\b/i,
    'Pitches crypto or trading',
  ],
];

/**
 * Selling words a real person may use too (a tax associate at a Big Four firm writing to an accounting student): they
 * count toward a pitch only beside another selling sign, each other, or a run of messages nobody answered. Alone they
 * only say the person may be selling (`sells`), which keeps them out of Orbit's nudges and nothing more.
 */
const WEAK_FINANCE = 'Sells financial services';
const WEAK_OWNER = 'Writes as if to a business owner';
const WEAK = new Set([WEAK_FINANCE, WEAK_OWNER]);

/** Says it is selling, beside the marketer rule's list. */
const SELLING_MORE: [RegExp, string][] = [
  [
    /\bi help (\w+ ){0,3}(companies|founders|businesses|brands|teams|startups|agencies|coaches|creators|professionals|executives|clients|leaders|ceos|students|job ?seekers)\b/i,
    'Says who they sell to',
  ],
  [
    /\bscal(e|ing) your (business|company|startup|brand|agency|revenue|sales|outreach|pipeline|team|operations)\b/i,
    'Offers to grow a business',
  ],
  [
    /\b(explore|discuss|exploring|discussing) (some |potential |possible |a |any )?(synerg(y|ies)|partnership|collaboration opportunit(y|ies)|ways we could work together)\b/i,
    'Proposes a partnership',
  ],
  [/\bbook (a|your) (quick )?(demo|call with (me|us|our team))\b/i, 'Asks to book a demo'],
  [
    /\b(our|my) clients?\b[^.!?\n]{0,80}(\b(results?|increase[ds]?|grew|saw|achieved|generated|booked|roi|sav(e|ed|es|ing|ings))\b|\$\s?\d)|\bcase stud(y|ies)\b/i,
    'Cites results for clients',
  ],
  [
    /\b(investment (opportunit(y|ies)|returns)|wealth (management|building|planning)|financial (planning|plan|advis(or|er|ory)|wellness|independence)|retirement (planning|plans?|accounts?)|life insurance|whole life (policy|insurance)|annuit(y|ies)|tax (strateg(y|ies)|savings|credits?|planning|relief|resolution|deductions)|credit (repair|restoration)|business (funding|loans?|line of credit)|merchant (services|cash advance)|working capital|payment processing)\b/i,
    WEAK_FINANCE,
  ],
  [
    /\b(your|ur) (business|company|startup|firm|brand|practice)\b[^.!?\n]{0,80}\b(grow|scale|save|increase|boost|streamline|fund(ing)?|automate|cut|reduce|lower|maximi[sz]e|optimi[sz]e|protect)\b|\bhelp (you|your (team|business|company|family)) (save|cut|reduce|lower|maximi[sz]e|boost|protect) (\w+ ){0,2}(money|costs?|taxes|revenue|profits?|wealth|savings|income)\b/i,
    'Offers to save or make your business money',
  ],
  [/\b(fellow )?business owners?\b|\bowners like you\b/i, WEAK_OWNER],
  [
    /\b(website (re)?design|app development|mvp development|custom software development|hire (dedicated |remote )?developers|staff augmentation|software outsourcing|nearshore|dedicated development team)\b/i,
    'Sells development work',
  ],
  [
    /\b(my|our) (coaching|mentorship|mentoring|accelerator|bootcamp|cohort|program(me)?|masterclass|course|community)\b[^.!?\n]{0,80}\b(spots?|enrol(l|ment)?|join|apply|seats?|price|pricing|investment|sign up|waitlist)\b/i,
    'Sells a program or coaching',
  ],
  [/\b(i|we) (run|own|founded|lead|started) (an? |the |my |our )?(\w+ ){0,2}agency\b/i, 'Runs an agency'],
  [/\b(qualified|warm|b2b) (leads|appointments|meetings)\b|\bleads? (for|to) your\b/i, 'Talks about leads'],
];

/** A follow-up into silence. */
const BUMP =
  /\b(bump(ing)? (this|it|my)|circling back|circle back|just following up|following up on|just checking in|any thoughts|did you (get|have) a chance|did you see my|floating this|top of your inbox|last (attempt|try|note|message|time reaching)|haven'?t heard back|should i close|i'?ll assume|re-?sending|in case (this|it|my message) got (buried|lost))\b/i;

/** Pushing for a meeting, beside the marketer rule's list. */
const PUSHING_MORE: RegExp[] = [
  /\bopen to a (quick |brief |short )?(call|chat|conversation|zoom)\b/i,
  /\bdo you have (10|15|20|30) ?min/i,
  /\b(grab|book) (some )?time (on|in) my calendar\b/i,
  /\bwould you be (open|interested) (to|in) (a |an )?(quick |brief |short )?(call|chat|conversation|meeting|demo|learning more|hearing more)\b/i,
  /\bi(?:'d| would) love to (share|show you|walk you through|tell you) (how|what|more)\b/i,
];

/** Their job is selling or growing someone else's business. */
const SALES_TITLE =
  /\b(sdr|bdr|sales development|business development (rep|representative|manager|executive|associate)|account executive|sales (manager|director|lead|rep|representative|executive|consultant|specialist)|head of sales|vp,? (of )?sales|growth (hacker|marketer|consultant|partner|strategist|expert)|lead gen(eration)?|demand gen(eration)?|appointment setter|outbound (specialist|expert|consultant)|helping (b2b|saas|founders|companies|businesses|brands|coaches|agencies|startups)|(founder|ceo|owner|director|partner)\b[^|,]{0,40}\b(agency|outsourcing|lead gen\w*|marketing studio|dev shop))\b/i;

/** A short "no" or "thanks" from the student is not a conversation. */
const BRUSH_OFF =
  /\b(not interested|no thanks|no, thanks|not (a|the) (good )?fit|not looking|not at this time|not right now|unsubscribe|remove me|please stop|stop messaging|i(?:'?m| am) (just )?a student|we(?:'?re| are) all set|i'?ll pass|pass for now)\b/i;

/**
 * Prospecting: a stranger's first messages that sell without saying so. No "we help", no demo, no discount: a question
 * about the student's "team" or "venture" and a vendor's topic (SEO, payroll, outreach tools, routing a form), asked
 * to hook a reply ("How are you handling product discovery today?", "Worth comparing notes?"). Each sign alone is
 * what real people say too, so they are weighed together (`prospectScore`) and only read for someone the student
 * never wrote to first and has no exchange or tie with (the guards in `coldPitchVerdict`).
 */
const VENDOR_TOPICS: RegExp[] = [
  // marketing and growth
  /\b(seo|ppc|sem|roas|cac|ltv)\b|\bpaid (ads|social|search|media|acquisition|channels?)\b|\bpaid\s*(,|or)\s*(seo|organic|social)\b|\b(seo|organic)\s*(,|or)\s*paid\b|\b(ad|marketing) (spend|budget)\b|\b(marketing|acquisition) channels?\b|\bchannels? back to revenue\b|\battribution\b|\bconversion rates?\b|\bgo[- ]to[- ]market\b|\bgtm\b/i,
  /\brevenue\b|\b(arr|mrr)\b|\bsales (pipeline|team|process|stack|cycle)\b|\bpipeline (generation|growth)\b|\b(building|growing) and scaling\b|\bscal(e|ing) (companies|startups|businesses|teams?|your)\b|\bgrowth (strategy|engine|loops?|channels?)\b/i,
  // back office
  /\bpayroll\b|\bbookkeeping\b|\b(accounting|invoicing|expense management|billing) (software|tools?|platform)\b|\bbenefits administration\b|\bemployer of record\b|\b(compliance|accounts payable|procurement) (process|workflow|tools?)\b/i,
  // sales tooling and data
  /\boutreach (tools?|stack|platform|software|campaigns?)\b|\b(spend|spending|budget) (more )?on (data|tools|outreach|ads|software)\b|\bdata (providers?|vendors?|enrichment|tools)\b|\b(lead|contact) (lists?|data|routing|enrichment|scoring)\b|\bcrm\b|\bintent data\b|\bdeliverability\b|\bsequenc(es|ing) tools?\b/i,
  // inbound forms, and routing what comes in
  /\b(get[- ]discovered|contact|demo|intake|inbound|lead|signup|sign-up) form\b|\bform (fills|submissions|entries)\b/i,
  /\b(form|entry|submission|inquir(y|ies)|leads?|inbound)\b[^.?!\n]{0,80}\brout(ed|es|ing|e)\b|\blead routing\b/i,
  // product and engineering for hire
  /\bproduct discovery\b|\bacross (markets|regions|geographies)\b|\buser research\b|\b(dev|development|engineering|design) (team|partner|capacity|agency)\b|\btech stack\b|\bmvp\b|\bautomat(e|ion|ing) (your|workflows?|processes|operations)\b|\bai (agents?|automation) for\b/i,
  // hiring for them
  /\bgrow(ing)? (your|the) team\b|\b(build|scale|expand)(ing)? (your|the) team\b|\bhir(e|ing) (locally|remotely|offshore|nearshore|abroad|overseas)\b|\b(locally|offshore|nearshore|remote(ly)?) or\b|\bstaffing\b|\btalent (partner|pool|pipeline)\b/i,
  // agencies, demos, operations advice
  /\bdemo\b|\bagenc(y|ies)\b|\bconsult(ing|ancy) (services|firm|partner)\b|\b(keep|keeping) execution moving\b|\boperational (efficiency|bottlenecks?)\b/i,
];

/** Written to the student as a buyer, a founder or a team lead. */
const BUYER_FRAMING =
  /\b(your|ur) (team|company|startup|business|venture|org|organization|brand|agency|firm|product|platform|sales|marketing|pipeline|customers|clients|revenue|growth|hiring|ops|operations|roadmap|stack|channels|funnel)\b|\b(building|launching|starting|running|growing) (your|a) (new )?(venture|company|startup|business)\b|\b(founders?|leaders?|ceos?|operators?) like you\b|\b(teams|companies|startups|businesses) like yours\b|\bas (a|an|the) (founder|ceo|operator|business owner)\b|\b(building|growing) and scaling (companies|startups|businesses)\b/i;

/** A generic opening question meant to get any answer. */
const HOOK_STRONG =
  /\bwould you be (against|opposed to|open to|up for) (taking|having|a) (a )?(quick )?(look|peek|chat|call)\b|\bworth (comparing notes|a (quick )?(look|chat|conversation)|exploring|connecting on)\b|\bcompar(e|ing) notes\b|\bhow are you (currently )?(handling|managing|tackling|approaching|thinking about|dealing with|solving)\b|\bwhat'?s (feeling|been|proving) (the )?hardest\b|\bwhat'?s (your|the) biggest (challenge|bottleneck|headache|priority)\b|\bis (this|that|it) on your radar\b|\bmind if i (share|send|show)\b|\bdoes (this|that|any of this) resonate\b|\bopen to (exploring|seeing|a quick)\b/i;
const HOOK_WEAK =
  /\bcurious\b|\b(was|i'?m|am) wondering (if|whether|how)\b|\bquick question\b|\bhow (do|does) (you|your|it|that|this) (currently |usually |typically )?(get|handle|manage|work|run|track)\b|\bwhat (has|have) helped you\b|\bare you (planning|currently|looking) to\b|\bdo you (currently|already) (use|have|work with)\b|\bhow does it get\b|\bwhen an? \w+ comes in\b/i;

/** Their job is selling, growing or running a company: one more sign, never enough alone. */
const PROSPECT_TITLE =
  /\b(co-?founder|founder|ceo|owner|managing (director|partner)|sales|growth|partnerships?|business development|bd|bdr|sdr|account (executive|manager)|ae|consultant|consulting|agency|revenue|gtm|go[- ]to[- ]market|demand gen|marketing)\b/i;

/** Talk about a job or a school thing: a student asking for a role, a recruiter offering one. Never read as prospecting. */
const JOB_TALK =
  /\b(job|jobs|job openings?|openings?|open (roles?|positions?)|internships?|intern|how (can|do|should) i apply|apply(ing)? (for|to)|referr(al|ed)|refer me|resume|cv|recruit(ing|er|ment)|new grad|summer (role|analyst|associate)|full[- ]time (role|offer))\b/i;
const CASUAL =
  /\b(yo|lol|lmao|haha+|bro|dude|hbu|wyd|sup|how'?s it going|what'?s up|long time)\b|\bis it true\b/i;

export interface ProspectScore {
  score: number;
  /** a vendor topic or the buyer framing is in it (or a seller's title with stock questions asked into silence) */
  aimed: boolean;
  reasons: string[];
}

/**
 * How much a stranger's opening messages read as prospecting. Vendor topics weigh 2 (3 for two or more kinds),
 * writing to the student as a buyer or founder 2, a hook question 1 (2 for the stock ones), a sales or founder title
 * 1, and two or more questions sent with no answer between them 1. Casual words take 2 off; talk about a job or an
 * internship is never read this way. `coldPitchVerdict` flags at `PROSPECT_PITCH` when it is `aimed`.
 */
export function prospectScore(
  inbound: Pick<PitchMessage, 'text'>[],
  opts: { title?: string; headline?: string; unansweredQuestions?: number } = {},
): ProspectScore {
  const texts = inbound.slice(0, 8).map((m) => (m.text ?? '').slice(0, READ));
  const all = texts.join('\n');
  if (!all.trim() || JOB_TALK.test(all)) return { score: 0, aimed: false, reasons: [] };
  const topics = VENDOR_TOPICS.filter((re) => re.test(all)).length;
  const framed = BUYER_FRAMING.test(all);
  const asks = texts.filter((x) => x.includes('?'));
  const strong = asks.some((x) => HOOK_STRONG.test(x));
  const weak = !strong && asks.some((x) => HOOK_WEAK.test(x));
  const titled = PROSPECT_TITLE.test(`${opts.title ?? ''} | ${opts.headline ?? ''}`);
  const repeated = (opts.unansweredQuestions ?? 0) >= 2;
  const reasons: string[] = [];
  let score = 0;
  if (topics) {
    score += topics >= 2 ? 3 : 2;
    reasons.push('Asks about business tools or services');
  }
  if (framed) {
    score += 2;
    reasons.push('Writes to you as a buyer or founder');
  }
  if (strong || weak) {
    score += strong ? 2 : 1;
    reasons.push('Opens with a stock question');
  }
  if (titled) {
    score += 1;
    reasons.push('Works in sales or runs a company');
  }
  if (repeated) {
    score += 1;
    reasons.push('Kept asking with no answer');
  }
  if (CASUAL.test(all)) score -= 2;
  return { score, aimed: topics > 0 || framed || (titled && repeated && strong), reasons };
}

/** A prospecting score at or past this, when `aimed`, flags a pitch; one less keeps them out of nudges only. */
export const PROSPECT_PITCH = 4;

/** Words in a message, for telling a brief reply from a real one. */
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

/**
 * A brief or brush-off reply: up to 15 words, up to 20 that ask nothing back ("Hi John, hope you are doing well, thanks
 * for thinking of me"), or a no that explains itself in up to 40. A longer one, or one that asks them something back
 * ("I'm a student, but how did you get into sales?"), is a conversation.
 */
export function isBriefReply(text: string): boolean {
  const n = words(text);
  const asks = text.includes('?');
  return n <= 15 || (n <= 20 && !asks) || (n <= 40 && BRUSH_OFF.test(text) && !asks);
}

/**
 * The opening of a message, with the greeting, names and numbers taken out, so the same template sent by different
 * people (to the student or to their friends) reads the same. Empty for a message too short to tell.
 */
export function openingKey(text: string): string {
  const body = text
    .toLowerCase()
    .replace(/^\s*(hi|hey|hello|dear|good (morning|afternoon|evening))\b[^\n,!.]{0,40}[,!.\n]/, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[0-9]+/g, '#')
    .replace(/[^a-z#\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return words(body) >= 12 ? body.slice(0, 140) : '';
}

/** Whether this person cold-pitched the student, from the whole conversation and their title. */
export function coldPitchVerdict(inp: ColdPitchInput): ColdPitchVerdict {
  if (inp.warm || inp.met) return NONE;
  const msgs = inp.messages
    .filter((m) => (m.text ?? '').trim() || m.sponsored || m.unsubscribe)
    .sort((a, b) => a.at.localeCompare(b.at));
  const inbound = msgs.filter((m) => m.direction === 'in');
  if (!inbound.length) return NONE;
  // the student started it: someone they reached out to is never a pitcher, whatever they answered
  if (msgs[0]!.direction === 'out') return NONE;
  const outs = msgs.filter((m) => m.direction === 'out');
  // a real back-and-forth: the student wrote more than a brush-off, or kept the conversation going
  if (outs.length >= 3 || outs.some((m) => !isBriefReply(m.text ?? ''))) return NONE;

  const decisive: string[] = [];
  const selling: string[] = [];
  const weak: string[] = [];
  const support: string[] = [];
  const add = (list: string[], why: string) => {
    if (!list.includes(why)) list.push(why);
  };
  if (inbound.some((m) => m.sponsored)) add(decisive, 'A LinkedIn sponsored message');
  if (inbound.some((m) => m.unsubscribe)) add(decisive, 'Sent by a mailing tool');
  let pushing = false;
  for (const m of inbound.slice(0, 8)) {
    const text = (m.text ?? '').slice(0, READ);
    for (const [re, why] of SELLING) if (re.test(text)) add(DECISIVE.includes(why) ? decisive : selling, why);
    for (const [re, why] of DECISIVE_MORE) if (re.test(text)) add(decisive, why);
    for (const [re, why] of SELLING_MORE) if (re.test(text)) add(WEAK.has(why) ? weak : selling, why);
    if (PUSHING.some((re) => re.test(text)) || PUSHING_MORE.some((re) => re.test(text))) pushing = true;
  }
  // "bumping this": a message of theirs after another of theirs, with no answer between
  let bumps = 0;
  for (let i = 1; i < msgs.length; i++)
    if (msgs[i]!.direction === 'in' && msgs[i - 1]!.direction === 'in') bumps++;
  const bumped = inbound.slice(1).some((m) => BUMP.test(m.text ?? ''));
  if (pushing) add(support, 'Pushes for a call');
  if ((bumps >= 1 && bumped) || bumps >= 2) add(support, 'Kept writing with no answer');
  if (SALES_TITLE.test(`${inp.title ?? ''} | ${inp.headline ?? ''}`)) add(support, 'Works in sales');
  if (inbound.some((m) => m.inmail)) add(support, 'Came as an InMail');
  if ((inp.sameOpeningElsewhere ?? 0) >= 2) add(support, 'Sent the same words to other people');
  const unanswered = [
    'Kept writing with no answer',
    'Came as an InMail',
    'Sent the same words to other people',
  ];
  if (selling.length || weak.length >= 2 || support.some((r) => unanswered.includes(r)))
    for (const why of weak) add(selling, why);
  if (
    inp.connectedAt &&
    selling.length &&
    new Date(inbound[0]!.at).getTime() - new Date(inp.connectedAt).getTime() < 2 * 86_400_000 &&
    new Date(inbound[0]!.at).getTime() >= new Date(inp.connectedAt).getTime() - 3_600_000
  )
    add(support, 'Pitched right after connecting');

  // a stranger's opening questions that sell without saying so (`prospectScore`)
  let unansweredQuestions = 0;
  let run = 0;
  for (const m of msgs) {
    if (m.direction === 'out') run = 0;
    else if ((m.text ?? '').includes('?')) unansweredQuestions = Math.max(unansweredQuestions, ++run);
  }
  const prospect = prospectScore(inbound, { title: inp.title, headline: inp.headline, unansweredQuestions });
  const prospecting = prospect.aimed && prospect.score >= PROSPECT_PITCH;
  for (const why of prospecting ? prospect.reasons : []) add(selling, why);

  const pitch =
    prospecting ||
    decisive.length > 0 ||
    selling.length >= 2 ||
    (selling.length === 1 && support.length >= 1) ||
    // no selling words, but every other sign: a sales title, a call pushed, bumps or a template
    (support.includes('Works in sales') &&
      pushing &&
      (support.includes('Kept writing with no answer') ||
        support.includes('Sent the same words to other people')));
  const reasons = [...decisive, ...selling, ...support].slice(0, 4);
  const sells = decisive.length + selling.length + weak.length > 0;
  if (pitch) return { pitch: true, unsure: false, reasons, sells };
  // most of the way there: kept out of nudges and Needs you, never flagged on it
  const leaning = prospect.aimed && prospect.score >= PROSPECT_PITCH - 1;
  const unsure = selling.length === 1 || weak.length > 0 || support.length >= 2 || leaning;
  return {
    pitch: false,
    unsure,
    reasons: unsure
      ? [...new Set([...reasons, ...weak, ...(leaning ? prospect.reasons : [])])].slice(0, 4)
      : [],
    sells: sells || leaning,
  };
}

type Marked = Pick<Person, 'coldPitch'> | null | undefined;

/** Flagged as a cold pitch, by Orbit or by the student. */
export function isColdPitch(p: Marked): boolean {
  return p?.coldPitch?.verdict === 'pitch';
}

/** Never suggested, drafted for or ranked: hidden, or a cold pitch. */
export function keptOutOfSuggestions(p: Pick<Person, 'coldPitch' | 'hiddenAt'> | null | undefined): boolean {
  return !!p && (!!p.hiddenAt || isColdPitch(p));
}

/**
 * Never brought up by Orbit on its own: not in a greeting, "who is waiting on me", a nudge, a pill or the context the
 * chat reads for those. Flagged as a cold pitch, or their messages read as selling even when that was not enough to
 * flag them (`unsure` with a selling sign): leaving someone out of a nudge costs little, raising a pitcher as "waiting
 * on you" costs the student's trust. The student's own word wins either way. They stay findable by name.
 */
export function notVolunteered(
  p: Marked,
  v?: Pick<ColdPitchVerdict, 'pitch' | 'unsure' | 'sells'> | null,
): boolean {
  if (p?.coldPitch?.by === 'student') return p.coldPitch.verdict === 'pitch';
  return isColdPitch(p) || !!v?.pitch || (!!v?.unsure && !!v.sells);
}

/**
 * The mark to store after Orbit read someone again: `undefined` leaves the person as they are. The student's word is
 * final; Orbit's own mark follows the messages (set when they pitch, cleared when a later exchange shows otherwise).
 */
export function nextColdPitchMark(
  current: ColdPitchMark | null | undefined,
  v: ColdPitchVerdict,
  now: Date,
): ColdPitchMark | null | undefined {
  if (current?.by === 'student') return undefined;
  if (v.pitch) {
    if (current?.verdict === 'pitch' && current.reasons?.join('|') === v.reasons.join('|')) return undefined;
    return { verdict: 'pitch', by: 'orbit', reasons: v.reasons, at: now.toISOString() };
  }
  return current ? null : undefined;
}

/** The student's own word on someone: final, kept through every later read. */
export function studentColdPitchMark(pitch: boolean, now: Date): ColdPitchMark {
  return { verdict: pitch ? 'pitch' : 'not', by: 'student', at: now.toISOString() };
}
