/**
 * How Orbi says things. Every line is written by hand, several ways, and the one said longest ago (or never) is said
 * next, so it does not repeat itself like a machine. A line may be warm about what happened, never vague about it: names,
 * numbers and whether something was sent are the same in every wording. It talks the way students text (wanna, gotta, yo,
 * my bad), a word or two of it, and in some lines none, so it never sounds like it is trying.
 */
type Fill = Record<string, string | number>;

export const LINES = {
  hello: ["Yo {name}. What's up?", 'Hey {name}. What do you need?', "Hey {name}. I'm awake, I swear."],
  helloNoName: ["Yo. What's up?", 'Hey. What do you need?', "Hey. I'm awake, I swear."],
  thanks: ['Anytime.', 'Gotchu.', 'Aw. Anytime, dude.', 'All you, honestly.'],
  can: [
    'Ask me about anyone you know, or tell me who you wanna hit up. I can take you places too.',
    "I know your people pretty well. Ask me about one, or tell me what you want done and I'll do it.",
  ],
  here: ['Right here.', "It's this one.", 'Found it. Right here.'],
  opened: ['There, opened it.', 'Boom, open.'],
  page: ["Here's {what}.", '{what}, there you go.'],
  arrived: ['Here you go.', 'This is the one.', 'Here it is.'],
  person: ["Here's {who}.", 'Found {who}.', "There's {who}."],
  many: ['{n} people match {what}. Which one?', "Dude, I've got {n} people for {what}. Which one?"],
  near: ["Can't find {what}. You mean {who}?", 'No {what} here. Maybe {who}?'],
  searched: ["I searched for {what}. Here's what came up.", 'I looked up {what} for you.'],
  draft: ['Wrote one for {who}. What do you think?', 'Here, for {who}. Change whatever you want.'],
  which: ['Which one?', 'Wait, which one?'],
  sent: ['Sent to {who}. Nice.', "Sent. {who}'s got it.", 'Sent to {who}. One less thing to worry about.'],
  later: ["Cool, I'll send it to {who} on {when}.", "You're set. {who} gets it on {when}."],
  copied: ['Copied it. Paste it wherever and hit send.'],
  inMail: ["It's open in your mail app. You just gotta hit send."],
  inLinkedIn: ['Copied it and opened LinkedIn. Paste it in and hit send.'],
  notSent: ["Heads up, that one's not sent. It's in Drafts.", "It's not sent yet. It's chilling in Drafts."],
  held: [
    "All good, didn't send it. It's in Drafts.",
    "Cool, not sent. It's in Drafts if you wanna come back to it.",
  ],
  dropped: ['Cool, left it alone.', "All good, I won't."],
  pulled: ["Got it back in time. It's in Drafts.", "Phew, caught it. Not sent, it's in Drafts."],
  tooLate: ['Ah, too late, it already went. Sorry.', 'Too slow, my bad. It already went out.'],
  byHand: ['Nice. Marked as sent.', 'Sweet. Marked as sent.'],
  notMarked: ["That one isn't waiting anymore, so I left it."],
  backInDrafts: ["Cool, it's back in Drafts.", 'No rush. Put it back in Drafts.'],
  undone: ['Okay, put it back.', 'Undone. Never happened.'],
  done: ['Done.', 'Okay, done.', 'All done.'],
  failed: ["Shoot, that didn't work. Wanna try again?", "Ugh, that didn't go through. Try it again?"],
  blocked: ["Ugh, that didn't go through. Give it a sec and try again."],
  noAnswer: ['Wait, I lost it. Ask me again?', 'Yeah, I got nothing. My bad. Try me again?'],
  offline: ["I can't reach Orbit right now. Is your wifi okay?", "Can't get through. Wanna check your wifi?"],
  waiting: [
    "Here's what's waiting on you.",
    "Here's what I'd look at.",
    'Couple things, whenever you got a sec.',
  ],
  oneWaiting: ['Just one thing.', "Just this one, then you're free."],
  clear: [
    "Nothing's waiting on you. You're free, dude.",
    "You're all caught up.",
    'Nothing right now. I checked twice.',
  ],
  theySaid: ["Here's what they said.", 'This is what they wrote.'],
  wroteBack: ['Yo, {who} wrote back.', '{who} got back to you.', '{who} just answered you.'],
  manyWroteBack: ['Yo, {n} people wrote back.', '{n} people got back to you.'],
  thingsNeedYou: [
    'Got {n} things for you when you have a sec.',
    '{n} things need you, whenever you got a minute.',
  ],
  call: ['Your call with {who} is {when}.', 'Heads up, your call with {who} is {when}.'],
  notSentTo: ["Ugh, your message to {who} didn't send.", "Heads up, {who}'s message didn't send."],
  notSentToSomeone: ["Heads up, one of your messages didn't send."],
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
