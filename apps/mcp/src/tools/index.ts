import type { Tool } from '../tool.ts';
import { findIntro } from './findIntro.ts';
import { getFreeTimes } from './freeTimes.ts';
import { getPerson } from './getPerson.ts';
import { getWritingContext } from './getWritingContext.ts';
import { getGoals, updateGoals } from './goals.ts';
import { readMessages } from './readMessages.ts';
import { saveDrafts } from './saveDrafts.ts';
import { savePeople } from './savePeople.ts';
import { saveResearch } from './saveResearch.ts';
import { searchLinkedin } from './searchLinkedin.ts';
import { searchPeople } from './searchPeople.ts';
import { approveSend, cancelSendTool, editDraft, reviewAndSend } from './send.ts';
import { setReminder } from './setReminder.ts';
import { getToday } from './today.ts';
import { updatePerson } from './updatePerson.ts';

export const TOOLS: Tool[] = [
  getToday,
  searchPeople,
  getPerson,
  readMessages,
  searchLinkedin,
  findIntro,
  getWritingContext,
  getFreeTimes,
  getGoals,
  saveDrafts,
  savePeople,
  saveResearch,
  updatePerson,
  setReminder,
  updateGoals,
  reviewAndSend,
  approveSend,
  editDraft,
  cancelSendTool,
];
