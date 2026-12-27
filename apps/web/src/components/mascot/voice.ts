/**
 * How Orbi says things. Every line is written by hand, several ways, and the one said longest ago (or never) is said
 * next, so it does not repeat itself like a machine. A line may be warm about what happened, never vague about it: names,
 * numbers and whether something was sent are the same in every wording.
 */
type Fill = Record<string, string | number>;

export const LINES = {
  hello: ["Hi {name}. What's up?", 'Hey {name}. What do you need?', "Hey {name}. I'm awake, I promise."],
  helloNoName: ["Hey. What's up?", 'Hi. What do you need?', "Hey. I'm awake, I promise."],
  thanks: ['Any time.', 'Happy to.', 'Of course.', 'You did the hard part.'],
  can: [
    'Ask me about anyone you know, or tell me who to write to. I can take you places too.',
    "I know your people pretty well. Ask me about one, or tell me what you want done and I'll do it.",
  ],
  here: ['Right here.', "It's this one.", 'Found it. Right here.'],
  opened: ["There, it's open.", 'Opened it for you.'],
  page: ["Here's {what}.", '{what}, there you go.'],
  arrived: ['Here you go.', 'This is the one.', 'Here it is.'],
  person: ["Here's {who}.", 'Found {who}.', "There's {who}."],
  many: ['{n} people match {what}. Which one?', "I've got {n} people for {what}. Which one did you mean?"],
  near: ["I can't find {what}. Did you mean {who}?", 'No {what} here. Maybe {who}?'],
  searched: ["I searched for {what}. Here's what came up.", 'I looked up {what} for you.'],
  draft: ["Here's one for {who}. What do you think?", 'I wrote this for {who}. Change anything you like.'],
  which: ['Which one?', 'Which one did you mean?'],
  sent: ['Sent to {who}. Nice.', "It's off to {who}.", 'Sent to {who}. One less thing to think about.'],
  later: ["I'll send it to {who} on {when}.", "It's set. {who} gets it on {when}."],
  copied: ['I copied it. Paste it wherever you like and send it from there.'],
  inMail: ["It's open in your mail app. You just have to hit send."],
  inLinkedIn: ['I copied it and opened LinkedIn. Paste it in and hit send.'],
  notSent: ["That one's not sent. I kept it in Drafts.", "It's not sent yet. You'll find it in Drafts."],
  held: [
    "No problem, I won't send it. It's in Drafts.",
    "Okay, not sent. It'll be in Drafts when you want it.",
  ],
  dropped: ['Okay, I left it alone.', "No problem. I won't."],
  pulled: ["Got it back in time. It's in Drafts.", "Phew, caught it. Not sent, and it's in Drafts."],
  tooLate: ['Too late, it already went. Sorry.', 'I was too slow, it already went out.'],
  byHand: ['Great. Marked as sent.', 'Nice. Marked as sent.'],
  notMarked: ["That one isn't waiting any more, so I left it."],
  backInDrafts: ["Okay, it's back in Drafts.", 'No rush. I put it back in Drafts.'],
  undone: ['Okay, I put it back.', 'Undone. Like it never happened.'],
  done: ['Done.', "That's done.", 'All done.'],
  failed: ["That didn't work. Want me to try again?", "Hm, that didn't go through. Try once more?"],
  blocked: ["That didn't go through. Give it a second and try again."],
  noAnswer: ['I lost my train of thought. Ask me again?', 'I came back with nothing. Try me again?'],
  offline: [
    "I can't reach Orbit right now. Is your wifi okay?",
    "I can't get through. Can you check your connection?",
  ],
  waiting: [
    "Here's what's waiting for you.",
    "Here's what I'd look at.",
    'A few things, whenever you are ready.',
  ],
  oneWaiting: ['Just one thing waiting for you.', 'Only this one, then you are free.'],
  clear: [
    "Nothing's waiting for you. You're free.",
    "You're all caught up.",
    'Nothing right now. I checked twice.',
  ],
  theySaid: ["Here's what they said.", 'This is what they wrote.'],
  wroteBack: ['{who} wrote back.', 'You heard back from {who}.', '{who} just answered you.'],
  manyWroteBack: ['{n} people wrote back.', 'You heard back from {n} people.'],
  thingsNeedYou: [
    '{n} things need you when you have a minute.',
    'I have {n} things for you when you are free.',
  ],
  call: ['Your call with {who} is {when}.', 'Heads up, your call with {who} is {when}.'],
  notSentTo: ["Your message to {who} didn't go out.", "{who}'s message didn't send."],
  notSentToSomeone: ["One of your messages didn't go out."],
} as const satisfies Record<string, readonly string[]>;
export type Says = keyof typeof LINES;

const fill = (line: string, f: Fill) => {
  const s = line.replace(/\{(\w+)\}/g, (_, k: string) => String(f[k] ?? ''));
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Every way a thing may be said, filled in. */
export const waysTo = (what: Says, f: Fill = {}): string[] => LINES[what].map((l) => fill(l, f));

let turn = 0;
const lastSaid = new Map<string, number>();
/** Says it the way that was said longest ago; among ways never said, any of them. */
export function says(what: Says, f: Fill = {}, any: () => number = Math.random): string {
  const lines: readonly string[] = LINES[what];
  const age = (l: string) => lastSaid.get(l) ?? 0;
  const oldest = Math.min(...lines.map(age));
  const free = lines.filter((l) => age(l) === oldest);
  const line = free[Math.floor(any() * free.length)] ?? lines[0]!;
  lastSaid.set(line, ++turn);
  return fill(line, f);
}
