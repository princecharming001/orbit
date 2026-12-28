import { askable } from '../../lib/askable';

const door = askable();

/** Anything can open the mascot (the keyboard shortcut); the mascot listens. */
export const openMascot = door.ask;
export const onOpenMascot = door.onAsk;

const goals = askable();
/** The walkthrough is over: Orbi asks its few questions, if it never did. */
export const askGoals = goals.ask;
export const onAskGoals = goals.onAsk;
