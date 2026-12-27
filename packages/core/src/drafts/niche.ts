/**
 * Niche drafting playbooks (plan 30). One resolver says which situation a message is in (an IB coffee chat, a lab
 * position, a startup role that is open now...), and one playbook per niche says what that niche expects at each
 * step: the first message, the follow-up, the reply and the thank-you. Both draft prompts (the server's composeDraft
 * and the browser's LLM draft) read these, so the niche logic lives in one place. The norms are written from public
 * guidance, cited per niche, in Orbit's own words; nothing is copied from a source.
 *
 * Who the recipient is comes before the industry the student is aiming at: another student, a recruiter, a clinician, a
 * lawyer, someone in public service or in creative work each have norms of their own (drafts/sector.ts fieldOf).
 *
 * A situation no playbook covers resolves to `general`; a goal can carry its own short brief (`goalBrief`, written
 * once when the goal is set) that rides along with the general playbook, so a niche Orbit did not pre-build still
 * gets its norms.
 */
import { ASK_RULES, functionsFromText } from '../knowledge/index';
import type { ComposedMessage, GoalKind, MessageKind, Sector } from '../types';
import { type FirmKind, fieldOf, firmKindOf, isRecruiter, sectorOf } from './sector';

export type Niche =
  | 'ib_coffee_chat'
  | 'consulting_coffee_chat'
  | 'finance_coffee_chat'
  | 'tech_recruiting'
  | 'startup_job'
  | 'research_position'
  | 'research_collaboration'
  | 'fundraising'
  | 'sales'
  | 'hiring'
  | 'advice'
  | 'cofounder'
  | 'community'
  | 'medicine'
  | 'law'
  | 'public_service'
  | 'creative'
  | 'recruiter'
  | 'peer'
  | 'general';

export interface NicheInput {
  goalKind: GoalKind;
  /** the goal's title, description and the student's aim, in their words */
  goalText?: string;
  recipient: { title?: string; org?: string; industry?: string };
  /** the student's target functions ("Investment Banking", "Software Engineering") */
  targetFunctions?: string[];
  /** the student's degree ("BS", "PhD"): a PhD writing to a professor is a collaboration, an undergraduate a position */
  degree?: string;
}

const JOB_NOW =
  /\b(hiring|open (role|position)s?|job (post|posting|listing)|apply(ing)? (for|to)|founding (engineer|ml|designer|pm)|new[- ]grad|full[- ]time (role|job)|internship at (a|an) (startup|seed|series))/i;
const STARTUP_GOAL = /\b(startups?|seed|series [ab]|early[- ]stage|yc|y combinator|founding)\b/i;
const RESEARCH_GOAL =
  /\b(research (position|assistant|opportunit|experience|lab)|undergrad(uate)? research|\bRA\b|lab position|join (a|the|their|his|her) (lab|group)|(a|the) lab\b|reu\b|urop\b|pura\b|research this (summer|fall|spring|winter))/i;
const COLLAB_GOAL = /\b(collaborat|co-?author|joint (paper|project)|research partner)/i;
const GRAD_DEGREE = /\b(phd|ph\.d|doctoral|postdoc)\b/i;

const FUNCTION_CODES = new Set(['ib', 'finance', 'vc', 'quant', 'consulting', 'swe', 'pm', 'design', 'data']);

/**
 * The student's target as function codes. The browser stores codes; a goal on the server carries role names in the
 * student's words ("Investment Banking Summer Analyst") or none at all, so those and the goal's own text are read.
 * Only for a student who is recruiting or asking for advice: a founder's goal says nothing of the kind.
 */
export function targetCodes(i: Pick<NicheInput, 'goalKind' | 'goalText' | 'targetFunctions'>): string[] {
  const given = i.targetFunctions ?? [];
  const codes = given.filter((f) => FUNCTION_CODES.has(f));
  if (codes.length) return codes;
  if (i.goalKind !== 'recruiting' && i.goalKind !== 'advice') return [];
  return functionsFromText([...given, i.goalText ?? ''].join('. ')).filter((f) => FUNCTION_CODES.has(f));
}

/** Which playbook a message follows. Pure and deterministic: the same inputs always give the same niche. */
export function nicheFor(i: NicheInput): Niche {
  const goal = i.goalText ?? '';
  const fns = targetCodes(i);
  const sector: Sector = sectorOf(i.recipient, fns);
  const firm: FirmKind = firmKindOf(i.recipient, sector, fns);
  switch (i.goalKind) {
    case 'fundraising':
    case 'sales':
    case 'hiring':
    case 'cofounder':
    case 'community':
      return i.goalKind;
    case 'collaboration':
      return firm === 'academic' && !GRAD_DEGREE.test(i.degree ?? '') && RESEARCH_GOAL.test(goal)
        ? 'research_position'
        : 'research_collaboration';
    default:
      break;
  }
  // recruiting and advice: the recipient and the words of the goal decide
  if (firm === 'academic' || RESEARCH_GOAL.test(goal))
    return GRAD_DEGREE.test(i.degree ?? '') || COLLAB_GOAL.test(goal)
      ? 'research_collaboration'
      : 'research_position';
  // who they are comes before the industry the student is aiming at: another student, then a recruiter, then a line
  // of work with norms of its own (a physician, a lawyer, a staffer, a reporter)
  const field = fieldOf(i.recipient);
  if (field === 'peer') return 'peer';
  if (firm === 'startup' && (JOB_NOW.test(goal) || STARTUP_GOAL.test(goal))) return 'startup_job';
  if (STARTUP_GOAL.test(goal) && JOB_NOW.test(goal) && !field) return 'startup_job';
  if (isRecruiter(i.recipient.title)) return 'recruiter';
  if (field === 'medicine' || field === 'law' || field === 'public_service' || field === 'creative')
    return field;
  if (firm === 'bank') return 'ib_coffee_chat';
  if (firm === 'consulting') return 'consulting_coffee_chat';
  if (firm === 'pe' || firm === 'vc' || firm === 'trading') return 'finance_coffee_chat';
  if (firm === 'big_tech' || firm === 'tech' || firm === 'startup') return 'tech_recruiting';
  return i.goalKind === 'advice' ? 'advice' : 'general';
}

/** The step of a conversation a message is: what the playbook says differs for each. */
export type NicheStep = 'first' | 'follow_up' | 'reply' | 'thank_you' | 'other';

export function stepOf(kind: MessageKind): NicheStep {
  switch (kind) {
    case 'first_touch':
    case 'warm_first_touch':
    case 'outreach':
    case 'intro_request':
    case 'referral_ask':
      return 'first';
    case 'bump':
      return 'follow_up';
    case 'reply':
    case 'schedule':
      return 'reply';
    case 'thank_you':
      return 'thank_you';
    default:
      return 'other';
  }
}

export interface NichePlaybook {
  /** a short name for logs and the chat ("an IB coffee chat") */
  label: string;
  first: string;
  followUp: string;
  reply: string;
  thankYou: string;
  /** what this field still expects once the two have dealt with each other: asking for more, keeping in touch */
  known: string;
  /** a first message's word range */
  firstWords: [number, number];
  /** where the norms come from, checked 2026-11-03 */
  sources: string[];
}

const COMMON_FOLLOW_UP =
  'Open by pointing back to the first note in a few words ("Following up on my note from last week about ..."), then who the student is and the real link in one clause written for someone who may not remember the first note ("I am a junior at UT studying finance"), never as if they should. Add one new, true line of context, stated and never asked: something of the student’s from the inputs the first note did not use (a role, a project, a result), or a fact about them from the facts. The only question in the message is the same ask, in one line. Plain words, short sentences. Never "just bumping this", "circling back", "bringing this to the top of your inbox" or "in case it got buried", and no guilt.';

/** What every reply that sets up a call does, whatever the niche. */
const COMMON_REPLY =
  'If they named a time, check it against the free hours and take it when it is free; never turn down a free time they offered. Otherwise offer two or three exact start times (day, date, time and zone) inside the free hours that fit the week they named, at different times of day. Say how long and phone or video. Never write "I\'m flexible, pick a time": choosing is the student\'s job. Only when nothing free fits, give the scheduling link or ask for two times that suit them. Never invent availability or hours the inputs do not give. Thanks in a few words, no gushing, no new questions.';

export const NICHE_PLAYBOOKS: Record<Niche, NichePlaybook> = {
  ib_coffee_chat: {
    label: 'an investment banking coffee chat',
    first:
      'Four to six short sentences. Open with the real link (same school or club, a referral, a shared employer) or one specific thing about their group. One line on who the student is, only the most relevant fact. Ask for 15 to 20 minutes by phone or Zoom to hear how they chose their group and what their first year has been like. Never a job, an interview, a referral, "openings" or a resume in a first message. Sign off with the full name.',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP} Bankers expect a follow-up; two in total is normal.`,
    reply:
      'They said yes: thank them in a few words, then offer two or three concrete times from the free slots (or take the time they gave), say phone or Zoom and how long, and stop. No new questions, no pitch.',
    thankYou:
      'Within a day of the call: one specific thing they said and what the student will do with it, then a light permission to keep in touch. Never ask for a referral in the thank-you.',
    known:
      'Help from a banker the student has already talked with is never asked as "can you refer me" or "can you get me an interview". In the thread they already have, around when the student applies: say which program or group the application is for and ask what else would help, or who else on the team is worth a conversation, and offer the resume. An update (an application in, a superday, an offer) is one or two lines and asks for nothing.',
    firstWords: [60, 120],
    sources: [
      'https://mergersandinquisitions.com/investment-banking/recruitment/networking/',
      'https://www.wallstreetoasis.com/forum/investment-banking/what-kind-of-networking-cold-emails-do-you-respond-to',
      'https://banking-at-michigan.squarespace.com/s/Email-Guide-for-IB-Recruitment-2.pdf',
    ],
  },
  consulting_coffee_chat: {
    label: 'a consulting coffee chat',
    first:
      'Four to six short sentences. Open with the real link (school, club, office city) or one specific thing about their practice or office. One line on who the student is. Ask for 15 to 20 minutes to hear how they chose the firm and their office or practice, and what their first year of staffing was like. Never a referral, an interview or "openings" in a first message.',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply:
      'They said yes: thank them briefly, take their time or offer two or three concrete times from the free slots, confirm the medium and length, and stop.',
    thankYou:
      'Within a day: one specific thing they said (about staffing, the case, the office) and what the student took from it, then a light permission to stay in touch.',
    known:
      'Help from a consultant the student has already talked with is asked lightly: say which office and role the application is for, ask what would help or whether they would be comfortable passing the resume along, and make no easy to say. An update after a case interview or an offer is one or two lines and asks for nothing.',
    firstWords: [60, 120],
    sources: [
      'https://mergersandinquisitions.com/investment-banking/recruitment/networking/',
      'https://www.preplounge.com/en/blog/finance/investment-banking/interview/cold-email-ib',
    ],
  },
  finance_coffee_chat: {
    label: 'a coffee chat in private equity, venture or trading',
    first:
      'Four to six short sentences. The real link or one specific thing about their firm or a deal or post of theirs. One line on who the student is. Ask for 15 to 20 minutes on how they made the move into their seat and what the work is really like. Never a job or a referral in a first message.',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply:
      'They said yes: thank them briefly, offer two or three concrete times from the free slots or take theirs, confirm the medium and length.',
    thankYou: 'Within a day: one specific thing they said and what the student will do with it.',
    known:
      'Someone in private equity, venture or trading the student has already talked with is never asked outright for a job or a referral: say what the student is applying to and ask what would help or who else is worth talking to. An update is one or two lines and asks for nothing.',
    firstWords: [60, 120],
    sources: ['https://mergersandinquisitions.com/investment-banking/recruitment/networking/'],
  },
  tech_recruiting: {
    label: 'a recruiting chat with an engineer, PM or designer',
    first:
      'Three to five sentences. The real link or one specific thing about their team or product. One line of proof about the student (something they built, with a result, or a link) rather than adjectives. Ask for 15 minutes on what the team owns and how they got there. Never a referral to a stranger in a first message.',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply:
      'They said yes: thank them briefly, offer two or three concrete times from the free slots or take theirs, confirm the length.',
    thankYou: 'Within a day: one specific thing they said and what the student will do with it.',
    known:
      'Between people who have talked, a direct referral ask is normal in tech: one named role, with its link or job ID when the inputs give one, one line on fit by way of something the student built, the resume offered, and an easy out. One role, never a list.',
    firstWords: [50, 110],
    sources: ['https://www.1752.vc/learn/how-to-cold-email-a-startup-founder-for-a-job'],
  },
  startup_job: {
    label: 'a note to a startup about a role it is hiring for now',
    first:
      'Direct and concrete, 60 to 130 words. Name the role (from the topic or facts) and one specific thing about the product or a recent post or launch, with the student\'s own short reaction to it (what it made them think, never a summary). Proof of work is the heart of it: the student\'s strongest project or job from the inputs, by name, with what it did and its number or result and the tools used, in one or two plain sentences, and its link when the inputs give one (a GitHub or portfolio link goes in as it is). Never "I can share what I have built": show it. One line on why this company now, tied to the student. The ask: a short call about the role, or the best way to be considered. Subject names the role and the proof in a few words ("Backend intern: Go retry queue, 80% fewer failures"). Interest in the open role is welcome here; never "any openings?", never a referral ask to a stranger, never "passionate about startups".',
    followUp:
      'After about a week, three or four sentences: point back to the first note and the role in a few words, the student\'s proof again in one clause (the project by name and its number), then one new, concrete thing tied to their product or a post of theirs: a specific idea (what, for whom, how the student would try it), a short take on their launch, or a new piece of work with its result or link. "I keep thinking about your product" is not new. The same ask in one line. Stop after two follow-ups.',
    reply:
      'They want to talk: say yes and name the role once, take their time or offer two or three concrete times from the free slots, and answer what they asked (a GitHub link, hours, a start date) with what the student gave, including the link itself when the inputs have it. One concrete thing the student would bring up only if it comes from the inputs. Short.',
    thankYou:
      'Within a day: thank them, one thing from the conversation that made the role more interesting, and anything promised (a link, a sample) or when it will come.',
    known:
      'Short and concrete: where things stand with the role, one new piece of work or a result (its link when the inputs give one), and the one next step asked for.',
    firstWords: [60, 130],
    sources: [
      'https://www.1752.vc/learn/how-to-cold-email-a-startup-founder-for-a-job',
      'https://nextplayso.substack.com/p/extremely-practical-advice-for-getting',
      'https://www.colinkeeley.com/blog/cold-email-your-way-into-an-internshipjob-at-any-startup',
    ],
  },
  research_position: {
    label: 'an undergraduate asking about a place in a lab',
    first:
      'Formal and warm: "Dear Professor X" (a PhD student or postdoc by first name). 80 to 180 words in two or three short paragraphs. Name one specific paper or project of theirs from the facts and one honest sentence on what drew the student to it, never a copied summary. Their year and major, the relevant coursework or skills, any lab or project experience, or plainly that they are new and eager to learn. Their availability (hours a week, which terms) when the inputs give it. One ask, a single question: whether there might be a place for an undergraduate in the lab (to a PhD student or postdoc: whether they would have 15 minutes to talk about getting started). Never two questions joined by "or". Offer to send a CV and transcript; never say they are attached. Never flattery, never asking about pay first. Subject names the research area and that they are an undergraduate.',
    followUp:
      'After one to two weeks, three short polite sentences, 40 to 70 words, never a second copy of the first note: point back to it and the paper or project it named; year and major with the student’s most relevant skill or result in one clause (a course grade, a tool, a project) and the availability in hours a week or terms when the inputs give it; then the same ask and the offer of a CV and transcript. Professors are busy and a follow-up is normal.',
    reply:
      "Answer exactly what they asked (availability, interests, CV) with what the student gave and nothing more. Weekly availability for lab work (hours a week, which days, which terms) comes only from the student's own words; the calendar's free hours are for meeting times only and never stand in for it. When the student gave no weekly availability, say they will send their schedule. Offer times from the free hours if a meeting is proposed. When they asked about a paper, a review or a project, one honest sentence on it. Say the CV or transcript will follow today rather than claiming an attachment, and only when they asked for it. Short and formal.",
    thankYou:
      'After meeting: thank them, one thing they said about the project, and the next step that was agreed (a reading, a start date, a form).',
    known:
      'A professor or lab member the student has met or worked with is still written to in full sentences, with the greeting the conversation already uses ("Professor X" until they sign with a first name). A recommendation letter is asked as whether they could write a strong one, with the program, the deadline when the inputs give it, the course or project and term they know the student from, and the offer of a CV, transcript and draft statement; three to four weeks of notice at least. An update names the work done, not feelings about it.',
    firstWords: [80, 180],
    sources: [
      'https://urop.mit.edu/students/resources/approaching-faculty/email-templates/',
      'https://exl.cns.utexas.edu/do-research/find-research-lab/how-reach-out-professors',
      'https://our.unc.edu/find/emails-to-faculty/',
      'https://pcur.princeton.edu/2025/04/21/cracking-cold-emails-reaching-out-to-professors-in-a-way-that-works/',
    ],
  },
  research_collaboration: {
    label: 'a researcher proposing a collaboration',
    first:
      'Precise and collegial, 50 to 150 words. One specific question about their paper and the overlap with the student’s own work, named concretely. The ask: a 20 minute call to compare notes, or whether they would be open to it. Never flattery, never a vague "let’s collaborate".',
    followUp: `After about two weeks, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply: 'Answer what they said, propose concrete times from the free slots if they want to talk, short.',
    thankYou: 'After the call: the one idea agreed on and the next step with its owner.',
    known:
      'Collegial and exact: the result, draft or question since they last spoke, the one decision or next step wanted, and who does what.',
    firstWords: [50, 150],
    sources: ['https://urop.mit.edu/students/resources/approaching-faculty/email-templates/'],
  },
  fundraising: {
    label: 'a founder writing to an investor',
    first:
      'Crisp, numbers first: two lines on what the company does and why now, one line of traction only if the inputs give one, then "would you be open to a look?" Never a valuation, a fake deadline or the whole pitch.',
    followUp: `After about a week, two sentences with one new number or milestone if the inputs give one. ${COMMON_FOLLOW_UP}`,
    reply:
      'Answer what they asked, offer times from the free slots, and send what they asked for if the inputs have it.',
    thankYou: 'After the meeting: thank them, the one question they raised and when the answer comes.',
    known:
      'An investor the founder has met gets news, never a nudge: one or two numbers or milestones since they last talked when the inputs give them, anything that was promised (the deck, an answer) or when it comes, and one clear next step. Under about 120 words. After two notes with no answer, stop asking and only send updates.',
    firstWords: [50, 120],
    sources: ['packages/core/src/knowledge/fundraising.md'],
  },
  sales: {
    label: 'a first sales note',
    first:
      'Short and concrete: the trigger or a specific observation about them, what the product does for people like them in plain words with one result if the inputs give one, then "worth a quick look?" with an out.',
    followUp: `After about a week, one new reason it matters to them now. ${COMMON_FOLLOW_UP}`,
    reply: 'Answer what they said and offer times from the free slots. No feature list.',
    thankYou: 'After the call: the one problem they named and the next step.',
    known:
      'Someone already spoken with: the problem they named, the one thing that changed since (a result, a release, a date), and the next step in one line. No feature list, no pressure.',
    firstWords: [40, 90],
    sources: ['packages/core/src/knowledge/sales.md'],
  },
  hiring: {
    label: 'a founder recruiting someone',
    first:
      'Direct and respectful of their current job: why them (something they built or did), the company and stage and the one thing that makes the role interesting, then "open to hearing about it?"',
    followUp: `After about a week, one new line about the role or the team. ${COMMON_FOLLOW_UP}`,
    reply: 'Answer what they asked and offer times from the free slots.',
    thankYou: 'After the call: thank them and the next step.',
    known:
      'A candidate already spoken with: what was agreed last, the one new fact about the role or the team, and the next step. They have a job: no pressure and an easy no.',
    firstWords: [50, 110],
    sources: ['packages/core/src/knowledge/hiring.md'],
  },
  advice: {
    label: 'asking someone for advice',
    first:
      'Warm and humble: the real link, the one question only this person can answer, and 15 to 20 minutes with an easy out. Never "any advice you have", never "be my mentor".',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply: 'Thank them briefly, take their time or offer two or three concrete times from the free slots.',
    thankYou: 'Within a day: what they said and what the student will do with it.',
    known:
      'A mentor or adviser hears from the student every month or two at most: what the student did with their last advice and what came of it, then at most one small question. Never an update on everything, never a new favour each time.',
    firstWords: [50, 120],
    sources: ['packages/core/src/knowledge/advice.md'],
  },
  cofounder: {
    label: 'looking for a co-founder',
    first:
      'Peer to peer: what the student is building and why, why this person (what they built or spent years inside), and 20 minutes to compare notes on the problem. Never equity or titles.',
    followUp: `After about a week, one new line on the problem or progress. ${COMMON_FOLLOW_UP}`,
    reply: 'Answer what they said and offer times from the free slots.',
    thankYou: 'After the call: the one thing to try next and who does it.',
    known:
      'Peer to peer: what moved on the problem since they last talked, and the one thing to try or decide next.',
    firstWords: [50, 120],
    sources: ['packages/core/src/knowledge/cofounder.md'],
  },
  community: {
    label: 'an invitation to an event or group',
    first:
      'Friendly and concrete: the named event or group with the date and place, who else is coming if the inputs say so, why this person would add something, and a plain invitation.',
    followUp: 'Closer to the date, one line with the details and the invitation again.',
    reply: 'Confirm the details they asked about.',
    thankYou: 'After the event: thank them for coming and one thing from it.',
    known: 'Friendly and short: the date, the place and the one thing wanted from them.',
    firstWords: [40, 100],
    sources: ['packages/core/src/knowledge/community.md'],
  },
  medicine: {
    label: 'a pre-health student writing to a clinician',
    first:
      '"Dear Dr. <last name>," (a physician assistant or nurse practitioner by Ms. or Mr.), 80 to 150 words. Who the student is comes first: year, school and that they are pre-med or pre-health. Why this clinician or specialty in one honest line, and how the student found them. Any clinical or volunteer experience from the inputs, or plainly that they are starting out. One ask: whether their clinic or hospital allows students to shadow and, if so, whether the student could; or a short conversation about the path when shadowing is not what the student is after. Offer to complete whatever paperwork or training the site requires, and give availability only when the inputs give it. Never assume shadowing is allowed, never mention patients or cases, never ask for a letter of recommendation in a first message.',
    followUp:
      'After about a week, two or three sentences: point back to the first note, year and school in one clause, the same ask, and availability when the inputs give it. Clinicians are busy and one follow-up is normal.',
    reply:
      'They said yes: thank them in a few words, give concrete days and times, and say the student will complete any HIPAA or site requirements they named. They said no: thank them and ask whether a short conversation, or a colleague who takes students, would be possible.',
    thankYou:
      'Within a few days of shadowing or talking: one specific thing the student learned, never anything that could identify a patient, and what they will do next.',
    known:
      'A clinician the student has shadowed or talked with: something specific the student learned, never anything that could identify a patient. A letter of recommendation is asked only once shadowing or work with them went well, naming the program and the deadline when the inputs give it, with three to four weeks of notice. "Dr. X" stays until they sign with a first name.',
    firstWords: [80, 150],
    sources: [
      'https://students-residents.aamc.org/aspiring-docs-fact-sheets-get-experience/shadowing-doctor',
      'https://prehealth.wisc.edu/wp-content/uploads/2016/06/Sample-Shadowing-Request-E-mail.pdf',
      'https://aed.ua.edu/wp-content/uploads/2013/05/Shadowing-Etiquette.pdf',
    ],
  },
  law: {
    label: 'a student writing to a lawyer',
    first:
      'Polite and exact, 90 to 160 words. "Dear Ms. or Mr. <last name>," unless the inputs show a first-name tie; a judge is "Judge <last name>". Open with the referrer or the shared school when there is one, else one specific thing about their practice, a matter or an article of theirs from the facts. One line on the student: year, school and the area of law they are drawn to, with a clinic, internship or course when the inputs give one. Ask for 15 to 20 minutes of advice on their practice area and path, and make plain that advice is what the student is after. Never ask for a job or an interview, never send a list of questions to answer by email, never mention pay.',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply:
      'They said yes: thank them briefly, take their time or offer two or three concrete times from the free slots, offer to call or come to their office, and stop.',
    thankYou:
      'Within a day or two: the one or two things they said that helped and what the student will do with them; when they named people to talk to, say the student will write to them.',
    known:
      'A lawyer the student has talked with: what the student did with their advice, and whether they wrote to the people the lawyer named. More names or a view on a decision can be asked; a job never is. The greeting the conversation already uses stays.',
    firstWords: [90, 160],
    sources: [
      'https://hls.harvard.edu/bernard-koteen-office-of-public-interest-advising/opia-job-search-toolkit/sample-networking-emails-and-thank-you-notes/',
      'https://hls.harvard.edu/wp-content/uploads/2022/08/UC-Hastings-School-of-Law-Informational-Interviews.pdf',
    ],
  },
  public_service: {
    label: 'a student writing to someone in government, policy or a nonprofit',
    first:
      'Four to six sentences, 70 to 130 words. Open with the real connection: the same state or district, the same school, a referrer, or one specific piece of their work (a report, a bill, a program) from the facts. Year, major and the issue the student cares about in one line. Ask for 20 minutes by phone, video or coffee to hear how they got into the office or organization and what experience helps. "Dear Ms., Mr. or Dr. <last name>," to someone senior or not yet met. Never ask to be hired, never ask about a posted vacancy in their own office, never ask about their principal\'s positions or any work that is not public.',
    followUp:
      'After about a week, once, two or three sentences: point back to the first note and make the ask smaller (15 minutes, or the name of someone else to talk to). Then stop.',
    reply:
      'They said yes: thank them briefly, take their time or offer two or three concrete times from the free slots around their schedule, and keep to the length asked for.',
    thankYou:
      'Within a day or two: one specific thing they said and what the student will do with it, and a light ask to stay in touch.',
    known:
      'Someone in government, policy or a nonprofit the student has talked with: one specific thing they said and what came of it, a line on where the search stands, and at most a pointer wanted (who else to talk to, where openings are posted). Never ask them to hire, never ask about work of their office that is not public.',
    firstWords: [70, 130],
    sources: [
      'https://employment.senate.gov/wp-content/uploads/2023/05/Guide-to-Networking.pdf',
      'https://alumni.stanford.edu/career-connections/cold-contacting-an-alum-here-s-what-you-should-do/',
    ],
  },
  creative: {
    label: 'a student writing to someone in media or creative work',
    first:
      'Short, 60 to 120 words, by first name. Open with one specific piece of their work from the facts (an article, an episode, a film, a design) and the student\'s own short reaction to it, never a summary. Who the student is in one line, and the link to their own clips or portfolio when the inputs give one (the link itself, never "attached"). One ask: 20 minutes on how they got in and which skills to build, or one specific piece of feedback on the linked work. Never ask for a job or openings, never an essay, never anything a search would answer, never a note that could go to any outlet or studio.',
    followUp:
      'After about a week, two or three sentences in the same thread: point back to the first note and add one new true thing (a new clip or piece, with its link when the inputs give one), then the same ask.',
    reply:
      'They said yes: thank them briefly, take their time or offer two or three concrete times from the free slots with the zone; when they offered feedback, put the work one click away with its link from the inputs.',
    thankYou:
      'Within a day: one or two points from the conversation and what the student will make or change because of them.',
    known:
      'New work is the reason to write to someone in media or creative work the student has talked with: one link when the inputs give one, one line on what changed since they last saw it, and one specific reaction wanted, never "any feedback". Every two or three months at most.',
    firstWords: [60, 120],
    sources: [
      'https://roselynromero.com/2023/03/15/informational-interview-101-how-i-build-connections/',
      'https://muddycolors.com/2022/12/how-to-cold-call-email-art-directors/',
    ],
  },
  recruiter: {
    label: 'a note to a recruiter',
    first:
      'Three to five sentences, under 100 words, by first name. The exact role or program in the first line, with its job ID when the inputs give one. Year, major, school and one proof point from the inputs. One easy, factual question a recruiter can answer in a line: eligibility, the timeline, or how to prepare for the next stage. Offer the resume. Never "do you have any open roles", never a long call in a first message, never a question the careers page answers, never questions about the team\'s day-to-day work (those go to people doing the job).',
    followUp:
      'Once, after seven to ten days, two sentences: the role again, one new true thing (an application sent, a deadline), and the same question.',
    reply:
      'Answer exactly what they asked and send or offer what they asked for (the resume, availability, a link from the inputs). Then at most one question about the process: the timeline, the next stage, how to prepare.',
    thankYou:
      'Within a day or two of a call or a fair: one specific thing they said about the process and the step the student took because of it.',
    known:
      "A recruiter the student is already in touch with: answer what they asked and send or offer what they asked for, then at most one question about the process (timeline, the next stage, how to prepare). Questions about the team's daily work go to people doing the job.",
    firstWords: [40, 100],
    sources: [
      'https://joinhandshake.com/blog/students/recruiters-vs-hiring-managers-what-you-need-to-know-to-ace-the-job-search/',
    ],
  },
  peer: {
    label: 'a note to another student or a recent graduate',
    first:
      'Short and plain, 40 to 80 words, "Hey" and their first name. Open with what the two share (a club, a class, a major, the school). One or two specific questions the student actually wants answered (how they chose or got the role, what they would do differently), or 15 minutes to talk. Never the tone of a cover letter, never a referral in a first message, never their pay or the details of their offer, never something a search would answer.',
    followUp:
      'Once, after about a week, one or two lines: the same question, made easier to answer by message.',
    reply:
      'Answer the way they wrote, short, and take their time or offer two or three concrete times from the free slots.',
    thankYou: 'The same day or the next, two lines: what helped and what the student will do with it.',
    known:
      'Two students: short and plain, the way they already write to each other, one specific question or a time to meet, nothing formal.',
    firstWords: [40, 80],
    sources: [
      'https://career.umn.edu/career-resources/build-career-skills/expand-your-networkmentor',
      'https://alumni.stanford.edu/career-connections/cold-contacting-an-alum-here-s-what-you-should-do/',
    ],
  },
  general: {
    label: 'a networking message',
    first:
      'The real link or one specific thing about them, one line on who the student is, and one small, clear ask with an easy out.',
    followUp: `After about a week, two or three sentences. ${COMMON_FOLLOW_UP}`,
    reply: 'Answer what they said, offer concrete times from the free slots if they want to talk, short.',
    thankYou: 'Within a day: one specific thing they said and what the student will do with it.',
    known:
      'What came of what they last said or did, in a line, then the one thing this message is for. A favour is asked once, plainly, with an easy no.',
    firstWords: [50, 120],
    sources: ['packages/core/src/knowledge/etiquette.md'],
  },
};

type AskKind = ComposedMessage['ask']['kind'];

/** How a niche's messages are shaped beyond the words of its playbook: the ask a first message carries, how plain the
 * prose must read, the greeting when the niche fixes one (it wins over the student's voice card), and how long a
 * call it asks for. */
export interface NicheForm {
  ask: AskKind;
  /** the highest reading grade a message may have: academic writing runs a little denser than a coffee chat */
  gradeMax: number;
  greeting?: string;
  callMinutes?: number;
}

export const NICHE_FORM: Record<Niche, NicheForm> = {
  ib_coffee_chat: { ask: 'call', gradeMax: 7, callMinutes: 15 },
  consulting_coffee_chat: { ask: 'call', gradeMax: 7, callMinutes: 15 },
  finance_coffee_chat: { ask: 'call', gradeMax: 7, callMinutes: 15 },
  tech_recruiting: { ask: 'call', gradeMax: 7, callMinutes: 15 },
  startup_job: { ask: 'call', gradeMax: 9, callMinutes: 20 },
  research_position: {
    ask: 'question',
    gradeMax: 10,
    greeting:
      '"Dear Professor <last name>," for faculty (a PhD student, postdoc or lab manager by first name), whatever <voice> uses for greetings',
    callMinutes: 20,
  },
  research_collaboration: {
    ask: 'question',
    gradeMax: 10,
    greeting: '"Dear Professor <last name>," for faculty not yet met, whatever <voice> uses for greetings',
    callMinutes: 20,
  },
  fundraising: { ask: 'interest', gradeMax: 8, callMinutes: 30 },
  sales: { ask: 'interest', gradeMax: 7, callMinutes: 20 },
  hiring: { ask: 'interest', gradeMax: 7, callMinutes: 20 },
  advice: { ask: 'call', gradeMax: 7, callMinutes: 15 },
  cofounder: { ask: 'call', gradeMax: 7, callMinutes: 20 },
  community: { ask: 'question', gradeMax: 7 },
  medicine: {
    ask: 'question',
    gradeMax: 9,
    greeting:
      '"Dear Dr. <last name>," for a physician or dentist not yet met, whatever <voice> uses for greetings',
    callMinutes: 15,
  },
  law: {
    ask: 'call',
    gradeMax: 9,
    greeting:
      '"Dear Ms. or Mr. <last name>," for a lawyer not yet met ("Judge <last name>" for a judge), whatever <voice> uses for greetings',
    callMinutes: 20,
  },
  public_service: { ask: 'call', gradeMax: 8, callMinutes: 20 },
  creative: { ask: 'call', gradeMax: 7, callMinutes: 20 },
  // a role, a program and a school named in full are long words: the note is still three to five plain sentences
  recruiter: { ask: 'question', gradeMax: 9 },
  peer: { ask: 'question', gradeMax: 7, callMinutes: 15 },
  general: { ask: 'call', gradeMax: 7, callMinutes: 15 },
};

/** Niches whose first message is a conversation about someone's work, where what to ask depends on the kind of firm
 * (ASK_RULES): a bank's group, a consulting office, a tech team. */
const FIRM_ASK_NICHES: ReadonlySet<Niche> = new Set([
  'ib_coffee_chat',
  'consulting_coffee_chat',
  'finance_coffee_chat',
  'tech_recruiting',
  'advice',
  'general',
]);

/** A first message's word range in this niche (sales keeps the shorter range a cold sales note needs). */
export function nicheWords(niche: Niche): [number, number] {
  return NICHE_PLAYBOOKS[niche].firstWords;
}

export interface DraftPlaybook {
  niche: Niche;
  label: string;
  form: NicheForm;
  /** the numbered-rule lines both draft prompts append, in order */
  lines: string[];
}

/**
 * Everything a draft prompt needs from the playbooks for one message: the niche, its form, and its rules for this
 * step (plus what to ask this kind of firm on a first message, and the greeting the niche fixes). The one entry point
 * the server's composeDraft and the browser's LLM draft share, so both resolve the niche the same way.
 */
export function draftPlaybook(
  i: NicheInput & {
    kind: MessageKind;
    goalBrief?: string;
    /** the two have dealt with each other: how to write to a stranger is no guide to the next message between them */
    known?: boolean;
    /** a reply where no call is being set up: nobody said yes to one, and nothing offers a time */
    noCall?: boolean;
    /** the student said what this message says: what it asks for is theirs, and only how to greet is left to the niche */
    told?: boolean;
  },
): DraftPlaybook {
  const niche = nicheFor(i);
  const form = NICHE_FORM[niche];
  const on = stepOf(i.kind);
  if (i.told)
    return {
      niche,
      label: NICHE_PLAYBOOKS[niche].label,
      form,
      lines: [
        ...nicheRules(niche, 'nurture', i.goalBrief),
        ...(form.greeting && on !== 'other' && !i.known ? [`Greeting: ${form.greeting}.`] : []),
      ],
    };
  // a professor who asked about hours or a paper is answered the same way whether or not a meeting comes of it
  const quietReply = on === 'reply' && !!i.noCall && niche !== 'research_position';
  if ((i.known && (on === 'first' || on === 'follow_up')) || quietReply)
    return {
      niche,
      label: NICHE_PLAYBOOKS[niche].label,
      form,
      lines: [...(i.known ? [knownRule(niche)] : []), ...nicheRules(niche, 'nurture', i.goalBrief)],
    };
  const lines = nicheRules(niche, i.kind, i.goalBrief);
  const step = stepOf(i.kind);
  // keeping in touch, a thank-you, an update: the field's norms between people who know each other
  if (i.known && (step === 'other' || step === 'thank_you')) lines.unshift(knownRule(niche));
  if (step === 'first' && FIRM_ASK_NICHES.has(niche)) {
    const fns = targetCodes(i);
    lines.push(ASK_RULES[firmKindOf(i.recipient, sectorOf(i.recipient, fns), fns)]);
  }
  if (form.greeting && step !== 'other') lines.push(`Greeting: ${form.greeting}.`);
  if (form.callMinutes && (step === 'first' || step === 'reply'))
    lines.push(
      `A call here is ${form.callMinutes} minutes unless they named a length; a reply that sets one up says the length and phone or video.`,
    );
  return { niche, label: NICHE_PLAYBOOKS[niche].label, form, lines };
}

/**
 * What a field expects between two people who have already dealt with each other. How to write to a stranger in it is
 * no guide by then, but the field does not stop mattering: what may be asked of a banker, how a professor is asked
 * for a letter, what an investor wants to hear. It never outranks the conversation or how the student writes to them.
 */
export function knownRule(niche: Niche): string {
  const p = NICHE_PLAYBOOKS[niche];
  return `The two already know each other, so how a stranger is written to here does not apply. What this field still expects (${p.label}), when this message is of that kind: ${p.known}`;
}

/** The lines a draft prompt carries for this niche and step, plus the goal's own brief when it has one. */
export function nicheRules(niche: Niche, kind: MessageKind, goalBrief?: string): string[] {
  const p = NICHE_PLAYBOOKS[niche];
  const step = stepOf(kind);
  const rule =
    step === 'first'
      ? p.first
      : step === 'follow_up'
        ? p.followUp
        : step === 'reply'
          ? `${p.reply} ${COMMON_REPLY}`
          : step === 'thank_you'
            ? p.thankYou
            : '';
  const out = rule ? [`This is ${p.label}. ${rule}`] : [];
  const brief = goalBrief?.trim();
  if (brief) out.push(`For this goal in particular: ${brief.slice(0, 700)}`);
  return out;
}
