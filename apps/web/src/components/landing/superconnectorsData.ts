/**
 * The sample network's best-connected people, for the landing page's row of cards: who they are, where they work, how
 * many connections they have, and the color behind the company's name on the card. The card's logo and its two
 * photos are named after the company. Written out here so the page does not load the whole sample network to draw seven
 * cards; a test holds it to that network.
 */
export const SUPERCONNECTORS: {
  name: string;
  at: string;
  /** thousands of connections, made up like the person */
  connections: number;
  /** tailwind classes of the panel that carries the name */
  plate: string;
}[] = [
  {
    name: 'Maya Chen',
    at: 'Stripe',
    connections: 77.1,
    plate: 'bg-[#635bff] text-white',
  },
  {
    name: 'Sofia Bennett',
    at: 'Datadog',
    connections: 58.4,
    plate: 'bg-[#632ca6] text-white',
  },
  {
    name: 'Hannah Brooks',
    at: 'Figma',
    connections: 43.6,
    plate: 'bg-[#1e1e1e] text-white',
  },
  {
    name: 'Theo Lindqvist',
    at: 'Vercel',
    connections: 31.9,
    plate: 'bg-black text-white',
  },
  {
    name: 'Jonah Reyes',
    at: 'Notion',
    connections: 24.3,
    plate: 'bg-[#f1f0ee] text-ink',
  },
  {
    name: 'Lena Novak',
    at: 'Linear',
    connections: 16.8,
    plate: 'bg-[#5e6ad2] text-white',
  },
  {
    name: 'Daniel Okafor',
    at: 'Ramp',
    connections: 11.2,
    plate: 'bg-[#e4f222] text-ink',
  },
];
