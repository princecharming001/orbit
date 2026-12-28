/**
 * The pictures on the Profile page, all made of string: the six ELO levels, and the 29 medals (one colour each, a
 * family of colours for each kind of thing done). Drawn in Blender, cut close, kept small.
 */

import galaxy from './art/level-galaxy.webp';
import black from './art/level-hole.webp';
import moon from './art/level-moon.webp';
import planet from './art/level-planet.webp';
import solar from './art/level-solar.webp';
import star from './art/level-star.webp';

/** By the level's name in core (`ELO_LEVELS`). */
export const LEVEL_ART: Record<string, string> = {
  Moon: moon,
  Planet: planet,
  Star: star,
  'Solar system': solar,
  Galaxy: galaxy,
  'Black hole': black,
};

const files = import.meta.glob<string>('./art/*.webp', { eager: true, import: 'default' });
/** By the medal's id in core (`MEDALS`). */
export const medalArt = (id: string): string | undefined => files[`./art/${id}.webp`];
