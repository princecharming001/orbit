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
  it('says a field it does not know in plain words, never in braces, and names it', () => {
    const r = fillTemplate('Hi {first}, how is {company}?', { displayName: 'Sam Lee' });
    expect(r.text).toBe('Hi Sam, how is your company?');
    expect(r.missing).toEqual(['company']);
  });
  it.each([
    ['Hi {first}, hello.', 'Hi there, hello.'],
    ['Hi {first} {last}, hello.', 'Hi there, hello.'],
    ['What is it like as a {title} at {company}?', 'What is it like in your role at your company?'],
    ['I like the {company} team.', "I like your company's team."],
    ['{company} is hiring.', 'Your company is hiring.'],
  ])('%s', (text, whole) => {
    expect(fillTemplate(text, {}).text).toBe(whole);
  });
  it('a last name from the full name', () => {
    expect(fillTemplate('{last}', { displayName: 'Ana de la Cruz' }).text).toBe('de la Cruz');
  });
  it('lists the fields a message uses', () => {
    expect(fieldsIn('Hi {first}, {company} and {first}')).toEqual(['first', 'company']);
  });
});
