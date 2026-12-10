import { describe, expect, it } from 'vitest';
import { fieldOnRecord } from '../search/fields';
import {
  noOneLine,
  type PeopleQuery,
  type PeopleQueryCtx,
  readPeopleQuery,
  sayPeopleQuery,
  schoolSpecOf,
} from '../search/peopleQuery';
import { buildSchoolIndex } from '../search/schools';

const UCB = 'University of California, Berkeley';
const schools = buildSchoolIndex([
  { name: UCB, aliases: ['Cal', 'UC Berkeley', 'UCB', 'Berkeley'], kind: 1, domain: 'berkeley.edu' },
  { name: 'Stanford University', aliases: [], kind: 1, domain: 'stanford.edu' },
  { name: 'Cornell University', aliases: [], kind: 1, domain: 'cornell.edu' },
  { name: 'Brown University', aliases: [], kind: 1, domain: 'brown.edu' },
  { name: 'Smith College', aliases: [], kind: 1, domain: 'smith.edu' },
  { name: 'Massachusetts Institute of Technology', aliases: ['MIT'], kind: 1, domain: 'mit.edu' },
  { name: 'University of Michigan - Ann Arbor', aliases: ['UMich'], kind: 1, domain: 'umich.edu' },
  { name: 'Georgia Institute of Technology', aliases: ['Georgia Tech'], kind: 1, domain: 'gatech.edu' },
  { name: 'The Citadel', aliases: [], kind: 1, domain: 'citadel.edu' },
]);
const COMPANIES = ['Stripe', 'Google', 'Meta', 'Amazon', 'Jane Street', 'Figma'];
const ctx: PeopleQueryCtx = { schools, companies: COMPANIES };
const read = (q: string, extra: Partial<PeopleQueryCtx> = {}) => readPeopleQuery(q, { ...ctx, ...extra });
const said = (q: string, extra: Partial<PeopleQueryCtx> = {}) => sayPeopleQuery(read(q, extra), 2026);

describe('a people search box: a name or a description', () => {
  it('reads "math majors at berkeley" as a field at a school, not a name or a company', () => {
    const q = read('math majors at berkeley');
    expect(q.kind).toBe('description');
    expect(q.fields).toEqual(['math']);
    expect(q.schools).toEqual([{ name: UCB, said: 'Berkeley' }]);
    expect(q.companies).toEqual([]);
    expect(q.rest).toBe('');
    expect(said('math majors at berkeley')).toBe('Berkeley math majors');
    expect(noOneLine(q, 2026)).toBe('No Berkeley math majors in your people yet');
    expect(schoolSpecOf(q, 2026)).toEqual({ names: [UCB], fields: ['math'] });
  });

  it('reads the same ask said other ways', () => {
    for (const s of [
      'Math majors at UC Berkeley',
      'berkeley math majors',
      'berkeley math',
      'math @ berkeley',
      'people who studied math at berkeley',
      'majored in math at cal',
      'mathematics majors from berkeley',
    ]) {
      const q = read(s);
      expect(q.kind, s).toBe('description');
      expect(q.fields, s).toEqual(['math']);
      expect(
        q.schools.map((x) => x.name),
        s,
      ).toEqual([UCB]);
      expect(q.companies, s).toEqual([]);
    }
  });

  it('knows a name', () => {
    for (const s of [
      'Matthew Kwong',
      'Ellen B',
      'Ellen B.',
      'matthew',
      "Sean O'Brien",
      'Priya',
      'Zara Fischer',
    ]) {
      const q = read(s);
      expect(q.kind, s).toBe('name');
      expect(q.schools, s).toEqual([]);
      expect(q.fields, s).toEqual([]);
    }
  });

  it('a name made of a company and a college is still a name', () => {
    const q = read('Stripe Smith');
    expect(q.kind).toBe('name');
    expect(q.schools).toEqual([]);
    expect(q.companies).toEqual([]);
  });

  it('a person called Berkeley is that person, not the school', () => {
    expect(read('Berkeley', { names: ['Berkeley Hall', 'Ann Lee'] }).kind).toBe('name');
    expect(read('berkeley hall', { names: ['Berkeley Hall'] }).kind).toBe('name');
    // with nobody by that name, the school
    const q = read('Berkeley');
    expect(q.kind).toBe('description');
    expect(q.schools[0]?.name).toBe(UCB);
    expect(sayPeopleQuery(q)).toBe('Berkeley alumni');
  });

  it('a lone word that is a surname or a colour as often as a school is a name', () => {
    expect(read('Brown').kind).toBe('name');
    expect(read('Smith').kind).toBe('name');
    expect(read('brown alums').schools[0]?.name).toBe('Brown University');
  });

  it('knows a company by itself', () => {
    expect(read('stripe')).toMatchObject({ kind: 'company', companies: ['Stripe'] });
    expect(read('Jane Street')).toMatchObject({ kind: 'company', companies: ['Jane Street'] });
    // a word the student has no company by is a name to look for
    expect(read('zzqx').kind).toBe('name');
  });

  it('reads a role at a company, with no school', () => {
    const q = read('engineer at stripe');
    expect(q).toMatchObject({
      kind: 'description',
      roles: ['engineers'],
      companies: ['Stripe'],
      schools: [],
    });
    expect(schoolSpecOf(q)).toBeUndefined();
    expect(said('engineer at stripe')).toBe('engineers at Stripe');
    expect(said('recruiters at amazon')).toBe('recruiters at Amazon');
  });

  it('reads a role, a company and a place', () => {
    const q = read('pm at meta in sf');
    expect(q).toMatchObject({ roles: ['PMs'], companies: ['Meta'], places: ['SF'], schools: [], fields: [] });
    expect(said('pm at meta in sf')).toBe('PMs at Meta in SF');
    expect(read('designers in new york').places).toEqual(['New York']);
  });

  it('reads alumni of a school at a company', () => {
    const q = read('berkeley alums at google');
    expect(q).toMatchObject({ kind: 'description', alumni: true, companies: ['Google'] });
    expect(q.schools.map((s) => s.name)).toEqual([UCB]);
    expect(q.rest).toBe('at google');
    expect(said('berkeley alums at google')).toBe('Berkeley alumni at Google');
    expect(said('alumni of stanford at figma')).toBe('Stanford alumni at Figma');
    expect(said('Cornell alumni at Figma')).toBe('Cornell alumni at Figma');
  });

  it('reads a field and a class year with no school', () => {
    const q = read('cs grads 2025');
    expect(q).toMatchObject({ fields: ['cs'], gradFrom: 2025, gradTo: 2025, alumni: true, schools: [] });
    expect(said('cs grads 2025')).toBe('CS grads, class of 2025');
    expect(schoolSpecOf(q)).toEqual({ names: [], fields: ['cs'], gradFrom: 2025, gradTo: 2025 });
  });

  it('reads class years however they are written', () => {
    expect(read('berkeley class of 2027')).toMatchObject({ gradFrom: 2027, gradTo: 2027 });
    expect(read("econ majors '26")).toMatchObject({ fields: ['econ'], gradFrom: 2026, gradTo: 2026 });
    expect(read('stanford c/o 2024')).toMatchObject({ gradFrom: 2024, gradTo: 2024 });
    expect(read('berkeley grads since 2020').gradFrom).toBe(2020);
    expect(read('berkeley grads since 2020').gradTo).toBeUndefined();
    expect(said('berkeley grads since 2020')).toBe('Berkeley grads, class of 2020 or later');
    expect(said('berkeley class of 2028')).toBe('Berkeley students, class of 2028');
    // a year with nothing about school is no class year
    expect(read('engineers 2025').gradFrom).toBeUndefined();
  });

  it('reads degrees', () => {
    expect(read('stanford mbas')).toMatchObject({ degrees: ['mba'] });
    expect(said('stanford mbas')).toBe('Stanford MBAs');
    const phd = read('phd in physics at mit');
    expect(phd).toMatchObject({ degrees: ['phd'], fields: ['physics'] });
    expect(phd.schools.map((s) => s.said)).toEqual(['MIT']);
    expect(said('phd in physics at mit')).toBe('MIT physics PhDs');
    expect(read('bs in cs').degrees).toEqual(['undergrad']);
  });

  it('reads current students', () => {
    const q = read('students at berkeley');
    expect(q).toMatchObject({ students: true });
    expect(said('students at berkeley')).toBe('Berkeley students');
    expect(schoolSpecOf(q, 2026)).toEqual({ names: [UCB], gradFrom: 2026 });
    expect(read('people who go to stanford')).toMatchObject({ students: true });
    expect(read('people who go to stanford').schools[0]?.name).toBe('Stanford University');
  });

  it('knows field synonyms and short names', () => {
    expect(read('econ majors').fields).toEqual(['econ']);
    expect(read('economics majors').fields).toEqual(['econ']);
    expect(read('comp sci majors at umich').fields).toEqual(['cs']);
    expect(read('comp sci majors at umich').schools[0]?.said).toBe('UMich');
    expect(read('computer science grads').fields).toEqual(['cs']);
    expect(read('eecs at berkeley').fields).toEqual(['eecs']);
    expect(read('poli sci majors').fields).toEqual(['political science']);
    expect(read('cog sci and cs majors').fields).toEqual(['cognitive science', 'cs']);
    expect(said('cog sci and cs majors')).toBe('cog sci and CS majors');
  });

  it('a field that is also a kind of work needs the words to say it is a major', () => {
    // "finance at Goldman": the work
    expect(read('finance at goldman').fields).toEqual([]);
    expect(read('marketing at meta').fields).toEqual([]);
    // "finance majors", "studied finance": the field
    expect(read('finance majors').fields).toEqual(['finance']);
    expect(read('people who studied business at michigan').fields).toEqual(['business']);
    expect(read('engineering majors at georgia tech').fields).toEqual(['engineering']);
  });

  it('a subject beside a kind of work is the work ("physics teacher")', () => {
    const q = read('physics teacher');
    expect(q.fields).toEqual([]);
    expect(q.roles).toEqual(['teachers']);
    expect(q.unread).toEqual(['physics']);
  });

  it('a school after "at" with a role and nothing about school is where they work', () => {
    const q = read('researchers at stanford');
    expect(q.schools).toEqual([]);
    expect(q.companies).toEqual(['Stanford']);
    // said as alumni, it is the school
    expect(read('stanford alums who are researchers').schools[0]?.name).toBe('Stanford University');
  });

  it('a school before a role names the group by its school', () => {
    const q = read('stanford engineers');
    expect(q.schools[0]?.name).toBe('Stanford University');
    expect(q.roles).toEqual(['engineers']);
    expect(said('stanford engineers')).toBe('Stanford engineers');
    expect(said('berkeley cs grads at google')).toBe('Berkeley CS grads at Google');
  });

  it('keeps the role and company words apart for a role reader', () => {
    expect(read('berkeley cs grads at google').rest).toBe('at google');
    expect(read('math majors at berkeley who are engineers').rest).toBe('engineers');
    expect(read('stanford mbas in sf').rest).toBe('in sf');
  });

  it('reads past companies', () => {
    const q = read('ex-google engineers');
    expect(q).toMatchObject({ past: true, companies: ['Google'], roles: ['engineers'] });
    expect(said('ex-google engineers')).toBe('engineers formerly at Google');
    expect(read('former stripe pms').past).toBe(true);
  });

  it('a person named like a company is a name; with a role it is a description', () => {
    expect(read('Stripe').kind).toBe('company');
    expect(read('Stripe Smith').kind).toBe('name');
    expect(read('stripe engineers')).toMatchObject({ kind: 'description', companies: ['Stripe'] });
  });

  it('works without the full school list for well-known names', () => {
    const q = readPeopleQuery('math majors at berkeley');
    expect(q.schools).toEqual([{ name: UCB, said: 'Berkeley' }]);
    expect(readPeopleQuery('ucla cs majors').schools[0]?.said).toBe('UCLA');
    expect(readPeopleQuery('georgia tech alums').schools[0]?.name).toBe('Georgia Institute of Technology');
  });

  it('says nothing for an empty box or a link', () => {
    expect(read('').kind).toBe('empty');
    expect(read('   ').kind).toBe('empty');
    expect(read('https://linkedin.com/in/x').kind).toBe('empty');
  });

  it('a company named like a school is a company unless said as a school', () => {
    expect(read('engineers at citadel').schools).toEqual([]);
    expect(read('engineers at citadel').companies).toEqual(['Citadel']);
  });

  it('reads 30 varied asks the way a person means them', () => {
    const cases: [string, Partial<PeopleQuery> & { say?: string }][] = [
      ['Matthew Kwong', { kind: 'name' }],
      ['Ellen B', { kind: 'name' }],
      ['matthew', { kind: 'name' }],
      ['Stripe Smith', { kind: 'name' }],
      ['stripe', { kind: 'company' }],
      ['engineer at stripe', { kind: 'description', say: 'engineers at Stripe' }],
      ['math majors at berkeley', { kind: 'description', say: 'Berkeley math majors' }],
      ['berkeley alums at google', { kind: 'description', say: 'Berkeley alumni at Google' }],
      ['cs grads 2025', { kind: 'description', say: 'CS grads, class of 2025' }],
      ['pm at meta in sf', { kind: 'description', say: 'PMs at Meta in SF' }],
      ['recruiters at amazon', { kind: 'description', say: 'recruiters at Amazon' }],
      ['econ majors', { kind: 'description', say: 'econ majors' }],
      ['math', { kind: 'description', say: 'math majors' }],
      ['cs', { kind: 'description', say: 'CS majors' }],
      ['stanford', { kind: 'description', say: 'Stanford alumni' }],
      ['mit phds', { kind: 'description', say: 'MIT PhDs' }],
      ['stanford mbas at google', { kind: 'description', say: 'Stanford MBAs at Google' }],
      ['berkeley students', { kind: 'description', say: 'Berkeley students' }],
      ['cornell class of 2025', { kind: 'description', say: 'Cornell alumni, class of 2025' }],
      ['physics majors at mit', { kind: 'description', say: 'MIT physics majors' }],
      ['data science grads', { kind: 'description', say: 'data science grads' }],
      ['designers at figma', { kind: 'description', say: 'designers at Figma' }],
      ['founders in nyc', { kind: 'description', say: 'founders in NYC' }],
      ['berkeley eecs', { kind: 'description', say: 'Berkeley EECS majors' }],
      ['stats majors at berkeley', { kind: 'description', say: 'Berkeley stats majors' }],
      ['jane street', { kind: 'company' }],
      [
        'bio majors at stanford class of 2024',
        { kind: 'description', say: 'Stanford bio majors, class of 2024' },
      ],
      ['ex-google pms', { kind: 'description', say: 'PMs formerly at Google' }],
      ['umich alumni in chicago', { kind: 'description', say: 'UMich alumni in Chicago' }],
      ['Berkeley', { kind: 'name' }],
      ['undergrads at stanford', { kind: 'description', say: 'Stanford undergrads' }],
    ];
    for (const [q, want] of cases) {
      const extra = q === 'Berkeley' ? { names: ['Berkeley Hall'] } : {};
      const r = read(q, extra);
      expect(r.kind, q).toBe(want.kind);
      if (want.say) expect(sayPeopleQuery(r, 2026), q).toBe(want.say);
    }
    expect(cases.length).toBeGreaterThanOrEqual(30);
  });
});

describe('a field on a school record', () => {
  it('matches the field however the record names it', () => {
    expect(fieldOnRecord('Applied Mathematics', ['math'])).toBe('yes');
    expect(fieldOnRecord('Mathematics and Computer Science', ['math'])).toBe('yes');
    expect(fieldOnRecord('Electrical Engineering and Computer Science', ['cs'])).toBe('yes');
    expect(fieldOnRecord('B.A. Economics', ['econ'])).toBe('yes');
    expect(fieldOnRecord('Molecular and Cell Biology', ['biology'])).toBe('yes');
  });

  it('a different field is a no; statistics is not math', () => {
    expect(fieldOnRecord('Economics', ['math'])).toBe('no');
    expect(fieldOnRecord('Statistics', ['math'])).toBe('no');
    expect(fieldOnRecord('Statistics', ['statistics'])).toBe('yes');
  });

  it('a record that names no field leaves it unknown', () => {
    expect(fieldOnRecord(undefined, ['math'])).toBe('unknown');
    expect(fieldOnRecord('', ['math'])).toBe('unknown');
    expect(fieldOnRecord('Student', ['math'])).toBe('unknown');
    expect(fieldOnRecord('Incoming Freshman', ['math'])).toBe('unknown');
    expect(fieldOnRecord('Class of 2027', ['math'])).toBe('unknown');
  });
});
