import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The owner's rule: a send through Orbit (a LinkedIn request or message, an email, a comment, an intro ask) looks done
 * the moment it is pressed. The real call is queued or finished behind, and a refusal is said later, in place or in a
 * toast. So no screen ever shows "Sending...", "Sending in 8s" or "Sending to Dana" as the answer to a press: it says
 * "Request sent", "Sent", or "Sent · Undo" while an undo window is open.
 *
 * This guard reads the app's source (comments left out) for those words. The few names that are not a wait on a press
 * are listed with why.
 */

const ROOT = join(__dirname, '..');

/** not the answer to a press */
const ALLOWED = new Map<string, string>([
  ['engine/send.ts', "the name of Drafts' tab for messages on their way, a folder, not a wait"],
  ['engine/linkedinPace.ts', 'the title of the pacing dialog, asked before anything goes (pacing is off)'],
  ['pages/settings/Launch.tsx', 'the name of a settings section'],
]);

/** "Sending…", "Sending...", "Sending in 8s", "Sending to Dana", `Sending ${n}`, or 'Sending' alone as a label */
const WAIT = /['"`>]\s*Sending(\s*(…|\.\.\.)|\s+in\s|\s+to\s|\s*\$?\{|['"`<])/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' || name === '__tests__' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** the code without its comments (block comments, and line comments that start a line) */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .map((l) => l.replace(/\s\/\/ .*$/, ''))
    .join('\n');

describe('no screen says Sending as the answer to a press', () => {
  it('the source has no "Sending..." wait line outside the few names listed', () => {
    const found: string[] = [];
    for (const path of files(ROOT)) {
      const rel = relative(ROOT, path).split('\\').join('/');
      if (ALLOWED.has(rel)) continue;
      code(readFileSync(path, 'utf8'))
        .split('\n')
        .forEach((line, i) => {
          if (WAIT.test(line)) found.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it('the guard itself catches the old lines', () => {
    for (const old of [
      "{requesting ? 'Sending…' : blankLabel}",
      '<Working /> Sending...',
      "return left > 0 ? `Sending in ${left}s…` : 'Sending…';",
      '`Sending to ${name} in ${secs} seconds.`',
      "sending: 'Sending',",
      '`Sending ${progress.n} of ${progress.total}`',
      "<Working /> Sending{due ? ` at ${due}` : ''}",
    ])
      expect(WAIT.test(old)).toBe(true);
    for (const fine of ["'Request sent'", "label: 'Settings: Sending limits'", '`Sent to ${name}.`'])
      expect(WAIT.test(fine)).toBe(false);
  });
});
