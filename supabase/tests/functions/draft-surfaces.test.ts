import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every place that saves words for the student, or changes them after they were written (plan 53 §4.9). A new one has
 * to be added here with how it knows what the two already said: through the brief and planner (`planned`), as words
 * the student typed or approved (`theirs`), or as a fixed line that is only true whatever was said (`fixed`). That is
 * what keeps a later feature from writing to someone's close contact as if they had never met.
 */
const ROOT = join(__dirname, '../../..');

type How = 'planned' | 'theirs' | 'fixed';
/** file: how many save points it has, how each is covered, and the code that shows it (`by`) for the planned ones */
const SURFACES: Record<string, { n: number; how: How; by?: RegExp; why: string }> = {
  // the server
  'supabase/functions/_shared/compose/compose.ts': {
    n: 1,
    how: 'planned',
    by: /planDraft\(|loadBrief\(/,
    why: 'the one writer: drafts, replies, cadence and Send to many go through it',
  },
  'supabase/functions/_shared/connect/sends.ts': {
    n: 1,
    how: 'theirs',
    why: 'the words the student changed on the card inside their assistant',
  },
  'supabase/functions/_shared/replies/replies.ts': {
    n: 1,
    how: 'planned',
    by: /addresses|waitingOnStudent|asked/,
    why: "the group's fixed words stand only when they asked nothing",
  },
  'supabase/functions/_shared/cadence/cadence.ts': {
    n: 1,
    how: 'planned',
    by: /last_inbound|lastInbound|wrote|direction = 'in'/,
    why: "the group's fixed follow-up stands only while they never wrote back",
  },
  'supabase/functions/_shared/sending/send.ts': {
    n: 4,
    how: 'theirs',
    why: 'the words the student pressed Send on, or approved for after the accept',
  },
  'supabase/functions/_shared/sourcing/connect.ts': {
    n: 1,
    how: 'theirs',
    why: 'the follow-up the student saw and approved with the request',
  },
  'supabase/functions/_shared/warmup/request.ts': {
    n: 1,
    how: 'theirs',
    why: 'the follow-up the student saw on the plan; held at send time when either wrote since',
  },
  'supabase/functions/orbit-api/routes/friends.ts': {
    n: 1,
    how: 'theirs',
    why: 'the ask to a friend, word for word what the student wrote',
  },
  // the browser
  'apps/web/src/engine/brief.ts': {
    n: 3,
    how: 'planned',
    by: /writeOnServer\(/,
    why: 'a placeholder the server writes when it is opened; without an account, the template with the history',
  },
  'apps/web/src/engine/drafts.ts': {
    n: 1,
    how: 'planned',
    by: /writeOnServer\(|draftMessage\(/,
    why: 'the draft a page asks for, and the intro ask',
  },
  'apps/web/src/engine/outreachWords.ts': {
    n: 1,
    how: 'theirs',
    why: 'the shape the student approved, filled in per person; known people are listed apart',
  },
  'apps/web/src/engine/afterAccept.ts': {
    n: 2,
    how: 'planned',
    by: /wroteAfter\(/,
    why: 'a kept follow-up says when either of them wrote since',
  },
  'apps/web/src/engine/connectRequest.ts': {
    n: 1,
    how: 'planned',
    by: /talkedAlready\(/,
    why: 'the note and the follow-up know when the two already talk',
  },
  'apps/web/src/engine/warmupAuto.ts': {
    n: 1,
    how: 'theirs',
    why: 'the note or message the student saw on the warm-up plan',
  },
  'apps/web/src/engine/send.ts': { n: 1, how: 'theirs', why: 'the note the student sent with a request' },
  'apps/web/src/engine/answerReply.ts': {
    n: 1,
    how: 'fixed',
    why: 'the answer the student typed to a question they were asked, without an account',
  },
  'apps/web/src/engine/replyFunnel.ts': {
    n: 1,
    how: 'fixed',
    why: 'the confirmation of a booked time, without an account',
  },
};

const SAVES =
  /db\.outbound\.(?:add|put|bulkAdd|bulkPut)\(|insert into orbit\.drafts\b|update orbit\.drafts set[^`;]*?\bbody = /g;

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory())
      return ['dist', 'test', 'demo', '__tests__', 'node_modules'].includes(e.name) ? [] : files(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** The code without its comments, so a line about a save is not one. */
const code = (path: string) =>
  readFileSync(join(ROOT, path), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('every place that writes a message for the student', () => {
  const found = new Map<string, number>();
  for (const dir of ['apps/web/src', 'supabase/functions'])
    for (const f of files(dir)) {
      const n = code(f).match(SAVES)?.length ?? 0;
      if (n) found.set(relative(ROOT, join(ROOT, f)), n);
    }

  it('is on the list, and nothing on the list is gone', () => {
    expect(Object.fromEntries([...found].sort())).toEqual(
      Object.fromEntries(
        Object.entries(SURFACES)
          .map(([f, s]) => [f, s.n] as const)
          .sort(),
      ),
    );
  });

  it('reads what the two already said, where Orbit chose the words', () => {
    for (const [f, s] of Object.entries(SURFACES)) {
      expect(s.why, f).toBeTruthy();
      if (s.how !== 'planned') continue;
      expect(s.by, f).toBeDefined();
      expect(code(f), `${f} no longer looks at the conversation`).toMatch(s.by!);
    }
  });
});
