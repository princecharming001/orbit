import { askable } from '../../lib/askable';

const door = askable();

/** Anything can open the mascot (the keyboard shortcut); the mascot listens. */
export const openMascot = door.ask;
export const onOpenMascot = door.onAsk;
