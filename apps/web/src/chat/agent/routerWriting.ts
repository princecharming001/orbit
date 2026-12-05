import type { MessageKind } from '@orbit/core';
import type { MatchablePerson } from './people-match';
import { type RouterContext, type RouterIntent, routeUtterance } from './router';
import { companyIn, usableCompany } from './routerAsks';
import { NOTHING_TO_CONFIRM } from './routerFollowUp';
import { mentioned, whenFrom } from './routerMore';

/**
 * The writing half of the no-key router: thank-yous, reminders, a message to a group ("everyone I met this week",
 * "all 4 at Jane Street"), a chat to set up ("schedule coffee with Dan"), a message on one channel, and the words
 * of the buttons the chat offers, so a label typed gives the answer the button gives. It also stops a pasted wall of
 * text from being read as a command. `routeWriting` returns undefined when the message is none of these.
 */
export interface WritingKit {
  viaTool: (tool: string, input: Record<string, unknown>, lead?: string, what?: string) => RouterIntent;
  person: (name: string) => { person?: MatchablePerson; candidates: MatchablePerson[] };
  nobody: (name: string) => RouterIntent;
  ambiguous: (name: string, candidates: MatchablePerson[]) => RouterIntent;
  findKind: (text: string) => MessageKind | undefined;
  has: (tool: string) => boolean;
  /** the one line on what unlocks the AI ("Turn the AI on in Settings, under Integrations.") */
  keyLine: string;
}

/** a group message goes to at most this many people at once (create_drafts writes up to 10; the card folds them) */
const GROUP_MAX = 10;
const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };

const firstOf = (name: string) => name.split(' ')[0] ?? name;
const listOf = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** a message too long to be a command: a pasted job post, an email, a paragraph of notes */
export function looksPasted(raw: string): boolean {
  const words = raw.trim().split(/\s+/).length;
  const lines = raw.split('\n').filter((l) => l.trim()).length;
  // two sentences or more with some length to them is a paragraph, not a command
  return words >= 45 || lines >= 4 || raw.length >= 420 || (words >= 20 && /[.!?]\s+[A-Z]/.test(raw));
}

const DAY_WORDS =
  '(?:today|tonight|tomorrow|next week|next month|this week|end of (?:the )?week|(?:on |by |next |this )?(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|in (?:a|an|one|two|three|four|five|six|\\d+) (?:day|week)s?|(?:on |by )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:st|nd|rd|th)?|(?:on |by )?\\d{1,2}\\/\\d{1,2})';
const WHEN_AT = new RegExp(`\\b${DAY_WORDS}\\b`, 'i');

/** "follow up with Daniel on Monday" into the task and the day as said */
function splitWhen(text: string): { task: string; when?: string } {
  const m = WHEN_AT.exec(text);
  if (!m) return { task: text.trim() };
  const task = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`
    .replace(/\s+(?:on|by|for|at|until|before)\s*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[,.]+$/, '')
    .trim();
  return { task, when: m[0].trim() };
}

const WRITE_VERB = '(?:draft|write|compose|prepare|send|make|start|do|message|email|dm)';

export function routeWriting(
  raw: string,
  /** the message as typed: "thank you note to Ethan" loses its "thank you" in `text`, which is chatter there */
  original: string,
  text: string,
  lower: string,
  ctx: RouterContext,
  kit: WritingKit,
): RouterIntent | undefined {
  const { has, viaTool } = kit;
  const now = ctx.now ?? new Date();
  const clean = lower.replace(/[.!?]+$/, '').trim();
  const said = original
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim();

  // ---- pasted text: never a guess at who it is about ----
  if (
    looksPasted(raw) &&
    !/^(?:add )?(?:a )?note\b|^remember\b|^save (?:this |it )?(?:as )?(?:a )?note\b/i.test(text.trim())
  )
    return {
      kind: 'refuse',
      text: `That is a long message, and Orbit's simple rules only read short commands: they would guess who it is about. ${kit.keyLine} Or start it with "note:" and I will save it as a note.`,
      href: ctx.settingsHref,
    };

  // ---- "yes do it" with nothing proposed, "no, the other one" with nothing to switch: one plain line ----
  if (
    // a bare "yes" or "ok" stays small talk (an answer to the greeting); only "do it" and its kin need something pending
    /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?),? )?(?:please )?(?:do it|do that|go ahead|go for it|let'?s do (?:it|that)|yes do it)$/.test(
      clean,
    )
  )
    return NOTHING_TO_CONFIRM;
  if (/^(?:no|nope|nah),? (?:the )?other (?:one|person)(?: please)?$|^the other one(?: please)?$/.test(clean))
    return (ctx.thread?.list?.length ?? 0) > 1
      ? { kind: 'text', text: 'Which one? Tap a name in the list above, or say their full name.' }
      : { kind: 'text', text: 'There is nothing to switch yet. Say who you mean, like: write to {name}.' };

  // ---- the AI is off: "turn on the AI" goes to its setting, with a button ----
  if (
    /^(?:please |can you |could you |how do i |how can i |i want to |i'?d like to |let'?s )?(?:turn|switch|enable|activate|set up|start) (?:on |up )?(?:the |your |orbit'?s )?(?:ai|claude|smart mode|the model)(?: on| up)?(?: please)?$/.test(
      clean,
    ) &&
    has('open_page')
  )
    return viaTool(
      'open_page',
      { page: 'settings', setting: 'claude' },
      'The AI turns on in Settings, under Integrations. Add your key there.',
      'open the AI setting',
    );

  // ---- changes to a draft on screen: the rules can shorten it, but only the AI rewrites, so say that once ----
  {
    const draftShown = !!(ctx.thread?.drafts?.length || ctx.thread?.lastKind === 'draft');
    // "add a note about Dan: he likes climbing" and "note: ..." are always a note, whatever card is open: an edit of the
    // draft needs its own verb (make, rewrite, shorten, add a line)
    const isNote =
      /^(?:please |can you |could you |also )?(?:(?:add|save|take|write|make|log|jot(?: down)?|leave)\s+)?(?:a |an |this )?(?:quick )?note\b/i.test(
        clean,
      );
    if (draftShown && !isNote) {
      const rewrite =
        /^(?:(?:can|could|would) you )?(?:please )?(?:make (?:it|this|that|the (?:draft|message|email|note)) |sound |rewrite it |reword it |rephrase it )?(?:a (?:bit|little|lot) |much |way |slightly )?(?:warmer|friendlier|punchier|funnier|simpler|softer|stronger|longer|more (?:casual|direct|formal|personal|polite|professional|confident|enthusiastic|friendly|warm|specific|upbeat|natural|human|detailed)|less (?:formal|stiff|salesy|wordy|robotic|pushy|corporate|generic))(?: please)?$|^(?:rewrite|reword|rephrase|redo|polish|improve) (?:it|this|that|the (?:draft|message|email))(?: please)?$|^(?:add|include|mention|put in|throw in) (?:a line|a sentence|something|a bit) (?:about|on|for|that) .+$|^(?:add|mention|include) (?:my |our )?(?!resume\b|cv\b).{3,60}? (?:to|in) (?:it|the (?:draft|message|email))$/.test(
          clean,
        );
      if (rewrite && has('open_page'))
        return viaTool(
          'open_page',
          { page: 'settings', setting: 'claude' },
          'Rewriting a message needs the AI, which is off in this copy of Orbit. You can edit the text in the card yourself, or turn the AI on.',
          'open the AI setting',
        );
      if (
        /^(?:please |can you |could you )?(?:add|attach|include|put|use)(?: in)? (?:my |the |a )?(?:resume|cv)(?: (?:to|on|in|with) (?:it|this|that|the (?:draft|message|email)))?(?: please)?$/.test(
          clean,
        )
      )
        return {
          kind: 'text',
          text: 'Press Attach resume under the message in the card, and your saved resume goes with it. If none is saved yet, it asks for the file.',
        };
    }
  }

  // ---- good news about a company: "I got an interview at Stripe" marks it interviewing and says what comes next ----
  {
    const m =
      /^i (?:just )?(?:got|have|landed|booked|scored|received)(?: an?)?(?: (?:first[- ]round|second[- ]round|final[- ]round|final|phone|video|superday|onsite|on-site))? interview(?:s)? (?:at|with|for)\s+(.+?)[.!]*$/i.exec(
        text.trim(),
      );
    if (m && has('manage_target_company')) {
      const company = m[1]!.trim();
      const set = routeUtterance(`I am interviewing at ${company}`, { ...ctx, thread: undefined });
      if (set.kind === 'tool' && set.input.action === 'add')
        // not a target yet: it is added first (and says so, with Undo on the card), then marked, then who they know
        return {
          ...set,
          lead: `Congrats, that's big. ${company} was not on your targets, so I added it.`,
          andThen: [`I am interviewing at ${company}`, `Who do I know at ${company}`],
        };
      if (set.kind === 'tool')
        return {
          ...set,
          lead: `Congrats, that's big. ${company} is marked as interviewing. Next, see who you know there.`,
          andThen: [`Who do I know at ${company}`],
        };
    }
  }

  // ---- a reminder: "remind me to follow up with Daniel on Monday" ----
  {
    const m = /^(?:please |can you |could you )?remind me\b[\s,:]*(?:to |about |that |of )?(.*)$/i.exec(
      text.trim(),
    );
    // "remind me about this in 3 days" points at the card on screen: that is a snooze, which the card rules below handle
    const aboutThis =
      m &&
      /^(?:this|it|that|this one|that one|this card|that card|them|him|her)$/i.test(
        splitWhen((m[1] ?? '').replace(/[.!?]+$/, '').trim()).task,
      );
    if (m && !aboutThis) {
      const rest = (m[1] ?? '').replace(/[.!?]+$/, '').trim();
      const { task, when } = splitWhen(rest);
      if (!task)
        return {
          kind: 'text',
          text: 'What should I remind you about, and when? Say it like: remind me to follow up with {name} on Monday.',
        };
      if (!when)
        return {
          kind: 'text',
          text: `When should I remind you? Say a day, like: remind me to ${task.replace(/^to\s+/i, '')} on Monday.`,
        };
      if (!has('add_reminder'))
        return {
          kind: 'text',
          text: "Reminders aren't set up in this copy of Orbit yet. Snooze the person's card in Today and it comes back on the day.",
        };
      const who = mentioned(task, ctx.people);
      return viaTool(
        'add_reminder',
        { text: task, ...(who.person ? { personId: who.person.id } : {}), when },
        undefined,
        'set a reminder',
      );
    }
  }

  // ---- a chat the student says they have: "I have a chat with Priya" ----
  {
    const m =
      /^i (?:have|got|just booked|booked|scheduled|am meeting|'m meeting|set up|set) (?:a |an )?(?:(?:coffee )?chat|call|coffee|meeting|catch-?up|zoom)(?: with| for)?\s*(.*)$/i.exec(
        clean,
      );
    if (m?.[1]) {
      const { task: name } = splitWhen(m[1]);
      const r = kit.person(name.replace(/^(?:with )/i, ''));
      const when = whenFrom(text, now);
      if (r.person && when?.at && !when.dayOnly && has('schedule_chat'))
        return viaTool(
          'schedule_chat',
          { personId: r.person.id, startAt: when.at.toISOString() },
          undefined,
          'set the chat time',
        );
      if (r.person)
        return {
          kind: 'text',
          text: `When is the chat with ${firstOf(r.person.displayName)}? Say a day and time, like: my chat with ${firstOf(r.person.displayName)} is Thursday at 2pm.`,
        };
      if (r.candidates.length) return kit.ambiguous(name, r.candidates);
    }
  }

  // ---- thank-yous: "write a thank you after my call", "who should I thank", "thank you note to Ethan" ----
  {
    const owed = ctx.owedThanks ?? [];
    const asksWho =
      /^(?:who (?:should|do|shall|can) i (?:thank|send (?:a )?thank-?you)(?: to)?|who (?:do i|should i|needs?|is owed) (?:owe|need to thank|a thank-?you)|who needs a thank-?you|who (?:am i )?(?:still )?owe[sd]? (?:a )?thank-?you|who is waiting for a thank-?you)$/.test(
        said,
      ) || /^who (?:do i|should i|i should|i need to) (?:thank|owe a thank)/.test(said);
    const generic =
      new RegExp(
        `^(?:please |can you |could you |help me |i need to |i want to |i should |let'?s )?(?:${WRITE_VERB} )?(?:me )?(?:a |an |my |the |some )?thank[- ]?yous?(?: (?:note|message|email|text|dm|msg))?(?: (?:after|for|from|following|about) (?:my |the |our |that |this |today'?s |yesterday'?s )?(?:call|chat|meeting|coffee(?: chat)?|conversation|talk|interview|session|time))?$`,
      ).test(said) && /\bthank/.test(said);
    if (
      asksWho ||
      (generic &&
        !/^thank you$/.test(said) &&
        (/\b(write|draft|send|make|compose|prepare|need|want|should|help|do)\b/.test(said) ||
          /^a thank/.test(said) ||
          /^thank[- ]?you (?:note|message|email|after|for)\b/.test(said) ||
          /^draft a thank/.test(said)))
    ) {
      const pick = owed.find((o) => o.personId === ctx.thread?.focus?.id) ?? owed[0];
      if (!pick)
        return {
          kind: 'text',
          text: 'Nobody is waiting on a thank-you from you right now. Say who to thank, like: thank {name}.',
        };
      const others = owed.filter((o) => o.personId !== pick.personId).map((o) => firstOf(o.name));
      const lead = others.length
        ? `${firstOf(pick.name)} first. ${listOf(others)} ${others.length === 1 ? 'is' : 'are'} waiting for a thank-you too.`
        : `Here is your thank-you to ${firstOf(pick.name)}.`;
      return viaTool(
        'create_draft',
        { personId: pick.personId, kind: 'thank_you' },
        lead,
        'write a thank-you',
      );
    }
    // "thank you note to Ethan", "thank you to Lena", "a thank-you for Maya", "write Priya a thank you"
    // the name keeps the case it was typed in, so "I could not find anyone called "Zed"" says Zed
    const typedCase = original
      .replace(/\s+/g, ' ')
      .replace(/[.!?]+$/, '')
      .trim();
    // "thank you for your help" is small talk, not a note to "your help"
    const smallTalk = /^thank[- ]?yous?(?: so much| very much| a lot)? for\b/i.test(typedCase);
    // "write Priya a thank you": the name is a name, never "a scheduling note rather than"
    const indirect =
      /^(?:write|draft|send|make|compose) (.+?) (?:a |an )thank[- ]?you(?: (?:note|message|email))?(?: (?:for|after|about) .+)?$/i.exec(
        typedCase,
      );
    const to = smallTalk
      ? null
      : (/^(?:please |can you |could you )?(?:(?:write|draft|send|make|compose|prepare|do) )?(?:a |an |my |the )?thank[- ]?yous?(?: (?:note|message|email|text|dm|msg))?(?: (?:to|for))\s+(.+)$/i.exec(
          typedCase,
        ) ??
        (indirect &&
        indirect[1]!.split(/\s+/).length <= 3 &&
        !/^(?:a|an|the|my|some)\b|\b(?:rather|than|instead|note|message|email|text)\b/i.test(indirect[1]!)
          ? indirect
          : null));
    // the bare "thank you Priya" only counts when Priya is someone: "thank you so much" and "thank you Orbi" are small talk
    const bare = to || smallTalk ? null : /^thank[- ]?yous? (?!for\b)(.+)$/i.exec(typedCase);
    if (to || bare) {
      const name = (to ?? bare)![1]!.replace(/\s+(?:after|for|from|following)\s+.+$/i, '').trim();
      const r = kit.person(name);
      // "send the thank you to Priya" with that draft already written sends it (the draft rules below), never a second draft
      if (
        r.person &&
        /^(?:please |can you |could you )?send\b/.test(said) &&
        (ctx.drafts ?? []).some((d) => d.personId === r.person!.id && d.status !== 'handed_off')
      )
        return undefined;
      if (r.person)
        return viaTool(
          'create_draft',
          { personId: r.person.id, kind: 'thank_you' },
          undefined,
          'write a thank-you',
        );
      if (r.candidates.length) return kit.ambiguous(name, r.candidates);
      if (
        to &&
        name &&
        !/^(?:you|me|them|him|her|everyone|all)$/i.test(name) &&
        !/^(?:your|my|our|the|that|this|it|so)\b/i.test(name)
      )
        return kit.nobody(name);
    }
  }

  // ---- one channel: "linkedin message to Mateo", "email to Priya" ----
  {
    const m =
      /^(?:(?:write|draft|send|make|compose) )?(?:a |an )?(linkedin|email|gmail|dm)\s*(?:message|msg|dm|note|email)?\s+(?:to|for)\s+(.+)$/i.exec(
        text.trim(),
      );
    // "a LinkedIn message to each of: A and B" is a group: the several-people route drafts it, channel and all
    if (m && has('create_draft') && !/^(?:each of|all of)\b/i.test(m[2]!)) {
      const r = kit.person(m[2]!);
      const channel = /linkedin|dm/i.test(m[1]!) ? 'linkedin' : 'email';
      if (r.person)
        return viaTool('create_draft', { personId: r.person.id, channel }, undefined, 'start a draft');
      if (r.candidates.length) return kit.ambiguous(m[2]!, r.candidates);
      return kit.nobody(m[2]!);
    }
  }

  // ---- the buttons' own words: "Report back to Lena", "Propose times to Hannah" ----
  {
    const back = /^report back (?:to|with) (.+)$/i.exec(clean);
    if (back && has('create_draft')) {
      const r = kit.person(back[1]!);
      if (r.person)
        return viaTool(
          'create_draft',
          { personId: r.person.id, kind: 'report_back' },
          undefined,
          'write a report back',
        );
      if (r.candidates.length) return kit.ambiguous(back[1]!, r.candidates);
      return kit.nobody(back[1]!);
    }
    if (/^where (?:do )?my chats stand$|^where are my chats(?: at)?$/.test(clean) && has('list_pipeline'))
      return viaTool('list_pipeline', {}, undefined, 'show the pipeline');
    if (/^add a note from a chat$/.test(clean) && has('open_page'))
      return viaTool('open_page', { page: 'add_note' }, undefined, 'open the note page');
  }

  // ---- a chat to set up: "schedule coffee with Dan", "propose times to Hannah" ----
  {
    const m =
      /^(?:please |can you |could you |help me )?(?:schedule|set up|setup|arrange|book|plan|organi[sz]e|line up|find a time for|get)\s+(?:a |an |some )?(?:(?:quick|short|virtual|zoom|video)\s+)?(?:coffee(?: chat)?|chat|call|meeting|catch-?up|time)\s+(?:with|for)\s+(.+)$/i.exec(
        text.trim(),
      ) ??
      /^(?:please |can you |could you )?(?:propose|suggest|offer|send)\s+(?:(?:some|a few|two|three) )?(?:meeting |chat |coffee )?(?:times?|slots?|a time)\s+(?:to|for|with)\s+(.+)$/i.exec(
        text.trim(),
      ) ??
      /^(?:ask|invite)\s+(.+?)\s+(?:for a (?:time|chat|call|coffee)|to (?:a )?(?:coffee|chat|call|meet))$/i.exec(
        text.trim(),
      );
    if (m) {
      const { task: name } = splitWhen(m[1]!.replace(/[.!?]+$/, ''));
      const r = kit.person(name);
      const when = whenFrom(text, now);
      if (r.person && when?.at && !when.dayOnly && has('schedule_chat'))
        return viaTool(
          'schedule_chat',
          { personId: r.person.id, startAt: when.at.toISOString() },
          undefined,
          'set the chat time',
        );
      // no lead of its own: what the message is depends on where the chat stands (a time for someone who wrote back,
      // a follow-up for someone who has not), so the tool says it
      if (r.person && has('create_draft'))
        return viaTool(
          'create_draft',
          { personId: r.person.id, kind: 'schedule' },
          undefined,
          'propose times',
        );
      if (r.candidates.length) return kit.ambiguous(name, r.candidates);
      return kit.nobody(name);
    }
  }

  // ---- a message to a group: "all 4 at Jane Street", "everyone I met this week", "all my follow-ups" ----
  {
    const start = new RegExp(
      `^(?:please |can you |could you )?(?:${WRITE_VERB}|follow up with|follow-up with|follow up to|bump|nudge|ping|thank|reply to|answer|check in with|congratulate)\\b`,
      'i',
    );
    if (start.test(clean) && has('create_drafts')) {
      const kindWord = clean
        .replace(start, '')
        .replace(/^(?:an? |the |my )/, '')
        .split(/\b(?:to|for|with)\b/)[0]!
        .replace(/\b(?:messages?|notes?|emails?|dms?|drafts?)\b/g, '')
        .trim();
      const asked = kindWord ? kit.findKind(kindWord) : undefined;
      const lead = /^thank/.test(clean)
        ? ('thank_you' as const)
        : /^reply|^answer/.test(clean)
          ? ('reply' as const)
          : undefined;
      const kind = asked && asked !== 'outreach' ? asked : lead;
      const send = (
        people: { personId: string; name: string }[],
        what: string,
        none: string,
        kindOverride?: MessageKind,
      ): RouterIntent => {
        if (!people.length) return { kind: 'text', text: none };
        const use = people.slice(0, GROUP_MAX);
        const k = kindOverride ?? kind;
        const said =
          people.length > use.length
            ? `${what}: ${people.length} people. Writing to the first ${use.length}.`
            : undefined;
        if (use.length === 1)
          return viaTool(
            'create_draft',
            { personId: use[0]!.personId, ...(k ? { kind: k } : {}) },
            `${what}: only ${firstOf(use[0]!.name)}.`,
            'start a draft',
          );
        return viaTool(
          'create_drafts',
          { personIds: use.map((p) => p.personId), ...(k ? { kind: k } : {}) },
          said,
          'draft several messages',
        );
      };
      // the people met lately
      if (
        /\b(?:everyone|everybody|all (?:the )?people|the people|anyone|each person)\b.*\b(?:i|we) (?:met|talked to|spoke (?:to|with)|chatted with|saw|had (?:a )?(?:chat|call|coffee) with)\b/.test(
          clean,
        )
      )
        // a chat that took place is followed by its thank-you, whatever the word ("follow up", "check in", "reply"):
        // the one already waiting is reopened, and nobody is written a note about a time or a reply that is not true
        return send(
          ctx.metThisWeek ?? [],
          'Met this week',
          'You have not had a chat this week, so there is nobody to follow up with yet.',
          kind && ['thank_you', 'referral_ask', 'congratulate', 'intro_request', 'report_back'].includes(kind)
            ? kind
            : 'thank_you',
        );
      // the follow-ups waiting
      if (
        /\b(?:all|every|each)(?: of)? (?:my |the )?follow[- ]?ups?\b|\beveryone i (?:need|have|should|ought) to follow up with\b|\beveryone who needs? a follow[- ]?up\b/.test(
          clean,
        ) ||
        // "everyone who went quiet", "everyone who hasn't replied", "all my pending chats", "everyone I emailed last
        // week": the chats waiting on an answer
        /\b(?:everyone|everybody|all(?: of)?(?: the)? (?:people|ones|chats)?|anyone)\s*(?:who|that)?\s*(?:went quiet|has gone quiet|have gone quiet|(?:has|have)n'?t (?:replied|responded|answered|written back|gotten back)|(?:did|does|do)n'?t (?:reply|respond|answer)|never (?:replied|responded|answered|wrote back)|ghosted me)\b|\b(?:all|every|each)(?: of)? (?:my |the )?(?:pending|open|quiet|unanswered) (?:chats|conversations|threads|emails|messages|outreach)\b|\beveryone (?:i|we) (?:emailed|messaged|wrote to|reached out to)\b/.test(
          clean,
        )
      )
        return send(ctx.followUps ?? [], 'Follow-ups waiting', 'No follow-ups are waiting right now.');
      // the replies owed
      if (
        /\b(?:everyone|everybody|all (?:the )?people|anyone) (?:i owe|who(?:'s| is| are) waiting (?:on|for) me|waiting (?:on|for) me|who (?:wrote|replied|messaged|emailed) (?:to )?me)\b|\beveryone i owe (?:a )?(?:reply|response|answer)\b|\ball (?:my )?(?:unanswered|waiting) (?:replies|messages)\b/.test(
          clean,
        )
      )
        return send(
          (ctx.replyWaiting ?? []).map((r) => ({ personId: r.personId, name: r.name })),
          'Replies you owe',
          'Nobody is waiting on a reply from you right now.',
          'reply',
        );
      // everyone at a company: "all 4 at jane street", "the top 3 at notion"
      const at =
        /\b(?:to |for )?(all|everyone|everybody|each|the top|the first|every one)(?: of them)?\s*(\d+|two|three|four|five)?\s*(?:people |ones |of them |contacts )?(?:at|from|in|who work at|working at)\s+(.+)$/.exec(
          clean,
        );
      if (at && !/\b(?:i|we) (?:met|know)\b/.test(clean)) {
        const typed = at[3]!.replace(/[.!?]+$/, '').trim();
        if (usableCompany(typed)) {
          const company = companyIn(typed, ctx.companies) ?? typed;
          const c = company.toLowerCase();
          const here = ctx.people
            .filter((p) => p.isHuman && !p.hiddenAt && !p.coldPitch)
            .filter((p) => {
              const org = (p.currentOrganizationRaw ?? '').toLowerCase();
              return org === c || org.startsWith(`${c} `) || org.startsWith(`${c},`);
            })
            .sort((a, b) => b.strength - a.strength);
          const name =
            ctx.companies.find((x) => x.toLowerCase() === c) ?? here[0]?.currentOrganizationRaw ?? typed;
          if (!here.length)
            return {
              kind: 'text',
              text: `I don't know anyone at ${name} yet. Try: who do I know at ${name}.`,
            };
          const n = at[2] ? Number(at[2]) || NUMBER_WORDS[at[2]!] || here.length : here.length;
          const count = /^(?:the top|the first)$/.test(at[1]!) ? n : Math.min(n, here.length);
          return send(
            here.slice(0, count).map((p) => ({ personId: p.id, name: p.displayName })),
            `At ${name}`,
            '',
          );
        }
      }
      // "email someone": who it goes to is the one thing missing
      if (
        /^(?:email|message|write to|text|dm|contact|reach out to) (?:someone|somebody|anyone|a person)[?.]*$/.test(
          clean,
        )
      )
        return {
          kind: 'text',
          text: 'Who should it go to? Say a name, like: email Maya. Or say: who should I meet.',
        };
      // "message all my targets": targets are companies, so say which group to write to
      if (/\b(?:all |each of |every one of )?my (?:targets?|target (?:list|companies))\b/.test(clean)) {
        const names = (ctx.targets ?? [])
          .filter((t) => !t.closed)
          .map((t) => t.name)
          .slice(0, 3);
        return {
          kind: 'text',
          text: names.length
            ? `Your targets are companies (${names.join(', ')}). Say: write to everyone at ${names[0]}, or: who should I meet.`
            : 'You have no target companies yet. Say: who should I meet, and I will pick people to write to.',
        };
      }
      // "email these 10 people" with no list on screen
      if (
        /\b(?:these|those)\s+(?:\d+|two|three|four|five|six|seven|eight|nine|ten)?\s*(?:people|contacts|ones|folks)\b/.test(
          clean,
        )
      )
        return {
          kind: 'text',
          text: 'Which people? Ask for a list first, like: who do I know at Stripe. Then say: write to all of them.',
        };
    }
  }

  return undefined;
}
