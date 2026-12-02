/**
 * Plan 44 §6: the small rules the score rests on, found by the first live run against real postings. A skill is
 * matched by any alternative the posting accepts, and traits are never requirements. Plan 48: the answers are read in
 * code (core `answersFromPosting`), so a tool by name is credited only where the student's own lines name it.
 */
import { describe, expect, it } from 'vitest';
import { answersFromPosting } from '../../../packages/core/src/roles/posting.ts';
import type { JobRequirement, RoleProfile } from '../../../packages/core/src/roles/types.ts';
import { deadlineDay, jobOf } from '../../functions/_shared/roles/candidates.ts';
import {
  isNotASkill,
  isSoftSkill,
  settleRequirements,
  skillAlternatives,
} from '../../functions/_shared/roles/score.ts';

describe('alternatives a requirement accepts', () => {
  it('reads "or", slashes, commas and a parenthesis', () => {
    expect(skillAlternatives('Python or R')).toEqual(['Python', 'R']);
    expect(skillAlternatives('Figma/Sketch')).toEqual(['Figma', 'Sketch']);
    expect(skillAlternatives('design tools (Figma, Canva)')).toEqual(['design tools', 'Figma', 'Canva']);
    // a name written with a slash of its own is one name
    expect(skillAlternatives('A/B testing')).toEqual(['A/B testing']);
    expect(skillAlternatives('CI/CD or GitHub Actions')).toEqual(['CI/CD', 'GitHub Actions']);
  });
});

describe('traits are not requirements', () => {
  it('leaves out soft skills, keeps skills a resume can show', () => {
    for (const s of [
      'Strong interpersonal and communication skills',
      'Ability to learn unfamiliar systems',
      'Collaborating with multidisciplinary stakeholders',
      'Attention to detail',
    ])
      expect(isSoftSkill(s), s).toBe(true);
    for (const s of ['Python', 'Figma', 'User research', 'Financial modeling', 'SQL'])
      expect(isSoftSkill(s), s).toBe(false);
  });
});

describe('the day applications close', () => {
  it('is a day when the source wrote a date, and nothing otherwise', () => {
    expect(deadlineDay('2026-12-05')).toBe('2026-12-05');
    expect(deadlineDay('2026-12-05T23:59:59-08:00')).toBe('2026-12-05');
    expect(deadlineDay('December 5, 2026')).toBe('2026-12-05');
    expect(deadlineDay('rolling')).toBeUndefined();
    expect(deadlineDay('')).toBeUndefined();
    expect(deadlineDay(null)).toBeUndefined();
  });

  it('rides on the role only when the stored row has one', () => {
    const row = {
      id: 'j1',
      source: 'greenhouse' as const,
      external_id: '1',
      company_key: 'acme',
      company_name: 'Acme',
      company_domain: null,
      company_logo_url: null,
      title: 'Engineer',
      title_key: 'engineer',
      team: null,
      family: null,
      level: null,
      employment: null,
      places: [],
      countries: [],
      remote: null,
      term: null,
      pay: null,
      sponsorship: null,
      degrees: [],
      url: 'https://boards.greenhouse.io/acme/jobs/1',
      apply_url: null,
      posted_at: null,
      first_seen_at: '2026-11-20T00:00:00.000Z',
      closed_at: null,
    };
    expect('deadline' in jobOf(row)).toBe(false);
    expect('deadline' in jobOf({ ...row, deadline: 'soon' })).toBe(false);
    expect(jobOf({ ...row, deadline: '2026-12-05' }).deadline).toBe('2026-12-05');
  });
});

describe('what is not a skill at all', () => {
  it('general use of AI tools, and what goes with an application', () => {
    for (const s of [
      'AI tools for model development, analysis, and coding',
      'Using AI tools to streamline workflows',
      'AI coding agents',
      'Proficiency with AI tooling',
      'Cover letter',
      'Academic transcript',
    ])
      expect(isNotASkill(s), s).toBe(true);
    // a tool by name is a requirement, and so is building with AI
    for (const s of [
      'Cursor, Lovable, or V0',
      'Claude or ChatGPT',
      'Hands-on AI building',
      'Machine learning',
      'LLM evals',
    ])
      expect(isNotASkill(s), s).toBe(false);
  });

  it('is dropped when the requirements are settled, like a trait', () => {
    const text =
      'Minimum requirements\n- Experience with SQL\n- Proficiency with AI tools to accelerate model development\n- A cover letter that says why\n- Strong communication skills';
    const raw = (name: string, quote: string) => ({
      kind: 'skill' as const,
      need: 'must' as const,
      name,
      quote,
      named: name === 'SQL',
      years: 0,
      degree: 'none' as const,
      eligibility: 'none' as const,
      gradFrom: '',
      gradTo: '',
    });
    const kept = settleRequirements(text, [
      raw('SQL', 'Experience with SQL'),
      raw('AI tools for model development', 'Proficiency with AI tools to accelerate model development'),
      raw('Cover letter', 'A cover letter that says why'),
      raw('Communication', 'Strong communication skills'),
    ]);
    expect(kept).toEqual([
      { kind: 'skill', need: 'must', name: 'SQL', quote: 'Experience with SQL', named: true },
    ]);
  });
});

describe('when the words must name the skill', () => {
  const profile: RoleProfile = {
    level: 'new_grad',
    graduation: '2027-05',
    degree: 'bachelor',
    field: 'Economics',
    courses: [],
    experience: [
      {
        title: 'Summer Analyst',
        org: 'Beacon Strategy Group',
        fullTime: false,
        text: 'Built the pricing analysis in Excel and wrote six slides of the final client presentation in PowerPoint\nResearched the US home battery market from public filings and 14 expert interviews\nBuilt payment reconciliation services in Go',
      },
    ],
    projects: [],
    skills: [{ name: 'Stata', from: 'written' }],
    kinds: [],
    wants: { levels: [], places: [], notPlaces: [], remote: false },
    eligibility: {},
    sources: ['resume'],
    fullTimeMonths: 0,
  };
  const reqOf = (name: string, named?: boolean): JobRequirement => ({
    kind: 'skill',
    need: 'must',
    name,
    quote: name,
    ...(named === undefined ? {} : { named }),
  });
  const answer = (reqs: JobRequirement[]) =>
    answersFromPosting({
      job: { title: 'Analyst', places: [] },
      text: reqs.map((r) => r.name).join('\n'),
      requirements: reqs,
      profile,
    }).skills.map((s) => s.answer);

  it('a tool or language by name is named in their lines, or it is not shown', () => {
    // a line about Go is no credit for Kubernetes
    expect(answer([reqOf('Kubernetes', true), reqOf('Go', true)])).toEqual(['none', 'work']);
    // any one of the alternatives counts, and a chip alone is listed
    expect(answer([reqOf('Python or Excel', true), reqOf('Stata', true)])).toEqual(['work', 'listed']);
  });

  it('a kind of work is shown by the lines that do it, by their words', () => {
    expect(answer([reqOf('Spreadsheets', false), reqOf('Market research', false)])).toEqual(['work', 'work']);
    // words that are not in their lines show nothing
    expect(answer([reqOf('Clinical trial design', false)])).toEqual(['none']);
  });

  it('carries no quote and no gap: nothing is written for the student by a model', () => {
    const a = answersFromPosting({
      job: { title: 'Analyst', places: [] },
      text: 'Kubernetes',
      requirements: [reqOf('Kubernetes', true)],
      profile,
    });
    expect(a.gaps).toEqual([]);
    expect(a.skills.every((s) => !('you' in s))).toBe(true);
  });
});
