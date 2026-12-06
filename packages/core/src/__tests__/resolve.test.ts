import { describe, expect, it } from 'vitest';
import {
  assumeSamePair,
  computeFeatures,
  differentCities,
  findDuplicatePairs,
  isVeryCommonFullName,
  mailboxSpellsName,
  resolveIdentity,
} from '../entity/resolve';
import type { Person } from '../types';

const base = (over: Partial<Person>): Person => ({
  id: 'p1',
  userId: 'u',
  displayName: 'Priya Patel',
  firstName: 'Priya',
  lastName: 'Patel',
  nameNormalized: 'priya patel',
  emails: [],
  relationshipType: 'unknown',
  strength: 0,
  interactionCount: 0,
  sources: ['manual'],
  isHuman: true,
  tags: [],
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('resolveIdentity', () => {
  const people = [
    base({
      id: 'p1',
      primaryEmail: 'priya@figma.com',
      emails: ['priya@figma.com'],
      currentOrganizationRaw: 'Figma',
      currentTitle: 'Product Manager',
      linkedinSlug: 'priya-patel',
    }),
    base({
      id: 'p2',
      displayName: 'Daniel Kim',
      firstName: 'Daniel',
      lastName: 'Kim',
      nameNormalized: 'daniel kim',
      currentOrganizationRaw: 'Stripe',
      currentTitle: 'Software Engineer',
    }),
  ];
  it('matches deterministically on email and linkedin', () => {
    expect(resolveIdentity({ email: 'Priya@Figma.com', source: 'gmail' }, { people })).toMatchObject({
      kind: 'match',
      personId: 'p1',
      via: 'email',
    });
    expect(
      resolveIdentity({ linkedinUrl: 'linkedin.com/in/Priya-Patel', source: 'linkedin_csv' }, { people }),
    ).toMatchObject({ kind: 'match', personId: 'p1', via: 'linkedin' });
  });
  it('matches probabilistically on name + org + email local part', () => {
    const r = resolveIdentity(
      { displayName: 'Dan Kim', email: 'dkim@stripe.com', companyRaw: 'Stripe Inc', source: 'gmail' },
      { people },
    );
    expect(r.kind === 'probable' || r.kind === 'match').toBe(true);
    if (r.kind === 'probable') expect(r.personId).toBe('p2');
  });
  it('creates new people for strangers', () => {
    expect(
      resolveIdentity({ displayName: 'Sofia Rossi', email: 'sofia@notion.so', source: 'gmail' }, { people })
        .kind,
    ).toBe('new');
  });
  it('does not auto-merge same last name different person', () => {
    const r = resolveIdentity(
      { displayName: 'Arjun Patel', email: 'arjun@gs.com', companyRaw: 'Goldman Sachs', source: 'gmail' },
      { people },
    );
    expect(r.kind).toBe('new');
  });
  it('finds duplicate pairs', () => {
    const dups = findDuplicatePairs([
      ...people,
      base({
        id: 'p3',
        displayName: 'Priya Patel',
        primaryEmail: 'ppatel@figma.com',
        emails: ['ppatel@figma.com'],
        currentOrganizationRaw: 'Figma, Inc.',
      }),
    ]);
    expect(dups[0]?.a.id === 'p1' || dups[0]?.b.id === 'p1').toBe(true);
    expect(dups[0]!.score).toBeGreaterThan(0.6);
  });
});

const person = (id: string, displayName: string, over: Partial<Person> = {}): Person => {
  const [firstName = '', ...rest] = displayName.split(' ');
  return base({
    id,
    displayName,
    firstName,
    lastName: rest.join(' '),
    nameNormalized: displayName.toLowerCase(),
    ...over,
  });
};

describe('org-name variants (NRC-05)', () => {
  it('treats McKinsey and McKinsey & Company as the same employer', () => {
    const people = [person('w', 'William Chen', { currentOrganizationRaw: 'McKinsey & Company' })];
    const viaName = resolveIdentity(
      { displayName: 'Bill Chen', companyRaw: 'McKinsey', source: 'gmail' },
      { people },
    );
    expect(viaName.kind).toBe('suggest');
    if (viaName.kind === 'suggest') expect(viaName.features.org_match).toBe(1);
    const withMail = resolveIdentity(
      { displayName: 'Bill Chen', email: 'wchen@mckinsey.com', companyRaw: 'McKinsey', source: 'gmail' },
      { people },
    );
    expect(withMail).toMatchObject({ kind: 'probable', personId: 'w' });
  });
  it('matches an accented CSV name against the plain gmail spelling at Bain, as a suggestion only', () => {
    const people = [person('j', 'José Núñez-García', { currentOrganizationRaw: 'Bain & Company, Inc.' })];
    // name and employer alone never merge: two José Núñez-Garcías at Bain would look exactly like this (plan 17 §A)
    const r = resolveIdentity(
      { displayName: 'Jose Nunez-Garcia', companyRaw: 'Bain', source: 'gmail' },
      { people },
    );
    expect(r).toMatchObject({ kind: 'suggest', personId: 'j' });
    if (r.kind === 'suggest') expect(r.features).toMatchObject({ name_sim: 1, org_match: 1 });
  });
  it('scores a prefix-contained org as a partial match, not a contradiction', () => {
    const p = person('g', 'Ana Lima', { currentOrganizationRaw: 'Google DeepMind' });
    const f = computeFeatures({ displayName: 'Ana Lima', companyRaw: 'Google', source: 'gmail' }, p, {
      people: [p],
    });
    expect(f.org_match).toBe(0.8);
  });
});

describe('gmail first, LinkedIn CSV second (NRC-06)', () => {
  it('merges a CSV row without email into the emailed person by name + employer domain', () => {
    const people = [
      person('dk', 'Daniel Kim', {
        primaryEmail: 'dkim@stripe.com',
        emails: ['dkim@stripe.com'],
        sources: ['gmail'],
      }),
    ];
    const r = resolveIdentity(
      { firstName: 'Daniel', lastName: 'Kim', companyRaw: 'Stripe', source: 'linkedin_csv' },
      { people },
    );
    expect(r).toMatchObject({ kind: 'probable', personId: 'dk' });
  });
});

describe('nicknames (NRC-11)', () => {
  const pairs: [string, string][] = [
    ['John', 'Jonathan'],
    ['Liam', 'William'],
    ['Jamie', 'James'],
    ['Sasha', 'Alexander'],
    ['Gail', 'Abigail'],
    ['Eliza', 'Elizabeth'],
    ['Nat', 'Natalie'],
    ['Alex', 'Alexandra'],
  ];
  it('never silently merges distinct given names at the same company', () => {
    for (const [a, b] of pairs) {
      const r = resolveIdentity(
        { displayName: `${a} Smith`, companyRaw: 'Stripe', source: 'gmail' },
        { people: [person('x', `${b} Smith`, { currentOrganizationRaw: 'Stripe' })] },
      );
      expect({ a, kind: r.kind }).toEqual({ a, kind: 'suggest' });
    }
  });
  it('recognises common nicknames that were missing', () => {
    const r = resolveIdentity(
      { displayName: 'Ken Park', email: 'kpark@stripe.com', companyRaw: 'Stripe', source: 'gmail' },
      { people: [person('k', 'Kenneth Park', { currentOrganizationRaw: 'Stripe' })] },
    );
    expect(r).toMatchObject({ kind: 'probable', personId: 'k' });
  });
});

describe('bare addresses (NRC-10)', () => {
  it('links a typed address to the named person at that employer', () => {
    const people = [person('e', 'Elena Rodriguez', { currentOrganizationRaw: 'Bain & Company' })];
    expect(resolveIdentity({ email: 'erodriguez@bain.com', source: 'gmail' }, { people })).toMatchObject({
      kind: 'probable',
      personId: 'e',
    });
    expect(resolveIdentity({ email: 'mchen@bain.com', source: 'gmail' }, { people }).kind).toBe('new');
  });
  it('links a named CSV row to a person known only by address', () => {
    const people = [
      person('b', 'erodriguez', {
        firstName: 'erodriguez',
        lastName: '',
        primaryEmail: 'erodriguez@bain.com',
        emails: ['erodriguez@bain.com'],
        namePlaceholder: true,
      }),
    ];
    expect(
      resolveIdentity(
        { firstName: 'Elena', lastName: 'Rodriguez', companyRaw: 'Bain & Company', source: 'linkedin_csv' },
        { people },
      ),
    ).toMatchObject({ kind: 'probable', personId: 'b' });
  });
});

describe('job changes and free mailboxes (NRC-15)', () => {
  const people = [
    person('pp', 'Priya Patel', {
      primaryEmail: 'priya@figma.com',
      emails: ['priya@figma.com'],
      currentOrganizationRaw: 'Figma',
    }),
  ];
  it('suggests a merge for the same full name at a new employer', () => {
    const r = resolveIdentity(
      { firstName: 'Priya', lastName: 'Patel', companyRaw: 'Stripe', source: 'linkedin_csv' },
      { people },
    );
    expect(r).toMatchObject({ kind: 'suggest', personId: 'pp' });
  });
  it('does not auto-merge on a name inside a gmail address alone', () => {
    const r = resolveIdentity(
      { displayName: 'Priya Patel', email: 'priya.patel88@gmail.com', source: 'gmail' },
      { people },
    );
    expect(r.kind).toBe('suggest');
  });
  it('still keeps a different first name at another company apart', () => {
    const r = resolveIdentity(
      { displayName: 'Arjun Patel', companyRaw: 'Stripe', source: 'gmail' },
      { people },
    );
    expect(r.kind).toBe('new');
  });
});

describe('two LinkedIn profiles are two people', () => {
  it('never pairs namesakes with different profiles, and still joins mail to a LinkedIn profile', () => {
    const nick = person('nick', 'Nick Wang', {
      linkedinUrl: 'https://www.linkedin.com/in/nick-wang-talent',
      linkedinSlug: 'nick-wang-talent',
      currentOrganizationRaw: 'Stellar Learning',
    });
    const nicholas = person('nicholas', 'Nicholas Wang', {
      linkedinUrl: 'https://www.linkedin.com/in/nicholas-wang-stellar',
      linkedinSlug: 'nicholas-wang-stellar',
      currentOrganizationRaw: 'Stellar Learning',
    });
    const mail = person('mail', 'Nicholas Wang', {
      primaryEmail: 'nicholas@stellarlearning.com',
      emails: ['nicholas@stellarlearning.com'],
      currentOrganizationRaw: 'Stellar Learning',
    });
    const pairs = findDuplicatePairs([nick, nicholas, mail]);
    const key = (p: { a: Person; b: Person }) => [p.a.id, p.b.id].sort().join('|');
    expect(pairs.map(key)).not.toContain('nick|nicholas');
    expect(pairs.map(key)).toContain('mail|nicholas');
    // the same holds for someone coming in with another profile
    const r = resolveIdentity(
      {
        displayName: 'Nicholas Wang',
        linkedinUrl: 'https://www.linkedin.com/in/n-wang-3',
        companyRaw: 'Stellar Learning',
        source: 'linkedin_csv',
      },
      { people: [nicholas] },
    );
    expect(r.kind).toBe('new');
  });
});

describe('findDuplicatePairs (NRC-20)', () => {
  const list = [
    person('figma', 'Priya Patel', {
      primaryEmail: 'priya@figma.com',
      emails: ['priya@figma.com'],
      currentOrganizationRaw: 'Figma',
    }),
    person('stripe', 'Priya Patel', { currentOrganizationRaw: 'Stripe' }),
    person('arjun', 'Arjun Patel', { currentOrganizationRaw: 'Figma' }),
    person('gmail', 'Priya Patel', {
      primaryEmail: 'priya.patel@gmail.com',
      emails: ['priya.patel@gmail.com'],
    }),
    person('dan', 'Daniel Kim', { currentOrganizationRaw: 'Stripe' }),
    person('dan2', 'Dan Kim', {
      primaryEmail: 'dkim@stripe.com',
      emails: ['dkim@stripe.com'],
      currentOrganizationRaw: 'Stripe, Inc.',
    }),
  ];
  const pairs = findDuplicatePairs(list);
  const key = (p: { a: Person; b: Person }) => [p.a.id, p.b.id].sort().join('|');
  it('never pairs colleagues who only share a surname and an employer', () => {
    expect(pairs.map(key)).not.toContain('arjun|figma');
    expect(pairs.some((p) => p.a.id === 'arjun' || p.b.id === 'arjun')).toBe(false);
  });
  it('ranks the real duplicates first', () => {
    expect(pairs.map(key)).toEqual(expect.arrayContaining(['figma|gmail', 'dan|dan2']));
    expect(pairs[0]!.score).toBeGreaterThan(0.6);
    expect(['figma|gmail', 'dan|dan2', 'gmail|stripe', 'figma|stripe']).toContain(key(pairs[0]!));
  });
  it('treats a capitalised name that fits the address as a real name', () => {
    const f = pairs.find((p) => key(p) === 'figma|gmail')!;
    expect(f.features.name_sim).toBe(1);
  });
  it('pairs people that share an address with full confidence', () => {
    const r = findDuplicatePairs([
      person('x', 'Sam Lee', { primaryEmail: 'sam@acme.com', emails: ['sam@acme.com'] }),
      person('y', 'Samuel Lee', { emails: ['sam@acme.com'] }),
    ]);
    expect(r[0]).toMatchObject({ score: 1 });
  });
  it('links a bare address to the named person at that employer', () => {
    const r = findDuplicatePairs([
      person('named', 'Elena Rodriguez', { currentOrganizationRaw: 'Deloitte' }),
      person('bare', 'erodriguez', {
        primaryEmail: 'erodriguez@deloitte.com',
        emails: ['erodriguez@deloitte.com'],
        namePlaceholder: true,
      }),
    ]);
    expect(r.map(key)).toContain('bare|named');
  });
});

describe('the incremental resolver applies the same guards as findDuplicatePairs', () => {
  it('two colleagues with one surname at one employer get no merge card', () => {
    const priya = base({
      id: 'p1',
      primaryEmail: 'priya@figma.com',
      emails: ['priya@figma.com'],
      currentOrganizationRaw: 'Figma',
    });
    const d = resolveIdentity(
      { displayName: 'Arjun Patel', email: 'arjun@figma.com', companyRaw: 'Figma', source: 'gmail' },
      { people: [priya] },
    );
    expect(d.kind).toBe('new');
  });
  it('the same name at a look-alike firm is only suggested (Bain Capital is not Bain & Company)', () => {
    const jose = base({
      id: 'j',
      displayName: 'José Núñez',
      firstName: 'José',
      lastName: 'Núñez',
      nameNormalized: 'jose nunez',
      currentOrganizationRaw: 'Bain & Company',
    });
    const d = resolveIdentity(
      { displayName: 'Jose Nunez', companyRaw: 'Bain Capital', source: 'linkedin_csv' },
      { people: [jose] },
    );
    expect(d.kind).toBe('suggest');
    const titled = resolveIdentity(
      { displayName: 'Jose Nunez', companyRaw: 'Bain Capital', title: 'Associate', source: 'linkedin_csv' },
      { people: [{ ...jose, currentTitle: 'Associate' }] },
    );
    expect(titled.kind).toBe('suggest');
  });
});

describe('look-alike employers never auto-merge on name evidence alone (prev-6)', () => {
  const jose = base({
    id: 'j',
    displayName: 'José Núñez',
    firstName: 'José',
    lastName: 'Núñez',
    nameNormalized: 'jose nunez',
    primaryEmail: 'jose.nunez@bain.com',
    emails: ['jose.nunez@bain.com'],
    currentOrganizationRaw: 'Bain & Company',
    currentOrganizationId: 'o1',
  });
  const ctx = { people: [jose], orgDomains: new Map([['o1', ['bain.com']]]) };
  const resolve = (inc: Omit<Parameters<typeof resolveIdentity>[0], 'source'>) =>
    resolveIdentity({ ...inc, source: 'gmail' }, ctx);
  it('only suggests a Bain Capital sender, whatever the address', () => {
    for (const inc of [
      { displayName: 'Jose Nunez', email: 'jnunez@baincapital.com', companyRaw: 'Bain Capital' },
      { displayName: 'Jose Nunez', email: 'jose.nunez@gmail.com', companyRaw: 'Bain Capital' },
      { displayName: 'Jose Nunez', email: 'jose.nunez@baincapital.com' },
      { displayName: 'Jose Nunez', companyRaw: 'Bain Capital' },
    ])
      expect({ inc, kind: resolve(inc).kind }).toEqual({ inc, kind: 'suggest' });
  });
  it('with nothing naming another firm, the only Jose Nunez the student has is that Jose Nunez', () => {
    // his own mailbox, his full name, nobody else by it: decided, not asked
    expect(resolve({ displayName: 'Jose Nunez', email: 'jose.nunez@gmail.com' })).toMatchObject({
      kind: 'probable',
      personId: 'j',
    });
  });
  it('still merges an address at the stored employer', () => {
    expect(resolve({ displayName: 'Jose Nunez', email: 'jnunez@bain.com' })).toMatchObject({
      kind: 'probable',
      personId: 'j',
    });
  });
  it('only suggests Goldman Sachs Asset Management for a Goldman Sachs contact', () => {
    const sam = base({
      id: 's',
      displayName: 'Sam Lee',
      firstName: 'Sam',
      lastName: 'Lee',
      nameNormalized: 'sam lee',
      primaryEmail: 'sam.lee@gs.com',
      emails: ['sam.lee@gs.com'],
      currentOrganizationRaw: 'Goldman Sachs',
      currentOrganizationId: 'g',
    });
    const d = resolveIdentity(
      {
        displayName: 'Sam Lee',
        email: 'sam.lee@gmail.com',
        companyRaw: 'Goldman Sachs Asset Management',
        source: 'gmail',
      },
      { people: [sam], orgDomains: new Map([['g', ['gs.com']]]) },
    );
    expect(d.kind).toBe('suggest');
  });
});

describe('an initial plus the surname (L22)', () => {
  const priya = base({
    id: 'p',
    primaryEmail: 'priya@figma.com',
    emails: ['priya@figma.com'],
    currentOrganizationRaw: 'Figma',
  });
  it('suggests a merge for P. Patel at the same firm but never merges it silently', () => {
    for (const inc of [
      { displayName: 'P. Patel', email: 'p.patel@figma.com', companyRaw: 'Figma' },
      { displayName: 'P Patel', companyRaw: 'Figma' },
    ])
      expect(resolveIdentity({ ...inc, source: 'gmail' }, { people: [priya] })).toMatchObject({
        kind: 'suggest',
        personId: 'p',
      });
  });
  it('keeps a different initial apart', () => {
    expect(
      resolveIdentity(
        { displayName: 'A. Patel', email: 'a.patel@figma.com', companyRaw: 'Figma', source: 'gmail' },
        { people: [priya] },
      ).kind,
    ).toBe('new');
  });
});

describe('the only one by that name, with a common surname (the Avni Gupta question)', () => {
  // the morning card that asked: one record from mail, one from LinkedIn, the same full name, nobody else by it
  const mail = base({
    id: 'mail',
    displayName: 'Avni Gupta',
    firstName: 'Avni',
    lastName: 'Gupta',
    nameNormalized: 'avni gupta',
    primaryEmail: 'guptavni245@gmail.com',
    emails: ['guptavni245@gmail.com'],
    sources: ['gmail'],
    createdAt: '2026-11-01T00:00:00Z',
  });
  const li = base({
    id: 'li',
    displayName: 'Avni Gupta',
    firstName: 'Avni',
    lastName: 'Gupta',
    nameNormalized: 'avni gupta',
    linkedinUrl: 'https://www.linkedin.com/in/avni-gupta-9a1b2c',
    linkedinSlug: 'avni-gupta-9a1b2c',
    headline: 'Junior at Washington High School',
    school: 'Washington High School',
    location: 'Fremont, California',
    sources: ['linkedin_csv'],
    createdAt: '2026-11-02T00:00:00Z',
  });
  const other = base({ id: 'x', displayName: 'Daniel Okafor', firstName: 'Daniel', lastName: 'Okafor' });

  it('her Gmail and her LinkedIn are one person, decided without asking, whichever came first', () => {
    expect(assumeSamePair(mail, li, { people: [mail, li, other] })).toBe(true);
    expect(assumeSamePair(li, mail, { people: [mail, li, other] })).toBe(true);
    // the LinkedIn record first, then her mail
    expect(
      resolveIdentity(
        { displayName: 'Avni Gupta', email: 'guptavni245@gmail.com', source: 'gmail' },
        { people: [li, other] },
      ),
    ).toMatchObject({ kind: 'probable', personId: 'li' });
    // her mail first, then the LinkedIn row
    expect(
      resolveIdentity(
        {
          firstName: 'Avni',
          lastName: 'Gupta',
          linkedinUrl: 'https://www.linkedin.com/in/avni-gupta-9a1b2c',
          title: 'Junior',
          school: 'Washington High School',
          location: 'Fremont, California',
          source: 'linkedin_csv',
        },
        { people: [mail, other] },
      ),
    ).toMatchObject({ kind: 'probable', personId: 'mail' });
  });

  it('the mailbox spelling both parts of the name is the extra sign (guptavni245 has gupta and avni)', () => {
    expect(mailboxSpellsName('guptavni245@gmail.com', 'Avni Gupta')).toBe(true);
    expect(mailboxSpellsName('avni.gupta@gmail.com', 'Avni Gupta')).toBe(true);
    expect(mailboxSpellsName('agupta@gmail.com', 'Avni Gupta')).toBe(false);
    expect(mailboxSpellsName('gupta88@gmail.com', 'Avni Gupta')).toBe(false);
    // a Gmail record with something else on it, under a mailbox that does not spell the name: still a question
    const busy = {
      ...mail,
      primaryEmail: 'ag88@gmail.com',
      emails: ['ag88@gmail.com'],
      currentTitle: 'Student',
    };
    expect(assumeSamePair(busy, li, { people: [busy, li] })).toBe(false);
    // the bare Gmail record and her LinkedIn: the usual pair, decided even when the mailbox says less
    const bare = { ...mail, primaryEmail: 'ag88@gmail.com', emails: ['ag88@gmail.com'] };
    expect(assumeSamePair(bare, li, { people: [bare, li] })).toBe(true);
  });

  it('a third Avni Gupta among her people keeps it a question', () => {
    const third = base({
      id: 'third',
      displayName: 'Avni Gupta',
      firstName: 'Avni',
      lastName: 'Gupta',
      nameNormalized: 'avni gupta',
      primaryEmail: 'avni@northwind.com',
      emails: ['avni@northwind.com'],
    });
    expect(assumeSamePair(mail, li, { people: [mail, li, third] })).toBe(false);
    expect(
      resolveIdentity(
        { displayName: 'Avni Gupta', email: 'guptavni245@gmail.com', source: 'gmail' },
        { people: [li, third] },
      ).kind,
    ).not.toBe('probable');
  });

  it('different employers, schools or cities on the two records keep it a question', () => {
    const atStripe = { ...mail, currentOrganizationRaw: 'Stripe' };
    const atGoogle = { ...li, currentOrganizationRaw: 'Google', school: undefined, location: undefined };
    expect(assumeSamePair(atStripe, atGoogle, { people: [atStripe, atGoogle] })).toBe(false);
    expect(
      resolveIdentity(
        { displayName: 'Avni Gupta', email: 'guptavni245@gmail.com', companyRaw: 'Stripe', source: 'gmail' },
        { people: [atGoogle] },
      ).kind,
    ).toBe('suggest');
    const otherSchool = { ...mail, school: 'Mission San Jose High School' };
    expect(assumeSamePair(otherSchool, li, { people: [otherSchool, li] })).toBe(false);
    const boston = { ...mail, location: 'Boston, MA' };
    expect(assumeSamePair(boston, li, { people: [boston, li] })).toBe(false);
    const phones = [
      { ...mail, phones: ['+15105550101'] },
      { ...li, phones: ['+15105550199'] },
    ];
    expect(assumeSamePair(phones[0]!, phones[1]!, { people: phones })).toBe(false);
  });

  it('two LinkedIn profiles are never merged, however alike', () => {
    const li2 = {
      ...mail,
      linkedinUrl: 'https://www.linkedin.com/in/avni-gupta-ucla',
      linkedinSlug: 'avni-gupta-ucla',
    };
    expect(assumeSamePair(li2, li, { people: [li2, li] })).toBe(false);
    expect(findDuplicatePairs([li2, li])).toEqual([]);
    expect(
      resolveIdentity(
        {
          displayName: 'Avni Gupta',
          email: 'guptavni245@gmail.com',
          linkedinUrl: 'https://www.linkedin.com/in/avni-gupta-ucla',
          source: 'linkedin_csv',
        },
        { people: [li] },
      ).kind,
    ).toBe('new');
  });

  it('an initial is never merged on its own', () => {
    expect(
      resolveIdentity(
        { displayName: 'A. Gupta', email: 'guptavni245@gmail.com', source: 'gmail' },
        { people: [li] },
      ).kind,
    ).not.toBe('probable');
    const initial = { ...mail, displayName: 'A. Gupta', firstName: 'A.', nameNormalized: 'a gupta' };
    expect(assumeSamePair(initial, li, { people: [initial, li] })).toBe(false);
  });

  it('a very common full name, or a numbered work address, stays a question', () => {
    expect(isVeryCommonFullName('Michael Chen')).toBe(true);
    expect(isVeryCommonFullName('Avni Gupta')).toBe(false);
    expect(isVeryCommonFullName('Michael Okonkwo')).toBe(false);
    const chen = { ...li, displayName: 'Michael Chen', firstName: 'Michael', lastName: 'Chen' };
    expect(
      resolveIdentity(
        { displayName: 'Michael Chen', email: 'michaelchen@gmail.com', source: 'gmail' },
        { people: [chen] },
      ).kind,
    ).toBe('suggest');
    const atGoogle = { ...li, currentOrganizationRaw: 'Google', school: undefined };
    expect(
      resolveIdentity(
        { displayName: 'Avni Gupta', email: 'avni.gupta2@google.com', source: 'gmail' },
        { people: [atGoogle] },
      ).kind,
    ).toBe('suggest');
  });

  it('reads two places as different cities only when both name a city', () => {
    expect(differentCities('Fremont, California', 'Boston, MA')).toBe(true);
    expect(differentCities('San Francisco, CA', 'San Francisco Bay Area')).toBe(false);
    expect(differentCities('Fremont, California', 'United States')).toBe(false);
    expect(differentCities('New York, NY', 'New York City, New York')).toBe(false);
  });
});
