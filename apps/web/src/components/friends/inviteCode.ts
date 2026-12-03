/**
 * An invite link's code is 22 letters and digits (the server makes them so). A link with anything else on its end was
 * cut off, mistyped or made up: the page says so at once and does not offer Accept.
 */
export function inviteCodeProblem(code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  if (/^[A-Za-z0-9]{22}$/.test(code)) return undefined;
  return 'This invite link is not complete. Ask your friend to send it again.';
}
