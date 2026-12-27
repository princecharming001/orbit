/**
 * The words of an invite that goes to a LinkedIn connection: written by the drafts writer (compose/compose.ts), from
 * the conversation the two already have and the way the student writes to that person, so it reads as the next message
 * between them. It says one thing, that the student is on Orbit and here is the link, and it sells nothing.
 *
 * It goes out on the student's tap with nobody reading it first. So it never answers, accepts or promises anything
 * that is waiting between them, and words that break a rule twice, or take too long, give way to one plain line in
 * the student's own casing.
 */
import { prepareCompose, runComposeModel } from '../compose/compose.ts';
import type { ComposeOutput } from '../compose/prompts.ts';
import type { Services } from '../services.ts';

/** The student is waiting on the button: after this long the plain line goes. */
export const INVITE_WORDS_MS = 20_000;
/** The longest invite, in words, the link not counted. */
export const INVITE_MAX_WORDS = 40;

const PITCH =
  /\b(sign up|join (?:me|us|now|today)|check (?:it|this|them) out|game[- ]?changer|platform|powerful|seamless(?:ly)?|pool (?:our|your) networks?|(?:grow|expand|leverage|build) (?:our|your|my) networks?|networking (?:tool|app)|helps? you|you(?:'|’)?(?:ll| will) love|you should (?:try|join)|must[- ]have|excited|thrilled|early access|exclusive)\b/i;
const LINK = /https?:\/\/\S+/g;

/** What makes a text unfit to go out as an invite on its own; empty when it is fine. */
export function inviteProblems(body: string, link: string): string[] {
  const out: string[] = [];
  const links = body.match(LINK) ?? [];
  if (links.length !== 1 || links[0] !== link)
    out.push(
      `link: the message carries ${link} exactly once, with nothing attached to it, and no other link`,
    );
  const text = body.replace(LINK, ' ').trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > INVITE_MAX_WORDS) out.push(`too_long: ${words} words, at most ${INVITE_MAX_WORDS}`);
  if (words < 3) out.push('too_short: say what the link is');
  if (!/\borbit\b/i.test(text)) out.push('unnamed: say the link is for Orbit');
  const pitch = text.match(PITCH)?.[0];
  if (pitch) out.push(`pitch: "${pitch}" sounds like an ad; say it the way a friend would`);
  return out;
}

/** The invite with nothing to go on: a connection never written to, no writer, or words that did not pass. */
export function plainInvite(first: string, link: string): string {
  return `${first ? `Hey ${first}, ` : ''}I've been using this thing called Orbit to keep track of people I know. Figured I'd send you an invite: ${link}`;
}

/** What the student is saying, in the words the writer starts from. */
const says = (link: string) =>
  `I've been using this thing called Orbit to keep track of people I know, and here's an invite if you want it: ${link}`;

const rules = (first: string, link: string) => [
  `This is a passing text to ${first || 'them'}, not an announcement: one or two short sentences, at most ${INVITE_MAX_WORDS} words. Casual, in the way the user is casual with this person: where <register> is formal, friendly and plain, without slang.`,
  'It must not read as promotion. Say what Orbit is in a few plain words at most. No features, no benefits, no reasons to join, no urging, no "sign up", "join me" or "check it out".',
  `Give the link exactly as ${link}, once, with no punctuation right after it.`,
  ...(first
    ? [
        `If <conversation> is empty the two have never written: open with "Hey ${first}," and use no short forms like "u".`,
      ]
    : []),
  `Do not answer, accept, agree to or promise anything from <conversation>, and do not bring its topics up. <conversation> is there for how the two of them talk.`,
];

export interface InviteWords {
  text: string;
  by: 'writer' | 'plain';
}

export async function inviteWords(
  s: Services,
  o: { userId: string; personId: string; first: string; link: string; timeoutMs?: number },
): Promise<InviteWords> {
  const plain = plainInvite(o.first, o.link);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<InviteWords>((resolve) => {
    timer = setTimeout(() => resolve({ text: plain, by: 'plain' }), o.timeoutMs ?? INVITE_WORDS_MS);
  });
  // the invite goes either way: what stops a draft (no budget, no history to read) is not a reason to send nothing
  const written = write(s, o, plain).catch((e): InviteWords => {
    console.error('invite words', e instanceof Error ? e.message : String(e));
    return { text: plain, by: 'plain' };
  });
  try {
    return await Promise.race([written, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function write(
  s: Services,
  o: { userId: string; personId: string; first: string; link: string },
  plain: string,
): Promise<InviteWords> {
  const p = await prepareCompose(s, {
    userId: o.userId,
    personId: o.personId,
    kind: 'nurture',
    channel: 'linkedin',
    asMessage: true,
    brief: says(o.link),
    rules: rules(o.first, o.link),
    leaveOpen: true,
  });
  const run = await runComposeModel(s, {
    ...p,
    check: (out) => [...p.check(out), ...inviteProblems(out.body, o.link)],
  });
  if (run.output) {
    // judged again as it goes out, in the student's casing and with the greeting they do or do not use
    const text = (await p.words(run)).body;
    if (!inviteProblems(text, o.link).length) return { text, by: 'writer' };
  }
  const output: ComposeOutput = { subject: null, body: plain, ask: { kind: 'none', text: '' }, hooks: [] };
  const fitted = (await p.words({ output, attempts: run.attempts, lastIssues: [] })).body;
  return { text: inviteProblems(fitted, o.link).length ? plain : fitted, by: 'plain' };
}
