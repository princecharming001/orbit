/**
 * The setup steps, by the number stored in `user.onboardingStep`. Setup asks one thing a screen (about you,
 * the work you want, companies, add people) between a welcome and a last screen. The numbers were chosen over the older, longer setups, so a student part
 * way through one of them lands on the step that comes next for them: 2 was About you, 3 Goals, 3.2 to 3.9 the written
 * questions (now part of Goals and of Settings), 4 LinkedIn (once Resume), 4.2 to 4.4 three optional sources Orbit no
 * longer offers, 5 Gmail (also Settings), and 6 Ready. A stored number whose step is gone moves forward to the first step
 * still shown, never back.
 *
 * The address of a step is its number minus one (Welcome is /onboarding/0, LinkedIn /onboarding/3), except the ones
 * with a word (/onboarding/companies, /pay, /phone). The addresses the older setup had for its written questions (/onboarding/aim) still open, and move
 * forward to the next step shown.
 */
export const STEP = {
  welcome: 1,
  you: 2,
  goals: 3,
  /** companies to work at: a screen of its own since the setup with the star */
  companies: 3.3,
  /** add people: the LinkedIn connections file (or the live connection, with an Orbit server) */
  linkedin: 4,
  /** the $30 membership (or a code): only with an Orbit account, whose server knows who paid */
  pay: 3.5,
  /** Gmail and Calendar, only while sign-in asks for a name alone (engine/googleConnect.ts) */
  mail: 3.7,
  /** plan 40: a phone number for the "Orbit is ready" text; only with an Orbit account */
  phone: 4.5,
  ready: 6,
} as const;
export type StepKey = keyof typeof STEP;

export const STEP_TITLES: Record<number, string> = {
  [STEP.welcome]: 'Welcome',
  [STEP.you]: 'About you',
  [STEP.goals]: 'What you want',
  [STEP.companies]: 'Companies',
  [STEP.pay]: 'Membership',
  [STEP.mail]: 'Gmail',
  [STEP.linkedin]: 'Add people',
  [STEP.phone]: 'Phone',
  [STEP.ready]: 'Ready',
};

/** Steps the student may skip; the progress bar marks a skipped one as skipped, never as done. */
export const OPTIONAL_STEPS: ReadonlySet<number> = new Set([STEP.mail, STEP.linkedin, STEP.phone]);

/**
 * The addresses of steps an older setup had: they open, and move on to the next step shown. (A fraction like 3.2 is not
 * an address anyone should have to read, so each had a word.)
 */
const OLD_ADDRESS: Record<string, number> = {
  aim: 3.2,
  story: 3.4,
  people: 3.6,
  style: 3.8,
  job: 3.9,
  texts: 4.2,
  instagram: 4.3,
  x: 4.4,
};

/**
 * The steps shown, in order. The Phone step is shown only with an Orbit account: the text and the email when Orbit is
 * ready are sent by the account's server, and a browser-only setup has nothing to send them with, so it never asks for
 * a number it cannot use. `mail`: Gmail is a step of its own, for an account whose sign-in did not bring it.
 */
export function visibleSteps(account = false, mail = false): number[] {
  return [
    STEP.welcome,
    STEP.you,
    STEP.goals,
    STEP.companies,
    ...(account ? [STEP.pay] : []),
    ...(account && mail ? [STEP.mail] : []),
    STEP.linkedin,
    ...(account ? [STEP.phone] : []),
    STEP.ready,
  ];
}

/** The steps the progress counts: the framing screens (Welcome and Ready) are not steps of the setup. */
export function countedSteps(account = false, mail = false): number[] {
  return visibleSteps(account, mail).filter((s) => s !== STEP.welcome && s !== STEP.ready);
}

/**
 * The step a stored number opens: the first shown step at or after it, so a hidden step or a number left by the older
 * setup moves forward, never back. Anything past the last step is the last step.
 */
export function resolveStep(stored: number, account = false, mail = false): number {
  const steps = visibleSteps(account, mail);
  const n = Number.isFinite(stored) ? stored : STEP.welcome;
  return steps.find((s) => s >= n) ?? steps[steps.length - 1]!;
}

/** The steps with a word for an address (their numbers are fractions). */
const WORDS: Record<string, number> = {
  phone: STEP.phone,
  pay: STEP.pay,
  mail: STEP.mail,
  companies: STEP.companies,
};

/** The address part of a step: "0" for Welcome, "3" for adding people, "phone" for the Phone step. */
export function stepAddress(step: number): string {
  return Object.keys(WORDS).find((w) => WORDS[w] === step) ?? String(step - 1);
}

/** The step an address part opens ("2", "4.5", or an older step's word); NaN for anything else. */
export function stepFromAddress(part: string | undefined): number {
  if (part === undefined) return STEP.welcome;
  const word = part.toLowerCase();
  const old = WORDS[word] ?? OLD_ADDRESS[word];
  if (old !== undefined) return old;
  return /^\d+(\.\d+)?$/.test(part) ? Number(part) + 1 : Number.NaN;
}

/** The address of a stored step, after it is resolved to a shown one. */
export function stepPath(stored: number, account = false, mail = false): string {
  return `/onboarding/${stepAddress(resolveStep(stored, account, mail))}`;
}

export type StepStatus = 'done' | 'skipped' | 'current' | 'todo';

/** Each shown step's state for the progress bar: an optional step passed without doing it is skipped, not done. */
export function stepStatuses(steps: number[], current: number, did: Record<number, boolean>): StepStatus[] {
  // by the step's own number, so the counted steps read as all passed on the last screen (which is not one of
  // them) and as all still to do on the first
  return steps.map((s) =>
    s === current ? 'current' : s > current ? 'todo' : OPTIONAL_STEPS.has(s) && !did[s] ? 'skipped' : 'done',
  );
}

/**
 * What the star beside the form looks like on a step: one more colour each step, and on the last one it opens into
 * rings. A colour belongs to its step, so a setup without some steps still ends with the whole star.
 */
export function starFor(step: number): { colors: number; finale: boolean } {
  const order = [STEP.you, STEP.goals, STEP.companies, STEP.pay, STEP.linkedin, STEP.phone];
  return { colors: order.filter((s) => s <= step).length, finale: step === STEP.ready };
}
