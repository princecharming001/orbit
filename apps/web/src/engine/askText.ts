/** What an intro ask starts as (askWords), with the app's own list of schools: a school is not a place to ask about. */
import { isSchool } from '../data/companies';
import { type AskAbout, askWords } from './askWords';

export type { AskAbout } from './askWords';

export const askText = (friendFirst: string, them: AskAbout): string => askWords(friendFirst, them, isSchool);
