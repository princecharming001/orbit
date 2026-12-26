/**
 * The companies in the page's big list, each with three of the sample network's made-up people there. Kept as plain
 * data so the first load does not carry the whole network; placesToMeet.test.ts holds it to that network.
 */
export interface Place {
  name: string;
  /** file in public/logos */
  logo: string;
  people: [name: string, title: string, nth: number][];
}

/** Which name the scroll has reached: `gone` px into the section, of the `all` px the list stays put for. */
export function placeAt(gone: number, all: number): number {
  if (all <= 0) return 0;
  const n = PLACES_TO_MEET.length;
  return Math.min(n - 1, Math.max(0, Math.floor((gone / all) * n)));
}

/** How far into the section name `i` is lit: the middle of its turn, of the `all` px the list stays put for. */
export function middleOf(i: number, all: number): number {
  return (Math.max(0, all) * (i + 0.5)) / PLACES_TO_MEET.length;
}

export const PLACES_TO_MEET: Place[] = [
  {
    name: 'Stripe',
    logo: 'stripe',
    people: [
      ['Maya Chen', 'Software Engineer', 1],
      ['Noah Kim', 'Product Manager', 1],
      ['Amara Adeyemi', 'Engineering Manager', 1],
    ],
  },
  {
    name: 'Figma',
    logo: 'figma',
    people: [
      ['Hannah Brooks', 'Product Manager', 1],
      ['Omar Haddad', 'Design Engineer', 1],
      ['Ava Brennan', 'Head of Design Systems', 1],
    ],
  },
  {
    name: 'Y Combinator',
    logo: 'ycombinator',
    people: [
      ['Isabel Duarte', 'Founder', 1],
      ['Tomas Vega', 'Investor', 1],
      ['Alina Petrov', 'Fintech Investor', 1],
    ],
  },
  {
    name: 'Notion',
    logo: 'notion',
    people: [
      ['Jonah Reyes', 'Software Engineer', 1],
      ['Ruth Okoye', 'Engineering Manager', 1],
      ['Caleb Weber', 'Software Engineer', 1],
    ],
  },
  {
    name: 'Goldman Sachs',
    logo: 'goldman',
    people: [
      ['Ines Rahman', 'Investment Banking Analyst', 2],
      ['Marcus Lee', 'Associate', 1],
      ['Olivia Grant', 'Vice President', 1],
    ],
  },
  {
    name: 'Anthropic',
    logo: 'anthropic',
    people: [
      ['Kai Tanaka', 'Software Engineer', 1],
      ['Lila Moss', 'Product Manager', 1],
      ['Ethan Park', 'Member of Technical Staff', 1],
    ],
  },
  {
    name: 'Ramp',
    logo: 'ramp',
    people: [
      ['Daniel Okafor', 'Product Manager', 1],
      ['Jade Murphy', 'Software Engineer', 1],
      ['Victor Castro', 'Strategy & Ops', 1],
    ],
  },
];
