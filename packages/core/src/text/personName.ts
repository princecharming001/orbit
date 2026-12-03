/**
 * Reading a display name: is it a person's name, or the name of an organisation, an event, a team or a system?
 *
 * Mail arrives under names like "National Parliamentary Debate Invitational", "Stripe Careers", "The Daily Upside" and
 * "Morgan Stanley". None of them is a person, and Orbit is a list of people. This file only reads the name (and, to
 * tell "Tabroom" at tabroom.com from a person, the address's domain); entity/notPerson.ts combines it with what the
 * address and the mail say.
 *
 * It errs on the side of a person. A name is an organisation's only on a word no person is called (Invitational,
 * University, Newsletter, LLC), a leading "The", a relay ("Priya Patel via LinkedIn"), a company that is named like a
 * person (a short list), or because it is the address's own domain. A name Orbit has never seen ("Xochitl
 * Itzcoatl") is a plausible person, never an organisation.
 */
import { getDomain, getDomainWithoutSuffix } from 'tldts';
import { isBroadGivenName } from '../entity/givenNames';
import { NICKNAME_VARIANTS } from '../entity/nicknames';
import { transliterate, writtenSurnameFirst } from '../entity/translit';
import { emailDomain, NAME_PARTICLES, parseName, stripDiacritics } from './normalize';

/**
 * What a display name reads as:
 * - `none`: no name at all (empty, an address, or the address's own handle);
 * - `person`: a full name with a given name Orbit knows ("Priya Patel", "J. Robert Smith", "王伟");
 * - `plausible`: one to three name-like words, nothing against it ("Xochitl Itzcoatl", "Priya");
 * - `long`: four or more words that do not read as a first and last name ("How To Money Weekly Picks");
 * - `org`: an organisation, event, team or system.
 */
export type NameShape = 'none' | 'person' | 'plausible' | 'long' | 'org';

export interface NameReading {
  shape: NameShape;
  /** the word (or reason) that made it an organisation */
  why?: string;
  /** a `person` whose given name comes first (not a two-word name read surname first) */
  givenFirst?: boolean;
}

/** Words no person is called. One of them anywhere in the name makes it an organisation's. */
export const ORG_WORDS: ReadonlySet<string> = new Set(
  [
    // events
    'invitational invitationals tournament tournaments championship championships conference conferences symposium',
    'hackathon webinar webinars expo convention olympiad competition festival workshop workshops seminar seminars',
    'bootcamp orientation commencement reunion',
    // schools and public bodies
    'university universidad universite universitat universita universidade college colleges school schools academy',
    'institute institution polytechnic faculty department dept division office bureau ministry agency commission',
    'committee society association federation foundation club clubs fraternity sorority chapter alumni alumnae',
    'registrar bursar admissions admission housing dining library bookstore athletics museum theatre theater',
    'ministries initiative collective coalition alliance consortium campus',
    // companies
    'inc incorporated llc llp ltd limited corp corporation company gmbh plc pllc group holdings ventures partners',
    'capital insurance financial securities investments consulting solutions technologies technology software',
    'systems labs lab studio studios media network networks communications enterprises industries international',
    'global worldwide logistics airlines airways hotels resorts pharmacy clinic hospital health medical dental',
    'realty properties mortgage rentals store shop market marketplace digital online marketing operations',
    'engineering research analytics finance travel education learning training',
    // teams, inboxes and systems
    'team teams support helpdesk services customer customers members membership billing payments payment',
    'invoice invoices receipt receipts orders shipping delivery account accounts security notification notifications',
    'alert alerts update updates news newsletter newsletters digest bulletin announcements announcement reminder',
    'reminders noreply mailer system admin administrator administration info information feedback survey',
    'surveys rewards offers promotions events event tickets ticketing reservations booking bookings calendar',
    'scheduling portal community communities program programs programme programmes scholarship scholarships',
    'fellowship fellowships internship internships students student employees payroll benefits compliance privacy',
    'career careers recruiting recruitment hiring talent',
    // publications
    'magazine journal times gazette tribune podcast blog official cohort',
  ]
    .join(' ')
    .split(' '),
);

/**
 * Organisation words that are also surnames (Tyra Banks is plural, but "Aaron Bank", "Jude Law" and "Emily Post" are
 * people). They count unless they are the last word after a given name.
 */
export const ORG_OR_SURNAME: ReadonlySet<string> = new Set(
  'bank council league board center centre press post staff law church temple union summit forum service sales trust daily weekly'.split(
    ' ',
  ),
);

/** Companies named like a person, written without spaces or marks: "Morgan Stanley" has a first and a last name. */
export const PERSON_NAMED_COMPANIES: ReadonlySet<string> = new Set(
  [
    'morganstanley goldmansachs wellsfargo janestreet charlesschwab edwardjones raymondjames williamblair',
    'franklintempleton johnsonjohnson johndeere ernstyoung bakermckenzie russellreynolds pipersandler houlihanlokey',
    'merrilllynch kirklandellis lathamwatkins sullivancromwell arthurandersen roberthalf levistrauss marksspencer',
    'harleydavidson rollsroyce proctergamble benjerrys abercrombiefitch morganlewis dowjones troweprice elililly',
    'philipmorris marykay tommyhilfiger ralphlauren calvinklein michaelkors katespade toryburch louisvuitton',
    'christiandior saralee lauraashley bettycrocker jackdaniels johnniewalker traderjoes samsclub lehmanbrothers',
    'bearstearns duffphelps deanwitter smithbarney davispolk jonesday bakerbotts wilmerhale oliverwyman',
    'rolandberger simonkucher grantthornton boozallen boozallenhamilton paulweiss paulhastings gibsondunn',
    'wilsonsonsini mayerbrown ropesgray alvarezmarsal cantorfitzgerald perellaweinberg brownadvisory bakertilly',
    'simpsonthacher cravath skaddenarps sidleyaustin weilgotshal whitecase cliffordchance allenovery',
    'lazardfreres stifelnicolaus robertwbaird williamsonoma annsummers lordabbett',
  ]
    .join(' ')
    .split(' '),
);

const fold = (s: string) => transliterate(stripDiacritics(s)).toLowerCase().trim();

/** A given name Orbit knows: its own list (many languages) or the vendored nicknames table (older English names). */
export function isKnownGivenName(word: string): boolean {
  const w = fold(word).replace(/[^a-z-]/g, '');
  if (w.length < 2) return false;
  return isBroadGivenName(w) || NICKNAME_VARIANTS.has(w) || NICKNAME_VARIANTS.has(w.split('-')[0]!);
}

/** The words of a name, folded: lower-case ASCII, apostrophes dropped, split on anything that is not a letter or digit. */
function words(s: string): string[] {
  return fold(s)
    .replace(/['’`]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The name an address's domain carries: "tabroom" for www.tabroom.com, "monzo" for monzo.co.uk. */
function domainName(email: string | undefined): string {
  if (!email?.includes('@')) return '';
  return (getDomainWithoutSuffix(emailDomain(email)) ?? '').toLowerCase();
}

/** What comes before " at Stripe", " from Notion", " | Figma": the part that can be a person's own name. */
function headOf(raw: string): string {
  return raw
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+(?:at|from|with|@)\s+/i)[0]!
    .trim();
}

/** One word of a person's name: letters of any script, with the marks names carry (O'Neil, Jean-Luc, J.). */
const NAME_WORD = /^\p{L}[\p{L}\p{M}'’.-]*$/u;

/**
 * Read a display name. `email` is the address it arrived on, when there is one: a name that is only that address's
 * handle is no name, and one that is the address's own domain ("Tabroom", "Morning Brew" at morningbrew.com) is the
 * organisation's.
 */
export function readName(displayName: string | undefined | null, email?: string): NameReading {
  const raw = (displayName ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!raw || raw.includes('@') || raw === 'Unknown') return { shape: 'none' };
  const all = words(raw);
  if (!all.length) return { shape: 'none' };
  const squashed = all.join('');
  const local = email?.includes('@') ? email.slice(0, email.lastIndexOf('@')).toLowerCase() : '';
  // the handle as the name ("priya.patel", "erodriguez"): nothing was said about who they are. Written with a
  // capital and nothing else ("Priya" from priya@) it is a name that happens to fit the address.
  const typedAsName = /^\p{Lu}[\p{Ll}\p{M}'’-]+$/u.test(raw);
  if (local && !/\s/.test(raw) && !typedAsName && squashed === words(local.replace(/\+.*$/, '')).join(''))
    return { shape: 'none' };

  // a relay writing on someone's behalf: the address is the relay's
  if (/\S\s+via\s+\S/i.test(raw)) return { shape: 'org', why: 'via' };
  // "The Daily Upside"; "Thế Anh Nguyễn" is a person
  if (all[0] === 'the' && all.length > 1 && !isKnownGivenName(all[1]!)) return { shape: 'org', why: 'the' };
  // "Robert W. Baird & Co.", "Bain & Company"
  if (/&\s*co(mpany)?\b/i.test(raw)) return { shape: 'org', why: '&' };

  const head = parseName(headOf(raw));
  const headWords = head.full ? head.full.split(' ') : [];
  const headKeys = words(head.full);
  const nameLike = headWords.length > 0 && headWords.every((w) => NAME_WORD.test(w));
  const eastAsian = writtenSurnameFirst(head.full);
  // a given name Orbit knows, where a name carries it: first (or after an initial); any syllable of a name written
  // in CJK or Hangul; or last, for a two-word name written surname first ("Chen Wei")
  const syllables = eastAsian ? words(transliterate(head.full, { syllables: true })) : [];
  const givenFirst = eastAsian
    ? syllables.some(isKnownGivenName)
    : headWords.length > 0 &&
      (isKnownGivenName(headWords[0]!) ||
        (/^\p{L}\.?$/u.test(headWords[0]!) && headWords.length > 2 && isKnownGivenName(headWords[1]!)));
  const given = givenFirst || (headWords.length === 2 && isKnownGivenName(headWords[1]!));
  const company = PERSON_NAMED_COMPANIES.has(squashed) || PERSON_NAMED_COMPANIES.has(headKeys.join(''));
  const label = domainName(email);
  const registrable = email?.includes('@')
    ? (getDomain(emailDomain(email)) ?? '').replace(/[^a-z0-9]/g, '')
    : '';
  // the address's own domain as the name: "Tabroom", "tabroom.com", "Morning Brew" at morningbrew.com, and the
  // domain's name leading it ("Uber Eats" at uber.com, "Stanford Daily"). A person at their own domain (John Smith
  // at johnsmith.com) keeps their name.
  const isDomain =
    !!label &&
    label.length >= 3 &&
    (((squashed === label || squashed === registrable) && !(given && all.length > 1)) ||
      (all.length > 1 && all[0] === label && !givenFirst));

  const orgIn = (keys: string[]): string | undefined => {
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      if (ORG_WORDS.has(k)) return k;
      if (!ORG_OR_SURNAME.has(k)) continue;
      // "Aaron Bank", "Mary Jane Law": the last word after a given name is their surname
      const surname = i === keys.length - 1 && i > 0 && i <= 3 && isKnownGivenName(keys[0]!);
      if (!surname) return k;
    }
    return undefined;
  };
  const headOrg = orgIn(headKeys);
  // a full personal name in front ("Jane Doe, Stripe Recruiting", "Jane Doe | Campus Team"): what follows says where
  // they work, not that they are a team
  const fullPerson =
    nameLike &&
    given &&
    !headOrg &&
    !company &&
    (eastAsian || (headWords.length >= 2 && headWords.length <= 5));
  if (company) return { shape: 'org', why: 'company' };
  if (isDomain) return { shape: 'org', why: 'domain' };
  if (fullPerson) return { shape: 'person', givenFirst };
  const anyOrg = headOrg ?? orgIn(all);
  if (anyOrg) return { shape: 'org', why: anyOrg };
  // "Ernst & Young", "Bain & Co."; "John & Mary Smith" share an address and are people
  if (/\S\s*&\s*\S/.test(raw) && !givenFirst) return { shape: 'org', why: '&' };
  if (!nameLike) {
    // digits or symbols in what should be a name ("Team 5", "CS 229", "50% Off Today")
    return headWords.length >= 4 || /\d/.test(head.full) ? { shape: 'long' } : { shape: 'plausible' };
  }
  if (headWords.length <= 3) return { shape: 'plausible' };
  // four or more words: a long personal name carries particles ("Maria del Carmen de la Cruz") or a given name
  // somewhere in it ("Nguyen Thi Minh Anh")
  const particles = headWords.some((w) => NAME_PARTICLES.has(w.toLowerCase()));
  return particles || given || headWords.some(isKnownGivenName) ? { shape: 'plausible' } : { shape: 'long' };
}

/** A full personal name: a given name Orbit knows and a surname, and nothing of an organisation in it. */
export function isFullPersonName(displayName: string | undefined | null, email?: string): boolean {
  return readName(displayName, email).shape === 'person';
}

/**
 * A person's own name on a shared inbox (Jane Doe writing from careers@stripe.com). Stricter than a full personal
 * name: no word of it may be the domain's own name, which is how "Charles Schwab" at schwab.com and "Morgan Stanley"
 * at morganstanley.com read.
 */
export function personNamedOnSharedInbox(displayName: string | undefined | null, email: string): boolean {
  const r = readName(displayName, email);
  // given name first: "Booz Allen" would otherwise read as someone called Allen
  if (r.shape !== 'person' || !r.givenFirst) return false;
  const label = domainName(email);
  if (!label) return true;
  const keys = words(parseName(headOf((displayName ?? '').normalize('NFC'))).full);
  return !keys.includes(label) && !label.includes(keys.join('')) && keys.join('') !== label;
}
