import { describe, expect, it } from 'vitest';
import { peekIn, peekTags, peekTitle, readPeek } from '../search/peek';

const PEOPLE = [
  ['Partner', 'Ribbit Capital'],
  ['Partner', 'Sequoia Capital'],
  ['Angel Investor', 'Payments Fund'],
  ['Software Engineer', 'Stripe', 'University of California, Berkeley'],
  ['Product Manager', 'Stripe'],
  ['Product Designer', 'Figma'],
  ['Senior Product Manager', 'Ramp', 'Massachusetts Institute of Technology'],
  ['Investment Banking Analyst', 'Goldman Sachs'],
  ['Associate', 'McKinsey & Company'],
  ['Technical Recruiter', 'Google'],
  ['Engineering Manager', 'Instagram'],
  ['Co-founder & CEO', 'Tidepool'],
  ['Machine Learning Engineer', 'OpenAI'],
  ['Sales Manager', 'Ford'],
  ['Research Scientist', 'Genentech'],
] as const;
const list = PEOPLE.map(([title, company, school]) => ({
  who: `${title}, ${company}`,
  tags: new Set(peekTags({ title, company, school }, company === 'Tidepool' ? TIDEPOOL() : undefined)),
}));
function TIDEPOOL() {
  return { key: 'tidepool', name: 'Tidepool', ycBatch: 'W25', industries: ['Healthcare', 'AI'] } as never;
}
const ask = (text: string) => {
  const r = peekIn(list, readPeek(text));
  return { exact: r.exact, who: r.hits.map((h) => h.who) };
};

describe('the landing page search, read without a model', () => {
  it.each([
    ['investors in fintech', ['Partner, Ribbit Capital', 'Angel Investor, Payments Fund']],
    ['engineers at stripe', ['Software Engineer, Stripe']],
    ['stripe', ['Software Engineer, Stripe', 'Product Manager, Stripe']],
    ['product managers in fintech', ['Product Manager, Stripe', 'Senior Product Manager, Ramp']],
    ['designers at Figma', ['Product Designer, Figma']],
    ['people who work at goldman sachs', ['Investment Banking Analyst, Goldman Sachs']],
    ['someone in consulting', ['Associate, McKinsey & Company']],
    ['recruiters at google', ['Technical Recruiter, Google']],
    // a brand counts for the company that owns it
    ['managers at meta', ['Engineering Manager, Instagram']],
    ['YC founders', ['Co-founder & CEO, Tidepool']],
    ['founders in ai', ['Co-founder & CEO, Tidepool']],
    ['machine learning engineers', ['Machine Learning Engineer, OpenAI', 'Software Engineer, Stripe']],
    ['berkeley alumni', ['Software Engineer, Stripe']],
    ['MIT', ['Senior Product Manager, Ramp']],
    ['biotech', ['Research Scientist, Genentech']],
  ])('%s', (text, first) => {
    const r = ask(text);
    expect(r.exact).toBe(true);
    expect(r.who.slice(0, first.length).sort()).toEqual([...first].sort());
  });

  it('answers while the last word is half typed', () => {
    expect(ask('investo').who).toContain('Partner, Sequoia Capital');
    expect(ask('engineers at stri').who).toEqual(['Software Engineer, Stripe']);
    expect(ask('gold').who).toEqual(['Investment Banking Analyst, Goldman Sachs']);
    expect(ask('investors in fint').who).toContain('Partner, Ribbit Capital');
  });

  it('a job word in a field’s list does not put someone in that field', () => {
    expect(ask('enterprise software').who).not.toContain('Sales Manager, Ford');
    expect(peekTags({ title: 'Sales Manager', company: 'Ford' })).not.toContain('i:enterprise');
  });

  it('with nobody who fits it all, the nearest are given and said to be only near', () => {
    const r = ask('designers at Goldman Sachs');
    expect(r.exact).toBe(false);
    expect(r.who.length).toBeGreaterThan(0);
  });

  it('nothing to look for finds nobody', () => {
    for (const t of ['', '   ', 'people who', '!!!', 'the']) expect(readPeek(t).groups, t).toEqual([]);
    expect(ask('').who).toEqual([]);
  });

  it('a long question is cut and never throws', () => {
    expect(readPeek('constructor __proto__ toString '.repeat(40)).groups.length).toBeLessThanOrEqual(6);
    expect(readPeek(`'"\\:*|&!() x`).groups.flat().join('')).not.toMatch(/['"\\|&!()]/);
  });

  it('says a job in short, with nothing that reaches the person', () => {
    expect(peekTitle('Product Manager at Stripe | Speaker')).toBe('Product Manager');
    expect(peekTitle('Founder @ Acme')).toBe('Founder');
    expect(peekTitle('Co-founder & CEO')).toBe('Co-founder & CEO');
    for (const bad of ['me@mail.test', 'Call 4155550101', 'www.me.test', '', null, 'x'.repeat(80)])
      expect(peekTitle(bad), String(bad)).toBeUndefined();
  });

  it('a founder is one whatever follows the word; working for one is not being one', () => {
    for (const title of ['Founder, building something new', 'Co-Founder & CTO', 'Cofounder'])
      expect(peekTags({ title, company: 'Acme' }), title).toContain('r:founder');
    for (const title of ["Founder's Associate", 'Assistant to the Founder', 'Founder Relations'])
      expect(peekTags({ title, company: 'Acme' }), title).not.toContain('r:founder');
  });
});
