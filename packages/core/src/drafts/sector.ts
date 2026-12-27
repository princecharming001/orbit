import type { Sector, Seniority } from '../types';

const FINANCE_TITLE =
  /\b(investment bank|banking analyst|ib analyst|analyst, (m&a|tmt|healthcare|fig|leveraged)|associate, (m&a|tmt|healthcare|fig)|vice president|managing director|\bvp\b|\bmd\b|private equity|hedge fund|equity research|capital markets|sales and trading|trading|asset management|wealth management|portfolio manager|\bm&a\b|leveraged finance|\bfig\b|\btmt\b|corporate finance|venture capital|investor)\b/i;
const FINANCE_ORG =
  /\b(goldman|morgan stanley|jpmorgan|j\.p\. morgan|bank of america|bofa|citi|barclays|ubs|credit suisse|deutsche bank|evercore|lazard|moelis|pjt|centerview|jefferies|rbc|wells fargo|houlihan|guggenheim|perella|rothschild|blackstone|kkr|apollo|carlyle|tpg|bain capital|jane street|citadel|two sigma|de shaw|point72|millennium|bridgewater|sequoia|a16z|andreessen|accel|benchmark|jump trading|hudson river trading|optiver|susquehanna|drw|imc trading|tower research|akuna|lightspeed venture|founders fund|greylock|kleiner|index ventures|general catalyst|insight partners|tiger global|coatue)\b/i;
/** An org name that says what kind of firm it is ("... Trading", "... Capital", "... Ventures"). */
const FINANCE_ORG_WORD =
  /\b(trading|securities|capital|ventures|venture partners|investments|asset management)\b/i;
const CONSULTING_TITLE =
  /\b(consultant|engagement manager|business analyst|associate consultant|case team|principal|partner|senior associate)\b/i;
const CONSULTING_ORG =
  /\b(mckinsey|bain|bcg|boston consulting|deloitte|accenture|kearney|oliver wyman|l\.?e\.?k\.?|roland berger|strategy&|pwc|ey|kpmg|ey-parthenon|alixpartners|fti)\b/i;
const TECH_TITLE =
  /\b(software|engineer|engineering|developer|\bswe\b|\bsde\b|product manager|product lead|\bpm\b|designer|\bux\b|data scientist|machine learning|\bml\b|research scientist|technical program|devops|infrastructure|platform|frontend|backend|full[- ]?stack|security engineer|solutions engineer|founder|cto)\b/i;
const TECH_ORG =
  /\b(google|meta|apple|amazon|microsoft|netflix|stripe|figma|notion|anthropic|openai|airbnb|uber|lyft|doordash|snowflake|databricks|datadog|ramp|brex|linear|vercel|coinbase|robinhood|plaid|square|block|shopify|salesforce|adobe|nvidia|palantir|scale ai|rippling|ramp)\b/i;

/** Titles a bank, a fund or a consulting firm uses that say nothing by themselves about the industry. */
const GENERIC_FINANCE_TITLE =
  /\b(analyst|associate|vice president|\bvp\b|director|principal|partner|banker|invest\w*|trader|research|intern|summer)\b/i;
const GENERIC_CONSULTING_TITLE = /\b(analyst|associate|consult\w*|principal|partner|intern|summer)\b/i;

/**
 * A line of work with norms of its own that is none of finance, consulting or tech: what a physician, a lawyer, a
 * Hill staffer or a reporter is asked has nothing to do with the industry the student is recruiting for. `peer` is a
 * student like the user, whatever they study.
 */
export type OtherField = 'medicine' | 'law' | 'public_service' | 'creative' | 'education' | 'peer';

const MEDICINE_TITLE =
  /\b(physician|surgeon|surgery|hospitalist|attending|medical (resident|student|director|fellow)|resident physician|chief resident|cardiolog\w*|oncolog\w*|pediatric\w*|radiolog\w*|anesthesi\w*|dermatolog\w*|psychiatr\w*|neurolog\w*|obstetric\w*|ob-?gyn|internist|family medicine|internal medicine|emergency medicine|nurse|\brn\b|physician assistant|physician associate|\bpa-c\b|dentist|orthodontist|\bdds\b|\bdmd\b|pharmacist|physical therapist|occupational therapist|veterinarian|\bdvm\b|optometrist|clinician|paramedic|\bemt\b|m\.d\.|\bmd[,/ -]+phd\b|\bdo\b,)\b/i;
const MEDICINE_ORG =
  /\b(hospitals?|medical (center|centre|group|school|college)|clinics?|health (system|network|partners|care)|healthcare|school of medicine|college of medicine|children's|kaiser|mayo|cleveland clinic|mass general|johns hopkins medicine|mount sinai|cedars|dental|pharmacy|urgent care)\b/i;
const LAW_TITLE =
  /\b(attorney|lawyer|counsel|paralegal|law clerk|judicial clerk|clerk to|judge|justice|magistrate|litigat\w*|solicitor|barrister|prosecutor|public defender|district attorney|esq\.?|j\.?d\.? candidate|law student|legal (intern|fellow|assistant|aid|director|officer)|summer associate)\b/i;
const LAW_ORG =
  /\b(llp|l\.l\.p\.|law (firm|offices?|group|school|center|clinic)|school of law|attorneys|legal (aid|services|defense)|public defender|district attorney|court|aclu|kirkland|skadden|latham|cravath|wachtell|sullivan & cromwell|davis polk|simpson thacher|paul,? weiss|gibson,? dunn|sidley|jones day|white & case|ropes & gray|cooley|wilson sonsini|fenwick|orrick|covington|wilmerhale|debevoise|weil,? gotshal|quinn emanuel|baker mckenzie|dla piper|hogan lovells)\b/i;
const PUBLIC_TITLE =
  /\b(legislative (assistant|aide|director|correspondent|fellow|counsel)|staff assistant|press secretary|communications director|policy (analyst|advisor|adviser|associate|fellow|director|manager|lead|researcher)|program officer|research fellow|senior fellow|campaign (manager|staff|organizer)|field organizer|organizer|foreign service|diplomat|city council|council ?member|mayor|senator|congress(man|woman|ional)|state representative|assembly ?member|commissioner|city manager|executive director|development (director|associate|officer)|grant(s)? (manager|writer)|case ?worker|social worker)\b/i;
const PUBLIC_ORG =
  /\b(u\.?s\.? (senate|house)|senate|house of representatives|congress|white house|department of|dept\.? of|\bagency\b|administration|city of|state of|county of|town of|government|embassy|consulate|united nations|\bun\b|unicef|brookings|rand corporation|urban institute|cato|heritage foundation|\baei\b|csis|council on foreign relations|foundation|nonprofit|non-profit|\bngo\b|teach for america|peace corps|americorps|habitat for humanity|red cross|institute for)\b/i;
const CREATIVE_TITLE =
  /\b(reporter|journalist|editor|correspondent|columnist|producer|screenwriter|staff writer|writer|author|showrunner|film ?maker|director of photography|cinematographer|(film|creative|art|music|casting|artistic) director|photographer|illustrator|animator|(graphic|fashion|interior|motion|game|sound|costume|set) designer|musician|composer|songwriter|actor|actress|talent agent|literary agent|agent trainee|publicist|curator|copywriter|anchor|podcaster|architect|artist|stylist)\b/i;
const NOT_CREATIVE =
  /\b(underwriter|technical writer|solutions architect|software architect|cloud architect|data architect|enterprise architect|security architect|product director)\b/i;
const CREATIVE_ORG =
  /\b(the (new york|los angeles|financial) times|washington post|wall street journal|the atlantic|the new yorker|new yorker|vox|buzzfeed|politico|axios|reuters|associated press|bloomberg news|npr|bbc|cnn|msnbc|nbc|abc news|cbs|fox news|espn|vice|conde nast|condé nast|hearst|magazine|newspaper|news\b|gazette|tribune|herald|media|studios?|pictures|records|entertainment|publishing|publishers|press\b|broadcasting|productions|a24|pixar|disney|warner|paramount|universal|sony music|caa|wme|uta|theat(er|re)|gallery|museum)\b/i;
const EDUCATION_TITLE =
  /\b(teacher|school (principal|counselor|psychologist)|superintendent|headmaster|head of school|instructional coach|librarian|admissions (officer|counselor)|academic advis[oe]r|career (advis[oe]r|counselor|coach))\b/i;
const EDUCATION_ORG =
  /\b((elementary|middle|high|public|charter|prep|preparatory|day) schools?|school district|unified school|academy|kipp|k-12|board of education)\b/i;
const PEER_TITLE =
  /\b(student|undergraduate|undergrad|freshman|sophomore|class of ['’]?\d{2,4}|b\.?[sa]\.? candidate|mba candidate|graduate student|grad student|incoming\b[^,;|]{0,40}\b(analyst|intern|associate|consultant|engineer|swe|pm))\b/i;

/**
 * The other line of work a person is in, when their title or employer says so. Read before the student's own target
 * industry is assumed: a banker-to-be who writes to a lawyer is not writing to a banker.
 */
export function fieldOf(person: { title?: string; org?: string; industry?: string }): OtherField | undefined {
  const t = person.title ?? '';
  const o = `${person.org ?? ''} ${person.industry ?? ''}`;
  if (ACADEMIC_TITLE.test(t)) return undefined;
  // a student first: a law or medical student is asked what a student is asked, not what a partner is
  if (
    PEER_TITLE.test(t) &&
    !/\b(phd|ph\.d|doctoral)\b/i.test(t) &&
    !/\b(affairs|services|success|life|programs?)\b/i.test(t)
  )
    return 'peer';
  if (
    LAW_TITLE.test(t) ||
    (LAW_ORG.test(o) && !/\b(engineer|developer|recruit|marketing|analyst)\b/i.test(t))
  )
    return 'law';
  if (
    MEDICINE_TITLE.test(t) ||
    (/\b(m\.?d\.?|doctor|dr\.?|resident|fellow)\b/i.test(t) && MEDICINE_ORG.test(o))
  )
    return 'medicine';
  if (CREATIVE_TITLE.test(t) && !NOT_CREATIVE.test(t) && !TECH_ORG.test(o)) return 'creative';
  if (PUBLIC_TITLE.test(t) && !/\bexecutive director\b/i.test(t)) return 'public_service';
  if (PUBLIC_ORG.test(o) && !TECH_TITLE.test(t) && !FINANCE_TITLE.test(t)) return 'public_service';
  if (/\bexecutive director\b/i.test(t) && !FINANCE_ORG.test(o) && !FINANCE_ORG_WORD.test(person.org ?? ''))
    return 'public_service';
  if (EDUCATION_TITLE.test(t) || (EDUCATION_ORG.test(o) && !TECH_TITLE.test(t))) return 'education';
  if (CREATIVE_ORG.test(o) && !TECH_TITLE.test(t) && !FINANCE_TITLE.test(t) && !isRecruiter(t) && t.trim())
    return 'creative';
  return undefined;
}

export function sectorOf(
  person: { title?: string; org?: string; industry?: string },
  userFunctions: string[] = [],
): Sector {
  const t = `${person.title ?? ''}`;
  const o = `${person.org ?? ''} ${person.industry ?? ''}`;
  if (
    FINANCE_ORG.test(o) ||
    FINANCE_ORG_WORD.test(person.org ?? '') ||
    /\b(fintech|investment bank|banking|private equity|trading|asset management|finance|financial)\b/i.test(
      person.industry ?? '',
    )
  ) {
    // "Associate Product Manager" is a PM; "Associate, M&A" is a banker.
    const bankingTitle =
      /\b(analyst|vice president|managing director)\b/i.test(t) ||
      /\bassociate\b(?!\s+(product|software|design|data|engineer|program))/i.test(t);
    if (TECH_TITLE.test(t) && !bankingTitle) return 'tech';
    return 'finance';
  }
  if (CONSULTING_ORG.test(o) || /\bconsulting\b/i.test(person.industry ?? '')) return 'consulting';
  // a lawyer, a physician, a staffer, a reporter, a fellow student: none of the student's target industries
  if (fieldOf(person)) return 'general';
  // "Vice President of Engineering" at Apple is an engineer, not a banker
  if (FINANCE_TITLE.test(t) && !TECH_TITLE.test(t) && !TECH_ORG.test(o)) return 'finance';
  if (CONSULTING_TITLE.test(t) && !TECH_TITLE.test(t)) return 'consulting';
  if (
    TECH_TITLE.test(t) ||
    TECH_ORG.test(o) ||
    /\b(software|technology|tech|ai|saas|internet)\b/i.test(person.industry ?? '')
  )
    return 'tech';
  // a professor is asked about their research, never in the register of the student's target industry
  if (ACADEMIC_TITLE.test(t)) return 'general';
  // the student's own target stands in for someone whose firm Orbit does not recognise (a boutique bank is in no
  // list), but only when their title could be a job in that industry: a brand manager is not a banker
  const f = userFunctions[0];
  const none = !t.trim();
  if (f === 'ib' || f === 'finance' || f === 'vc' || f === 'quant')
    return none || GENERIC_FINANCE_TITLE.test(t) ? 'finance' : 'general';
  if (f === 'consulting') return none || GENERIC_CONSULTING_TITLE.test(t) ? 'consulting' : 'general';
  if (f === 'swe' || f === 'pm' || f === 'design' || f === 'data') return none ? 'tech' : 'general';
  return 'general';
}

/** A professor, lecturer, dean or other faculty title: an academic, never a junior employee. */
export const ACADEMIC_TITLE =
  /\b(professor|prof\.|lecturer|faculty|dean|provost|postdoc(toral)?|principal investigator|department chair)\b/i;

export function seniorityOf(title: string | undefined): Seniority {
  const t = (title ?? '').toLowerCase();
  if (!t) return 'mid';
  // "Associate Professor" and "Assistant Professor" are faculty, not associates; a postdoc is early in a career
  if (ACADEMIC_TITLE.test(t)) return /\bpostdoc/.test(t) ? 'mid' : 'senior';
  const execTitle =
    /\b(ceo|cfo|coo|cto|chief|founder|co-founder|partner|managing director|\bmd\b|managing partner|president|general partner|head of|svp|evp)\b/.test(
      t,
    );
  const onlyVicePresident =
    /\bpresident\b/.test(t) &&
    /\b(vice|assistant|associate|executive assistant to the)\s+president\b/.test(t) &&
    !/\b(ceo|cfo|coo|cto|chief|founder|co-founder|partner|managing director|\bmd\b|managing partner|general partner|head of|svp|evp)\b/.test(
      t,
    );
  if (execTitle && !onlyVicePresident) return 'exec';
  if (
    /\b(vice president|\bvp\b|director|principal|senior manager|group product manager|staff|distinguished|engineering manager|engagement manager|project leader|case team leader|lead)\b/.test(
      t,
    )
  )
    return 'senior';
  if (/\b(intern|analyst|associate|junior|new grad|graduate|entry)\b/.test(t) && !/senior/.test(t))
    return 'junior';
  return 'mid';
}

/**
 * Job titles of people who hire for a company: recruiters, sourcers, talent acquisition, university and campus
 * recruiting, early careers, HR partners. Whole titles, not words anywhere: a Campus Ambassador, a Strategic Sourcing
 * Analyst, a Talent Show producer or a sorority's Recruitment Chair is not a recruiter.
 */
const RECRUITER_TITLE = new RegExp(
  [
    String.raw`\brecruit(?:er|ers|ing|ment)\b`,
    String.raw`\b(?:talent|technical|tech|recruiting)\s+sourc(?:er|ing)\b`,
    String.raw`\bsourcer\b`,
    String.raw`\btalent\s+(?:acquisition|partner|lead|manager|advisor|specialist|team|attraction)\b`,
    String.raw`\b(?:head|director|vp|vice president|manager)\s*(?:of|,)?\s*talent\b`,
    String.raw`\b(?:early|emerging)\s+(?:careers?|talent)\b`,
    String.raw`\b(?:university|campus|college|student)\s+(?:relations|recruiting|programs?\s+(?:lead|manager|coordinator))\b`,
    String.raw`\b(?:hr|human resources|people)\s+(?:business\s+)?partner\b`,
    String.raw`\b(?:hr|human resources)\s+(?:generalist|manager|director|lead|specialist|coordinator|associate)\b`,
    '^(?:hr|human resources)$',
  ].join('|'),
  'i',
);
/** Student or volunteer roles that use the same words: a fraternity's Recruitment Chair, a Campus Ambassador. */
const NOT_RECRUITER = /\b(?:chair(?:man|woman|person)?|ambassador|captain|rush|procurement|supply)\b/i;

export function isRecruiter(title: string | undefined): boolean {
  const t = title?.trim() ?? '';
  return RECRUITER_TITLE.test(t) && !NOT_RECRUITER.test(t);
}

/** "junior", "sophomore", "first-year MBA student" from graduation year and degree, as of `now`. */
export function yearLabel(gradYear: number | undefined, degree: string | undefined, now: Date): string {
  const d = (degree ?? '').toUpperCase();
  const grad = /\b(MBA|MS|MSC|MENG|MA|PHD|JD|MPA|MPP|MFIN)\b/.test(d);
  // a PhD runs four to seven years: which year it is cannot be told from the graduation year, so it is not said
  if (/\bPHD\b|\bDPHIL\b|DOCTOR/.test(d)) return 'PhD student';
  // an associate degree (AA, AS, AAS) is two years: first-year or second-year, never "senior"
  const twoYear = /^(AA|AS|AAS|AAT|AST|AFA|A\.A\.?|A\.S\.?)$|\bASSOCIATE\b/.test(d.trim());
  if (!gradYear) return grad ? `${d.includes('MBA') ? 'MBA' : 'graduate'} student` : 'student';
  const academicYear = now.getMonth() >= 7 ? now.getFullYear() + 1 : now.getFullYear();
  const left = gradYear - academicYear;
  if (twoYear) return left >= 1 ? 'first-year' : 'second-year';
  if (grad) {
    const program = d.includes('MBA') ? 'MBA' : d.includes('PHD') ? 'PhD' : "master's";
    if (left >= 1) return `first-year ${program} student`;
    return `second-year ${program} student`;
  }
  if (left <= 0) return 'senior';
  if (left === 1) return 'junior';
  if (left === 2) return 'sophomore';
  return 'first-year';
}

export function classYear(gradYear: number | undefined): string {
  return gradYear ? `'${String(gradYear).slice(2)}` : '';
}

/**
 * Playbook: one bump for everyone; a second, graceful "last word" only in finance and consulting, where two
 * follow-ups are expected. The user's setting is the ceiling.
 */
export function maxBumpsFor(sector: Sector, settingsMax: number): number {
  const cap = sector === 'finance' || sector === 'consulting' ? 2 : 1;
  return Math.max(0, Math.min(settingsMax, cap));
}

const BANK_ORG =
  /\b(goldman|morgan stanley|jpmorgan|j\.p\. morgan|bank of america|bofa|citi|barclays|ubs|credit suisse|deutsche bank|evercore|lazard|moelis|pjt|centerview|jefferies|rbc|wells fargo|houlihan|guggenheim|perella|rothschild)\b/i;
const PE_ORG = /\b(blackstone|kkr|apollo|carlyle|tpg|bain capital)\b/i;
const TRADING_ORG =
  /\b(jane street|citadel|two sigma|de shaw|point72|millennium|bridgewater|jump trading|hudson river trading|optiver|susquehanna|drw|imc trading|tower research|akuna)\b/i;
const VC_ORG =
  /\b(sequoia|a16z|andreessen|accel|benchmark|lightspeed venture|founders fund|greylock|kleiner|index ventures|general catalyst|ventures|venture partners)\b/i;

/**
 * Which kind of finance firm a known organization is. `sectorOf` calls all of these "finance", but a venture firm, a
 * buyout fund or a trading firm has no investment banking team. Undefined when the firm is not one we know.
 */
export function financeFirmKind(org: string | undefined): 'bank' | 'pe' | 'trading' | 'vc' | undefined {
  const o = org ?? '';
  if (VC_ORG.test(o)) return 'vc';
  if (PE_ORG.test(o)) return 'pe';
  if (TRADING_ORG.test(o)) return 'trading';
  if (BANK_ORG.test(o)) return 'bank';
  return undefined;
}

const BIG_TECH_ORG =
  /\b(google|alphabet|meta|facebook|apple|amazon|aws|microsoft|netflix|nvidia|salesforce|adobe|oracle|ibm|intel|uber|airbnb|linkedin|tiktok|bytedance)\b/i;

/**
 * The kind of firm, finer than the sector, for what a question to someone there can sensibly be about: a banker has a
 * group, a consultant an office and a staffing model, a trader a desk, an investor a fund, a startup founder early
 * hires. Asking a venture partner "how juniors get staffed" or a quant partner about "the office" reads as mail-merge.
 */
export type FirmKind =
  | 'bank'
  | 'pe'
  | 'trading'
  | 'vc'
  | 'consulting'
  | 'big_tech'
  | 'startup'
  | 'tech'
  | 'academic'
  | 'other';

/**
 * `userFunctions`: the student's targets, for a person Orbit knows nothing about. A student going into venture who
 * writes to someone with no title or firm on record is asked a venture question, never one about "your bank".
 */
export function firmKindOf(
  person: { title?: string; org?: string; industry?: string },
  sector: Sector,
  userFunctions: string[] = [],
): FirmKind {
  const t = person.title ?? '';
  if (ACADEMIC_TITLE.test(t)) return 'academic';
  // an engineer or a PM at a bank or a trading firm is asked what an engineer is asked
  const known = sector === 'tech' ? undefined : financeFirmKind(person.org);
  if (known) return known;
  if (/\b(quant\w*|trader|trading)\b/i.test(t)) return 'trading';
  if (/\b(venture|general partner)\b/i.test(t) || /\bventure/i.test(person.industry ?? '')) return 'vc';
  if (sector === 'finance') {
    if (/\bprivate equity\b/i.test(`${t} ${person.industry ?? ''}`)) return 'pe';
    // nothing on record says this is a bank: the finance sector came from the student's own target
    const nothingKnown = !t.trim() && !(person.org ?? '').trim() && !(person.industry ?? '').trim();
    if (nothingKnown && userFunctions[0] === 'vc') return 'vc';
    return 'bank';
  }
  if (sector === 'consulting') return 'consulting';
  if (sector === 'tech') {
    if (BIG_TECH_ORG.test(person.org ?? '')) return 'big_tech';
    if (
      /\b(founder|co-founder|cofounder|founding|ceo|cto)\b/i.test(t) ||
      /\bstartup\b/i.test(person.industry ?? '')
    )
      return 'startup';
    return 'tech';
  }
  return 'other';
}

/**
 * Peer (analyst, associate, consultant, engineer: two to six years ahead) or senior (VP, director, principal,
 * manager, partner, founder). A senior person has not had a "first year" in a long time and is asked what they look
 * for, not what their onboarding was like.
 */
export function isSeniorTitle(title: string | undefined): boolean {
  const s = seniorityOf(title);
  return s === 'senior' || s === 'exec';
}

/**
 * Where the student's cycle stands for this kind of firm. Bank summer analyst recruiting for summer Y runs early: most
 * seats are filled between January and June of Y-1, so in the fall a junior writing about a summer internship is
 * late, and a note that asks what to know "before recruiting starts" or tells a recruiter "I'm planning to apply this
 * cycle" reads as someone who has not done the homework. Consulting, trading and tech summer recruiting runs in the
 * fall of Y-1, so October is on time there. `late` only for a bank and a summer or internship cycle with a year.
 */
export function cycleTiming(firm: FirmKind, cycleLabel: string | undefined, now: Date): 'late' | 'on_time' {
  if (firm !== 'bank') return 'on_time';
  const l = cycleLabel ?? '';
  if (!/\b(summer|intern)/i.test(l)) return 'on_time';
  const y = Number(l.match(/\b(20\d\d)\b/)?.[1]);
  if (!y) return 'on_time';
  // from July 1 of the year before the summer
  return now.getTime() >= Date.UTC(y - 1, 6, 1) ? 'late' : 'on_time';
}
