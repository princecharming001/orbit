import type { CardName } from '../tool.ts';
import { MESSAGES_HTML, PEOPLE_HTML } from './html.gen.ts';
import { PHOTO_HOSTS } from './people.ts';

export interface Card {
  name: CardName;
  title: string;
  html: string;
  /** where the card may load pictures from */
  images: string[];
}

export const CARDS: Card[] = [
  { name: 'people', title: 'People', html: PEOPLE_HTML, images: PHOTO_HOSTS },
  { name: 'drafts', title: 'Drafts', html: MESSAGES_HTML, images: [] },
  { name: 'send', title: 'Send', html: MESSAGES_HTML, images: [] },
];
