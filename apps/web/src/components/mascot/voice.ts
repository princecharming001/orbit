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
  // who it is, not what it does (engine/orbiMind.ts): each only when it is true
  dayOff: ["Nah, take today off. I'll be here.", "You've had a rough one. Take today off, I'll be here."],
  cameTrueCall: [
    "Remember when you were scared to talk to {who}? You've got a call {when}. Wild.",
    'You were so nervous about {who}. And now you have a call {when}. Look at you.',
  ],
  cameTrueReply: [
    'Remember when you were nervous about {who}? They wrote back. Told you.',
    'You were stressing about {who}, and they answered. Look at you.',
  ],
  calledIt: ['Called it. {who} wrote back.', '{who} answered. I had a feeling about that one.'],
  effort: [
    "No replies yet, but dude, you wrote on {n} days this week. That's the hard part.",
    "It's quiet right now, but you showed up {n} days this week. That's the part you control.",
  ],
  fave: ['Lowkey got a good feeling about {who}.', "Can't explain it, but I'm rooting for {who}."],
  // the first through Orbit: they may have had answers by email long before
  firstReply: [
    'Dude. {who} wrote back. Your first reply on here.',
    '{who} wrote back. First one on here, so I did a lap.',
  ],
  notNow: ['All good. Forget I asked.', 'Fair enough.'],
  wrongPage: ['Yeah so that was the wrong page. My bad.', 'Oops. Wrong spot, my bad. Where to?'],
  sending: ['Sending it over...', 'On it, one sec...'],
  upToNew: [
    "Practicing my landings. I've bumped into {n} so far.",
    'Learning to land without hitting stuff. {n} bumped so far. Working on it.',
  ],
  upToGood: [
    '{landings} landings, {n} bumped. I am getting so good at this.',
    'Napping, mostly. And landing. {landings} landings now, {n} bumped.',
  ],
  // the goal, and leaning out for it (engine/orbiGoals.ts, orbiNudge.ts)
  goalSet: [
    'Bet. My ring fills up as you hit your daily goals.',
    'Cool. My ring fills up as you hit your daily goals.',
  ],
  startWrite: ["Wanna knock out the first one? {who}'s message is already written."],
  startFollowUp: ["Wanna knock out the first one? {who}'s follow up is already written."],
  startFind: ["Wanna knock out the first one? Let's find you somebody."],
  startCatch: ["Wanna knock out the first one? Pick somebody you haven't talked to in a while."],
  // it has shown them where, and leaves them to it
  allYours: ["All yours. I'll be in my corner.", "You got it from here. I'll be napping."],
  goalLater: ["No stress. I'll ask another time.", 'All good, later works.'],
  goalNever: ['Cool, I\'ll drop it. Say "change my goal" if you ever want one.'],
  goalNotSaved: ["Shoot, that didn't save. Wanna try again?"],
  replied: ['Yo, {who} got back to you.', '{who} wrote back. Wanna read it?', 'Dude, {who} answered you.'],
  followUp: [
    "{who}'s been quiet for {time}. Prob just busy. Wanna try one more time?",
    'Nothing from {who} in {time}. People get busy. Wanna nudge them?',
    "{who} hasn't answered in {time}. A second note usually does it.",
  ],
  followUpDue: ["{who}'s follow up is due. Wanna send it?", 'Time to check in with {who}. Wanna do it now?'],
  write: [
    "Got 2 mins? I already wrote {who}'s, you just gotta look it over.",
    'Slow day huh. Wanna just do {who} and call it?',
    "{who}'s is ready to go. Wanna take a look?",
    "One message and you're good for today. {who}'s is written.",
    "Before the day gets away from you, {who}'s is written. Quick look?",
  ],
  writeWords: [
    "{who}'s is written. Change one line and it's yours.",
    'I found the words for {who}. See if they sound like you.',
    "Not sure what to say to {who}? I wrote something. Fix whatever's off.",
  ],
  writeNerves: [
    "You don't even gotta send {who}'s. Just read it.",
    'Just open the one for {who}. No sending, just look.',
    "Dude, don't even send {who}'s. Just read it, then we'll see.",
  ],
  writeTime: ["Just {who} today. That's it.", 'One person, {who}, one minute. Then go live your life.'],
  writeNew: [
    'Wanna write to {who}? I can get it started.',
    "{who}'d be a good one for today. Want me to write it?",
  ],
  catchUp: [
    "Wanna catch up with somebody? Pick one you haven't talked to in a while.",
    'Who have you been meaning to text back? Wanna do one now?',
  ],
  findSomeone: [
    'Wanna find one new person today? I got a few in mind.',
    'I pulled up some people you might like. Wanna look?',
  ],
  prepCall: [
    'Your call with {who} is coming up. Wanna run through it?',
    'Wanna get ready for {who} real quick?',
  ],
  nudgeLater: ["Cool, I'll leave you alone today.", 'All good. Not today then.'],
  nudgeWeek: ['Cool. See you next week.', "Okay, a week off. I'm still here if you need me."],
  nudgeStop: ['Got it, no more nudges. Say "nudge me again" if you miss it.'],
  nudgeStart: ["Cool, I'll give you a nudge when it helps."],
  goalDone: [
    "Dude, you're done. Go touch grass.",
    "That's today's goal. You're free.",
    'Done for today. Look at you.',
    "That's all of it. I'm not asking you for anything else today.",
  ],
  todayNoGoal: ['You never told me one. Wanna pick a goal?'],
  todayDone: ["You're done for today. Nothing left."],
  todayOff: ["Today's a day off. Nothing to do."],
  todayLeft: ['{n} of {all} done today.', "You're at {n} of {all} for today."],
  todayStart: [
    'Nothing done yet today, and that is fine. Wanna start with one?',
    'Fresh day. Wanna start with one?',
  ],
  todayAhead: ['Nothing due today, your week is on track.', "You're on track this week. Nothing due today."],
  // what a number counted without being sure
  notSure: ["I counted {who}, but I'm not totally sure they're {what}."],
  todayNone: ['Nothing done yet today. No rush.', 'Nothing yet. You got time.'],
  // what is going on (status.ts)
  limitHit: [
    "Yo, that's all your LinkedIn messages for today. Good place to stop, keeps your account safe.",
    "That's your LinkedIn limit for today. Good place to stop. It keeps your account safe.",
  ],
  limitClose: [
    "You've got {n} LinkedIn messages left today. Wanna save em for the good ones?",
    '{n} LinkedIn messages left today. Maybe pick the good ones.',
  ],
  limitOne: ["You've got one LinkedIn message left today. Make it a good one."],
  limitNone: ["None on LinkedIn, you're out for today. Email's still open."],
  limitLeft: ['You can still send {n} on LinkedIn today.', '{n} left on LinkedIn today.'],
  linkedInPaused: ['LinkedIn told us to chill, so I stopped for now. Nothing got lost.'],
  notesOut: ["You're outta invite notes this month. LinkedIn's rule, not mine. No note still works."],
  lostGmail: [
    "Uh, I can't see your email anymore, so I might miss a reply. Wanna reconnect it real quick?",
    'Your email got disconnected, so I might miss a reply. Wanna fix it real quick?',
  ],
  lostOther: ['Heads up. {what}.', 'So. {what}.'],
  accepted: [
    "Yo, {who} accepted. Wanna say hi while it's fresh?",
    '{who} accepted your invite. Good time to write.',
  ],
  whyFailed: ["{who}'s didn't send. It's safe in Drafts. Wanna fix it?"],
  noneFailed: ["Nothing's stuck. Everything you sent went out."],
  // how it feels, only in how it says it
  kind: ['Aw. That made my day.', 'Stop, I might blush.', "You're alright too, dude."],
  sorry: ["We're good. I already forgot.", 'All good, dude. Where were we?'],
  rude: ['Noted.', 'Okay. What do you need?'],
  down: [
    'This part is hard for everyone. You are doing it anyway, and that counts.',
    'That is not how I see it. Most people never send the first message.',
  ],
  dizzy: ['Whoa. Okay. Give me a sec.'],
  mannerAsk: ['How do you want me?'],
  mannerFull: ["Cool, I'll be me."],
  mannerCalm: ["Got it. I'll keep it calm."],
  mannerPlain: ['Okay. Just the helper.'],
} as const satisfies Record<string, readonly string[]>;
export type Says = keyof typeof LINES;

/** Short and formal: after someone was rude to it, and for a student who asked for just the helper. */
const STIFF: Partial<Record<Says, readonly string[]>> = {
  hello: ['Hello, {name}. What do you need?'],
  helloNoName: ['Hello. What do you need?'],
  thanks: ['You are welcome.'],
  can: ['Ask about anyone you know, or tell me what to do.'],
  here: ['Here.'],
  opened: ['Opened.'],
  page: ['{what}.'],
  arrived: ['Here.'],
  person: ['{who}.'],
  draft: ['A draft for {who}. Please check it.'],
  sent: ['Sent to {who}.'],
  dropped: ['Okay, I will not.'],
  undone: ['Undone.'],
  done: ['Done.'],
  failed: ['That did not work. Try again?'],
  noAnswer: ['I have no answer. Please ask again.'],
  clear: ['Nothing is waiting on you.'],
  waiting: ['This is waiting on you.'],
  replied: ['{who} wrote back.'],
  write: ["{who}'s message is written. Please take a look."],
  writeWords: ["{who}'s message is written. Please take a look."],
  writeNerves: ["{who}'s message is written. You can just read it."],
  writeTime: ["{who}'s message is written. It is the only one for today."],
  goalDone: ["Today's goal is done."],
  goalSet: ['Saved. My ring fills up as you hit your daily goals.'],
  startWrite: ["You can start now. {who}'s message is written."],
  startFollowUp: ["You can start now. {who}'s follow up is written."],
  startFind: ['You can start now by finding someone.'],
  startCatch: ['You can start now with someone you know.'],
  allYours: ['This is the place to start.'],
  nudgeLater: ['Okay. Not today.'],
};
/** Only for someone it has known a while: friends get teased. */
const CLOSE: Partial<Record<Says, readonly string[]>> = {
  hello: ['Look who it is. What do you need, {name}?', 'Oh, now you need me. Hey {name}.'],
  thanks: ['I know, I know.', 'Put it in writing.'],
  goalDone: ['Done already? Who are you and what did you do with my student?'],
};
let manner: 'usual' | 'stiff' | 'close' = 'usual';
export const speak = (how: typeof manner): void => {
  manner = how;
};

const fill = (line: string, f: Fill) => {
  const s = line.replace(/\{(\w+)\}/g, (_, k: string) => String(f[k] ?? ''));
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Every way a thing may be said, filled in. */
export const waysTo = (what: Says, f: Fill = {}): string[] => LINES[what].map((l) => fill(l, f));

/** How the student has been writing lately: a few words at a time, or a lot. It answers in kind. */
let heard: number[] = [];
export const hearWords = (text: string): void => {
  heard = [...heard, text.trim().split(/\s+/).filter(Boolean).length].slice(-5);
};
export const forgetWords = (): void => {
  heard = [];
};
const pace = (): 'short' | 'long' | undefined => {
  if (heard.length < 2) return undefined;
  const mean = heard.reduce((a, b) => a + b, 0) / heard.length;
  return mean <= 3 ? 'short' : mean >= 14 ? 'long' : undefined;
};

let turn = 0;
const lastSaid = new Map<string, number>();
/** Says it the way that was said longest ago; among ways never said, any of them. */
export function says(what: Says, f: Fill = {}, any: () => number = Math.random): string {
  const all: readonly string[] = (manner === 'stiff' && STIFF[what]) || [
    ...LINES[what],
    ...((manner === 'close' && CLOSE[what]) || []),
  ];
  const p = pace();
  // short with someone short, chattier with someone chatty: the half of the wordings that fits, never fewer than two
  const byLength = [...all].sort((a, b) => a.length - b.length);
  const half = Math.max(2, Math.ceil(all.length / 2));
  const lines = p === 'short' ? byLength.slice(0, half) : p === 'long' ? byLength.slice(-half) : all;
  const age = (l: string) => lastSaid.get(l) ?? 0;
  const oldest = Math.min(...lines.map(age));
  const free = lines.filter((l) => age(l) === oldest);
  const line = free[Math.floor(any() * free.length)] ?? lines[0]!;
  lastSaid.set(line, ++turn);
  return fill(line, f);
}
