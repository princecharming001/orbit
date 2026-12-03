import { describe, expect, it } from 'vitest';
import {
  inferredNotAPerson,
  isGeneratedLocalPart,
  isMachineLocalPart,
  isNotAPerson,
  personVerdict,
  storedPersonVerdict,
} from '../entity/notPerson';
import { resolveIdentity } from '../entity/resolve';
import { isAutomatedSender } from '../text/email';
import { isFullPersonName, personNamedOnSharedInbox, readName } from '../text/personName';

/** The sender the owner reported: a debate tournament's notification address, twice. */
const TABROOM: [string, string][] = [
  ['National Parliamentary Debate Invitational', 'npdical_1731807630@www.tabroom.com'],
  ['National Parliamentary Debate Invitational', 'npdical_1731784118@www.tabroom.com'],
];

/** [display name, address]: organisations, events, teams and systems. None is a person. */
const NOT_PEOPLE: [string | undefined, string][] = [
  ...TABROOM,
  // the same sender with less to go on: the name alone, the host alone, the bare address
  ['National Parliamentary Debate Invitational', 'npdi@gmail.com'],
  ['NPDI', 'npdical_1731807630@www.tabroom.com'],
  [undefined, 'npdical_1731807630@www.tabroom.com'],
  [undefined, 'npdical_1731807630@mail.tabroom.com'],
  ['Tabroom', 'live@tabroom.com'],
  ['Tabroom.com', 'help@tabroom.com'],
  // events
  ['Harvard Model Congress', 'registration_20241107@mail.harvardmodelcongress.org'],
  ['Stanford Invitational', 'stanfordinvitational@gmail.com'],
  ['TreeHacks Hackathon', 'hello@treehacks.com'],
  ['Grace Hopper Celebration Conference', 'ghc@anitab.org'],
  ['Yale Debate Tournament', 'tournament@yaledebate.org'],
  // schools, offices and clubs
  ['Stanford University', 'stanford@stanford.edu'],
  ['Office of the Registrar', 'reg@berkeley.edu'],
  ['Cornell Career Services', 'career@cornell.edu'],
  ['Harvard College Admissions', 'college@fas.harvard.edu'],
  ['Princeton Debate Society', 'princetondebate@gmail.com'],
  ['Berkeley Consulting Club', 'berkeleyconsulting@gmail.com'],
  ['Department of Computer Science', 'cs-dept@cs.stanford.edu'],
  ['Phi Beta Kappa Society', 'pbk@pbk.org'],
  ['Class of 2027 Committee', 'classof2027@yale.edu'],
  ['Undergraduate Finance Association', 'ufa@umich.edu'],
  // companies and their teams
  ['Stripe Careers', 'careers@stripe.com'],
  ['Goldman Sachs University Recruiting', 'university-recruiting@goldman.com'],
  ['Goldman Sachs', 'campusrecruiting@gs.com'],
  ['Morgan Stanley', 'campusrecruiting@morganstanley.com'],
  ['Morgan Stanley', 'events@ms.com'],
  ['Charles Schwab', 'recruiting@schwab.com'],
  ['Jane Street', 'campus@janestreet.com'],
  ['Figma Team', 'team@figma.com'],
  ['Acme Inc', 'acme@acme.io'],
  ['Bain & Company', 'recruiting@bain.com'],
  ['Notion', 'team@mail.notion.so'],
  ['Venmo', 'venmo@venmo.com'],
  ['Handshake', 'handshake@notifications.joinhandshake.com'],
  ['The Daily Upside', 'squad@thedailyupside.com'],
  ['Morning Brew', 'crew@morningbrew.com'],
  ['Acme Support', 'help@acme.io'],
  ['Robinhood Security', 'secure@robinhood.com'],
  ['Wells Fargo Online', 'alerts@notify.wellsfargo.com'],
  ['Citi Recruiting', 'citi.recruiting@citi.com'],
  ['LinkedIn Job Alerts', 'jobalerts-noreply@linkedin.com'],
  ['Priya Patel via LinkedIn', 'inmail-hit-reply@linkedin.com'],
  ['Substack Newsletter', 'weekly@substack.com'],
  ['Customer Service', 'cs@delta.com'],
  ['Lyft Receipts', 'no-reply@lyftmail.com'],
  // machine addresses, with or without a name
  [undefined, 'noreply@github.com'],
  [undefined, 'reply+AAB3X7QZK5@reply.github.com'],
  [undefined, '0102018f3a2b4c5d6e7f8a9b0c1d2e3f@amazonses.com'],
  [undefined, 'a1b2c3d4-e5f6-7890-abcd-ef1234567890@inbound.postmarkapp.com'],
  [undefined, 'bounce+829347.20394@mg.example.com'],
  [undefined, 'events_20498573@email.eventbrite.com'],
  ['Zoom', 'no-reply@zoom.us'],
  [undefined, 'calendar-notification@google.com'],
  [undefined, 'c_188abcdefg0123456789hijklmnop@resource.calendar.google.com'],
];

/** [display name, address]: real people. Every one stays a person. */
const PEOPLE: [string | undefined, string][] = [
  // ordinary
  ['Priya Patel', 'priya@figma.com'],
  ['Priya Patel', 'priya.patel@gmail.com'],
  ['Tom Wu', 'twu@stripe.com'],
  [undefined, 'erodriguez@goldmansachs.com'],
  ['erodriguez', 'erodriguez@goldmansachs.com'],
  // long names
  ['Maria del Carmen García López', 'mcgarcia@bbva.com'],
  ['Juan Carlos de la Cruz Hernández', 'jc.delacruz@santander.com'],
  ['Mohammed bin Rashid Al Maktoum', 'mbr@dubai.ae'],
  ['Sri Venkata Subramanian Iyer', 'svs.iyer@tcs.com'],
  ['Oluwadamilare Chukwuemeka Adeyemi-Bello', 'dami@flutterwave.com'],
  ['Nguyen Thi Minh Anh', 'minhanh@vng.com.vn'],
  ['Anne-Sophie de Villeneuve-Duchamp', 'asv@lvmh.fr'],
  // non-Western and other scripts
  ['王伟', 'wangwei@tencent.com'],
  ['김민준', 'minjun@samsung.com'],
  ['Иван Петров', 'ipetrov@yandex-team.ru'],
  ['محمد علي', 'm.ali@aramco.com'],
  ['Thế Anh Nguyễn', 'theanh@fpt.com.vn'],
  ['Chen Wei', 'chen.wei@bytedance.com'],
  ['Xiaoyu Zhang', '1029384756@qq.com'],
  ['Aarav Krishnamurthy', 'aarav.k@infosys.com'],
  ['Thandiwe Nkosi-Dlamini', 'thandiwe@standardbank.co.za'],
  // initials, hyphens, apostrophes, credentials
  ['J. Robert Smith', 'jrsmith@kirkland.com'],
  ['A. B. Vajpayee', 'ab@example.org'],
  ["Shaquille O'Neal", 'shaq@tnt.com'],
  ['Mary-Kate Olsen-Smith', 'mk@therow.com'],
  ['Dr. Jane Doe, PhD', 'jdoe@mit.edu'],
  ['Jean-Luc Picard', 'jl.picard@starfleet.org'],
  ['DeShawn McAllister III', 'deshawn@nike.com'],
  // a single name
  ['Priya', 'priya@startup.io'],
  ['Madonna', 'm@example.org'],
  // surnames that are also words
  ['Aaron Bank', 'abank@jpmorgan.com'],
  ['Emily Post', 'emily@emilypost.com'],
  ['Jude Law', 'jude@caa.com'],
  ['Grace Church', 'gchurch@deloitte.com'],
  ['John Smith', 'john@johnsmith.com'],
  ['Christian Dean', 'cdean@bcg.com'],
  ['Will Summit', 'will.summit@gs.com'],
  // names at company and school addresses, with their company or role after the name
  ['Jane Doe', 'jane.doe@stripe.com'],
  ['Jane Doe | Stripe', 'jane.doe@stripe.com'],
  ['Jane Doe, Stripe Recruiting', 'jane.doe@stripe.com'],
  ['Jane Doe (Campus Recruiting)', 'jdoe@gs.com'],
  ['Jane Doe - Admissions', 'jdoe@admissions.harvard.edu'],
  ['Jane from Stripe', 'jane@stripe.com'],
  ['Professor Alan Turing', 'turing@cs.princeton.edu'],
  ['Susan Athey', 'athey@stanford.edu'],
  ['Wei Chen', 'wchen22@student.unimelb.edu.au'],
  ['Sam Park', 'sp1234567@nyu.edu'],
  ['Maya Chen', 'mayachen20031204@gmail.com'],
  ['Li Na', '13800138000@163.com'],
  // digits alone say nothing: a phone at a carrier's text gateway, a student number at a school district
  [undefined, '4155550123@vtext.com'],
  [undefined, '20481234@students.lakesidedistrict.org'],
  ['20481234', '20481234@students.lakesidedistrict.org'],
  ['Sam Lee', '1234567@stu.lakesidedistrict.net'],
  ['Hans Müller', 'hans.mueller@mail.tum.de'],
  ['Jordan Lee', 'jlee@email.arizona.edu'],
  // a recruiter writing from a shared inbox under their own name; a founder at hello@
  ['Jane Doe', 'careers@stripe.com'],
  ['Marcus Bell', 'recruiting@figma.com'],
  ['Maya Chen', 'hello@tinystartup.io'],
  ['Maya Chen', 'team@tinystartup.io'],
  // one weak signal is not enough
  ['Dana Whitfield', 'dana@mail.whitfieldconsultancy.co.uk'],
  ['Rahul Mehta', 'rahul_20240115@acme.io'],
  ['Zxqwv Brtlk Mnprs Ghjkl', 'zb@unknown.io'],
];

describe('is this a person', () => {
  it('the tabroom sender is not a person, by the name and by the address', () => {
    for (const [name, email] of TABROOM) {
      const v = personVerdict({ name, email });
      expect(v.notPerson).toBe(true);
      expect(v.name).toBe('org');
      expect(v.signals).toEqual(expect.arrayContaining(['www_host', 'org_name', 'generated_address']));
    }
  });

  it('organisations, events, teams and systems are not people', () => {
    const wrong = NOT_PEOPLE.filter(([name, email]) => !isNotAPerson(email, name)).map(
      ([name, email]) => `${name ?? '(no name)'} <${email}>`,
    );
    expect(wrong).toEqual([]);
  });

  it('real people stay people', () => {
    const wrong = PEOPLE.filter(([name, email]) => isNotAPerson(email, name)).map(
      ([name, email]) =>
        `${name ?? '(no name)'} <${email}> ${personVerdict({ name, email }).signals.join(',')}`,
    );
    expect(wrong).toEqual([]);
  });

  it('a name without an address is never judged, and a LinkedIn profile is a person', () => {
    expect(isNotAPerson(undefined, 'Stanford Debate Society')).toBe(false);
    expect(isNotAPerson('events@stanforddebate.org', 'Stanford Debate Society')).toBe(true);
    expect(isNotAPerson('sds_1731807630@mail.example.com', 'Dana Whitfield', { hasLinkedIn: true })).toBe(
      false,
    );
  });

  it('reads names', () => {
    expect(readName('National Parliamentary Debate Invitational')).toEqual({
      shape: 'org',
      why: 'invitational',
    });
    expect(readName('Priya Patel').shape).toBe('person');
    expect(readName('Xochitl Itzcoatl').shape).toBe('plausible');
    expect(readName('priya.patel', 'priya.patel@figma.com').shape).toBe('none');
    expect(readName('').shape).toBe('none');
    expect(readName('How To Money Picks').shape).toBe('long');
    expect(readName('Tabroom', 'x@www.tabroom.com')).toEqual({ shape: 'org', why: 'domain' });
    expect(readName('Morgan Stanley')).toEqual({ shape: 'org', why: 'company' });
    expect(readName('Jane Doe, Stripe Recruiting').shape).toBe('person');
    expect(readName('Stripe Recruiting').shape).toBe('org');
    expect(isFullPersonName('Aaron Bank')).toBe(true);
    expect(readName('First National Bank').shape).toBe('org');
  });

  it('a shared inbox is a person only under a person’s own full name', () => {
    expect(personNamedOnSharedInbox('Jane Doe', 'careers@stripe.com')).toBe(true);
    expect(personNamedOnSharedInbox('Stripe Careers', 'careers@stripe.com')).toBe(false);
    expect(personNamedOnSharedInbox('Charles Schwab', 'recruiting@schwab.com')).toBe(false);
    expect(personNamedOnSharedInbox(undefined, 'careers@stripe.com')).toBe(false);
    expect(isAutomatedSender('careers@stripe.com', {}, [], 'Jane Doe')).toBe(false);
    expect(isAutomatedSender('careers@stripe.com', {}, [], 'Stripe Careers')).toBe(true);
    expect(isAutomatedSender('careers@stripe.com')).toBe(true);
    // list mail from the same inbox is a machine's, whoever signed it
    expect(isAutomatedSender('careers@stripe.com', { 'list-unsubscribe': '<x>' }, [], 'Jane Doe')).toBe(true);
    expect(
      resolveIdentity(
        { email: 'careers@stripe.com', displayName: 'Jane Doe', source: 'gmail' },
        { people: [] },
      ).kind,
    ).toBe('new');
    expect(
      resolveIdentity(
        { email: 'careers@stripe.com', displayName: 'Stripe Careers', source: 'gmail' },
        { people: [] },
      ).kind,
    ).toBe('role');
  });

  it('digits say nothing at a personal provider or a school', () => {
    expect(isGeneratedLocalPart('npdical_1731807630')).toBe(true);
    expect(isGeneratedLocalPart('events+204857')).toBe(true);
    expect(isGeneratedLocalPart('jsmith2')).toBe(false);
    expect(isGeneratedLocalPart('4155550123')).toBe(false);
    expect(isGeneratedLocalPart('20481234')).toBe(false);
    expect(isGeneratedLocalPart('jsmith20481234')).toBe(false);
    expect(isGeneratedLocalPart('tourn1731807630')).toBe(true);
    expect(isGeneratedLocalPart('9f8e7d6c5b4a3210')).toBe(true);
    expect(isGeneratedLocalPart('priya.patel')).toBe(false);
    expect(isMachineLocalPart('a1b2c3d4-e5f6-7890-abcd-ef1234567890')).toBe(true);
    expect(isMachineLocalPart('reply+AAB3X7QZK5')).toBe(true);
    expect(isMachineLocalPart('priya.patel')).toBe(false);
    expect(personVerdict({ email: '1029384756@qq.com' }).signals).toEqual([]);
    expect(personVerdict({ email: 'sp1234567@nyu.edu' }).signals).toEqual([]);
    expect(personVerdict({ email: 'x_1731807630@acme.io' }).signals).toEqual([
      'generated_address',
      'no_name',
    ]);
    expect(isNotAPerson('x_1731807630@acme.io')).toBe(true);
  });

  it('two soft signals decide, one does not; a person’s own name is not outvoted by mail alone', () => {
    // a long name that is nobody's, and mail the student never answered
    expect(isNotAPerson('picks@howtomoney.io', 'How To Money Picks')).toBe(false);
    expect(isNotAPerson('picks@howtomoney.io', 'How To Money Picks', { inbound: 5, outbound: 0 })).toBe(true);
    // a person who sent a newsletter a few times stays a person
    expect(isNotAPerson('dana@whitfield.co.uk', 'Dana Whitfield', { inbound: 9, outbound: 0 })).toBe(false);
    expect(isNotAPerson('dana@mail.whitfield.co.uk', 'Priya Patel', { inbound: 9, outbound: 0 })).toBe(false);
    // only the address itself outvotes a full personal name: generated, and on a mail host
    expect(isNotAPerson('pp_1731807630@notify.example.com', 'Priya Patel')).toBe(true);
    expect(isNotAPerson('pp@notify.example.com', 'Priya Patel')).toBe(false);
    expect(isNotAPerson('pp_1731807630@example.com', 'Priya Patel')).toBe(false);
  });

  it('the student’s own action wins over what Orbit infers, not over an address that says what it is', () => {
    const [name, email] = TABROOM[0]!;
    expect(isNotAPerson(email, name, { acted: true })).toBe(false);
    expect(isNotAPerson(email, name, { outbound: 1 })).toBe(false);
    expect(isNotAPerson('princetondebate@gmail.com', 'Princeton Debate Society', { acted: true })).toBe(
      false,
    );
    expect(isNotAPerson('careers@stripe.com', 'Stripe Careers', { acted: true })).toBe(true);
    expect(isNotAPerson('noreply@github.com', undefined, { acted: true })).toBe(true);
    expect(inferredNotAPerson(email, name)).toBe(true);
    expect(inferredNotAPerson('careers@stripe.com', 'Stripe Careers')).toBe(false);
    expect(inferredNotAPerson('priya@figma.com', 'Priya Patel')).toBe(false);
  });

  it('judges a stored person from every address, their sources and what the mailbox says', () => {
    const tab = {
      displayName: TABROOM[0]![0],
      primaryEmail: TABROOM[0]![1],
      emails: [TABROOM[0]![1]],
      sources: ['gmail' as const],
    };
    expect(storedPersonVerdict(tab).notPerson).toBe(true);
    // typed in by the student, or with a LinkedIn profile: a person
    expect(storedPersonVerdict({ ...tab, sources: ['gmail', 'manual'] }).notPerson).toBe(false);
    expect(storedPersonVerdict({ ...tab, linkedinMemberId: 'ACoAAA' }).notPerson).toBe(false);
    expect(storedPersonVerdict(tab, { acted: true }).notPerson).toBe(false);
    expect(storedPersonVerdict(tab, { outbound: 2 }).notPerson).toBe(false);
    // one address of their own is enough
    expect(
      storedPersonVerdict({
        displayName: 'Priya Patel',
        primaryEmail: 'noreply@figma.com',
        emails: ['noreply@figma.com', 'priya@figma.com'],
        sources: ['gmail'],
      }).notPerson,
    ).toBe(false);
    // a stand-in name is no name
    expect(
      storedPersonVerdict({
        displayName: 'npdical_1731807630',
        namePlaceholder: true,
        primaryEmail: 'npdical_1731807630@mail.tabroom.com',
        emails: [],
        sources: ['gmail'],
      }).notPerson,
    ).toBe(true);
    expect(
      storedPersonVerdict({ displayName: 'Stanford Debate Society', emails: [], sources: ['linkedin_csv'] })
        .notPerson,
    ).toBe(false);
  });
});
