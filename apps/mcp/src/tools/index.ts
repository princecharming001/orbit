import type { Tool } from '../tool.ts';
import { getGoals } from './goals.ts';
import { searchPeople } from './searchPeople.ts';

export const TOOLS: Tool[] = [searchPeople, getGoals];
