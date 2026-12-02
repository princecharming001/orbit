/**
 * Plan 48: a posting read by rule (its lists by their headings, as the boards' texts write them), its requirements in
 * code, and one student matched against each line with the skill words and their other names, with no model.
 */
import { describe, expect, it } from 'vitest';
import {
  answersFromPosting,
  graduationWindow,
  hasSections,
  lineMet,
  plainDashes,
  postingContentOf,
  postingReason,
  postingSections,
  requirementsOfSections,
  requirementsOfText,
} from './posting';
import type { RoleProfile } from './types';

/** Greenhouse's text as Orbit keeps it: the HTML's headings and list items each on a line, no marks. */
const GREENHOUSE = `Join us in building the future of finance.
Our mission is to democratize finance for all. An estimated $124 trillion of assets will be inherited by younger generations in the next two decades.
About the team + role
We are building the backend services that move money for millions of customers, and we are looking for engineers who care about reliability.
What you’ll do
Design, build, test, and deploy scalable backend services and systems with a strong emphasis on long-term reliability.
Develop product-facing features and platform enhancements that meet strict security requirements.
Collaborate closely with client teams, cross-functional partners, and stakeholders.
What you bring
2+ years of experience in software development.
Proficiency in Go or Python.
Hands-on experience with Kafka or similar data streaming technologies.
Strong communication skills.
Bonus points
Experience working at a fintech company or financial institution.
Familiarity with technologies like Postgres, Kubernetes (K8s), Redis, and AWS (or similar cloud platforms).
What we offer
Challenging, high-impact work to grow your career
Base Pay Range:
Zone 1 (Menlo Park, CA; New York, NY)
$166,000 — $195,000 USD`;

/** Lever's text: the description, then each list with its heading, then the closing part. */
const LEVER = `Palantir builds the world’s leading software for data-driven decisions and operations.
Core Responsibilities
Collaborate with engineers to make architecture and design decisions
Wrestle with data at a scale that breaks assumptions and demands invention
What We Require
Engineering degree, preferred in fields such as Computer Science, Mathematics, or Physics.
Proficiency with one or more programming languages, such as Python, Java, C++, TypeScript/JavaScript, or similar.
Must be graduating in December 2026 or Spring 2027.
Must be a U.S. citizen.
Salary
$135,000 - $200,000 a year`;

/** Ashby's plain description: headings, and lists with bullet marks. */
const ASHBY = `About Ramp
Ramp is the financial operations platform designed to save companies time and money.
About the Role
As a Product Designer at Ramp, you are accountable for outcomes, not just artifacts. You work with PMs and engineers from the first sketch to launch.
What You’ll Do
• Own product work end to end: partner with PM and engineering to define problems.
• Prototype using AI tools like Cursor and Claude Code.
• Bring work into Figma for full interaction design.
• Design for the 80 / 20 — encode judgment under the hood.
• Contribute to patterns and culture.
What You Need
• Experience as a product designer working on complex products, ideally in B2B or fintech
• A portfolio that shows strong product thinking, interaction design, and craft
• Based in or open to relocate to NYC
Nice to Haves
• Experience planning and running customer interviews or usability tests
• Familiarity with design systems and extending shared components`;

/** Workable's sections: Description, Requirements, Benefits, numbered. */
const WORKABLE = `Description
Bask Health is a telehealth platform. We are hiring a Software Engineering Intern for the summer.
Requirements
1. Currently pursuing a BS in Computer Science or a related field
2. Experience with JavaScript or TypeScript
3. Familiarity with SQL
4. Experience with Google Analytics is a plus
Benefits
1. Paid internship
2. Remote friendly`;

/** A posting that is all prose: no headings to read its lists by. */
const PLAIN = `We are a small team building tools for scientists. You will work with us on our data pipeline in Python, talk to users every week, and ship something real by the end of the summer. We care about clear writing and kind code review.
Write to us with a few lines about something you built.`;

const student = (over: Partial<RoleProfile> = {}): RoleProfile => ({
  level: 'student',
  graduation: '2027-05',
  degree: 'bachelor',
  field: 'Computer Science',
  courses: ['Databases'],
  experience: [
    {
      title: 'Software Engineering Intern',
      org: 'Ramp',
      fullTime: false,
      text: 'Built payment services in Golang on PostgreSQL; deployed them on Kubernetes.',
    },
  ],
  projects: [{ title: 'Budget app', text: 'A React and TypeScript app with a SQL backend.' }],
  skills: [{ name: 'Python', from: 'written' }],
  kinds: [{ title: 'Software engineer', family: 'engineering', on: true }],
  wants: { levels: [], places: [], notPlaces: [], remote: false },
  eligibility: {},
  sources: ['resume'],
  fullTimeMonths: 0,
  ...over,
});

describe('a posting read by rule', () => {
  it('Greenhouse: what it asks for, what is a bonus and the work, each line as written; pay and benefits left out', () => {
    const s = postingSections(GREENHOUSE);
    expect(s.ask).toEqual([
      '2+ years of experience in software development.',
      'Proficiency in Go or Python.',
      'Hands-on experience with Kafka or similar data streaming technologies.',
      'Strong communication skills.',
    ]);
    expect(s.nice).toEqual([
      'Experience working at a fintech company or financial institution.',
      'Familiarity with technologies like Postgres, Kubernetes (K8s), Redis, and AWS (or similar cloud platforms).',
    ]);
    expect(s.work).toHaveLength(3);
    expect(s.work[0]).toMatch(/^Design, build, test, and deploy/);
    expect(JSON.stringify(s)).not.toMatch(/\$166,000|Zone 1|high-impact work/);
    expect(s.intro).toMatch(/^We are building the backend services/);
    expect(s.full).toBeUndefined();
    expect(hasSections(s)).toBe(true);
  });

  it('Lever: lists under their headings without marks, citizenship and the graduation dates among them', () => {
    const s = postingSections(LEVER);
    expect(s.ask).toEqual([
      'Engineering degree, preferred in fields such as Computer Science, Mathematics, or Physics.',
      'Proficiency with one or more programming languages, such as Python, Java, C++, TypeScript/JavaScript, or similar.',
      'Must be graduating in December 2026 or Spring 2027.',
      'Must be a U.S. citizen.',
    ]);
    expect(s.work).toEqual([
      'Collaborate with engineers to make architecture and design decisions',
      'Wrestle with data at a scale that breaks assumptions and demands invention',
    ]);
    const reqs = requirementsOfSections(s);
    expect(reqs.find((r) => r.eligibility === 'graduation_window')).toMatchObject({
      gradFrom: '2026-12',
      gradTo: '2027-05',
    });
    expect(reqs.find((r) => r.eligibility === 'citizenship')).toBeDefined();
    expect(reqs.find((r) => r.kind === 'skill')!.name).toBe(
      'Python or Java or C++ or TypeScript or JavaScript',
    );
  });

  it('Ashby: bullet marks taken off, a long dash made plain, the role paragraph as the intro', () => {
    const s = postingSections(ASHBY);
    expect(s.work).toContain('Design for the 80 / 20: encode judgment under the hood.');
    expect(s.ask).toEqual([
      'Experience as a product designer working on complex products, ideally in B2B or fintech',
      'A portfolio that shows strong product thinking, interaction design, and craft',
      'Based in or open to relocate to NYC',
    ]);
    expect(s.nice).toHaveLength(2);
    expect(s.intro).toMatch(/^As a Product Designer at Ramp/);
    // where the work is asks nothing a resume shows: it is shown, never scored as a skill
    expect(requirementsOfSections(s).some((r) => /relocate/.test(r.name))).toBe(false);
    expect(JSON.stringify(s)).not.toMatch(/—/);
  });

  it('Workable: numbered lists; a line that says "is a plus" is nice to have; benefits are not asked for', () => {
    const s = postingSections(WORKABLE);
    expect(s.ask).toEqual([
      'Currently pursuing a BS in Computer Science or a related field',
      'Experience with JavaScript or TypeScript',
      'Familiarity with SQL',
    ]);
    expect(s.nice).toEqual(['Experience with Google Analytics is a plus']);
    expect(requirementsOfSections(s).map((r) => [r.kind, r.need, r.name])).toEqual([
      ['education', 'must', 'Currently pursuing a BS in Computer Science or a related field'],
      ['skill', 'must', 'JavaScript or TypeScript'],
      ['skill', 'must', 'SQL'],
      ['skill', 'nice', 'Google Analytics'],
    ]);
  });

  it('a plain-text posting has no lists: its first paragraph and its whole text, and the skills its text names', () => {
    const s = postingSections(PLAIN);
    expect([s.ask, s.nice, s.work]).toEqual([[], [], []]);
    expect(hasSections(s)).toBe(false);
    expect(s.intro).toMatch(/^We are a small team building tools for scientists/);
    expect(s.full).toContain('Write to us with a few lines');
    expect(requirementsOfText(PLAIN).map((r) => r.name)).toEqual(['Python']);
    expect(requirementsOfText(PLAIN)[0]!.quote).toMatch(/data pipeline in Python/);
  });

  it('long dashes and graduation windows', () => {
    expect(plainDashes('Agency — You learn continuously')).toBe('Agency: You learn continuously');
    expect(plainDashes('$54—$60 an hour')).toBe('$54 to $60 an hour');
    expect(graduationWindow('Graduating between December 2027 and June 2028')).toEqual({
      gradFrom: '2027-12',
      gradTo: '2028-06',
    });
    expect(graduationWindow('2027 graduates')).toEqual({ gradFrom: '2027-01', gradTo: '2027-12' });
    expect(graduationWindow('Experience with Python')).toBeUndefined();
  });
});

describe('one student against each line, in code', () => {
  it('matches a line by the skills it names, under their other names (Golang, PostgreSQL, K8s, JS)', () => {
    const p = student();
    expect(lineMet(p, 'Experience with Go or Rust')).toBe(true);
    expect(lineMet(p, 'Experience with Postgres')).toBe(true);
    expect(lineMet(p, 'Familiarity with k8s')).toBe(true);
    expect(lineMet(p, 'Experience with JS frameworks such as React')).toBe(true);
    expect(lineMet(p, 'Hands-on experience with Kafka or similar data streaming technologies.')).toBe(false);
  });

  it('a degree and field, the years asked, the graduation window, and what the student never said', () => {
    const p = student();
    expect(lineMet(p, 'Currently pursuing a BS in Computer Science or a related field')).toBe(true);
    expect(lineMet(p, 'PhD in Physics')).toBe(false);
    expect(lineMet(p, '2+ years of experience in software development.')).toBe(false);
    expect(lineMet(student({ fullTimeMonths: 30 }), '2+ years of experience in software development.')).toBe(
      true,
    );
    expect(lineMet(p, 'Must be graduating in December 2026 or Spring 2027.')).toBe(true);
    expect(
      lineMet(student({ graduation: '2028-05' }), 'Must be graduating in December 2026 or Spring 2027.'),
    ).toBe(false);
    // citizenship is never assumed
    expect(lineMet(p, 'Must be a U.S. citizen.')).toBe(false);
    expect(lineMet(student({ eligibility: { usCitizen: true } }), 'Must be a U.S. citizen.')).toBe(true);
  });

  it('the posting as the open role shows it: each line in its own words, checked or not, and one line of fact', () => {
    const content = postingContentOf(postingSections(GREENHOUSE), student());
    expect(content.ask.map((l) => !!l.met)).toEqual([false, true, false, false]);
    expect(content.nice.map((l) => !!l.met)).toEqual([false, true]);
    expect(postingReason(content)).toBe('Matches 1 of 4 listed requirements');
    expect(postingReason({ ask: [], nice: [], work: [] })).toBeUndefined();
  });

  it('the answers the score reads: by where the student shows each skill, with the caps from the requirements', () => {
    const s = postingSections(LEVER);
    const a = answersFromPosting({
      job: { title: 'Forward Deployed Software Engineer, New Grad', places: ['New York, NY'] },
      text: LEVER,
      requirements: requirementsOfSections(s),
      profile: student({ skills: [{ name: 'Python', from: 'written' }] }),
    });
    expect(a.skills.map((x) => [x.name, x.answer])).toEqual([
      ['Python or Java or C++ or TypeScript or JavaScript', 'project'],
    ]);
    // a US citizenship it asks about and the student never answered: asked, never assumed
    expect(a.caps.map((c) => c.kind)).toContain('citizenship_ask');
    expect(a.gaps).toEqual([]);
    expect(a.reason).toBe('');
  });
});
