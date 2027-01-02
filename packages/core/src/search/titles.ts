/**
 * Job titles for network search (plan 32 §5.1): the families a title belongs to and the seniority it sits at, from
 * one normal form. Built on recommend/title.ts (`normalizeTitle`, `titleLevel`, `titleStatus`), which already writes
 * out abbreviations ("SWE", "PM", "VP") and knows ladder steps.
 *
 * Families are broad on purpose ("investing" covers a GP, an LP, an angel and a VC associate); a query narrows with
 * the title words the student used. A title can be in several families ("Founding Engineer" is founder and
 * engineering). Nothing here is a guess about the person: a title no rule reads gives no family, and the search says
 * so instead of treating it as a no.
 */
import { normalizeTitle, titleLevel, titleStatus } from '../recommend/title';
import { remembered } from '../util/memo';
import { FIELDS } from './fields';

export const TITLE_FAMILIES = [
  'founder',
  'executive',
  'engineering',
  'data_ml',
  'research',
  'product',
  'design',
  'sales',
  'marketing',
  'growth',
  'operations',
  'finance',
  'investing',
  'consulting',
  'banking',
  'legal',
  'people_recruiting',
  'customer',
  'education_academia',
  'healthcare',
  'student',
  'creator',
  'policy_government',
  'media',
  'life_sciences',
  'real_estate',
  'military',
] as const;
export type TitleFamily = (typeof TITLE_FAMILIES)[number];

export const SENIORITIES = [
  'intern',
  'student',
  'entry',
  'mid',
  'senior',
  'staff_lead',
  'manager',
  'director_head',
  'vp',
  'c_level',
] as const;
export type SearchSeniority = (typeof SENIORITIES)[number];

export const SENIORITY_RANK: Record<SearchSeniority, number> = {
  intern: 0,
  student: 0,
  entry: 1,
  mid: 2,
  senior: 3,
  staff_lead: 4,
  manager: 4,
  director_head: 5,
  vp: 6,
  c_level: 7,
};

/**
 * Whole-word patterns over the normalized title (abbreviations already written out), per family. A pattern here is a
 * job said as a job: "Recruiter", "Product Manager", "Designer". A word that only names the field ("people",
 * "product", "design") is in FIELD_WORDS below, where it counts when the title is that word and little else.
 */
const FAMILY_PATTERNS: [TitleFamily, RegExp][] = [
  [
    'founder',
    /\b(founder|co founder|cofounder|founding (ceo|cto|coo|partner)|stealth startup|stealth mode|owner of|fundador|fundadora|grunder|grunderin|fondateur|fondatrice|fondatore|fondatrice|oprichter|zalozyciel|kurucu)\b|创始人|創業者|創辦人|창업자/,
  ],
  [
    'executive',
    /\b(chief \w+ officer|chief of staff|president|general manager|managing director|executive director|ceo|cto|coo|cfo)\b/,
  ],
  [
    'engineering',
    /\b(ingeniero|ingeniera|ingenieur|ingenieurin|ingenieure|engenheiro|engenheira|ingegnere|desarrollador|entwickler|developpeur|engineer|engineers|engineering|developer|programmer|software development|fullstack|full stack|frontend|front end|backend|back end|devops|sre|site reliability|web developer|coder|mle|mts|member of (?:the )?technical staff)\b/,
  ],
  [
    'data_ml',
    /\b(data scientist|data science|data engineer|data analyst|data analytics|statistician|applied scientist|quant|quantitative (researcher|analyst|trader|developer)|mle|(machine learning|ml|ai|deep learning|nlp|computer vision|llm) (engineer|researcher|scientist|research|engineering|lead|architect|developer|intern)|analytics (engineer|manager|lead|analyst))\b/,
  ],
  [
    'research',
    /\b(researcher|(?<!data )scientist|phd|postdoc|post doctoral|professor|research (assistant|associate|engineer|fellow|scientist|intern|lead|analyst|scholar|staff|director|manager)|ra)\b/,
  ],
  [
    'product',
    /\b(product manager|product management|product lead|head of product|product owner|associate product manager|technical program manager|program manager|director of product|vice president of product|vice president product|chief product officer|cpo|group product manager|product director)\b/,
  ],
  [
    'design',
    /\b(designer|ux|ui|user research|user researcher|creative director|art director|illustrator|(product|graphic|visual|interaction|web|motion|brand|ux|ui|experience|service|industrial|game) design|head of design|design (lead|director|manager|partner|intern)|chief design officer)\b/,
  ],
  [
    'sales',
    /\b(sales|account executive|account manager|business development|sdr|bdr|solutions consultant|revenue operations)\b/,
  ],
  [
    'marketing',
    /\b(marketing|marketer|public relations|seo|demand gen|cmo|social media (manager|strategist|lead|marketing|coordinator)|content (marketing|strategist|strategy|manager|lead|writer)|communications (manager|director|lead|specialist|officer|associate)|brand (manager|strategist|strategy|marketing|director|lead)|pr (manager|specialist|director))\b/,
  ],
  [
    'growth',
    /\b(head of growth|growth (lead|manager|marketer|marketing|engineer|hacker|strategist|director|associate|analyst|intern|operations|product manager)|vice president of growth|vice president growth|user acquisition|lifecycle (marketing|manager)|retention (marketing|manager))\b/,
  ],
  [
    'operations',
    /\b(operations (manager|lead|associate|analyst|director|specialist|coordinator|intern)|head of operations|director of operations|vice president of operations|chief operating officer|coo|bizops|business operations|strategy & operations|strategy and operations|supply chain|logistics|procurement|program coordinator|project manager|chief of staff)\b/,
  ],
  [
    'finance',
    /\b(finance|financial analyst|fp&a|financial planning analysis|accountant|accounting|controller|treasury|cpa|audit|tax|actuar\w*|wealth (manager|management|advisor|adviser)|asset management|hedge fund|trader|sales trading|equity research|credit analyst|portfolio manager|chief financial officer)\b/,
  ],
  [
    'consulting',
    /\b(consultant|consulting|strategy consultant|management consultant|engagement manager|case team|business analyst at (mckinsey|bain|bcg|deloitte|accenture))\b/,
  ],
  [
    'banking',
    /\b(investment banking|investment banker|banker|mergers acquisitions|capital markets|leveraged finance|restructuring|coverage|ecm|dcm)\b/,
  ],
  [
    'legal',
    /\b(counsel|attorney|lawyer|paralegal|law clerk|jd|associate at .* llp|legal (counsel|intern|assistant|analyst|operations|director|officer|specialist|advisor))\b/,
  ],
  [
    'people_recruiting',
    /\b(recruit\w*|sourcer|talent (acquisition|partner|lead|manager|director|scout|sourcer|specialist|advisor|operations|matchmaker)|head of talent|people (operations|ops|partner|team|lead|manager)|head of people|chief people officer|vice president of people|human resources|hr|hrbp|university relations|executive search|headhunter|staffing)\b/,
  ],
  [
    'customer',
    /\b(customer success|customer support|customer experience|support engineer|solutions engineer|implementation|onboarding specialist)\b/,
  ],
  [
    'education_academia',
    /\b(professor|lecturer|teacher|instructor|tutor|teaching assistant|ta|dean|faculty|educator)\b/,
  ],
  [
    'healthcare',
    /\b(physician|doctor|md|nurse|rn|resident|surgeon|clinician|pharmacist|dentist|therapist|emt|paramedic|medical (student|doctor|assistant|scribe|officer|director|resident)|clinical (research coordinator|nurse|director|lead|fellow|pharmacist|psychologist))\b/,
  ],
  [
    'student',
    /\b(student|undergrad\w*|graduate student|grad student|phd candidate|mba candidate|candidate|class of|freshman|sophomore|junior at|senior at|incoming|estudiante|etudiant|etudiante|studentin|estudante|studente|alumno|alumna)\b/,
  ],
  ['creator', /\b(creator|content creator|youtuber|podcast\w*|writer|author|influencer|streamer)\b/],
  [
    'policy_government',
    /\b(legislative|congress\w*|senator|senate|assembly|city council|mayor|diplomat|foreign service|civil servant|state department|white house|regulatory affairs|public affairs|policy (analyst|advisor|adviser|director|fellow|researcher|manager|lead|associate|intern))\b/,
  ],
  [
    'media',
    /\b(journalist|reporter|editor|producer|newsroom|broadcast\w*|anchor|correspondent|filmmaker|photographer|videographer)\b/,
  ],
  [
    'life_sciences',
    /\b(biotech\w*|biolog\w*|chemist\w*|biochem\w*|pharma\w*|genomic\w*|neuroscien\w*|immunolog\w*|molecular|life sciences|clinical research|wet lab|bioinformatic\w*|bioengineer\w*)\b/,
  ],
  [
    'real_estate',
    /\b(real estate|realtor|broker|property manag\w*|leasing|acquisitions associate at .*(properties|realty|reit))\b/,
  ],
  [
    'military',
    /\b(army|navy|air force|marine corps|marines|veteran|usmc|usaf|national guard|lieutenant|sergeant|captain usa|officer candidate|rotc|space force|coast guard)\b/,
  ],
];

const STUDENT_FAMILY = FAMILY_PATTERNS.find(([f]) => f === 'student')![1];

/**
 * Words that name a field of work and not a job in it. "Product", "Design", "Growth @ Ramp" or "Product & Growth"
 * is the job, said the short way; "Helping founders build their first product" and "It is not your people, it is
 * your culture" only use the word. So a field word counts for sure when the title is field words and little else,
 * and as a maybe (for a reader to settle) otherwise.
 */
const FIELD_WORDS: [TitleFamily, RegExp][] = [
  [
    'engineering',
    /\b(software|firmware|embedded|infrastructure|platform|mobile|ios|android|hardware|robotics)\b/,
  ],
  ['data_ml', /\b(analytics|ml|ai|machine learning|deep learning|nlp|computer vision|llm|data)\b/],
  ['research', /\b(research|lab)\b/],
  ['product', /\b(product)\b/],
  ['design', /\b(design)\b/],
  ['sales', /\b(partnerships|revenue|go to market|gtm)\b/],
  ['marketing', /\b(brand|content|communications|comms|social media|pr)\b/],
  ['growth', /\b(growth|lifecycle|retention)\b/],
  ['operations', /\b(operations|ops)\b/],
  ['finance', /\b(financial|wealth|credit)\b/],
  ['legal', /\b(legal)\b/],
  ['people_recruiting', /\b(talent|people)\b/],
  ['education_academia', /\b(curriculum|education)\b/],
  ['healthcare', /\b(clinical|medical|healthcare)\b/],
  ['creator', /\b(newsletter)\b/],
  ['policy_government', /\b(policy|government|public sector|federal)\b/],
];
/** How a line opens when it is a sentence about their work and not a title. */
const SENTENCE_START =
  /^(?:i|we|my|our|helping|help|making|turning|empowering|solving|bridging|playing|bringing|text|get|keep|most|it'?s|its|your|you|on a mission|driven by|passionate|obsessed)\b/i;

/** Words a short title carries beside its field ("Head of Product", "Senior Design Lead", "Product & Growth"). */
const TITLE_FILLER =
  /^(?:head|lead|leader|leadership|director|manager|vice|president|vp|chief|officer|senior|junior|staff|principal|associate|intern|team|member|global|of|the|and|at|in|for|&|\+|\/|-)$/;

/**
 * Whether a title is a field said as a job: every word is the field's, another field's, or the kind of word a title
 * carries. "Product & Growth" and "Head of Talent" are; "Trusted design partner to top VC firms" is not.
 */
function isFieldTitle(t: string): boolean {
  const words = t.trim().split(' ').filter(Boolean);
  if (!words.length || words.length > 5) return false;
  return words.every((w) => TITLE_FILLER.test(w) || FIELD_WORDS.some(([, re]) => re.test(` ${w} `)));
}

/** "Founding engineer", "founding designer": an early employee, not a founder. */
const EARLY =
  /\b(founding (?:\w+ ){0,2}(engineer|designer|team|member|pm|product|scientist|researcher|hire|employee|ae|gtm|marketer|recruiter|analyst|operator|associate|healthcare)|first (engineer|hire|employee)|employee #?\d{1,2})\b/;
/** A title that is only a class year ("Senior", "Rising Junior") is a student. */
const YEAR_ONLY =
  /^\s*(rising\s+)?(freshman|sophomore|junior|senior|first year|second year|third year|fourth year|final year)\s*$/;
/**
 * Short tokens with several readings. The doc keeps every reading in `maybe`; a query resolves it by the company kind
 * ("PM at Citadel" is a portfolio manager) or by the words around it.
 */
const AMBIGUOUS: [RegExp, TitleFamily[]][] = [
  [/(^|[^a-z])pm([^a-z]|$)/i, ['product', 'operations', 'finance']],
  [/(^|[^a-z])ta([^a-z]|$)/i, ['education_academia', 'people_recruiting']],
  [/(^|[^a-z])ra([^a-z]|$)/i, ['research', 'healthcare']],
  [/(^|[^a-z])ae([^a-z]|$)/i, ['sales', 'engineering']],
  [/(^|[^a-z])ib([^a-z]|$)/i, ['banking', 'student']],
  [/(^|[^a-z])se([^a-z]|$)/i, ['engineering', 'sales']],
];

/** A founder or president of a student group is not a startup founder: these words after the title say it is a club. */
const CLUB =
  /\b(hackers|club|society|association|chapter|council|fraternity|sorority|hackathon|conference|league|committee|ambassador|initiative|student|students|campus|undergraduate|alliance|collective|guild|union|nonprofit|non profit|501c3|magazine|journal)\b/;

/** A firm whose people invest, by the words in its name: a fund says so ("Pear VC", "Theory Ventures"). */
const INVESTING_ORG =
  /\b(ventures?|venture partners|venture capital|vc|capital|seed fund|angels|fund|funds)\b/;
/** A name that often is such a firm and often is not ("Pareto Holdings" may be a fund or a holding company). */
const MAYBE_INVESTING_ORG = /\b(holdings|equity|investments?|asset management|family office|partners)\b/;
/** Places that share those words and do not: a bank, a lender, an insurer, a law or consulting firm, a record label. */
const NOT_INVESTING_ORG =
  /\b(capital one|bank|banking|credit|insurance|mutual|llp|law|consult\w*|advis\w*|records|factory|city|human capital management|network|club|society|association|studio|hedge fund|real estate|realty|properties)\b/;
/**
 * A job at such a firm that is an investing job, said plainly: "Partner", "Managing Partner", "Founder & General
 * Partner", "Investments". A "Dealflow Partner", a "Business Associate" or an "Engineer" at a fund is not one for sure.
 */
const FUND_ROLE =
  /^(?:(?:co ?founder|founder|ceo)\s*(?:&|and|,|\/)\s*)?(?:(?:senior|junior|managing|general|founding|venture|investment|investing|early stage|growth|seed|vice president|vp)\s*(?:&|and|,|\/)?\s*)*(?:partner|principal|associate|analyst|vice president|vp|managing director|md|director|gp|lp|investor|investing|investments?|investment team|portfolio manager)(?:\s*(?:&|and|,|\/)\s.*)?$/;
/** A job word that could be an investing job, with more words around it than FUND_ROLE allows. */
const INVESTING_ROLE =
  /\b(partner|principal|associate|analyst|vice president|managing director|investment|investments|investing|portfolio|gp|lp|fellow|scout)\b/;

/**
 * Words that name investing without the person being an investor: the people a founder raises from ("investor
 * relations", "investor-ready", "raise investor capital"), a company others invested in ("VC-backed"), someone who
 * serves funds ("design partner to top VC firms", a lawyer, a recruiter), a campus group about the industry, a banker.
 */
const NOT_INVESTING: RegExp[] = [
  /\binvestor[\s-]+(relations?|ready|capital|visibility|updates?|decks?|outreach|network|day|days|pitch\w*|materials|communications?|reporting|portal|experience|education|protection|sentiment|meetings?|readiness|introductions?|intros?|signals)\b/g,
  /\b(vc|venture|venture capital|pe|private equity|investor)(\s*(&|and|\/)\s*(vc|venture|venture capital|pe|private equity))?[\s-]+(backed|funded)\b/g,
  /\bbacked by\b[^|]*/g,
  /\b(venture capital|vc|private equity|pe|startup|fund)(\s*(&|and|\/)\s*(venture capital|vc|private equity|pe|startup|fund))?\s+(lawyer|law|attorney|counsel|recruit\w*|talent|club|network|society|association|community|newsletter|podcast|conference|summit|course|program|bootcamp|fellowship|enthusiast|student|aspirant|ecosystem|firms?)\b/g,
  /\b(girls|women|students?|kids|break|breaking|getting) in(to)? (vc|venture capital|private equity)\b/g,
  /\binvestment bank\w*\b/g,
  /\b(aspiring|future|wannabe|incoming|interested in|passionate about|curious about|exploring|learning|studying)\b[^|,]*/g,
  /\b(to|for|with|serving|helping|supporting|connecting|partnering with)\b[^|,@]*\b(vcs?|venture capital|private equity|pe|investors?|funds?)\b/g,
  /\b(return|returns|roi) (from|on) [^|,]*\binvestments?\b/g,
];

/** A fund's stage or field said before "VC" ("Early stage VC", "Deep Tech VC"): the person is the VC. */
const VC_KIND =
  /^(?:(?:pre ?seed|seed|early|late|growth)(?:[\s-]stage)?|deep ?tech|ai|fintech|health\w*|bio\w*|climate|consumer|enterprise|b2b|saas|crypto|web3|software|hardware|impact|tech|corporate|solo|emerging)$/;
/** After "Venture Capital &": another line of work beside it, not a job that serves it. */
const OTHER_JOB_TAIL =
  /\b(consult\w*|lawyer|attorney|recruit\w*|engineer\w*|student|writer|journalist|reporter|advis\w*|research\w*)\b/;

/**
 * Whether a title says its holder invests. 'sure': the title is an investor's ("Angel Investor", "General Partner",
 * "Partner" at a fund). 'maybe': it names the industry and not the job ("VC Scout", "Bonfire VC", "Analyst" at
 * "MoE Capital"), which a reader has to settle. Undefined: it only mentions investors ("investor relations").
 * `otherJob`: the title already reads as another line of work ("Engineering" at Helium Ventures).
 */
export function readInvesting(title: string, org?: string, otherJob = false): 'sure' | 'maybe' | undefined {
  const fold = (x: string) =>
    ` ${foldAccents(x)
      .toLowerCase()
      .replace(/[^a-z0-9&/|,@\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()} `;
  const whole = fold(title);
  if (!whole.trim()) return undefined;
  const o = fold(org ?? '');
  let t = whole;
  for (const re of NOT_INVESTING) t = t.replace(re, ' ');
  t = ` ${t.replace(/\s+/g, ' ').trim()} `;
  // a banker, whatever the firm is called
  const banker = /\b(investment bank\w*|banker|mergers|m&a)\b/.test(whole);
  // the noun, of one person: "Investor", "Angel Investor", "Founder/Investor" ("investors" are other people)
  if (/\binvestor\b/.test(t)) return 'sure';
  if (/\b(venture capitalist|general partner|limited partner|venture partner|investment partner)\b/.test(t))
    return 'sure';
  if (/\b(angel invest\w*|business angel|super angel|angel syndicate)\b/.test(t)) return 'sure';
  if (
    /\b(venture capital|vc|private equity|growth equity|venture) (associate|analyst|principal|partner|professional|investing|investments?)\b/.test(
      t,
    )
  )
    return 'sure';
  if (
    /\b(investment (associate|analyst|principal|professional|manager|director|team)|head of investments?|chief investment officer|investing (in|at)|invests in)\b/.test(
      t,
    )
  )
    return 'sure';
  // "Investments", "Investing", "Building & investing": the title is the work
  if (
    /^ (?:\w+ (?:&|and|\/|,) )?(investments?|investing|venture investing|investment team)( (&|and|\/|,|in|for) .*)? $/.test(
      t,
    )
  )
    return 'sure';
  // "VC", "Early stage VC", "Deep Tech VC"; "Venture Capital", "Venture Capital & AI": the person is one
  const vc = /^ (.*?)\s?(?:vc|venture capital|private equity)( (?:&|and|\/|,) (.*))? $/.exec(t);
  if (vc) {
    const before = (vc[1] ?? '').trim();
    if ((!before || VC_KIND.test(before)) && !OTHER_JOB_TAIL.test(vc[3] ?? '')) return 'sure';
  }
  if (!banker) {
    const body = t.trim();
    // "Partner" at Pear VC, "Associate" at Sequoia Capital: the firm in the field beside the title
    if (!NOT_INVESTING_ORG.test(o) && FUND_ROLE.test(body)) {
      if (INVESTING_ORG.test(o)) return 'sure';
      if (MAYBE_INVESTING_ORG.test(o)) return 'maybe';
    }
    // "Managing Partner, Fox & Chester Ventures": the firm in the same words
    const inTitle = /^(.+?)\s*(?:,| - | at | of |@)\s*(.+)$/.exec(body);
    if (inTitle && FUND_ROLE.test(inTitle[1]!.trim()) && !NOT_INVESTING_ORG.test(inTitle[2]!)) {
      if (INVESTING_ORG.test(inTitle[2]!)) return 'sure';
      if (MAYBE_INVESTING_ORG.test(inTitle[2]!)) return 'maybe';
    }
  }
  if (banker) return undefined;
  // the industry named, the job not: a scout, someone "at Bonfire VC", "Angel", "Early-Stage Venture"
  if (/\bscout\b/.test(t))
    return /\b(venture|vc|capital|fund|speedrun|investor|investing|ventures)\b/.test(`${t} ${o}`)
      ? 'maybe'
      : undefined;
  if (/\b(venture capital|vc|private equity|angel|family office|investing)\b/.test(t)) return 'maybe';
  if (/^ (\S+ ){0,2}investments?\b/.test(t) && !otherJob) return 'maybe';
  // some job at a fund: an investor's only when nothing says it is another line of work
  const firm = !NOT_INVESTING_ORG.test(o) && (INVESTING_ORG.test(o) || MAYBE_INVESTING_ORG.test(o));
  if (firm && INVESTING_ROLE.test(t)) return 'maybe';
  if (firm && INVESTING_ORG.test(o) && !otherJob) return 'maybe';
  return undefined;
}

export interface TitleRead {
  families: TitleFamily[];
  seniority: SearchSeniority | undefined;
  founder: boolean;
  /** the role is a club, society or campus group ("Founder, Berkeley Fintech Club"), not a company */
  club: boolean;
  /** 'aspiring' and 'incoming' roles are not held yet ("Aspiring PM", "Incoming SWE Intern") */
  status: 'working' | 'student' | 'aspiring' | 'incoming';
  /** an early employee ("Founding Engineer"), which is not a founder */
  earlyEmployee: boolean;
  /** other readings of an ambiguous short token ("PM" may be portfolio or project manager) */
  maybe: TitleFamily[];
}

const cache = new Map<string, TitleRead>();

/** A job they left, said in brackets beside the one they have. */
const CHIEF = String.raw`(?:ceo|cto|cfo|coo|cmo|cpo|cro|cio|ciso|chro|cxo|president|vice president|[se]?vp|managing (?:director|partner)|general partner|chairman|chairwoman|chair|chief \w+(?: \w+)? officer)s?|c-?suite`;
/** A chief the title names who is someone else: who they assist, advise or report to. */
const SOMEONE_ELSE: [RegExp, string][] = [
  // ("From Intern to CEO" got there)
  [
    new RegExp(
      String.raw`(?<!\bfrom\b[^|,]*)\b(?:to|for|with|under|supporting|assisting|advising|coaching|(?:office|desk) of)\s+(?:(?:the|our|a|an)\s+)?(?:(?!and\b|the\b)[\w'’]+\s+)?(?:${CHIEF})\b(?:['’]s)?(?:\s*(?:&|and|,|\/)\s*(?:the\s+)?(?:${CHIEF})\b)*`,
      'gi',
    ),
    ' ',
  ],
  [
    /\b(?:ceo|cto|cfo|coo|cmo|cpo|president|c-?suite)(?:['’]?s|s['’])?\s+(?=(?:office|assistant|aide|coach|advis[oe]r)\b)/gi,
    '',
  ],
  // an award is no job
  [
    /\b(?:president|dean|chair(?:man)?|ceo|chancellor|provost)(?:['’]?s|s['’])\s+(?:club|list|award|circle|council|cup|medal|honou?rs?|scholar\w*)\b/gi,
    ' ',
  ],
];
/** A title without the chiefs who are someone else ("Assistant to the CEO", "Office of the CEO") and the awards. */
export const ownTitle = remembered((title): string => {
  const t = SOMEONE_ELSE.reduce((x, [re, as]) => x.replace(re, as), title);
  return t === title
    ? title
    : t
        .replace(/\s+/g, ' ')
        .replace(/[\s|,&/–—-]+$/, '')
        .trim();
});

/** A job they left, said in brackets beside the one they have. */
const PAST_ASIDE = /\s*[([](?:ex|former|formerly|previous|previously|prev)\b[^)\]]*(?:[)\]]|$)/gi;

/**
 * Words that say student or candidate of someone who is not one: the office that serves students ("Student Loans
 * Operations"), and an exam people sit while they work ("CFA Candidate").
 */
const NOT_A_STUDENT =
  /\bstudents? (?:loans?|success|affairs|services?|life|outreach|engagement|experience|support|programs?|recruit\w*|housing|accounts?|financ\w*|health|conduct|activities|records|employment|advis\w*|counsel\w*|coordinators?|recruiters?)\b|\b(?:dean|director|head|office) of (?:\w+ )?students?\b|\bundergrad(?:uate)? (?:studies|education|programs?|admissions|affairs|advis\w*|research (?:coordinator|program))\b|\b(?:cfa|cpa|cfp|cma|frm|caia|pmp|cissp|bar(?: exam)?)\b(?: (?:level|part|exam) ?\w*)* candidates?\b/gi;

/**
 * Families and seniority of one title (a job title or one part of a headline). `org` is the organization next to it
 * when known, which tells a club founder from a company founder.
 */
export function readTitle(title: string | undefined, org?: string): TitleRead {
  // "Software Engineer (ex-VP at Acme)": what they were is not what they are
  const whole = (title ?? '').replace(PAST_ASIDE, ' ').trim();
  const key = `${whole}\u0000${org ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // "Doctor, Ex founder, Angel Investor": the job they left is not read as one they hold
  const parts = whole.split(/\s*[,;•·]\s*/);
  const held = parts.filter(
    (x) => !/^(?:ex|former|formerly|previous|previously|prev)\b[\s.-]/i.test(x.trim()),
  );
  const raw = ownTitle(held.length && held.length < parts.length ? held.join(', ') : whole);
  const t = ` ${normalizeTitle(foldAccents(raw))} `;
  const families = new Set<TitleFamily>();
  // what follows "to" or "for" is who they do it for, not what they do: a "design partner to marketing leaders"
  // is in design, and someone "recruiting for engineering roles" recruits
  const cut = (x: string) => x.replace(/(?<!\bgo)\s(?:to|for)\s.*$/i, ' ');
  const does = cut(t);
  const doesRaw = cut(raw);
  if (does.trim())
    for (const [f, re] of FAMILY_PATTERNS) if (re.test(does) || re.test(doesRaw)) families.add(f);
  // the title without words that say student of someone who is not one
  const own = raw.replace(NOT_A_STUDENT, ' ');
  if (own !== raw && !STUDENT_FAMILY.test(own.toLowerCase())) families.delete('student');
  // a sentence about what they do for others ("I help marketing agencies book more meetings") uses job words without
  // being a job title: what it points to is a maybe
  const sentence =
    // (an emoji or a dash in front does not make it a title)
    SENTENCE_START.test(raw.replace(/^[^\p{L}\p{N}]+/u, '')) ||
    (!/[,|/•·]/.test(raw) && raw.split(/\s+/).filter(Boolean).length > 9);
  const inPassing: TitleFamily[] = [];
  if (sentence)
    for (const f of [...families])
      if (f !== 'founder' && f !== 'student') {
        families.delete(f);
        inPassing.push(f);
      }
  // a job said as a job, before field words are read ("Platform" at a fund is the fund's platform team, not software)
  const saidJob = families.size > 0;
  // a field named and no job in it: the job when the title is the field ("Product", "Head of Talent"), a maybe when
  // the word is only used in passing
  const fieldOnly: TitleFamily[] = [];
  if (t.trim()) {
    const short = isFieldTitle(t.trim());
    for (const [f, re] of FIELD_WORDS)
      if (!families.has(f) && re.test(does)) {
        if (short) families.add(f);
        else fieldOnly.push(f);
      }
  }
  const earlyEmployee = EARLY.test(t);
  if (earlyEmployee && !/\b(co ?founder|founder)\b/.test(t)) families.delete('founder');
  // a fellow of a founders' program has founded nothing yet
  if (/\bfounders? fellow(?:ship)?\b/.test(t)) families.delete('founder');
  const yearOnly = YEAR_ONLY.test(t.toLowerCase());
  const status = yearOnly ? 'student' : titleStatus(own);
  const maybe: TitleFamily[] = [];
  for (const [re, fams] of AMBIGUOUS)
    if (re.test(raw)) for (const f of fams) if (!families.has(f)) maybe.push(f);
  // "product" before another job ("Product Designer", "Product Marketing Manager") says which team the job is in,
  // not that it may be a product manager's: the job said is the reading
  const qualifier =
    /\bproduct (?:design(?:er)?|marketing|engineer(?:ing)?|analyst|operations|support|sales)\b/i;
  const aside = qualifier.test(raw) && saidJob ? 'product' : undefined;
  for (const f of [...fieldOnly, ...inPassing])
    if (!families.has(f) && !maybe.includes(f) && f !== aside) maybe.push(f);
  const orgText = ` ${normalizeTitle(org ?? '')} `;
  // investing is read on its own: a title that only mentions investors is not an investor's, and one that names the
  // industry without the job is a maybe a reader settles
  const investing = raw ? readInvesting(raw, org, saidJob) : undefined;
  if (investing === 'sure') families.add('investing');
  else if (investing === 'maybe' && !maybe.includes('investing')) maybe.push('investing');
  // the group can be in the org field ("Berkeley Fintech Club") or in the title itself ("Founder, Fintech Club")
  const club = CLUB.test(orgText) || (families.has('founder') && CLUB.test(t));
  const founder = families.has('founder') && !club && status !== 'aspiring';
  if (!founder) families.delete('founder');
  if (status === 'student' || status === 'incoming') families.add('student');
  // "product" alone matches the word anywhere ("Product Designer"); keep it only when it is the role
  if (families.has('product') && families.has('design') && /\bproduct design/.test(t))
    families.delete('product');
  if (families.has('product') && families.has('marketing') && /\bproduct marketing/.test(t))
    families.delete('product');
  const read: TitleRead = {
    families: [...families],
    seniority: yearOnly ? 'student' : raw ? seniorityOfTitle(own, founder, families.size > 0) : undefined,
    founder,
    club,
    status,
    earlyEmployee,
    maybe,
  };
  if (cache.size > 50_000) cache.clear();
  cache.set(key, read);
  return read;
}

function foldAccents(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function seniorityOfTitle(raw: string, founder: boolean, hasFamily: boolean): SearchSeniority | undefined {
  const t = ` ${normalizeTitle(raw)} `;
  if (/\b(intern|internship|summer (?:analyst|associate|consultant|engineer|researcher)|co ?op)\b/.test(t))
    return 'intern';
  const level = titleLevel(raw);
  if (founder) return 'c_level';
  if (/\bchief\b|\b(ceo|cto|coo|cfo|cpo|cmo)\b|\bpresident\b(?! of)/.test(t) && !/\bvice president\b/.test(t))
    return 'c_level';
  if (/\b(general partner|managing partner|managing director|partner)\b/.test(t)) return 'c_level';
  // an engineering manager by another name
  if (/\bsoftware development manager\b/.test(t)) return 'manager';
  switch (level) {
    case 'student':
      return 'student';
    case 'entry':
      return 'entry';
    case 'mid':
      // 'mid' is titleLevel's fallback: a part that names no role ("CS", "Hackathon Winner") has no level
      return hasFamily ? 'mid' : undefined;
    case 'senior':
      return 'senior';
    case 'lead':
      return /\bmanager\b/.test(t) ? 'manager' : 'staff_lead';
    case 'director':
      return 'director_head';
    case 'vp':
      return 'vp';
    case 'exec':
      return 'c_level';
    default:
      return hasFamily ? 'mid' : undefined;
  }
}

/** Words that end in "s" and name one thing: "data analytics", "sales" and "iOS" are not several of anything. */
const NOT_PLURAL =
  /(?:ss|us|is|ics|ops)$|^(?:sales|operations|comms|communications|relations|resources|partnerships|ios|aws|saas|news|series|mts)$/i;

function singularWord(w: string): string {
  if (w.length < 3 || !/s$/i.test(w) || NOT_PLURAL.test(w)) return w;
  if (/[^aeiou]ies$/i.test(w) && w.length > 4) return w.replace(/ies$/i, 'y');
  if (/(?:ch|sh|x|ss)es$/i.test(w)) return w.slice(0, -2);
  return w.slice(0, -1);
}

/**
 * A job asked for in the plural, said of one person: "product managers" is "product manager", "SWEs" is "SWE", "chiefs
 * of staff" is "chief of staff". Only the word that names the people is changed (the last, or the one before "of"):
 * "sales engineers" keeps its "sales".
 */
export function singularTitle(text: string): string {
  return text
    .trim()
    .replace(/[A-Za-z]+(?=\s*$|\s+of\s|\s+to\s+the\s|\s*[,/&]|\s+(?:and|or)\s)/gi, singularWord);
}

/**
 * Title words the student typed ("PM", "growth lead", "SWEs", "angel") read as families plus the normalized words, so a
 * query can ask for a family, a seniority, or the exact words. One person or several is the same ask: people write
 * their own title in the singular, so that is the form the patterns and the words are read in.
 */
export function readQueryTitle(text: string): {
  families: TitleFamily[];
  seniority?: SearchSeniority;
  words: string;
} {
  const one = singularTitle(text);
  let r = readTitle(one);
  // a field that ends in "s" ("investments") is no plural: read as it was said
  if (!r.families.length && one !== text.trim()) r = readTitle(text);
  const words = normalizeTitle(one);
  // a bare role word ("founders", "investors") is the family, not a level; 'mid' is what a title that says no level
  // reads as, so nobody asked for it
  const bare = words.split(' ').length <= 2;
  return { families: r.families, seniority: bare || r.seniority === 'mid' ? undefined : r.seniority, words };
}

/** The titles that name a whole kind of work: asking for one asks for everyone in it. */
export const GENERIC_TITLES: Partial<Record<TitleFamily, RegExp>> = {
  investing: /^(investor|vc|venture capitalist|venture capital)$/,
  founder: /^(founder|co founder|cofounder)$/,
  engineering:
    /^(engineer|engineering|software engineer|software engineering|developer|software developer|programmer)$/,
  design: /^(designer|design)$/,
  people_recruiting: /^(recruiter|recruiting|recruitment)$/,
  product: /^(product manager|product management|product)$/,
  sales: /^(sales|salesperson|salespeople|sales rep|sales representative)$/,
  marketing: /^(marketer|marketing)$/,
  consulting: /^(consultant|consulting|management consultant|management consulting|strategy consultant)$/,
  banking: /^(banker|banking|investment banker|investment banking)$/,
  research: /^(researcher|research)$/,
  student: /^(student)$/,
  creator: /^(creator|content creator)$/,
  operations: /^(operations|ops)$/,
  growth: /^(growth)$/,
};

/** The kinds of work, among these, that a title asked for (normalized words) is the name of. */
export function genericFamilies(words: string, families: Iterable<TitleFamily>): TitleFamily[] {
  const w = words.trim();
  const one = w.replace(/s$/, '');
  return [...families].filter((f) => GENERIC_TITLES[f]?.test(w) || GENERIC_TITLES[f]?.test(one));
}

/** Whether a title asked for (normalized words) is the name of one of these kinds of work. */
export function isGenericTitle(words: string, families: Iterable<TitleFamily>): boolean {
  return genericFamilies(words, families).length > 0;
}

/**
 * Fields of work by the words students say them in, beside the ones a family's own title covers ("marketing", "sales").
 * Only the whole of what was asked is looked up here: "legal" is a field, "legal assistant" is a job.
 */
const FIELD_NAMES: Record<string, TitleFamily> = {
  'hedge fund': 'finance',
  'hedge funds': 'finance',
  logistics: 'operations',
  law: 'legal',
  legal: 'legal',
  talent: 'people_recruiting',
  'talent acquisition': 'people_recruiting',
  recruiting: 'people_recruiting',
  people: 'people_recruiting',
  hr: 'people_recruiting',
  'human resources': 'people_recruiting',
  'people operations': 'people_recruiting',
  'people ops': 'people_recruiting',
  health: 'healthcare',
  healthcare: 'healthcare',
  'health care': 'healthcare',
  medicine: 'healthcare',
  medical: 'healthcare',
  'growth equity': 'investing',
  media: 'media',
  journalism: 'media',
  finance: 'finance',
  accounting: 'finance',
  vc: 'investing',
  venture: 'investing',
  'venture capital': 'investing',
  pe: 'investing',
  'private equity': 'investing',
  investing: 'investing',
  ib: 'banking',
  banking: 'banking',
  'investment banking': 'banking',
  executive: 'executive',
  eng: 'engineering',
  software: 'engineering',
  data: 'data_ml',
  ml: 'data_ml',
  ai: 'data_ml',
  'machine learning': 'data_ml',
  education: 'education_academia',
  academia: 'education_academia',
  government: 'policy_government',
  policy: 'policy_government',
  biotech: 'life_sciences',
  'life sciences': 'life_sciences',
  'life science': 'life_sciences',
  'real estate': 'real_estate',
  'customer success': 'customer',
  'customer support': 'customer',
};
Object.setPrototypeOf(FIELD_NAMES, null);

/** The kind of work a field's name stands for ("law", "marketing", "VC"), when what was asked is that name. */
export function fieldFamily(said: string): TitleFamily | undefined {
  const k = said
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, ' ');
  const own = FIELD_NAMES[k];
  if (own) return own;
  const q = readQueryTitle(k);
  return genericFamilies(q.words, q.families).find((f) => f !== 'founder' && f !== 'student');
}

/** One kind of investing or consulting, asked for by its name. The kind of work alone is every one of them. */
export type WorkKind = 'vc' | 'pe' | 'management';
const KIND_NAMES: [WorkKind, TitleFamily, RegExp][] = [
  ['vc', 'investing', /^(?:vc|venture|venture capital(?:ist)?)$/],
  ['pe', 'investing', /^(?:pe|private equity)$/],
  ['management', 'consulting', /^(?:management|strategy) consult(?:ant|ing)$/],
];
export const workKind = (said: string): [WorkKind, TitleFamily] | undefined => {
  const t = singularTitle(said).toLowerCase().trim();
  const k = KIND_NAMES.find(([, , re]) => re.test(t));
  return k && [k[0], k[1]];
};
const SAYS_VC = /\b(?:venture\w*|vcs?|angels?|seed|early[- ]stage)\b/i;
const SAYS_PE = /\b(?:private equity|pe|buy-?outs?|lbo)\b/i;
/** A consultant of something else, by the word before. */
const OTHER_CONSULTANT =
  /\b(?:it|information technology|tech|technical|technology|software|cloud|sap|erp|salesforce|crm|cyber ?security|security|data|analytics|design|ux|marketing|brand|seo|media|sales|solutions?|implementation|integration|hr|human resources|people|recruit\w*|talent|tax|audit|legal|financ\w*|wealth|insurance|mortgage|real estate|environmental|engineering|education\w*|admissions?|college|career|travel|beauty|image|wedding|fashion|immigration|security|nutrition|lactation|sleep|wellness|fitness)\s+consult(?:ant|ing)\b/i;
/** Whether someone in a kind of work is of the one asked for. `sure`: their title is that work, not only near it. */
function ofKind(
  title: string,
  org: string | undefined,
  kind: WorkKind,
  sure: boolean,
): 'yes' | 'likely' | undefined {
  if (kind === 'management') return OTHER_CONSULTANT.test(title) ? undefined : sure ? 'yes' : 'likely';
  const text = `${title} | ${org ?? ''}`;
  const vc = SAYS_VC.test(text);
  const pe = SAYS_PE.test(text);
  if (kind === 'vc' ? pe && !vc : vc && !pe) return undefined;
  if (!sure) return /\bportfolio manager\b/i.test(title) && !(kind === 'vc' ? vc : pe) ? undefined : 'likely';
  // (an "Investor" says neither: most a student knows are in venture, and a private equity one says so)
  return kind === 'vc' || pe || /\bgrowth equity\b/i.test(text) ? 'yes' : 'likely';
}
/**
 * How surely a title in a kind of work is who was meant by it. A researcher is beside the designers and a program
 * manager beside the product managers: near enough to show, and not the same job.
 */
export function inWork(
  role: { title?: string; org?: string },
  family: TitleFamily,
  kinds: readonly WorkKind[] | undefined,
  sure = true,
): 'yes' | 'likely' | undefined {
  const title = role.title ?? '';
  if (family === 'design' && /\bresearch/i.test(title) && !/\bdesign/i.test(title)) return 'likely';
  if (
    family === 'product' &&
    /\b(?:program (?:manager|management)|tpm)\b/i.test(title) &&
    !/\bproduct\b/i.test(title)
  )
    return 'likely';
  const own = kinds?.find((k) => (k === 'management' ? 'consulting' : 'investing') === family);
  return own ? ofKind(title, role.org, own, sure) : sure ? 'yes' : 'likely';
}

/** Work with a name of its own that is in no one family. */
const OTHER_WORK = /^(?:strategy|(?:cyber ?)?security|nonprofits?|compliance)$/i;
/** Whether these words name a kind of work, a job in one, or a degree. */
export const knownWork = (said: string) =>
  !!fieldFamily(said) ||
  readQueryTitle(said).families.length > 0 ||
  /^(?:phd|mba|jd|md)s?$/i.test(said) ||
  OTHER_WORK.test(said) ||
  !!ALSO_SAID[said.toLowerCase()] ||
  !!specialAsk(said);

/** "People in tech", "robotics folks": people of some field, when the field is no kind of work Orbit knows. */
export const unknownPeople = (said: string) =>
  (PEOPLE_IN.test(said) || PEOPLE_AFTER.test(said)) &&
  !LEVEL_ALONE.test(said.replace(PEOPLE_AFTER, '')) &&
  !knownWork(said);

/** The words that are a level and nothing else, and the level each says. A partner or an associate is a title. */
const LEVEL_NAMES: Record<string, SearchSeniority[]> = {
  intern: ['intern'],
  manager: ['manager'],
  director: ['director_head'],
  vp: ['vp'],
  'vice president': ['vp'],
  executive: ['vp', 'c_level'],
  'c suite': ['c_level'],
  'c level': ['c_level'],
  cxo: ['c_level'],
};
Object.setPrototypeOf(LEVEL_NAMES, null);
/** The level a word asks for when it says nothing else ("directors", "VPs"). */
export const bareLevel = (said: string): SearchSeniority[] | undefined =>
  LEVEL_NAMES[
    singularTitle(said)
      .toLowerCase()
      .replace(/[\s-]+/g, ' ')
  ];

/** A class year said of several people, or of one where the word means nothing else. */
const CLASS_YEARS: [RegExp, string][] = [
  [/\b(?:freshm[ae]n|first[- ]years|freshers)$/, 'freshman'],
  [/\bsophomores?$/, 'sophomore'],
  [/\bjuniors$/, 'junior'],
  [/\bseniors$/, 'senior'],
  [/\b(?:upperclassm[ae]n|upperclass students)$/, 'upperclassman'],
  [/\b(?:underclassm[ae]n|underclass students)$/, 'underclassman'],
];
/** Words that only say "people", after a kind of work or a job: "marketing experts", "finance bros". */
const PEOPLE_WORDS =
  'people|peoples|folks?|ppl|persons?|professionals?|pros?|workers?|staff|teams?|experts?|guys?|gals?|bros?|talent|types?|wizards?|nerds?|geeks?|gurus?|ninjas?|rock ?stars?|whiz(?:zes)?|junkies';
const PEOPLE_AFTER = new RegExp(String.raw`(?<!\bof)\s+(?:${PEOPLE_WORDS})$`, 'i');
const PEOPLE_IN = new RegExp(
  String.raw`^(?:(?:the|any|all|some|other)\s+)?(?:(?:${PEOPLE_WORDS}|anyone|someone|everyone|anybody|somebody|everybody|those)\s+(?:(?:who|that)\s+)?|(?:who|that)\s+)(?:(?:works?|working|are|is)\s+(?:in|on|as)\s+|(?:is|are)\s+|(?:do|does|doing)\s+|in\s+)(?:(?:the|an?)\s+)?`,
  'i',
);
/** Whether an entry is only words for people ("folks", "someone"), whatever is said of them after. */
export const onlyPeople = (said: string) =>
  new RegExp(
    String.raw`^(?:${PEOPLE_WORDS}|anyone|someone|everyone|anybody|somebody|everybody|those|who|that)$`,
    'i',
  ).test(said.trim());
/** Whoever runs the People team, said short: "VP people", "head people". After any other level, people are people. */
const RUNS_PEOPLE = /^(?:[se]?vp|vice president|head|chief|director) people$/i;
/** A level alone. */
const LEVEL_ALONE =
  /^(?:[se]?vps?|vice presidents?|directors?|heads?|chiefs?|managers?|leads?|senior|junior|staff|principals?|founding|interns?)$/i;

/** One ask without the words that only say "people", when what is left is work Orbit knows. */
function withoutPeople(t: string): string {
  const inside = t.replace(PEOPLE_IN, '').replace(/\s+(?:industry|space|field|sector|world)$/i, '');
  if (inside !== t && inside && (knownWork(inside) || bareLevel(inside))) return withoutPeople(inside);
  const plain = t.replace(PEOPLE_AFTER, '');
  // "chief of staff", "founding team" and "social workers" are not a field and its people
  // (at the end of a list too: "recruiters and VP people")
  if (plain === t || RUNS_PEOPLE.test(t.split(JOIN).at(-1)!)) return t;
  // "intern people" and "manager talent" are everyone at that level, but a "founding team" is not
  return LEVEL_ALONE.test(plain) ? (/^founding$/i.test(plain) ? t : plain) : knownWork(plain) ? plain : t;
}

/** The words of an ask that are left when the ones that only say "people" are taken off both ends. */
export const withoutPeopleWords = (said: string) =>
  ` ${said}`.replace(PEOPLE_AFTER, '').trim().replace(PEOPLE_IN, '').trim();

/** Other words for a job, which no title is written in ("coders", "biz dev", "seed investors"). */
const SAID_AS: [RegExp, string][] = [
  [/^(vp|director|manager|executive)[- ]level$/i, '$1'],
  [/^execs$/i, 'executives'],
  [/^exec$/i, 'executive'],
  [/^(.+\s)execs$/i, '$1executives'],
  [/^(.+\s)exec$/i, '$1executive'],
  [/^(?:new|recent)[- ]grad(?:uate)?s?\s+(?=\S)/i, 'entry level '],
  [/\bproduct marketers?$/i, 'product marketing'],
  [/\bbusiness developers?$/i, 'business development'],
  [/\bcoders?\b/i, 'programmer'],
  [/\b(?:biz[- ]?dev|business dev)\b/i, 'business development'],
  [/\bdevs?\b(?![- ]?ops)/i, 'developer'],
  [/^(.+\s)sales(?:people|person)$/i, '$1sales'],
  [/^sales(?:people|person)(\s.+)$/i, 'sales$1'],
  [/\b(?:vc|venture|venture capital) investors?\b/i, 'venture capitalist'],
  [/\b(?:pe|private equity) investors?\b/i, 'private equity'],
  // whoever invests, by the stage or the kind of money they say
  [
    /\b(?:(?:pre[- ]?)?seed|early[- ]stage|late[- ]stage|growth|startup|tech|series [a-d]) investors?\b/i,
    'investor',
  ],
];

/**
 * What was asked for without the words that only say "people": "people in marketing" and "marketing folks" are
 * marketing, "healthcare workers" is healthcare. A class year ("seniors") becomes the students in it, since "senior"
 * alone is a job's level. Anything else is returned as it was said.
 */
export function askedJob(said: string): string {
  const t = said.trim().replace(/\s+/g, ' ');
  const led = /^leaders?(?:hip)?\s+(?:in|of)\s+(?:the\s+)?(.+)$/i.exec(t)?.[1];
  if (led && fieldFamily(led)) return `${led} leader`;
  const lower = t.toLowerCase();
  for (const [re, year] of CLASS_YEARS)
    if (re.test(lower)) return `${t.replace(new RegExp(re, 'i'), '').trim()} ${year} student`.trim();
  const plainly = (x: string) => SAID_AS.reduce((w, [re, as]) => w.replace(re, as), x);
  return plainly(withoutPeople(plainly(t)));
}

/** "Engineers who are designers", "PMs who used to be engineers": no one title says both, so either is the ask. */
export const WHO_ARE =
  /\s+(?:who|that)\s+(?:(?:are|is|were|was)\s+(?:also\s+)?|used\s+to\s+be\s+|(?:have\s+)?became\s+)(?:an?\s+)?/i;
export const JOIN = /\s*,\s*(?:(?:and|or)\s+)?|\s*\/\s*|\s+(?:&|and|or)\s+/i;
/** What stands beside "founder" in one title: "Founder & CEO", "founder / president". */
const FOUNDER_TOO =
  /^(?:ceo|cto|coo|cfo|cpo|cmo|president|owner|(?:managing |general )?partner|chair\w*|chief \w+ officer)$/i;
/** The last word of a list, which its other parts share: "sales and marketing managers", "ML/AI engineers". */
const SHARED_LAST =
  /\s((?:managers?|directors?|leads?|leaders?|vps?|heads?|interns?|students?|majors?|engineers?|developers?|designers?|scientists?|researchers?|analysts?|lawyers?|recruiters?))$/i;
/** The words before "engineers" and "designers" that say which ones, and are work of their own too. */
const KIND_BEFORE: [RegExp, RegExp][] = [
  [
    /^(?:engineer|developer|scientist|researcher)s?$/i,
    /^(?:software|data|ml|ai|machine learning|front ?end|back ?end|full ?stack|mobile|ios|android|web|platform|infra\w*|security|cloud|dev ?ops|hardware|firmware|embedded|robotics|qa|ux|user)$/i,
  ],
  [/^designers?$/i, /^(?:product|graphic|ux|ui|ux ui|visual|brand|web|interaction|motion|industrial)$/i],
  [/^(?:managers?|directors?|leads?|leaders?|vps?|heads?|interns?|students?|majors?)$/i, /./],
];

/**
 * The jobs in one entry: "engineers, designers and PMs" is each of them, when every one is work Orbit knows. "Head of
 * sales and marketing" is the head of either, and "founder & CEO" is one title.
 */
export function askedJobs(said: string): string[] {
  const whole = askedJob(said);
  const parts = whole
    .split(WHO_ARE)
    .flatMap((x) => x.split(JOIN))
    .map((x) => x.trim())
    .filter(Boolean);
  if (parts.length < 2) return [whole];
  if (/[&/]/.test(whole) && parts.some((x) => FOUNDER_JOB.test(x)) && parts.some((x) => FOUNDER_TOO.test(x)))
    return [whole];
  const first = parts[0]!;
  const last = parts.at(-1)!;
  // "head of sales and marketing", "VPs of product or design"
  const runs = /^((?:[se]?vps?|vice presidents?|directors?|heads?|managers?|leaders?) of )(.+)$/i.exec(first);
  const field = (x: string) => singularTitle(x) === x || !!fieldFamily(x);
  // (the level is over every field in the list, and over no one's job: "VP of sales or account executives" is two)
  if (runs && [runs[2]!, ...parts.slice(1)].every((x) => !saysWho(x) && field(x) && knownWork(x)))
    return [first, ...parts.slice(1).map((x) => `${runs[1]}${x}`)].map(askedJob);
  const shared = SHARED_LAST.exec(last)?.[1];
  const kinds = shared ? KIND_BEFORE.find(([re]) => re.test(shared))?.[1] : undefined;
  const each = parts.map((x, i) => {
    if (!shared || i === parts.length - 1 || !field(x) || saysWho(x)) return x;
    return kinds?.test(x) || !knownWork(x) ? `${x} ${shared}` : x;
  });
  return each.every((x) => saysWho(x) || knownWork(askedJob(x))) ? each.map(askedJob) : [whole];
}
/** Words that are someone and not a field: a job, a level or a degree ("PMs", "chiefs of staff", "partner", "MBA"). */
export const saysWho = (said: string) => {
  const t = singularTitle(said).toLowerCase();
  return (
    new RegExp(`${JOB_NOUN.source}$`).test(t) ||
    !!bareLevel(t) ||
    RUNS_PEOPLE.test(t) ||
    /^(?:chief|head|vp|vice president|director|manager) of /.test(t) ||
    /(?:^|\s)(?:principal|investor|marketer|recruiter|teacher|student|candidate|leader|executive|sdr|bdr|ae|swe|mba|phd|jd|md)$/.test(
      t,
    )
  );
};
const FOUNDER_JOB = /^(?:co[-\s]?)?founders?$/i;

/** Words a sentence has and a job's name does not: "founders who used to be engineers". */
const NOT_IN_A_JOB =
  /\b(?:who|whom|whose|that|which|are|is|was|were|be|been|used|do|does|doing|works?|working|with|from|anyone|someone|everyone|folks|guys|those|or)\b/;
/** Other last words of a title, which name no work alone: "growth hacker", "content strategy". */
const ENDS_A_TITLE =
  /(?:^|\s)(?:leader|leadership|rep|agent|aide|hire|employee|hacker|strategy|development|relations|planning|affairs|support|success|quality|security|science|management|experience|enablement|creation|holder|grad|graduate|degree|major|minor|candidate)$/;
/** A manager or an analyst said to be a manager again: "product manager managers", "account manager leads". */
const TWO_LEVELS = /\b(?:(?:manager|pm|analyst) manager|manager lead)$/;
/**
 * Whether these words could be a title someone writes: they end in a job's own word, or in the name of some work.
 * When they could not ("marketing wizards"), nobody's title says them and the kinds of work in them are the ask.
 */
export function couldBeTitle(said: string): boolean {
  const t = singularTitle(said).toLowerCase().trim();
  if (/\bclass of \d/.test(t) || fieldFamily(t) || specialAsk(t)) return true;
  // ("people" last only says people, but after a level it is the work: "VP people")
  const people = /^(.*)\speople$/.exec(t)?.[1];
  if (NOT_IN_A_JOB.test(t) || (people && !LEVEL_ALONE.test(people) && !/\bof$/.test(people))) return false;
  // a level no one is given on top of that job ("student leaders", "PM managers") leaves the work it names
  if (/\sleader(?:ship)?$/.test(t) ? !levelOfGeneric(t) : TWO_LEVELS.test(t)) return false;
  const words = t.replace(/\s+(?:of|in|for|at)\s.*$/, '').split(' ');
  if (new RegExp(`${JOB_NOUN.source}$`).test(words.join(' ')) || ENDS_A_TITLE.test(t)) return true;
  // the last words name some work, and the very last one is part of the name: "machine learning", never "marketing wizard"
  const names = (x: string) => !!x && knownWork(x);
  return [1, 2, 3].some(
    (n) =>
      n <= words.length &&
      names(words.slice(-n).join(' ')) &&
      (n === 1 || !names(words.slice(-n, -1).join(' '))),
  );
}

/** The words that say a level and leave the job as it is: "senior engineer" is an engineer, a senior one. */
const LEVEL_SAID =
  /^associate\b|\b(?:senior|junior|staff|principal|lead|leader|leadership|executive|head|director|vice president|intern|manager|entry level|entry|mid level|mid|of|in)\b/g;
/** The levels those words say. "Marketing manager" says none: its "manager" is part of the job's name. */
const LEVELS_SAID: readonly SearchSeniority[] = [
  'intern',
  'entry',
  'senior',
  'staff_lead',
  'manager',
  'director_head',
  'vp',
];
/** "Engineering leaders": whoever runs it, from a director up. */
const LEADERSHIP: SearchSeniority[] = ['director_head', 'vp', 'c_level'];
/** "Healthcare executives" are the chiefs and the VPs. */
const EXECUTIVES: SearchSeniority[] = ['vp', 'c_level'];

/** A whole kind of work at a level ("senior engineers", "VP of marketing", "design intern"), when that is the ask. */
export function levelOfGeneric(
  text: string,
):
  | { families: TitleFamily[]; seniorities: SearchSeniority[]; leaders?: boolean; chief?: boolean }
  | undefined {
  const q = readQueryTitle(text);
  // "chief engineers", "chief marketing officer": the chief of that work
  const run = /^chief (.+?)(?: officer)?$/.exec(q.words)?.[1];
  if (run) {
    const f = fieldFamily(run) ?? genericFamilies(run, readTitle(run).families)[0];
    return f && f !== 'founder' && f !== 'student' && f !== 'executive'
      ? { families: [f], seniorities: ['c_level'], leaders: true, chief: true }
      : undefined;
  }
  const job = q.words.replace(LEVEL_SAID, ' ').replace(/\s+/g, ' ').trim();
  // "senior student" is a class year
  if (!job || job === q.words || job === 'student') return undefined;
  const execs = /\bexecutive$/.test(q.words) && !!fieldFamily(job) && job !== 'account';
  const heads = /^head of\b|\bhead$/.test(q.words) && !!fieldFamily(job);
  const leaders = /\b(?:leader|leadership)$/.test(q.words) || execs || heads;
  // ("UX leaders", "PR leaders": a job within one kind of work is led by whoever runs that work)
  const within = leaders
    ? readTitle(job).families.filter((f) => f !== 'founder' && f !== 'executive' && f !== 'student')
    : [];
  const field = leaders ? (fieldFamily(job) ?? (within.length === 1 ? within[0] : undefined)) : undefined;
  const families = field ? [field] : genericFamilies(job, [...q.families, ...readTitle(job).families]);
  const seniority = readTitle(singularTitle(text)).seniority;
  // "recruiting managers", "design managers": a manager there is one of people, where a product manager is not
  const manages =
    /\bmanager\b/.test(q.words) && families.length > 0 && families.every((f) => PEOPLE_MANAGED.has(f));
  const mid = /\bmid(?: level)?\b/.test(q.words);
  const seniorities = execs
    ? EXECUTIVES
    : leaders
      ? LEADERSHIP
      : mid
        ? (['mid'] as SearchSeniority[])
        : manages && seniority === 'mid'
          ? (['manager'] as SearchSeniority[])
          : seniority && LEVELS_SAID.includes(seniority)
            ? [seniority]
            : [];
  if (!families.length || !seniorities.length) return undefined;
  return { families: [...new Set(families)], seniorities, ...(leaders ? { leaders } : {}) };
}

/** Chiefs whose title does not read as the work they run. */
const CHIEF_OF: [RegExp, TitleFamily][] = [
  [/\b(?:cto|chief (?:technology|technical|engineering) officer)\b/, 'engineering'],
  [/\b(?:cro|chief (?:revenue|sales|commercial) officer)\b/, 'sales'],
  [/\b(?:chro|chief (?:human resources|hr|talent) officer)\b/, 'people_recruiting'],
  [/\b(?:chief (?:data|ai|analytics) officer)\b/, 'data_ml'],
  [/\b(?:chief legal officer|general counsel)\b/, 'legal'],
];
/** Whether a title runs one of these kinds of work: a director, a head, a VP or the chief of it. */
export function leadsWork(
  role: { title?: string; seniority?: SearchSeniority; families: readonly TitleFamily[] },
  work: ReadonlySet<TitleFamily>,
  chief = false,
): boolean {
  const title = ownTitle(role.title ?? '');
  const t = `${normalizeTitle(title)} ${title.toLowerCase()}`;
  if (chief && !/\bchief\b/.test(t)) return false;
  if (CHIEF_OF.some(([re, f]) => work.has(f) && re.test(t))) return true;
  if (!role.seniority || !LEADERSHIP.includes(role.seniority)) return false;
  // a "People Partner" or a "Design Partner" works beside the leaders
  if (
    /\bpartner\b/.test(t) &&
    !/\b(?:vp|vice president|head|director|chief)\b/.test(t) &&
    !work.has('investing') &&
    !work.has('legal') &&
    !work.has('consulting')
  )
    return false;
  // ("Head of Banking" says its field, which its own reading leaves in no kind of work)
  const own = role.title && !role.families.length ? fieldOfTitle(role.title) : undefined;
  return role.families.some((f) => work.has(f)) || (!!own && work.has(own));
}

/** The kinds of work where "manager" says who leads the others. In product, marketing or sales it is the job's name. */
const PEOPLE_MANAGED = new Set<TitleFamily>([
  'engineering',
  'people_recruiting',
  'design',
  'data_ml',
  'research',
]);
/** Managers of something else, who stand beside engineers and designers and lead none of them. */
const MANAGES_ELSE = /\b(?:product|program|project|account|community|office|success|marketing|brand)\b/;

/**
 * Whether a title is at one of these levels. Beside the level it reads as, "Manager, Software Engineering" and "Talent
 * Acquisition Manager" manage the people in that work, which the title's own reading leaves at no level.
 */
export function atSeniority(
  role: { title?: string; seniority?: SearchSeniority; families: readonly TitleFamily[] },
  asked: { has(s: SearchSeniority): boolean },
): boolean {
  if (
    role.seniority &&
    asked.has(role.seniority) &&
    !(role.seniority === 'intern' && runsInterns(role.title))
  )
    return true;
  if (!role.title) return false;
  const t = normalizeTitle(role.title);
  // "Incoming Software Engineer" starts out of school, which their own title reads as no level
  if (asked.has('entry') && startsSoon(role)) return true;
  // "Lead Product Manager" says lead, whatever else it says
  if (asked.has('staff_lead') && /\blead\b(?! gen)/.test(t)) return true;
  if (!asked.has('manager')) return false;
  // "Banking Manager", "Marketing Manager": the field and the level, and nothing else
  if (/\bmanager\b/.test(t) && fieldOfTitle(role.title)) return true;
  if (role.seniority !== 'mid') return false;
  return /\bmanager\b/.test(t) && !MANAGES_ELSE.test(t) && role.families.some((f) => PEOPLE_MANAGED.has(f));
}

/** A first full-time job that has not started ("Incoming Analyst"). An incoming intern reads as an intern already. */
const startsSoon = (role: { title?: string; seniority?: SearchSeniority }) => {
  // (their title reads as a student's, which is what they are until then)
  if (role.seniority !== 'student' || !/^\W*incoming\b/i.test(role.title ?? '')) return false;
  const t = normalizeTitle(role.title);
  return JOB_NOUN.test(t) && !/\b(?:student|freshman|sophomore|phd|mba|candidate|class)\b/.test(t);
};

/** Whoever runs a program for interns ("Internship Coordinator") is not one. */
export const runsInterns = (title: string | undefined) =>
  /\bintern(?:s|ships?)? (?:coordinator|program|manager|director|advisor|adviser|supervisor|recruiter|specialist)\b/i.test(
    title ?? '',
  );

/** The field a title is in when it says that and a level, and nothing else ("Banking Manager", "Investing Lead"). */
export const fieldOfTitle = remembered((title): TitleFamily | undefined => {
  const t = normalizeTitle(title);
  const field = t.replace(LEVEL_SAID, ' ').replace(/\s+/g, ' ').trim();
  const f = field && field !== t ? fieldFamily(field) : undefined;
  return f === 'executive' ? undefined : f;
});

/** The level a job asked for says, by its word. In "account manager" or "product manager" it is part of the name. */
const LEVEL_WORDS: [RegExp, SearchSeniority][] = [
  [/\bintern\b/, 'intern'],
  [/\b(?:vp|vice president)\b/, 'vp'],
  [/\bdirector\b|\bhead of\b/, 'director_head'],
  [/\bmanager\b/, 'manager'],
  [/\blead\b(?! gen)|^(?:staff|principal)\b/, 'staff_lead'],
  [/\bsenior\b/, 'senior'],
  [/\b(?:junior|entry level|entry)\b/, 'entry'],
];
export function levelAsked(words: string): SearchSeniority | undefined {
  return LEVEL_WORDS.find(([re, l]) => re.test(words) && !(l === 'manager' && MANAGES_ELSE.test(words)))?.[1];
}

/** The field a job asked for is in when it says only that and a level ("AI directors", "HR leads"). */
export function fieldAsked(words: string): TitleFamily | undefined {
  const field = words.replace(LEVEL_SAID, ' ').replace(/\s+/g, ' ').trim();
  const f = field && field !== words ? fieldFamily(field) : undefined;
  return f === 'executive' ? undefined : f;
}

/** Whether a title has every word of the field asked for, in any order: "Director of Finance" for a finance director. */
export function saysFieldOf(title: string, asked: string): boolean {
  const field = asked
    .replace(LEVEL_SAID, ' ')
    .split(' ')
    .filter((w) => w && w !== 'the' && w !== 'and');
  const tokens = normalizeTitle(title).split(' ').filter(Boolean);
  // (a longer line may only mention it)
  return field.length > 0 && tokens.length <= 7 && field.every((w) => tokens.includes(w));
}

/**
 * Other names for the same job, for a job asked for by name ("lawyers" are attorneys and counsel too). Only names
 * that are the same job: a paralegal is not a lawyer, a nurse is not a doctor.
 */
const SAME_JOB: string[][] = [
  ['lawyer', 'attorney', 'counsel', 'solicitor', 'barrister', 'general counsel'],
  ['doctor', 'physician', 'surgeon', 'medical doctor'],
  ['recruiter', 'talent acquisition', 'sourcer', 'headhunter'],
  ['software engineer', 'software developer', 'programmer', 'coder', 'member of technical staff', 'mts'],
  ['site reliability engineer', 'sre'],
  ['ml engineer', 'mle'],
  ['ux researcher', 'user researcher', 'ux research', 'user research'],
  ['sales development representative', 'sales development rep', 'sdr'],
  ['business development representative', 'business development rep', 'bdr'],
  ['registered nurse', 'rn'],
  ['data scientist', 'data science'],
  ['professor', 'lecturer'],
  ['postdoc', 'postdoctoral', 'post doctoral', 'post doc'],
  ['journalist', 'reporter', 'correspondent'],
  ['realtor', 'real estate agent', 'real estate broker'],
];
/** Recruiters, and nobody else of the people team. */
const RECRUITERS = ['recruiter', 'recruiting', 'talent acquisition', 'sourcer', 'headhunter'];
/** Wider names, whose own title people seldom write. One way only: an iOS engineer is a mobile one, not the reverse. */
const ALSO_SAID: Record<string, string[]> = {
  // (a "summer analyst" asked for is that, and no other intern)
  intern: ['internship', 'co op', 'summer analyst', 'summer associate'],
  'summer intern': ['intern', 'internship', 'co op', 'summer analyst', 'summer associate'],
  bizops: ['business operations', 'biz ops', 'strategy and operations', 'strategy operations'],
  'business operations': ['bizops', 'biz ops'],
  // whom they recruit is before the word, which a recruiter's own title rarely says
  'tech recruiter': RECRUITERS,
  'tech recruiting': RECRUITERS,
  'technical recruiter': RECRUITERS,
  'technical recruiting': RECRUITERS,
  'technology recruiter': RECRUITERS,
  'technology recruiting': RECRUITERS,
  'university recruiter': RECRUITERS,
  'university recruiting': RECRUITERS,
  'campus recruiter': RECRUITERS,
  'campus recruiting': RECRUITERS,
  'talent acquisition': RECRUITERS,
  // a registered nurse is a nurse, and a nurse may be another kind
  nurse: ['rn'],
  nursing: ['nurse', 'rn'],
  faculty: ['professor', 'lecturer', 'instructor'],
  mobile: ['ios', 'android'],
  'mobile engineer': [
    'mobile developer',
    'ios engineer',
    'ios developer',
    'android engineer',
    'android developer',
  ],
  'mobile developer': [
    'mobile engineer',
    'ios engineer',
    'ios developer',
    'android engineer',
    'android developer',
  ],
  'frontend engineer': ['frontend developer'],
  'backend engineer': ['backend developer'],
  'fullstack engineer': ['fullstack developer'],
  'web engineer': ['web developer'],
  'ios developer': ['ios engineer'],
  'ios engineer': ['ios developer'],
  'android developer': ['android engineer'],
  'android engineer': ['android developer'],
  infra: ['infrastructure'],
  'infra engineer': ['infrastructure engineer'],
  qa: ['quality assurance'],
  comms: ['communications'],
  communications: ['comms'],
  pr: ['public relations'],
  'public relations': ['pr'],
  partnerships: ['partnership'],
  teaching: ['teacher', 'instructor'],
  undergrad: ['undergraduate'],
};
Object.setPrototypeOf(ALSO_SAID, null);
/** Jobs close enough that someone in one may do the other: found as likely, never as the job itself. */
const NEAR_JOB: Record<string, string[]> = {
  'ui designer': ['ux designer', 'product designer'],
  'ux designer': ['ui designer', 'product designer'],
  'product designer': ['ux designer', 'ui designer'],
};
Object.setPrototypeOf(NEAR_JOB, null);
export const nearJobs = (words: string): string[] =>
  // ("senior UX designer": the level is checked apart)
  NEAR_JOB[words.trim().replace(/^(?:senior|junior|lead|staff|principal) /, '')] ?? [];

/**
 * The words of one subject, which people write for the same work. Every other word is only itself and its plural: two
 * words that start alike ("physician" and "physical", "security" and "securities") are as often two lines of work.
 */
const SAME_WORD: Record<string, string> = Object.fromEntries(
  [
    'finance financial',
    'accounting accountant',
    'banking banker',
    'nurse nursing',
    'teacher teaching',
    'trader trading',
    'quant quantitative',
    'editor editorial editing',
    'writer writing',
    'strategy strategist strategic',
    'statistics statistician statistical',
    'mathematics mathematician mathematical math',
    'economist economics economic',
    'photographer photography',
    'pharmacist pharmacy',
    'dentist dental dentistry',
    'therapist therapy',
    'scientist science',
    'trainer training',
    'coach coaching',
    'planner planning',
    'insurance insurer',
    'clinic clinical clinician',
    'electronics electronic',
    'property properties',
    'podcast podcaster podcasting',
    'biochemist biochemistry',
    'chemist chemistry',
    'auditor audit auditing',
    'architect architecture',
    'administrator administration administrative',
    'communications communication comms',
    'analytics analytic',
    'robotics robot robotic',
    'genetics genetic geneticist',
    'environment environmental',
    'political politics',
    'machine machines',
    'infrastructure infra',
    'platform platforms',
    'operator operators',
    'journalist journalism',
    'education educator educational',
    'legal law',
    'investment investments investing',
    'postdoc postdoctoral',
    'cybersecurity security',
  ].flatMap((g) => g.split(' ').map((w, _, all) => [w, all[0]!])),
);
Object.setPrototypeOf(SAME_WORD, null);
/** One form for the words that say the same subject ("biologist", "biology", "biological"). */
export const subjectOf = remembered((w): string => {
  const own = SAME_WORD[w];
  if (own) return own;
  const science = /^(\w{2,}olog)(?:y|ies|ists?|ical)$/.exec(w)?.[1];
  if (science) return science;
  // (never "securities" as the plural of "security": in a title it is the market)
  const one = w.length > 3 && /[^su]s$/.test(w) && !/(?:ics|ies|is)$/.test(w) ? w.slice(0, -1) : w;
  return SAME_WORD[one] ?? one;
});

/** A partner who works beside a team or sells through others, and is no partner of a firm. */
const OTHER_PARTNER =
  /\b(?:business|people|talent|hr|human resources|design|channel|alliance|technology|solutions?|sales|customer|client|marketing|delivery|strategic|learning|community|success|research|product|creative|brand|media|content|program|recruiting|staffing|care|teaching|training|education|innovation|thought|engineering|data)(?: \w+)? partner\b|\bpartner (?:manager|management|marketing|success|sales|engineer|engineering|development|program|solutions|account|operations|enablement|relations|lead|director|specialist|experience|support)\b/;
/** An associate of a shop or a lab, and "associate" as the step of another job ("Associate Product Manager"). */
const OTHER_ASSOCIATE =
  /\b(?:sales|store|retail|warehouse|fulfil?lment|team|desk|service|services|support|shipping|receiving|stock|grocery|bakery|deli|cashier|floor|kitchen|production|manufacturing|distribution|guest|summer|(?<!equity )research|clinical|lab|laboratory|postdoctoral|teaching) associate\b|\bassociate (?!attorney\b|lawyer\b|counsel\b|at\b|in\b|of\b|and\b|&|i+\b|\d)\S/;
/** Whether a title is a partner or an associate of a firm, for those words asked for alone. */
export function isRungOfFirm(title: string, rung: 'partner' | 'associate'): boolean {
  const other = rung === 'partner' ? OTHER_PARTNER : OTHER_ASSOCIATE;
  return itemsOf(title).some((x) => {
    const t = normalizeTitle(x);
    return new RegExp(`\\b${rung}s?\\b`).test(t) && !other.test(t);
  });
}

/** Everyday asks that are no one's title word for word, and who they are. */
type Said = { title?: string; org?: string; seniority?: SearchSeniority; families: readonly TitleFamily[] };
/** The chiefs, VPs, heads and directors, and who founded or runs the firm. A chief of staff runs none of it. */
const leads = (r: Said): 'yes' | undefined => {
  const t = normalizeTitle(ownTitle(r.title ?? '')).replace(/\bchief of staff\b.*$/, ' ');
  return r.seniority &&
    LEADERSHIP.includes(r.seniority) &&
    /\b(?:chief|c[a-z]{1,2}o|president|vp|head|director|founder|(?:managing|general) partner)\b/.test(t)
    ? 'yes'
    : undefined;
};
const chiefOf = (r: Said): 'yes' | undefined =>
  r.seniority === 'c_level' &&
  /\bchief\b|\bpresident\b|\bc[a-z]{1,2}o\b/.test(normalizeTitle(ownTitle(r.title ?? ''))) &&
  !/\bchief of staff\b/.test(normalizeTitle(r.title))
    ? 'yes'
    : undefined;
const FREELANCE =
  /\b(?:freelanc(?:e|er|ing)|self[- ]employed|independent (?:\w+ )?(?:consultant|contractor|designer|developer|writer|artist|producer|photographer|researcher|journalist|advisor))\b/i;
const CRYPTO = /\b(?:crypto\w*|blockchain|web ?3|defi|bitcoin|ethereum|nfts?)\b/i;
const freelances = (r: Said): 'yes' | undefined =>
  FREELANCE.test(`${r.title ?? ''} | ${r.org ?? ''}`) ? 'yes' : undefined;
const inCrypto = (r: Said): 'likely' | undefined =>
  CRYPTO.test(`${r.title ?? ''} | ${r.org ?? ''}`) ? 'likely' : undefined;
const SPECIAL_ASKS: Record<string, (r: Said) => 'yes' | 'likely' | undefined> = {
  leader: leads,
  leadership: leads,
  'c suite': chiefOf,
  'c level': chiefOf,
  cxo: chiefOf,
  operator: (r) => {
    const t = normalizeTitle(r.title);
    if (/^operator$|^operator (?:and|&) /.test(t)) return 'yes';
    return r.families.includes('operations') || /\b(?:coo|chief operating officer)\b/.test(t)
      ? 'likely'
      : undefined;
  },
  freelancer: freelances,
  freelance: freelances,
  crypto: inCrypto,
  cryptocurrency: inCrypto,
  blockchain: inCrypto,
  web3: inCrypto,
  'web 3': inCrypto,
};
Object.setPrototypeOf(SPECIAL_ASKS, null);
/** How an everyday ask is checked ("leaders", "freelancers", "crypto"), when it is one. */
export const specialAsk = (said: string) => SPECIAL_ASKS[normalizeTitle(singularTitle(said))];

/** A title asked for, with the other names of the same job. A level before it stays ("senior iOS developer"). */
export function sameJobTitles(words: string): string[] {
  const w = words.trim();
  const names = (x: string) => {
    const one = x.replace(/s$/, '');
    return ALSO_SAID[x] ?? ALSO_SAID[one] ?? SAME_JOB.find((g) => g.includes(x) || g.includes(one));
  };
  const own = names(w);
  if (own) return [...new Set([w, ...own])];
  const m = /^((?:senior|junior|staff|principal|lead|head of|director of|vice president of) )(.+)$/.exec(w);
  if (m) return [w, ...(names(m[2]!) ?? []).filter((x) => x !== m[2]).map((x) => `${m[1]}${x}`)];
  const after = /^(.+)( (?:intern|lead|manager|director))$/.exec(w);
  return [
    w,
    ...((after && names(after[1]!)) ?? []).filter((x) => x !== after![1]).map((x) => `${x}${after![2]}`),
  ];
}

/**
 * The items of a title. Two kinds of one job are both it: "UI/UX Designer" is a UI designer and a UX designer, where
 * "Founder/Engineer" is two jobs already.
 */
const itemsOf = remembered((title): readonly string[] =>
  title
    .replace(PAST_ASIDE, ' ')
    .split(/\s*[,;|•·]\s*|\s+[-–—]\s+/)
    .flatMap((item) => {
      const parts = item.split(/\s*\/\s*/).filter((x) => x.trim());
      if (parts.length < 2) return [item];
      const noun = /^\S+\s+(.+)$/.exec(parts.at(-1)!.trim())?.[1];
      if (!noun || !JOB_NOUN.test(noun.toLowerCase())) return parts;
      const last = noun.split(' ').at(-1)!;
      return parts.flatMap((x, i) =>
        i === parts.length - 1 || JOB_NOUN.test(normalizeTitle(x)) || fieldFamily(x) === 'investing'
          ? [x]
          : [...new Set([`${x} ${noun}`, `${x} ${last}`])],
      );
    }),
);

/**
 * How a title says a job asked for by name. 'yes': it is the title, or one item of it ("Doctor", "Founder, Tax
 * Lawyer"). 'likely': the words are there in a longer line, which may only mention the job ("Text a safe and free AI
 * doctor", "I show up before the lawyer has to"): a reader settles it.
 */
export function titleSays(title: string | undefined, queryWords: string): 'yes' | 'likely' | undefined {
  if (!title) return undefined;
  let found: 'yes' | 'likely' | undefined;
  // (an "assistant to the CEO" asked for is looked for with the CEO in it)
  const said = ownTitle(queryWords) === queryWords ? ownTitle(title) : title;
  for (const item of itemsOf(said)) {
    if (!item.trim() || !titleHasWords(item, queryWords)) continue;
    const t = normalizeTitle(item);
    if (t === queryWords.trim() || t.split(' ').filter(Boolean).length <= 6) return 'yes';
    found = 'likely';
  }
  return found;
}

/**
 * The field a job's last word belongs to, which people write for the job itself: "Data Science @ Acme", "Product Design
 * Lead", "Program Management Intern".
 */
const FIELD_OF_JOB: Record<string, string> = {
  engineer: 'engineering',
  scientist: 'science',
  designer: 'design',
  manager: 'management',
  consultant: 'consulting',
  recruiter: 'recruiting',
  banker: 'banking',
  analyst: 'analytics',
};
Object.setPrototypeOf(FIELD_OF_JOB, null);
/** What may follow the field for it to be the job: nothing, a level, a second field. Not another job's own word. */
const AFTER_FIELD =
  /^(?:intern|internship|lead|leader|manager|director|head|fellow|team|and|&|\+|i|ii|iii|iv|\d)$/;

/** A title in the words its holder wrote, without accents, dots and capitals: "B.S. in Économie" is "bs in economie". */
const plainOf = (title: string) =>
  foldAccents(title)
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/\b(?:swe|sde)\b/g, 'software engineer');
const ITEMS = /\s*[,;:|•·▪/+&()[\]–—]\s*|\s+-\s+|\s+and\s+/;
const PAST_ITEM = /^(?:ex|former|formerly|previous|previously|prev|past|incoming|aspiring|future)\b/;

/** A job said as a job. At a school it is what they do there: "Physician", "Postdoc", "Head Coach", "Registrar". */
const JOB_NOUN =
  /\b(?:\w+(?:neer|ist|yst|gner|oper|nager|cher|iter|ultant|arian|ographer|ordinator|istrator)|programmer|interns?|internship|co op|lead|head|director|president|chief|officer|founder|partner|associate|assistant|fellow|staff|architect|professor|prof|lecturer|instructor|dean|provost|chancellor|faculty|trustee|doctor|physician|surgeon|resident|nurse|clinician|paramedic|emt|aide|postdoc|postdoctoral|post doctoral|post doc|scholar|investigator|counsel|counselor|attorney|lawyer|paralegal|clerk|coach|trainer|advisor|adviser|tutor|mentor|ambassador|member|volunteer|representative|editor|author|producer|director|supervisor|superintendent|inspector|planner|buyer|broker|banker|trader|auditor|controller|comptroller|registrar|bursar|curator|operator|driver|worker|helper|cook|chef|guard|secretary|sysadmin|admin|webmaster|accountant|assistantship|gsi|gsr|ta|ra|pi|pm|vp|ceo|cto|coo|cfo|cio|sre|mle|mts)s?\b/;
/** Work a school employs people for, which nobody takes a degree in. Said alone it is the office they work in. */
const SCHOOL_OFFICE =
  /\b(?:talent|recruit\w*|human resources|hr|people operations|people ops|payroll|admissions?|enrollment|athletics|facilities|maintenance|custodial|housing|dining|it|information technology|help ?desk|(?:tech|technical|customer|user|desktop) support|business development|partnerships|fundraising|advancement|major gifts|(?:donor|alumni|media|community|government|external|public) (?:relations|affairs)|student (?:affairs|success|services|life)|career services|advising|operations(?! research)|sales|procurement|purchasing|outreach|product management|strategy|growth|consulting|customer|compliance|procurement|administrative|office|department|services|teaching|coaching|(?<!operations )research|lab|laboratory|clinic)\b|^(?:product|development|events|security|administration|library|legal)$|\b(?:facilities|network|platform|security|dev ?ops|infrastructure|site reliability|data|web|cloud|it|field|sales|solutions|support|customer|product|building|campus|plant|production|broadcast|audio|sound) engineering\b/;

const DEGREE =
  /\b(?:bs|bsc|ba|bba|beng|btech|bfa|ms|msc|ma|mba|meng|mtech|mfa|mfin|macc|mph|mpp|mps|phd|dphil|edd|jd|llm|llb|md|dds|dmd|pharmd|dnp|masters?|bachelors?|doctorate|doctoral)\b/;
/** Says in so many words that they study: a student, a major, a candidate for a degree, a class year. */
const SAYS_STUDY = [
  /\b(?:students?|student athletes?|undergrad(?:uate)?s?|freshman|sophomore)$/,
  /^(?:\w+ ){0,3}(?:students?|undergrad(?:uate)?s?) (?:at|in|of|studying|majoring|pursuing|from|with)\b/,
  // a major in the army is not one, and "Major Accounts" are accounts
  /(?<!^)(?<!\b(?:army|marines?|corps|force|sergeant|guard) )\b(?:majors?|minors?)$/,
  /\b(?:major|minor)(?:s|ing)? in\b|\b(?:majoring|minoring|studying|pursuing)\b|\bclass of (?:20)?\d\d\b|\bdegree\b/,
  new RegExp(`(?:${DEGREE.source}|\\bgraduate\\b).*\\bcandidates?$`),
];
const WORK_TOO = new Set(
  'finance accounting business marketing architecture design communications journalism nursing'.split(' '),
);
const oneOf = (words: string[]) => `\\b(?:${[...new Set(words)].join('|')})\\b`;
/** What schools teach and no school has an office for: a title that is this and nothing more is a major. */
const SUBJECT = new RegExp(
  [
    oneOf(FIELDS.filter((f) => !WORK_TOO.has(f.key)).flatMap((f) => f.said)),
    String.raw`\b(?!(?:bio|nano)?technology\b)\w+ology\b`,
    String.raw`\b(?:\w+ (?:studies|sciences?|engineering)|engineering|operations research|astronomy|geography|genetics|robotics|informatics|business administration|public administration|information systems|hci|human computer interaction|philosophy|religion|classics|kinesiology|humanities|liberal arts|pre ?med|pre ?law|premed|prelaw|entrepreneurship)\b`,
  ].join('|'),
);
/** A subject that is also a job at a school ("Marketing", "Finance", "Design"): the title alone does not say which. */
const SUBJECT_OR_WORK = new RegExp(
  `${oneOf(FIELDS.filter((f) => WORK_TOO.has(f.key)).flatMap((f) => f.said))}|${String.raw`\b(?:analytics|advertising|public relations|real estate|supply chain|management|machine learning|artificial intelligence|ml|ai|cyber ?security|law|medicine|education|film|ux)\b`}`,
);

/**
 * What a title says of studying. 'said': it says so itself ("CS Student", "MBA Candidate", "Economics major").
 * 'subject': it is a subject and no job ("Mechanical Engineering", "CS + Econ"), which beside a school is a major.
 * 'either': a subject that is a job too ("Marketing"), which takes more about the person to settle. Undefined: a job, or
 * words that are neither, which never count as studying: a missed major shows one extra person, a job taken for a major
 * hides a real match.
 */
export type StudyRead = 'said' | 'subject' | 'either' | undefined;
const studyOf = remembered((title): Exclude<StudyRead, undefined> | 'none' => {
  const found = new Set<string>();
  for (const item of plainOf(title).replace(NOT_A_STUDENT, ' , work , ').split(ITEMS)) {
    const t = item
      .replace(/[^a-z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t || PAST_ITEM.test(t)) continue;
    if (SAYS_STUDY.some((re) => re.test(t))) found.add('said');
    else if (JOB_NOUN.test(t) || SCHOOL_OFFICE.test(t)) return 'none';
    else {
      const degree = DEGREE.test(t);
      const subject = SUBJECT.test(t);
      const either = SUBJECT_OR_WORK.test(t);
      // "BS Computer Science", and the one subject no company has a team for
      if ((degree && (subject || either)) || t === 'computer science') found.add('said');
      else if (subject) found.add('subject');
      // "PhD", "MD": what they are studying for, or what they have
      else if (either || degree) found.add('either');
    }
  }
  return found.has('said')
    ? 'said'
    : found.has('subject')
      ? 'subject'
      : found.has('either')
        ? 'either'
        : 'none';
});
export function readStudy(title: string | undefined): StudyRead {
  const r = title ? studyOf(title) : 'none';
  return r === 'none' ? undefined : r;
}

/** Whether a title is surely what someone studies: it says so, or it is a subject beside a school's name. */
export function isStudy(title: string | undefined, atSchool: boolean): boolean {
  const r = readStudy(title);
  return r === 'said' || (atSchool && r === 'subject');
}

/** What makes an engineer a software one, whatever else the same words say ("Manufacturing Software Engineer"). */
const SAYS_SOFTWARE =
  /\b(?:software|developer|programmer|coder|full ?stack|front ?end|back ?end|web|mobile|ios|android|cloud|dev ?ops|sre|site reliability|data|ai|ml|artificial intelligence|machine learning|deep learning|nlp|computer vision|llm)\b/;
/**
 * The other branches of engineering, by name. A closed list: most words an engineer's title carries say what kind of
 * software it is ("Algorithmic Trading", "Geospatial", "Conversational"), so a word not here rules nobody out.
 */
const BRANCH = String.raw`(?:mechanical|electrical|electromechanical|chemical|civil|structural|biomedical|biological|bioprocess|industrial|environmental|geotechnical|geological|agricultural|architectural|metallurgical|mechatronics?|thermal|thermodynamics|thermofluids?|fluids?|combustion|turbines?|optical|optics|photonics|hydraulics?|hydrology|pneumatics?|aeronautical|aerodynamics?|aerospace|aeronautics|avionics|astronautical|propulsion|spacecraft|satellite|flight|nuclear|petroleum|reservoir|drilling|mining|materials|metallurgy|polymers?|ceramics?|composites?|manufacturing|process(?! automation)|hvac|mep|piping|plumbing|welding|automotive|powertrain|vehicle|marine|naval|ocean|acoustics?|audio|sound|broadcast|clinical|medical|traffic|transportation|highway|bridge|rail|railway|construction|water|water resources|wastewater|sanitary|irrigation|soil|food|textiles?|plastics?|forest|forestry|hardware|electronics|circuits?|pcb|analog|asic|fpga|vlsi|rtl|rf|antenna|semiconductor|silicon|wafer|power|battery|energy|plant|packaging|lab|laboratory|tissue|biomaterials|cnc|mecanic[oa]|meccanic[oa]|electric[oa]|eletric[oa]|elettric[oa]|electronic[oa]|eletronic[oa]|electromecanic[oa]|mecatronic[oa]|quimic[oa]|chimic[oa]|estructural|estrutural|ambiental|ambientale|aeronautic[oa]|aeroespacial|biomedic[oa]|geotecnic[oa]|industriale|civile|agronom[oa]|(?:de|em) (?:minas|materiales|materiais|petroleo|producao|alimentos))`;
/** What may stand between the branch and "engineer" and leave it that branch: "Manufacturing Systems Engineer". */
const BRANCH_AFTER =
  'systems?|design|development|test|testing|project|product|equipment|controls?|maintenance|automation|field|quality|validation|research|integration|operations|safety|reliability|engineering|senior|staff|lead|principal|associate|junior|plant|component|device|devices|embedded|firmware';
const ENGINEER_WORD = String.raw`(?:bio)?engineer(?:ing|s)?`;
const ENGINEER_ABROAD = '(?:ingenier[oa]|engenheir[oa]|ingegnere|ingenieur[a-z]*)';
const BRANCH_ENGINEER = new RegExp(
  String.raw`\b${BRANCH}(?: (?:${BRANCH_AFTER}|${BRANCH}))* ${ENGINEER_WORD}\b|\b${ENGINEER_WORD} (?:intern |manager )?(?:in |of )?${BRANCH}$|\b${ENGINEER_ABROAD} (?:en |in )?${BRANCH}\b|\bbioengineer(?:ing|s)?\b`,
);
const ONLY_BRANCH = new RegExp(
  String.raw`^${BRANCH}(?: (?:${BRANCH_AFTER}|${BRANCH}|team|group|department))*$`,
);
const ANY_ENGINEER = new RegExp(String.raw`\b(?:${ENGINEER_WORD}|${ENGINEER_ABROAD})\b`);

/** The engineers a title names, each in its own words: "AI/Electrical Engineer" is an AI engineer and an electrical one. */
function titleItems(title: string): string[] {
  return plainOf(title)
    .split(/\s*[,;|•·()[\]–—]\s*|\s+-\s+/)
    .flatMap((segment) => {
      const parts = segment
        .split(/\s*[/&+]\s*|\s+and\s+/)
        .map((x) =>
          x
            .replace(/[^a-z0-9 ]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter(Boolean);
      const at = parts.findIndex((x) => ANY_ENGINEER.test(x));
      return parts.map((x, i) => (i < at && !JOB_NOUN.test(x) ? `${x} engineer` : x));
    });
}

/**
 * Whether a title is an engineer's in a branch other than software ("Chemical Engineer", "Lab Automation Engineer").
 * Only the words that name the engineer are read for software, so "Electrical Engineer, AI Hardware" is electrical; and
 * with two engineers named, one that is not of another branch is enough to keep the person.
 */
const otherBranch = remembered((title): boolean => {
  const items = titleItems(title);
  const engineers = items.filter((t) => ANY_ENGINEER.test(t));
  // "Engineering Intern, Mechanical": the branch stands beside an engineer who names none
  const beside = items.some((t) => ONLY_BRANCH.test(t));
  if (!engineers.length) return beside && items.every((t) => ONLY_BRANCH.test(t));
  return engineers.every(
    (t) => !SAYS_SOFTWARE.test(t) && (BRANCH_ENGINEER.test(t) || (beside && PLAIN_ENGINEER.test(t))),
  );
});
const PLAIN_ENGINEER =
  /^(?:(?:senior|staff|lead|principal|associate|junior|student|graduate|summer|project|design|test|research) )*engineer(?:ing|s)?(?: (?:intern|internship|co op|manager|lead|student|director|i|ii|iii|iv|\d))*$/;
export function isOtherEngineering(title: string | undefined): boolean {
  return !!title && otherBranch(title);
}

/** A word that may stand between two words of a title without making it another job. */
const BETWEEN_OK =
  /^(?:of|the|and|&|development|senior|staff|principal|lead|technical|associate|group|ii|iii|2|3)$/;

/** Whether a title's normalized words contain every word of a query title ("product manager" in "senior product manager, payments"). */
export function titleHasWords(title: string, queryWords: string): boolean {
  const words = queryWords.trim().split(' ').filter(Boolean);
  if (!words.length) return false;
  const tokens = normalizeTitle(title).split(' ').filter(Boolean);
  const is = (token: string, w: string) => token === w || token === `${w}s`;
  // the words in the order asked, close together: "venture partner" is in "Venture Partner, Europe" and in "Venture &
  // Growth Partner", and not in "design partner to top venture capital firms"
  const last = words.length - 1;
  const field = last > 0 ? FIELD_OF_JOB[words[last]!] : undefined;
  const from = (start: number, k: number): boolean => {
    if (k === words.length) return true;
    const end = k === 0 ? tokens.length : Math.min(tokens.length, start + 3);
    for (let i = start; i < end; i++) {
      // a vice president is not the president
      const vice = k === 0 && words[0] === 'president' && tokens[i - 1] === 'vice';
      if (!vice && is(tokens[i]!, words[k]!) && from(i + 1, k + 1)) return true;
      if (k === last && tokens[i] === field && (!tokens[i + 1] || AFTER_FIELD.test(tokens[i + 1]!)))
        return true;
      // between two words asked for, only a word that does not change the job ("Software Development Engineer")
      if (k > 0 && !BETWEEN_OK.test(tokens[i]!)) return false;
    }
    return false;
  };
  return from(0, 0);
}
