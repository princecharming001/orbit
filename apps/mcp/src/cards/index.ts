import type { CardName } from '../tool.ts';

export interface Card {
  name: CardName;
  title: string;
  html: string;
  /** where the card may load pictures from */
  images: string[];
}

export const CARDS: Card[] = [];
