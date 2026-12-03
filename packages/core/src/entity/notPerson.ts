/**
 * Is this a person? One rule, for the browser and the server.
 *
 * Orbit is a list of people. A debate tournament's notification address ("National Parliamentary Debate Invitational"
 * at npdical_1731807630@www.tabroom.com) became two "people", and Orbit then asked whether the two were the same
 * person. Nothing that is not a person may be treated as one: not created from mail, not asked about as a duplicate,
 * not listed, searched, suggested, drawn on the map or scored.
 *
 * What is read, and how much each counts:
 *
 * Decides on its own
 *   - `bulk_address`        noreply@, notifications@, mailer-daemon@ (text/email.ts)
 *   - `role_address`        a shared inbox (careers@, info@, team@), or the domain's own name as the address
 *                           (venmo@venmo.com), unless a person's own full name is on it (Jane Doe at careers@)
 *   - `ats`                 an applicant-tracking system
 *   - `notification_domain` a domain that only sends machine mail (and the mail subdomains of the big senders)
 *   - `www_host`            an address at a www. host: nobody's mailbox lives on the web server
 *   - `machine_address`     a local part that is a machine's id (a UUID, a long hex string, reply+token)
 *   - `org_name`            the name is an organisation's, an event's, a team's or a system's (text/personName.ts)
 *
 * Counts only with a second one
 *   - `generated_address`   letters and a long run of digits at a company's domain (npdical_1731807630)
 *   - `mail_host`           a mail-sending subdomain (mail., news., notify., e.)
 *   - `long_name`           four or more words that do not read as a first and last name
 *   - `one_way`             they wrote several times and the student never wrote to them
 *   - `no_name`             no name at all, counted only next to an address that looks generated
 *
 * A name that reads as a person's own ("Priya Patel") is never outvoted by one-way mail or a long name: only an
 * address that is generated and on a mail host does that. Personal mail providers (gmail.com, qq.com) and schools
 * (.edu, .ac.uk), governments and the military give people numbered addresses, so digits there say nothing.
 *
 * The student's own action wins. Someone they added by hand, wrote to, met or marked as a person is a person whatever
 * the name and the shape of the address say (`acted`). Only an address that is a shared or no-reply inbox by its own
 * words (careers@, noreply@) stays what it is, as it always has: writing to careers@ does not make it a person.
 * Someone with a LinkedIn profile is a person.
 */
import { getDomain } from 'tldts';
import {
  type HeaderLike,
  isAtsSender,
  isAutomatedSender,
  isBulkLocalPart,
  isGenericLocalPart,
  isNotificationDomain,
  isRoleLocalPart,
} from '../text/email';
import { emailDomain, emailLocalPart, normalizeEmail } from '../text/normalize';
import { type NameShape, personNamedOnSharedInbox, readName } from '../text/personName';
import type { Person } from '../types';
import { domainLabel, isPersonalEmailDomain, isRoleAddress } from './resolve';

export type NotPersonSignal =
  | 'bulk_address'
  | 'role_address'
  | 'ats'
  | 'notification_domain'
  | 'www_host'
  | 'machine_address'
  | 'org_name'
  | 'bulk_headers'
  | 'generated_address'
  | 'mail_host'
  | 'long_name'
  | 'one_way'
  | 'no_name';

/** Signals that decide on their own. */
export const STRONG_SIGNALS: ReadonlySet<NotPersonSignal> = new Set([
  'bulk_address',
  'role_address',
  'ats',
  'notification_domain',
  'www_host',
  'machine_address',
  'org_name',
  'bulk_headers',
]);

/** What the address says by its own words: these hold even for someone the student wrote to. */
const BY_ITS_OWN_WORDS: ReadonlySet<NotPersonSignal> = new Set([
  'bulk_address',
  'role_address',
  'ats',
  'notification_domain',
  'bulk_headers',
]);

export interface PersonEvidence {
  email?: string | null;
  /** the display name as the source wrote it */
  name?: string | null;
  /** headers and Gmail labels of the message this sender wrote, when judging a sender */
  headers?: HeaderLike;
  labels?: string[];
  /** messages they sent the student, and messages the student sent them, when the caller has the mailbox */
  inbound?: number;
  outbound?: number;
  /** they have a LinkedIn profile */
  hasLinkedIn?: boolean;
  /** the student added them by hand, wrote to them, met them, put them on the pipeline or marked them a person */
  acted?: boolean;
}

export interface PersonVerdict {
  /** true when this is not a person */
  notPerson: boolean;
  /** every signal that fired, strongest first */
  signals: NotPersonSignal[];
  /** how the name reads */
  name: NameShape;
}

/**
 * Mail-sending subdomains: an address at one of these is usually a system's. `mail.` and `email.` are left out on
 * purpose: universities and agencies put their people there (mail.utoronto.ca, mail.house.gov).
 */
export const MAIL_HOSTS: ReadonlySet<string> = new Set(
  [
    'e em news newsletter newsletters reply replies bounce bounces mailer mailing marketing update updates alert',
    'alerts notify notification notifications noreply no-reply mg send sender msg message messages t go click',
    'link links comms communications engage campaign campaigns promo offers edm txn transactional crm announce',
  ]
    .join(' ')
    .split(' '),
);

/** Schools, governments and the military give people numbered addresses: digits there say nothing. */
function isInstitutionDomain(domain: string): boolean {
  return /(^|\.)(edu|ac|gov|mil)(\.[a-z]{2})?$|\.k12\.[a-z]{2}\.us$|\.sch\.uk$|(^|\.)(edu|gov|gob|gouv)\.[a-z]{2}$/.test(
    domain,
  );
}

/** A local part only a machine would mint: a UUID, a long hex string, a reply or bounce token, or a very long one. */
export function isMachineLocalPart(local: string): boolean {
  const l = local.toLowerCase();
  if (l.length >= 48) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(l)) return true;
  if (/^[0-9a-f]{24,}$/.test(l) && /\d/.test(l) && /[a-f]/.test(l)) return true;
  return /^(reply|replies|bounce|bounces|unsub|unsubscribe)[+._-].{6,}$/.test(l);
}

/**
 * A local part that looks generated: a word, a separator and six or more digits (npdical_1731807630,
 * events+204857), a Unix timestamp among letters, or a hex string of twelve or more characters.
 *
 * Digits alone are never a sign. A phone number at a carrier's text gateway (4155550123@vtext.com) and a student
 * number at a school district (20481234@students.district.org) are people: on the owner's mailbox, every all-digit
 * address without a name was one of those, and none was a machine.
 */
export function isGeneratedLocalPart(local: string): boolean {
  const l = local.toLowerCase();
  if (/^\d+$/.test(l)) return false;
  if (/^[a-z][a-z0-9]*[._+-]\d{6,}$/.test(l)) return true;
  // seconds or milliseconds since 1970, for dates from 2017 to 2033
  if (/(^|\D)1[5-9]\d{8}(\d{3})?(\D|$)/.test(l)) return true;
  return /^[0-9a-f]{12,}$/.test(l) && /[a-f]/.test(l);
}

function addressSignals(email: string, name: string | null | undefined, shape: NameShape): NotPersonSignal[] {
  const out: NotPersonSignal[] = [];
  const e = normalizeEmail(email);
  if (!e.includes('@')) return out;
  const local = emailLocalPart(e);
  const bare = local.replace(/\+.*$/, '');
  const domain = emailDomain(e);
  const named = personNamedOnSharedInbox(name, e);
  if (isBulkLocalPart(local)) out.push('bulk_address');
  if (isAtsSender(e)) out.push('ats');
  if (isNotificationDomain(domain)) out.push('notification_domain');
  // a shared inbox, by the same reading the ingest has always used (text/email.ts isAutomatedSender), and the role
  // local parts resolution refuses (entity/resolve.ts); a person's own full name on it makes it theirs
  const shared =
    isRoleLocalPart(local) ||
    isRoleAddress(e) ||
    (isGenericLocalPart(local) && isAutomatedSender(e, {}, [], name ?? undefined));
  const label = domainLabel(domain) ?? '';
  // the domain's own name as the address (venmo@venmo.com), under no name a person could have
  const brand =
    !!label &&
    label.length >= 3 &&
    bare.replace(/[._-]/g, '') === label &&
    !isPersonalEmailDomain(domain) &&
    shape !== 'person' &&
    shape !== 'plausible';
  if (((shared && !named) || brand) && !out.includes('bulk_address')) out.push('role_address');
  const registrable = getDomain(domain) ?? domain;
  const sub =
    domain.length > registrable.length ? domain.slice(0, domain.length - registrable.length - 1) : '';
  const subLabels = sub ? sub.split('.') : [];
  if (subLabels.includes('www')) out.push('www_host');
  if (isMachineLocalPart(local)) out.push('machine_address');
  const numbered = isPersonalEmailDomain(domain) || isInstitutionDomain(domain);
  if (!numbered && isGeneratedLocalPart(bare)) out.push('generated_address');
  if (!numbered && subLabels.some((l) => MAIL_HOSTS.has(l))) out.push('mail_host');
  // a generated address under no name at all: nothing says a person is behind it
  if (shape === 'none' && out.includes('generated_address')) out.push('no_name');
  return out;
}

/** How many times they must have written, unanswered, before one-way mail counts. */
export const ONE_WAY_MIN = 3;

/**
 * The verdict, with every signal that fired. `notPerson` is true on any signal that decides on its own, or on two
 * that count together (see the top of the file).
 */
export function personVerdict(ev: PersonEvidence): PersonVerdict {
  const email = ev.email?.includes('@') ? ev.email : undefined;
  const reading = readName(ev.name, email);
  const shape = reading.shape;
  const signals: NotPersonSignal[] = [];
  if (email) signals.push(...addressSignals(email, ev.name, shape));
  // list mail, auto-replies and Gmail's own categories: this message is a machine's, whoever's name is on it
  if (
    email &&
    (ev.headers || ev.labels) &&
    !signals.some((s) => BY_ITS_OWN_WORDS.has(s)) &&
    isAutomatedSender(email, ev.headers ?? {}, ev.labels ?? [], ev.name ?? undefined)
  )
    signals.push('bulk_headers');
  if (shape === 'org') signals.push('org_name');
  if (shape === 'long') signals.push('long_name');
  if ((ev.inbound ?? 0) >= ONE_WAY_MIN && (ev.outbound ?? 0) === 0) signals.push('one_way');
  signals.sort((a, b) => Number(STRONG_SIGNALS.has(b)) - Number(STRONG_SIGNALS.has(a)));

  const acted = !!ev.acted || (ev.outbound ?? 0) > 0;
  // a profile is a person; a name with no address (a LinkedIn connection, someone typed in) is never judged
  if (ev.hasLinkedIn || !email) return { notPerson: false, signals, name: shape };
  if (acted) return { notPerson: signals.some((s) => BY_ITS_OWN_WORDS.has(s)), signals, name: shape };
  if (signals.some((s) => STRONG_SIGNALS.has(s))) return { notPerson: true, signals, name: shape };
  const weak = signals.filter((s) => !STRONG_SIGNALS.has(s));
  // a person's own full name is only outvoted by the address itself: generated, and on a mail host
  if (shape === 'person')
    return {
      notPerson: weak.includes('generated_address') && weak.includes('mail_host'),
      signals,
      name: shape,
    };
  return { notPerson: weak.length >= 2, signals, name: shape };
}

/** True when an address (with the name it arrived under) is not a person. */
export function isNotAPerson(
  email: string | null | undefined,
  name?: string | null,
  ev: Omit<PersonEvidence, 'email' | 'name'> = {},
): boolean {
  return personVerdict({ ...ev, email, name }).notPerson;
}

/**
 * True when a sender is not a person only by what Orbit infers (the name, the shape of the address), not by the
 * address's own words: the student having written in the thread overrides this, and nothing else.
 */
export function inferredNotAPerson(email: string | null | undefined, name?: string | null): boolean {
  const v = personVerdict({ email, name });
  return v.notPerson && !v.signals.some((s) => BY_ITS_OWN_WORDS.has(s));
}

type StoredPerson = Pick<Person, 'displayName' | 'primaryEmail' | 'emails' | 'sources'> &
  Partial<
    Pick<
      Person,
      'linkedinUrl' | 'linkedinSlug' | 'linkedinMemberId' | 'namePlaceholder' | 'phones' | 'isHuman'
    >
  >;

/**
 * Sources that say nothing about whether someone is a person: mail and invitations arrive from machines too, and a
 * lookup only follows them. Anything else (typed in by the student, their Contacts, a LinkedIn profile, their texts,
 * a note, a tracker) is the student's own doing or a profile.
 */
const MAIL_SOURCES: ReadonlySet<string> = new Set(['gmail', 'calendar', 'enrichment']);

/**
 * The verdict on a stored person, from every address they have. Someone with a LinkedIn profile, a phone number, or
 * who came from anything but mail and the calendar is a person; `history` carries what the mailbox says and whether
 * the student acted.
 */
export function storedPersonVerdict(
  p: StoredPerson,
  history: Pick<PersonEvidence, 'inbound' | 'outbound' | 'acted'> = {},
): PersonVerdict {
  const hasLinkedIn = !!(p.linkedinUrl || p.linkedinSlug || p.linkedinMemberId);
  const trusted = (p.sources ?? []).some((s) => !MAIL_SOURCES.has(s)) || !!p.phones?.length;
  const emails = [...new Set([p.primaryEmail, ...(p.emails ?? [])].filter((e): e is string => !!e))];
  const name = p.namePlaceholder ? undefined : p.displayName;
  if (!emails.length) return { notPerson: false, signals: [], name: readName(name).shape };
  let first: PersonVerdict | undefined;
  for (const email of emails) {
    const v = personVerdict({ ...history, email, name, hasLinkedIn, acted: history.acted || trusted });
    first ??= v;
    // one address of their own is enough: a person with a noreply alias is still a person
    if (!v.notPerson) return v;
  }
  return first!;
}
