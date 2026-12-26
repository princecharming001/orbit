/**
 * The sample network's best-connected people, for the landing page's row of cards: who they are, where they work, how
 * many people in the network they know, and three of those people (first name, and which face of that name). Written
 * out here so the page does not load the whole sample network to draw six cards; a test holds it to that network.
 */
export const SUPERCONNECTORS: {
  name: string;
  at: string;
  knows: number;
  faces: [first: string, nth: number][];
}[] = [
  {
    name: 'Maya Chen',
    at: 'Stripe',
    knows: 5,
    faces: [
      ['Felix', 1],
      ['Isabel', 1],
      ['Amara', 1],
    ],
  },
  {
    name: 'Sofia Bennett',
    at: 'Datadog',
    knows: 4,
    faces: [
      ['Ethan', 1],
      ['Alina', 1],
      ['Tom', 1],
    ],
  },
  {
    name: 'Hannah Brooks',
    at: 'Figma',
    knows: 4,
    faces: [
      ['Lucas', 1],
      ['Priya', 2],
      ['Omar', 1],
    ],
  },
  {
    name: 'Theo Lindqvist',
    at: 'Vercel',
    knows: 3,
    faces: [
      ['Freya', 1],
      ['Priya', 2],
      ['Ava', 1],
    ],
  },
  {
    name: 'Jonah Reyes',
    at: 'Notion',
    knows: 3,
    faces: [
      ['Ruth', 1],
      ['Kai', 1],
      ['Kenji', 1],
    ],
  },
  {
    name: 'Lena Novak',
    at: 'Linear',
    knows: 3,
    faces: [
      ['Sam', 1],
      ['Lila', 1],
      ['Tomas', 1],
    ],
  },
];
