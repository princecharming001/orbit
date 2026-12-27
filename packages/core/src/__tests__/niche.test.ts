import { describe, expect, it } from 'vitest';
import { wordRange } from '../drafts/compose';
import {
  draftPlaybook,
  NICHE_FORM,
  NICHE_PLAYBOOKS,
  type Niche,
  nicheFor,
  nicheRules,
  targetCodes,
} from '../drafts/niche';
import type { GoalKind } from '../types';

const DASH_OR_BANG = /[—–!]/;

/** The nine student scenarios of the live draft bench (plan 30), as the resolver sees them. */
const CASES: [string, GoalKind, string, { title: string; org: string }, string | undefined, Niche][] = [
  [
    'UT junior, IB',
    'recruiting',
    'IB summer analyst coffee chats',
    { title: 'Investment Banking Analyst', org: 'Tudor, Pickering, Holt & Co.' },
    'BBA',
    'ib_coffee_chat',
  ],
  [
    'Georgetown sophomore, consulting',
    'recruiting',
    'Consulting internship networking',
    { title: 'Business Analyst', org: 'McKinsey & Company' },
    'BS',
    'consulting_coffee_chat',
  ],
  [
    'Rutgers senior, restructuring',
    'advice',
    'Move from audit into restructuring',
    { title: 'Associate, Restructuring', org: 'Houlihan Lokey' },
    'BS',
    'ib_coffee_chat',
  ],
  [
    'Davis sophomore, sleep lab',
    'collaboration',
    'Undergraduate research position in a sleep lab',
    { title: 'Associate Professor of Psychology', org: 'University of California, Davis' },
    'BS',
    'research_position',
  ],
  [
    'Georgia Tech junior, NLP lab',
    'recruiting',
    'Research assistant in an NLP lab this spring',
    { title: 'Assistant Professor, School of Interactive Computing', org: 'Georgia Institute of Technology' },
    'BS',
    'research_position',
  ],
  [
    'Ohio State first-year, PhD student',
    'advice',
    'Join a lab as an undergraduate researcher',
    { title: 'PhD Candidate', org: 'The Ohio State University' },
    'BS',
    'research_position',
  ],
  [
    'Northeastern senior, founding engineer',
    'recruiting',
    'Founding backend engineer role at a seed-stage startup hiring now',
    { title: 'CTO and Co-founder', org: 'Fieldnote' },
    'BS',
    'startup_job',
  ],
  [
    'CMU MS, founding ML engineer',
    'recruiting',
    'Founding ML engineer at an early-stage AI startup',
    { title: 'Co-founder and CEO', org: 'Arcline AI' },
    'MS',
    'startup_job',
  ],
];

describe('nicheFor (plan 30)', () => {
  it.each(CASES)('%s', (_label, goalKind, goalText, recipient, degree, want) => {
    expect(nicheFor({ goalKind, goalText, recipient, degree })).toBe(want);
  });

  it('a PhD student writing to a professor proposes a collaboration, not a lab position', () => {
    expect(
      nicheFor({
        goalKind: 'collaboration',
        goalText: 'Co-author a paper on retrieval',
        recipient: { title: 'Professor of Computer Science', org: 'Stanford University' },
        degree: 'PhD',
      }),
    ).toBe('research_collaboration');
  });

  it('business goals keep their own playbook whoever the recipient is', () => {
    const r = { title: 'Partner', org: 'Sequoia Capital' };
    expect(nicheFor({ goalKind: 'fundraising', recipient: r })).toBe('fundraising');
    expect(nicheFor({ goalKind: 'sales', recipient: r })).toBe('sales');
  });

  it('a recipient and goal no playbook knows fall back to general (or advice for an advice goal)', () => {
    const r = { title: 'Head Chef', org: 'Chez Panisse' };
    expect(nicheFor({ goalKind: 'recruiting', goalText: 'Line cook job', recipient: r })).toBe('general');
    expect(nicheFor({ goalKind: 'advice', goalText: 'Opening a restaurant', recipient: r })).toBe('advice');
  });
});

describe('who the recipient is comes before the industry the student is aiming at', () => {
  const to = (title: string | undefined, org: string | undefined, fns: string[], goalText = '') =>
    nicheFor({ goalKind: 'recruiting', goalText, recipient: { title, org }, targetFunctions: fns });

  it.each([
    ['Attorney', 'Kirkland & Ellis', 'law'],
    ['Associate', 'Kirkland & Ellis LLP', 'law'],
    ['General Counsel', 'Stripe', 'law'],
    ['Physician', 'Mass General Hospital', 'medicine'],
    ['Nurse Practitioner', 'Kaiser', 'medicine'],
    ['Legislative Assistant', 'U.S. Senate', 'public_service'],
    ['Program Officer', 'Gates Foundation', 'public_service'],
    ['Reporter', 'The Atlantic', 'creative'],
    ['Film Producer', 'A24', 'creative'],
    ['Student', 'Stanford University', 'peer'],
    ['Incoming Analyst', 'Goldman Sachs', 'peer'],
    ['Incoming Investment Banking Analyst', 'Evercore', 'peer'],
    ['Campus Recruiter', 'Goldman Sachs', 'recruiter'],
    ['Technical Recruiter', 'Stripe', 'recruiter'],
    ['Teacher', 'KIPP', 'general'],
    ['Brand Manager', 'Procter & Gamble', 'general'],
  ] as const)('%s at %s is never written to as a banker or an engineer', (title, org, niche) => {
    for (const fns of [['ib'], ['consulting'], ['swe'], []]) expect(to(title, org, fns), fns[0]).toBe(niche);
  });

  it('the people the student is recruiting with keep their own playbook', () => {
    expect(to('Analyst', 'Goldman Sachs', ['ib'])).toBe('ib_coffee_chat');
    expect(to('Analyst', 'Harris Williams', ['ib'])).toBe('ib_coffee_chat');
    expect(to(undefined, undefined, ['ib'])).toBe('ib_coffee_chat');
    expect(to('Vice President, Healthcare Investment Banking', 'Jefferies', ['ib'])).toBe('ib_coffee_chat');
    expect(to('Engagement Manager', 'McKinsey & Company', ['consulting'])).toBe('consulting_coffee_chat');
    expect(to('Product Designer', 'Figma', ['ib'])).toBe('tech_recruiting');
    expect(to('Software Engineer', 'The New York Times', ['swe'])).toBe('tech_recruiting');
    expect(to('Professor of Law', 'Yale Law School', ['ib'], 'research assistant position')).toBe(
      'research_position',
    );
    // a startup hiring for a role now is written to about that role, whoever answers its mail
    expect(to('Head of Talent', 'Ramp', ['swe'], 'founding engineer role at a seed startup')).toBe(
      'startup_job',
    );
  });

  it('a recruiter is asked about the process, a student is written to as a student', () => {
    const r = draftPlaybook({
      goalKind: 'recruiting',
      recipient: { title: 'Campus Recruiter', org: 'Goldman Sachs' },
      targetFunctions: ['ib'],
      kind: 'first_touch',
    });
    expect(r.lines.join(' ')).toMatch(/eligibility, the timeline/);
    expect(r.lines.join(' ')).not.toMatch(/A banker is asked about their group/);
    const peer = draftPlaybook({
      goalKind: 'recruiting',
      recipient: { title: 'Student', org: 'UT Austin' },
      targetFunctions: ['ib'],
      kind: 'first_touch',
    });
    expect(peer.lines[0]).toMatch(/another student/);
    expect(peer.form.ask).toBe('question');
  });
});

describe('a field between two people who already know each other', () => {
  const known = (
    kind: Parameters<typeof draftPlaybook>[0]['kind'],
    recipient: { title: string; org: string },
  ) => draftPlaybook({ goalKind: 'recruiting', recipient, targetFunctions: [], kind, known: true }).lines;

  it('never carries the stranger rules, and keeps what the field still expects', () => {
    const banker = known('referral_ask', { title: 'Analyst', org: 'Goldman Sachs' });
    expect(banker).toHaveLength(1);
    expect(banker[0]).toMatch(/already know each other/);
    expect(banker[0]).toMatch(/never asked as "can you refer me"/);
    expect(banker[0]).not.toMatch(/Four to six short sentences/);
    expect(known('referral_ask', { title: 'Software Engineer', org: 'Stripe' })[0]).toMatch(
      /a direct referral ask is normal in tech/,
    );
    expect(known('nurture', { title: 'Professor', org: 'MIT' })[0]).toMatch(/recommendation letter/);
    expect(known('bump', { title: 'Partner', org: 'Sequoia Capital' })[0]).toMatch(/already know each other/);
  });

  it('a thank-you keeps its own rule as well, and a stranger gets no such line', () => {
    const lines = known('thank_you', { title: 'Analyst', org: 'Goldman Sachs' });
    expect(lines[0]).toMatch(/already know each other/);
    expect(lines[1]).toMatch(/Within a day of the call/);
    const cold = draftPlaybook({
      goalKind: 'recruiting',
      recipient: { title: 'Analyst', org: 'Goldman Sachs' },
      kind: 'first_touch',
    }).lines;
    expect(cold.join(' ')).not.toMatch(/already know each other/);
  });

  it('every field has such a line, plain and without a dash or an exclamation mark', () => {
    for (const [niche, p] of Object.entries(NICHE_PLAYBOOKS)) {
      expect(p.known.trim().length, niche).toBeGreaterThan(40);
      expect(p.known, niche).not.toMatch(DASH_OR_BANG);
    }
  });
});

describe('the niche playbooks', () => {
  it('every niche has every step, a sane word range, cited sources and no dash or exclamation mark', () => {
    for (const [niche, p] of Object.entries(NICHE_PLAYBOOKS)) {
      for (const t of [p.first, p.followUp, p.reply, p.thankYou]) {
        expect(t.trim().length, niche).toBeGreaterThan(20);
        expect(t, niche).not.toMatch(DASH_OR_BANG);
      }
      expect(p.firstWords[0], niche).toBeLessThan(p.firstWords[1]);
      expect(p.sources.length, niche).toBeGreaterThan(0);
      expect(NICHE_FORM[niche as Niche], niche).toBeDefined();
    }
  });

  it('the validator and the prompt agree on a niche word range; a sales note keeps its short range', () => {
    expect(wordRange('first_touch', 'collaboration', 'research_position')).toEqual([80, 180]);
    expect(wordRange('first_touch', 'sales', 'sales')).toEqual([40, 90]);
    expect(wordRange('first_touch', 'recruiting')).toEqual([50, 110]);
    expect(wordRange('bump', 'recruiting', 'research_position')).toEqual([20, 75]);
    expect(wordRange('bump', 'recruiting')).toEqual([15, 50]);
  });

  it('rules follow the step, and a follow-up never leans on "in case it got buried"', () => {
    expect(nicheRules('ib_coffee_chat', 'bump')[0]).toMatch(/Never "just bumping this"/);
    expect(nicheRules('ib_coffee_chat', 'reply')[0]).toMatch(/two or three concrete times/);
    expect(nicheRules('general', 'congratulate')).toEqual([]);
  });

  it('draftPlaybook adds the firm ask on a coffee chat, the greeting for a professor, the call length', () => {
    const ib = draftPlaybook({
      goalKind: 'recruiting',
      recipient: { title: 'Analyst', org: 'Goldman Sachs' },
      kind: 'first_touch',
    });
    expect(ib.lines).toHaveLength(3);
    expect(ib.lines[1]).toMatch(/A banker is asked about their group/);
    expect(ib.lines[2]).toMatch(/15 minutes/);
    const lab = draftPlaybook({
      goalKind: 'recruiting',
      goalText: 'research assistant position',
      recipient: { title: 'Professor', org: 'MIT' },
      kind: 'bump',
    });
    expect(lab.lines.some((l) => /^Greeting: "Dear Professor/.test(l))).toBe(true);
    expect(lab.lines.some((l) => /A banker|A professor is asked/.test(l))).toBe(false);
  });
});

describe("the student's target, read from the goal when no code is stored", () => {
  it('reads the field out of the goal in their own words', () => {
    expect(
      targetCodes({ goalKind: 'recruiting', goalText: 'Investment banking summer analyst 2027' }),
    ).toEqual(['ib']);
    expect(
      targetCodes({ goalKind: 'recruiting', goalText: 'Software engineering internship, summer 2027' }),
    ).toEqual(['swe']);
    expect(
      targetCodes({ goalKind: 'recruiting', goalText: '', targetFunctions: ['Product Manager intern'] }),
    ).toEqual(['pm']);
    // codes that are stored win, and a founder's goal says nothing about a field to recruit for
    expect(
      targetCodes({ goalKind: 'recruiting', goalText: 'software roles', targetFunctions: ['ib'] }),
    ).toEqual(['ib']);
    expect(
      targetCodes({ goalKind: 'fundraising', goalText: 'Raise from investment banking alumni' }),
    ).toEqual([]);
  });

  it('picks the same playbook with or without a stored code', () => {
    const to = (title: string, org: string) =>
      nicheFor({
        goalKind: 'recruiting',
        goalText: 'Investment banking summer analyst 2027',
        recipient: { title, org },
        targetFunctions: [],
      });
    expect(to('Analyst', 'Harris Williams')).toBe('ib_coffee_chat');
    expect(to('Associate', 'Kirkland & Ellis LLP')).toBe('law');
    expect(to('University Recruiter', 'Evercore')).toBe('recruiter');
  });
});
