/**
 * Adding someone by hand and saying where you met (V-6, NU-4, V-16d): the question comes once, as pills; any sensible
 * answer is filed as the first note in the student's words ("Met at the career fair"); "add someone I met" accepts a
 * bare "Sam Patel at Stripe"; and "Got it." is never said when nothing was kept.
 */
import { describe, expect, it } from 'vitest';
import { bareNewPerson, metNote } from '../agent/metNote';
import type { MatchablePerson } from '../agent/people-match';
import { type RouterContext, type RouterIntent, routeUtterance } from '../agent/router';
import { registry } from '../registry';
import { readPerson } from '../ui/cards/shapes';

const person = (id: string, first: string, last: string, org: string): MatchablePerson => ({
  id,
  displayName: `${first} ${last}`,
  firstName: first,
  lastName: last,
  currentOrganizationRaw: org,
  currentTitle: 'Engineer',
  strength: 0.5,
  isHuman: true,
});
const PEOPLE = [person('p1', 'Priya', 'Hassan', 'Figma'), person('p9', 'Jordan', 'Lee', 'Figma')];

function ctx(over: Partial<RouterContext> = {}): RouterContext {
  return {
    registry,
    people: PEOPLE,
    companies: ['Figma', 'Stripe'],
    cards: [],
    drafts: [],
    now: new Date('2026-10-06T14:00:00Z'),
    modeNote: 'Turn the AI on in Settings, under Integrations.',
    settingsHref: '/settings/integrations',
    ...over,
  };
}
const run = (text: string, over: Partial<RouterContext> = {}) => routeUtterance(text, ctx(over));
const toolOf = (r: RouterIntent) => (r.kind === 'tool' ? r.tool : undefined);
const inputOf = (r: RouterIntent) => (r.kind === 'tool' ? r.input : undefined);
const textOf = (r: RouterIntent) => (r.kind === 'tool' ? (r.lead ?? '') : r.text);

describe('metNote: the student\'s words, never "Where we met: him at ..."', () => {
  it.each([
    ['at the career fair', 'Met at the career fair'],
    ['At the Cornell career fair.', 'Met at the Cornell career fair'],
    ['I met him at the Cornell career fair', 'Met at the Cornell career fair'],
    ['we met at the Hartwell club fair', 'Met at the Hartwell club fair'],
    ['where did we meet? at the club fair', 'Met at the club fair'],
    ['In class', 'Met in class'],
    ['Online', 'Met online'],
    ['the Hartwell club fair', 'Met at the Hartwell club fair'],
    ['class', 'Met in class'],
    ['through my sister', 'Met through my sister'],
    ['from the alumni panel', 'Met through the alumni panel'],
    ['LinkedIn', 'Met on LinkedIn'],
  ])('%s', (said, note) => {
    expect(metNote(said)).toBe(note);
    expect(metNote(said)).not.toMatch(/\b(?:him|her|them)\b|Where we met/);
  });
});

describe('bareNewPerson: the answer to "Who did you meet?"', () => {
  it('reads a name, a name at a company, and an email', () => {
    expect(bareNewPerson('Sam Patel at Stripe')).toEqual({ name: 'Sam Patel', company: 'Stripe' });
    expect(bareNewPerson('Sam Patel')).toEqual({ name: 'Sam Patel' });
    expect(bareNewPerson('sam patel from stripe')).toEqual({ name: 'Sam Patel', company: 'stripe' });
    expect(bareNewPerson('Sam Patel at Stripe, sam@stripe.com')).toEqual({
      name: 'Sam Patel',
      company: 'Stripe',
      email: 'sam@stripe.com',
    });
  });

  it('leaves a lower-case word, an answer, a command and a question alone', () => {
    for (const x of [
      'sam',
      'yes',
      'No',
      'skip',
      'Not now',
      'Show my pipeline',
      'Who is Sam?',
      'Write to Priya',
    ])
      expect(bareNewPerson(x), x).toBeUndefined();
  });
});

describe('"add someone I met" then a bare name adds them', () => {
  const after = { thread: { said: 'add someone I met' } };

  it('"Sam Patel at Stripe" is add_person with the company', () => {
    const r = run('Sam Patel at Stripe', after);
    expect(toolOf(r)).toBe('add_person');
    expect(inputOf(r)).toEqual({ name: 'Sam Patel', company: 'Stripe' });
  });

  it('"Sam Patel" alone is add_person too', () => {
    const r = run('Sam Patel', after);
    expect(toolOf(r)).toBe('add_person');
    expect(inputOf(r)).toEqual({ name: 'Sam Patel' });
  });

  it('someone already in People is opened, not added twice', () => {
    const r = run('Jordan Lee', after);
    expect(toolOf(r)).toBe('get_person');
    expect(inputOf(r)).toMatchObject({ personId: 'p9' });
  });

  it('"skip" and "no" add nobody', () => {
    for (const x of ['skip', 'no', 'not now']) expect(toolOf(run(x, after)), x).not.toBe('add_person');
  });

  it('a bare name with no "add someone" before it is not an add', () => {
    expect(toolOf(run('Sam Patel at Stripe'))).not.toBe('add_person');
  });

  it('"add your first person" (the empty-account button, typed) asks the same question', () => {
    const r = run('Add your first person');
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/Who did you meet\?/);
    expect(toolOf(run('Sam Patel at Stripe', { thread: { said: 'Add your first person' } }))).toBe(
      'add_person',
    );
  });
});

describe('where they met is saved as the first note', () => {
  const jordan = { id: 'p9', name: 'Jordan Lee' };

  it('each pill of the add card, tapped, is filed as a short note', () => {
    for (const [said, note] of [
      ['At the career fair', 'Met at the career fair'],
      ['In class', 'Met in class'],
      ['At a club', 'Met at a club'],
      ['Online', 'Met online'],
    ] as const) {
      const r = run(said, { thread: { justAdded: jordan, focus: jordan } });
      expect(toolOf(r), said).toBe('add_note');
      expect(inputOf(r), said).toMatchObject({ personId: 'p9', text: note, talked: false });
    }
  });

  it('"where did we meet? at the club fair" is filed on the person on screen, after the add card is gone', () => {
    const r = run('where did we meet? at the club fair', { thread: { focus: jordan } });
    expect(toolOf(r)).toBe('add_note');
    expect(inputOf(r)).toMatchObject({ personId: 'p9', text: 'Met at the club fair', talked: false });
  });

  it('"We met at the Hartwell club fair" about nobody asks who, never a bare "Got it."', () => {
    const r = run('We met at the Hartwell club fair');
    expect(r.kind).toBe('text');
    expect(textOf(r)).toMatch(/^Who did you meet\?/);
  });

  it('"We met at the Hartwell club fair" after "Who did you meet?" and a name adds the person', () => {
    const r = run('Sam Patel at Stripe', { thread: { said: 'We met at the Hartwell club fair' } });
    expect(toolOf(r)).toBe('add_person');
  });
});

describe('"Got it." means something was kept', () => {
  it('a statement the rules keep is acknowledged', () => {
    const r = run('I prefer morning calls over email');
    expect(textOf(r)).toBe('Got it.');
  });

  it('"open to" says what the student wants; "go to the map" is something to do', () => {
    for (const said of [
      'open to PM roles and I want to be in SF',
      'Open to relocating. I want to work in New York',
    ])
      expect(textOf(run(said)), said).toMatch(/^Got it\.?$/);
    expect(
      textOf(run('go to the map and show me the search for her because I think she would help')),
    ).not.toMatch(/did not save/);
  });

  it('a statement with nothing to keep is never "Got it."', () => {
    for (const said of [
      'I went to the library earlier today and it was very loud in there',
      'We talked about nothing in particular for a while yesterday',
    ])
      expect(textOf(run(said)), said).not.toMatch(/^Got it\.?$/);
  });
});

describe('the add card carries the question', () => {
  it('readPerson reads the question and its four pills from the card data', () => {
    const view = readPerson({
      person: { id: 'p9', name: 'Jordan Lee', company: 'Figma' },
      created: true,
      ask: {
        question: 'Where did you meet Jordan?',
        options: [
          { label: 'Career fair', message: 'At the career fair' },
          { label: 'Class', message: 'In class' },
          { label: 'Club', message: 'At a club' },
          { label: 'Online', message: 'Online' },
        ],
      },
    });
    expect(view?.ask?.question).toBe('Where did you meet Jordan?');
    expect(view?.ask?.options.map((o) => o.label)).toEqual(['Career fair', 'Class', 'Club', 'Online']);
  });

  it('a card with no question has none', () => {
    expect(readPerson({ person: { id: 'p9', name: 'Jordan Lee' } })?.ask).toBeUndefined();
  });
});
