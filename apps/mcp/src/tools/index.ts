import type { Tool } from '../tool.ts';
import { findIntro } from './findIntro.ts';
import { getFreeTimes } from './freeTimes.ts';
import { getPerson } from './getPerson.ts';
import { getGoals } from './goals.ts';
import { readMessages } from './readMessages.ts';
import { searchLinkedin } from './searchLinkedin.ts';
import { searchPeople } from './searchPeople.ts';

export const TOOLS: Tool[] = [
  searchPeople,
  getPerson,
  readMessages,
  searchLinkedin,
  findIntro,
  getFreeTimes,
  getGoals,
];
