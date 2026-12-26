/**
 * The answers kept for this visit (lib/lastAnswer.ts), on their own with nothing else loaded: the tests' setup clears
 * them after every test, and loading the browser database for that in every test file cost about a minute of the
 * build's unit tests.
 */
export const memory = new Map<string, unknown>();

/** Test hook. */
export function resetLastAnswersForTests(): void {
  memory.clear();
}
