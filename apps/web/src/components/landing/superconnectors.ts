/**
 * The sample network's best-connected people, for the landing page's row of cards: who they are, where they work, how
 * many people in the network they know, and the color behind the company's name on the card. The card's logo and its two
 * photos are named after the company. Written out here so the page does not load the whole sample network to draw six
 * cards; a test holds it to that network.
 */
export const SUPERCONNECTORS: {
  name: string;
  at: string;
  knows: number;
  /** tailwind classes of the panel that carries the name */
  plate: string;
}[] = [
  {
    name: 'Maya Chen',
    at: 'Stripe',
    knows: 5,
    plate: 'bg-[#635bff] text-white',
  },
  {
    name: 'Sofia Bennett',
    at: 'Datadog',
    knows: 4,
    plate: 'bg-[#632ca6] text-white',
  },
  {
    name: 'Hannah Brooks',
    at: 'Figma',
    knows: 4,
    plate: 'bg-[#1e1e1e] text-white',
  },
  {
    name: 'Theo Lindqvist',
    at: 'Vercel',
    knows: 3,
    plate: 'bg-black text-white',
  },
  {
    name: 'Jonah Reyes',
    at: 'Notion',
    knows: 3,
    plate: 'bg-[#f1f0ee] text-ink',
  },
  {
    name: 'Lena Novak',
    at: 'Linear',
    knows: 3,
    plate: 'bg-[#5e6ad2] text-white',
  },
];
