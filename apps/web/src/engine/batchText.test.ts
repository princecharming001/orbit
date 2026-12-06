import { describe, expect, it } from 'vitest';
import { fieldsIn, fillTemplate } from './batchText';

const priya = {
  firstName: 'Priya',
  lastName: 'Shah',
  displayName: 'Priya Shah',
  currentOrganizationRaw: 'Stripe',
  currentTitle: 'University Recruiter',
  school: 'Cornell',
};

describe('fillTemplate', () => {
  it('fills each field, in either brace style, any case', () => {
    const r = fillTemplate('Hi {first}, I saw {{ company }} is hiring. I am at {School}. {TITLE}', priya);
    expect(r.text).toBe('Hi Priya, I saw Stripe is hiring. I am at Cornell. University Recruiter');
    expect(r.missing).toEqual([]);
  });
  it('leaves a field it cannot fill in braces and names it', () => {
    const r = fillTemplate('Hi {first}, how is {company}?', { displayName: 'Sam Lee' });
    expect(r.text).toBe('Hi Sam, how is {company}?');
    expect(r.missing).toEqual(['company']);
  });
  it('a last name from the full name', () => {
    expect(fillTemplate('{last}', { displayName: 'Ana de la Cruz' }).text).toBe('de la Cruz');
  });
  it('lists the fields a message uses', () => {
    expect(fieldsIn('Hi {first}, {company} and {first}')).toEqual(['first', 'company']);
  });
});
