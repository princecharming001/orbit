import type { GoalKind } from '@orbit/core';
import type { MatchablePerson } from './people-match';
import type { RouterIntent } from './router';
import { organizationIn } from './routerAsks';
import { inboxAsk } from './routerInbox';

/**
 * The no-key router's phrases for the networking agent's tools (plan 16): goals, the tie score, research, finding
 * people, introductions, replies, memory, a pause and what is due. Patterns only: anything that needs an
 * id the student cannot say (a search result, a reply, a route) goes to the list that shows them.
 */
export interface NetworkHelpers {
  viaTool: (tool: string, input: Record<string, unknown>, lead?: string, what?: string) => RouterIntent;
  person: (name: string) => { person?: MatchablePerson; candidates: MatchablePerson[] };
  nobody: (name: string) => RouterIntent;
  ambiguous: (name: string, candidates: MatchablePerson[]) => RouterIntent;
  goals: { id: string; kind: GoalKind; title: string }[];
  /** routes found in this tab (account mode), for "ask Sam to introduce me to Priya" */
  paths: { id: string; firstHopName: string; targetId?: string }[];
  /** signed in to an Orbit account: "who replied" and "what's due" mean the server's lists, not the board */
  account: boolean;
  /** the companies the student has people at, for a company typed in lower case */
  companies?: readonly string[];
}

/** Words that say what a goal or a search is for. */
const KIND_WORDS: [RegExp, GoalKind][] = [
  [/\b(rais(e|ing)|fundrais\w*|investors?|vcs?|angels?|pre-?seed|seed round|series [a-c])\b/i, 'fundraising'],
  [/\b(customers?|clients?|sell(ing)?|sales|buyers?|leads?|pilots?)\b/i, 'sales'],
  [/\b(hir(e|ing)|candidates?|engineers? to hire|recruit (an?|some) )/i, 'hiring'],
  [/\b(co-?founders?)\b/i, 'cofounder'],
  [/\b(collaborat\w*|researchers?|papers?|lab|professors?|phd)\b/i, 'collaboration'],
  [/\b(mentors?|advice|advisors?|alumni)\b/i, 'advice'],
  [/\b(community|meetups?|events?|club)\b/i, 'community'],
  [/\b(intern(ship)?s?|jobs?|recruiting|offers?|full[- ]time|new grad|role)\b/i, 'recruiting'],
];

export function kindFrom(text: string): GoalKind | undefined {
  return KIND_WORDS.find(([re]) => re.test(text))?.[1];
}

const GOAL_KIND_WORD: Record<string, GoalKind> = {
  recruiting: 'recruiting',
  job: 'recruiting',
  internship: 'recruiting',
  fundraising: 'fundraising',
  fundraise: 'fundraising',
  sales: 'sales',
  hiring: 'hiring',
  advice: 'advice',
  cofounder: 'cofounder',
  'co-founder': 'cofounder',
  community: 'community',
  collaboration: 'collaboration',
  research: 'collaboration',
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "2026-12-20", "Dec 20", "december 20th": YYYY-MM-DD (this year, or next if the date has passed). */
export function dateFrom(text: string, now = new Date()): string | undefined {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return iso[0];
  const m = /\b([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b/i.exec(text);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]!.toLowerCase());
  if (month < 0) return undefined;
  const day = Number(m[2]);
  let y = now.getFullYear();
  const candidate = new Date(Date.UTC(y, month, day));
  if (candidate.getTime() < Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) y++;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${y}-${p(month + 1)}-${p(day)}`;
}

/** The search purpose behind "find me seed investors in climate". */
const FIND_WHO =
  /^(?:find|source|look for|search for) (?:me )?(?:some |a few |an? |more |new )?((?:seed |angel |climate |fintech )?(?:investors?|vcs?|angels?|customers?|clients?|candidates?|engineers? to hire|mentors?|advisors?|alumni|a co-?founder|co-?founders?|collaborators?|researchers?|professors?|faculty|pis?|labs?))\b(.*)$/i;

/** The one honest line for an ask to have Orbit send by itself: it drafts, and the student sends. */
export const NO_AUTO_SEND = 'Orbit does not send on its own. It drafts, and you send.';

/**
 * An ask for Orbit to send by itself: an autopilot mode, a level, sending bumps or replies for them, or why it did not
 * send to someone. Orbit never does; the answer is NO_AUTO_SEND.
 */
export function asksToSendOnItsOwn(lower: string): boolean {
  return (
    /\bauto[ -]?pilot\b|\bauto[ -]?send|\bautonomy\b|\btrust[ -]ladder\b|\bassist mode\b|^(?:switch|set|put) (?:me |it |everything )?(?:to |on )?assist$/.test(
      lower,
    ) ||
    /\b(?:send|answer|reply to)\b[^.?!]{0,40}\b(?:on (?:your|its) own|by (?:yourself|itself)|without (?:asking|me|my (?:ok|okay|approval|tap)))\b/.test(
      lower,
    ) ||
    /^(?:let orbit |you can )?(?:send simple replies for me|confirm (?:meeting )?times for me|answer (?:simple |my )?replies for me)$/.test(
      lower,
    ) ||
    /^(?:go back to |switch to |set )?(?:draft only|send (?:it )?after i approve)$/.test(lower) ||
    /^why (?:didn'?t|did not|haven'?t|have not) (?:you|orbit) (?:send|sent|write|written)\b/.test(lower)
  );
}

export function routeNetwork(text: string, lower: string, h: NetworkHelpers): RouterIntent | undefined {
  const goalNamed = (word: string) => {
    const kind = GOAL_KIND_WORD[word.toLowerCase()];
    return (
      h.goals.find((g) => g.kind === kind) ??
      h.goals.find((g) => g.title.toLowerCase().includes(word.toLowerCase()))
    );
  };
  const withPerson = (name: string, run: (id: string) => RouterIntent): RouterIntent => {
    const r = h.person(name);
    if (r.person) return run(r.person.id);
    if (r.candidates.length) return h.ambiguous(name, r.candidates);
    return h.nobody(name);
  };

  // ---- goals ----
  if (
    /^(?:(?:what are|show|list|see) )?(?:me )?my goals$|^goals$|^what am i working (?:toward|towards|on)$/.test(
      lower,
    )
  )
    return h.viaTool('list_goals', {}, undefined, 'list goals');
  {
    const m = text.match(/^(?:track|add|set|save)(?: a| my)? (?:new )?goal(?: of| to| for|:)? (.+)$/i);
    if (m) {
      const what = m[1]!.trim();
      const kind = kindFrom(what);
      if (!kind)
        return {
          kind: 'text',
          text: 'What kind of goal is it: recruiting, fundraising, sales, hiring, advice, a co-founder, community or research collaborators?',
        };
      return h.viaTool('set_goal', { kind, title: what.slice(0, 60) }, undefined, 'track a goal');
    }
  }
  {
    const m = lower.match(
      /^(archive|drop|delete|remove|finish|close)(?: my| the)? (\S+) goal$|^i'?m done (fundraising|hiring|recruiting)$/,
    );
    if (m) {
      const word = m[2] ?? m[3]!;
      const g = goalNamed(word);
      if (!g)
        return h.viaTool('list_goals', {}, `No ${word} goal is active. These are your goals.`, 'list goals');
      return h.viaTool('archive_goal', { goalId: g.id }, undefined, 'archive a goal');
    }
  }
  {
    const m = lower.match(/^(pause|resume|restart)(?: my| the)? (\S+) goal$/);
    if (m) {
      const g = goalNamed(m[2]!);
      if (!g)
        return h.viaTool('list_goals', {}, `No ${m[2]} goal is active. These are your goals.`, 'list goals');
      return h.viaTool(
        'update_goal',
        { goalId: g.id, status: m[1] === 'pause' ? 'paused' : 'active' },
        undefined,
        'change a goal',
      );
    }
  }

  // ---- the tie score ----
  {
    const m = text.match(
      /^(?:how close am i (?:to|with)|explain (?!my\b)(.+?)'s (?:score|closeness)|what(?:'s| is) (?!my\b)(.+?)'s (?:score|closeness)|(?:closeness|score) (?:with|for|of))\s*(.*)$/i,
    );
    const name = m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
    if (m && name)
      return withPerson(name, (id) =>
        h.viaTool('explain_score', { personId: id }, undefined, 'explain a score'),
      );
  }
  {
    const barely = text.match(/^i (?:barely|hardly|don'?t really) know (.+)$/i);
    const close = text.match(
      /^(.+?) (?:is|'s) (?:a |my )?(?:very close|close friend|best friend|good friend|close)$/i,
    );
    const rate = text.match(/^rate (.+?) (?:a |as )?([1-5])(?:\s*(?:\/|out of)\s*5)?$/i);
    const hit = barely
      ? { name: barely[1]!, closeness: 1 }
      : rate
        ? { name: rate[1]!, closeness: Number(rate[2]) }
        : close && !/^(who|what|it|that|this)$/i.test(close[1]!)
          ? { name: close[1]!, closeness: /good friend/i.test(text) ? 4 : 5 }
          : undefined;
    if (hit)
      return withPerson(hit.name, (id) =>
        h.viaTool('rate_closeness', { personId: id, closeness: hit.closeness }, undefined, 'rate closeness'),
      );
  }

  // ---- what to know before a call: their page's prep with what the research brief says (never starts research) ----
  {
    const m = text.match(
      /^(?:what should i know|what do i need to know|what has (.+?) been up to)\s*(?:before|ahead of)\s+(?:my |our |the )?(?:coffee )?(?:chat|call|meeting)(?:\s+with\s+(.+?))?\??$/i,
    );
    const who = (m?.[2] ?? m?.[1])?.trim();
    if (m && who)
      return withPerson(who, (id) =>
        h.viaTool('get_person', { personId: id, include: ['prep', 'facts'] }, undefined, 'prep for a call'),
      );
  }

  // ---- research: the chat never starts it; it says where the Deep research button is, or shows the brief ----
  if (
    /^(?:how many|how much) (?:research|researches|research briefs|briefs)\b|^what(?:'s| is| are)? (?:my |the )?(?:research|research briefs|briefs)(?: (?:i have|do i have))? (?:left|remaining)\b|^(?:can i (?:still )?research|research (?:left|allowance))\b|^how much research is left\b/i.test(
      text,
    )
  )
    return h.viaTool('research_left', {}, undefined, 'research left');
  {
    const m = text.match(
      /^(?:research|do (?:some )?research on|dig into|deep research(?: on)?)\s+(.+?)(?: before .*)?$/i,
    );
    if (m)
      return withPerson(m[1]!, (id) =>
        h.viaTool('show_research', { personId: id }, undefined, 'where research starts'),
      );
  }
  {
    const m = text.match(
      /^(?:what did you find (?:on|about)|show (?:me )?(?:the )?research on|openers for)\s+(.+)$/i,
    );
    const m2 = text.match(/^show (?:me )?(.+?)'s research$/i);
    const name = m?.[1] ?? m2?.[1];
    if (name)
      return withPerson(name, (id) => h.viaTool('get_dossier', { personId: id }, undefined, 'read research'));
  }

  // ---- finding new people ----
  {
    const m = text.match(FIND_WHO);
    if (m) {
      const kind = kindFrom(m[1]!) ?? 'advice';
      return h.viaTool(
        'find_people',
        {
          purpose: kind,
          query: text.replace(/^(?:find|source|look for|search for) (?:me )?/i, ''),
          ...(organizationIn(text, h.companies) ? { organization: organizationIn(text, h.companies) } : {}),
        },
        undefined,
        'find people',
      );
    }
  }
  // "find recruiters at Stripe", "find me 10 PMs at Figma I don't know yet": new people in a role at one company
  {
    const m = text.match(
      /^(?:find|source|look for|search for|show) (?:me )?(?:\d+ |some |a few |more |new )?((?:university |technical |campus )?recruiters?|pms?|product managers?|(?:software )?engineers?|swes?|designers?|data scientists?|analysts?|hiring managers?|interns?|people|folks)\s+(?:who work )?at\s+(.+?)(?:\s+(?:i (?:don'?t|do not) know(?: yet)?|outside my network))?[?.!]*$/i,
    );
    const org = m ? organizationIn(`at ${m[2]!}`, h.companies) : undefined;
    if (m && org && !/^people$/i.test(m[1]!))
      return h.viaTool(
        'find_people',
        { purpose: kindFrom(text) ?? 'advice', query: `${m[1]} at ${org}`, organization: org },
        undefined,
        'find people',
      );
  }
  // people to email outside LinkedIn: the web and email search, warmest first
  if (
    /\b(?:outside (?:of )?(?:my )?linkedin|(?:people|someone|anyone|who) (?:i can|can i|to|i should|should i) (?:cold[- ])?email)\b/i.test(
      text,
    )
  )
    return h.viaTool(
      'find_people',
      { purpose: kindFrom(text) ?? 'advice', query: text },
      undefined,
      'find people',
    );
  if (
    /^add (?:them(?: all)?|those|the first (?:one|two|three|few)|all of them)(?: to (?:my pipeline|people|my people|orbit))?$/.test(
      lower,
    )
  )
    return {
      kind: 'text',
      text: 'Pick who to save on Discover, under Find people: each result has a Connect or Save button.',
      href: '/discover?tab=find',
    };

  // ---- introductions ----
  {
    const m = text.match(
      /^ask (.+?) (?:for an intro(?:duction)? to|to introduce me to|to intro me to) (?!(?:someone|somebody|anyone|people|a few people|the right person)\b)(.+)$/i,
    );
    if (m) {
      const via = m[1]!.toLowerCase();
      const target = h.person(m[2]!);
      const path = h.paths.find(
        (p) =>
          p.firstHopName.toLowerCase().startsWith(via) && (!target.person || p.targetId === target.person.id),
      );
      if (path)
        return h.viaTool(
          'ask_for_intro',
          { pathId: path.id, targetPersonId: path.targetId },
          undefined,
          'ask for an intro',
        );
      // no route found in this tab: the intro request goes straight to the person who would make it
      const introducer = h.person(m[1]!);
      if (target.person && introducer.person && introducer.person.id !== target.person.id)
        return h.viaTool(
          'create_draft',
          { kind: 'intro_request', personId: introducer.person.id, targetPersonId: target.person.id },
          undefined,
          'draft an intro request',
        );
      if (target.person && introducer.candidates.length) return h.ambiguous(m[1]!, introducer.candidates);
      if (target.person)
        return h.viaTool(
          'find_routes',
          { personId: target.person.id },
          `${m[1]} is not in your people, so here are the routes to ${target.person.displayName}.`,
          'find routes',
        );
      if (target.candidates.length) return h.ambiguous(m[2]!, target.candidates);
      // neither is one of the student's people: the introducer may be a friend on Orbit (plan 29), whose ask needs
      // the note they can forward; a question back, never a guess
      if (!introducer.person && !introducer.candidates.length)
        return {
          kind: 'text',
          text: `${m[1]} is not in your people. If ${m[1]} is a friend on Orbit, write the two or three line note ${m[1]} can forward (who you are, why ${m[2]}, the ask, an out) and I will ask them; nothing goes to ${m[2]}.`,
          href: '/friends',
        };
      return h.nobody(m[2]!);
    }
  }

  // ---- friends on Orbit (plan 29 Part A) ----
  if (
    /^(?:show (?:me )?what (?:.+?) sees|what does a friend see of my (?:network|people)|preview my shares?)\??$/i.test(
      text,
    )
  )
    return h.viaTool('preview_my_shares', {}, undefined, 'preview shares');
  if (
    /^(?:who are my friends(?: on orbit)?|(?:show |list |see )?(?:me )?(?:my )?friends(?: on orbit)?|what (?:can|does) (.+?) see(?: of (?:mine|my network|my people))?|what (?:do|does) (?:my )?friends? see(?: of mine)?)\??$/i.test(
      text,
    )
  )
    // Friends works with an Orbit account: without one, the page that says how, never a link to somewhere else
    return h.account
      ? h.viaTool('list_friends', {}, undefined, 'list friends')
      : // open_page draws the link (a text answer's own link is not drawn in the thread)
        h.viaTool(
          'open_page',
          { page: 'friends' },
          'Friends needs an Orbit account. The Friends page says how it works.',
          'open Friends',
        );
  {
    const m = text.match(/^who do i know at (.+?) through (?:a )?friends?\??$/i);
    if (m) return h.viaTool('list_friends', { company: m[1]!.trim() }, undefined, 'list friends');
  }
  {
    const m = text.match(
      /^(?:invite|add|send) (?:my friend )?(\S+@\S+\.\S+)(?: to orbit| a friend request)?$|^(?:pool networks with|invite) (?:my friend )?(.+?)(?: to orbit)?$|^send (.+?) a friend request$/i,
    );
    if (m) {
      const email = m[1];
      if (email)
        return h.viaTool(
          'invite_friend',
          { email: email.replace(/[.,]$/, '') },
          undefined,
          'invite a friend',
        );
      // "invite my friend to Orbit" names nobody: ask for the address, never for "to Orbit"'s
      const who = (m[2] ?? m[3] ?? '').replace(/\s+to orbit$/i, '').trim();
      const named = !!who && !/^(?:to orbit|(?:my |a )?friends?|someone|somebody|people|them)$/i.test(who);
      return {
        kind: 'text',
        text: named
          ? `What is ${who}'s email? The invite goes there, or you can send a link from Friends.`
          : 'What is their email? The invite goes there, or you can send a link from Friends.',
        href: '/friends',
      };
    }
  }
  {
    const stop = text.match(/^stop sharing (?:my people |my network )?with (.+)$/i);
    const all = text.match(/^share everyone i know with (?:my )?friends$/i);
    const only = text.match(/^share only my (.+?) people with (?:my )?friends$/i);
    if (stop)
      return h.viaTool(
        'set_friend_sharing',
        { mode: 'none', friendName: stop[1]!.trim() },
        undefined,
        'change sharing',
      );
    if (all) return h.viaTool('set_friend_sharing', { mode: 'all' }, undefined, 'change sharing');
    if (only)
      return h.viaTool(
        'set_friend_sharing',
        {
          mode: 'companies',
          companies: only[1]!
            .split(/,| and /)
            .map((c) => c.trim())
            .filter(Boolean),
        },
        undefined,
        'change sharing',
      );
  }
  {
    const m2 = text.match(/^ask (?:my friend )?(.+?) for an intro at (.+)$/i);
    if (m2) return h.viaTool('list_friends', { company: m2[2]!.trim() }, undefined, 'list friends');
  }
  {
    const m = text.match(/^what is (.+?) asking (?:me )?for\??$/i);
    if (m)
      return h.viaTool(
        'list_friends',
        {},
        `${m[1]}'s ask is on the friends page, under the asks; forward it or say not this one there.`,
        'list friends',
      );
    const fwd = text.match(/^forward (.+?)'s (?:note|ask)(?: to (.+))?$/i);
    if (fwd)
      return h.viaTool(
        'respond_to_friend_ask',
        { action: 'forward', askerName: fwd[1]!.trim() },
        undefined,
        'answer an ask',
      );
    const no = text.match(/^i(?:'d| would) rather not forward (.+?)'s (?:note|ask)$/i);
    if (no)
      return h.viaTool(
        'respond_to_friend_ask',
        { action: 'decline', askerName: no[1]!.trim() },
        undefined,
        'answer an ask',
      );
  }

  // ---- the whole inbox: every email and LinkedIn message, not only replies to outreach ----
  // (without an account the tool says in words that reading the inbox needs one)
  {
    const ask = inboxAsk(lower);
    if (ask) return h.viaTool('list_inbox', { ...ask }, undefined, 'read your inbox');
  }

  // ---- replies and booking (account mode; without one, the older phrases keep their meaning) ----
  if (
    h.account &&
    /^(?:who (?:has )?replied(?: to me)?|any (?:new )?replies|show (?:me )?(?:my )?replies|replies|what did people say back)$/.test(
      lower,
    )
  )
    return h.viaTool('list_replies', {}, undefined, 'list replies');
  if (
    h.account &&
    /^(?:who wants to (?:meet|talk)|who is picking a time|replies (?:about|picking a) times?)$/.test(lower)
  )
    return h.viaTool('list_replies', { replyClass: 'scheduling' }, undefined, 'list replies');
  {
    const m = text.match(/^(?:answer|reply to|draft a reply to) (.+?)'s (?:reply|message|email|question)$/i);
    if (m)
      return h.viaTool(
        'list_replies',
        {},
        `Here are your replies. Tap Draft reply on ${m[1]}'s to write the answer in your voice.`,
        'list replies',
      );
  }
  if (/^book (?:it|the call|that time|a call)$/.test(lower))
    return h.viaTool(
      'list_replies',
      { replyClass: 'scheduling' },
      'Pick the time on the reply, then confirm the booking there.',
      'list replies',
    );

  // ---- nothing sends on its own (autopilot, the trust ladder and automatic replies are gone) ----
  if (asksToSendOnItsOwn(lower)) return { kind: 'text', text: NO_AUTO_SEND };
  if (/^(?:pause everything(?: orbit sends)?|stop sending)(?: until further notice| for now)?$/.test(lower))
    return h.viaTool('pause_outreach', { untilResumed: true }, undefined, 'pause outreach');
  // a question someone asked in a reply, answered in one line: Orbit drafts the reply around it for the student
  {
    const m =
      text.match(/^(?:answer|reply to|tell) ([A-Z][\w'-]+(?: [A-Z][\w'-]+)?)(?::| that| -)\s*(.+)$/i) ??
      text.match(/^tell ([A-Z][\w'-]+) ((?:i am|i'm|yes|no|not yet|we|it|my|the) .+)$/i) ??
      text.match(/^answer ([A-Z][\w'-]+)\s+(.+)$/);
    if (m && !/^(?:me|it|them|him|her)$/i.test(m[1]!))
      return h.viaTool(
        'answer_reply',
        { personName: m[1]!.trim(), answer: m[2]!.trim() },
        undefined,
        'answer the reply',
      );
  }
  if (
    /^(?:what have you learned about (?:how i write|my (?:writing|style|voice))|show (?:me )?my voice notes|what do you know about my (?:style|voice|writing))\??$/.test(
      lower,
    )
  )
    return h.viaTool('list_voice_notes', {}, undefined, 'list voice notes');
  {
    const m =
      text.match(/^(?:forget|drop) (?:the |that )?(?:voice )?note(?: about)?\s*(.*)$/i) ??
      text.match(/^forget that i (.+)$/i);
    if (m)
      return h.viaTool(
        'forget_voice_note',
        m[1]?.trim() ? { note: m[1]!.trim() } : {},
        undefined,
        'forget the note',
      );
  }

  // ---- pause and what is due ----
  {
    const m = text.match(/^pause (?:my |all )?outreach(?: until (.+))?$/i);
    if (m) {
      const until = m[1] ? dateFrom(m[1]) : undefined;
      if (!until)
        return { kind: 'text', text: 'Until when? Say a date, like "pause outreach until Dec 20".' };
      return h.viaTool('pause_outreach', { until }, undefined, 'pause outreach');
    }
    if (/^(?:resume|restart|unpause) (?:my )?outreach$/.test(lower))
      return h.viaTool('pause_outreach', {}, undefined, 'resume outreach');
  }
  if (
    h.account &&
    /^(?:what(?:'s| is) due|what follow-?ups are due|(?:show )?due follow-?ups|who should i check in with|what is orbit (?:about to|going to) send)$/.test(
      lower,
    )
  )
    return h.viaTool('list_due', {}, undefined, 'list what is due');

  // ---- memory ----
  {
    const m = text.match(/^(?:please )?remember(?: that)? (.+)$/i);
    if (m) {
      const what = m[1]!.trim();
      const kind = /\b(prefer|rather|like|love|hate|always|never|morning|evening)\b/i.test(what)
        ? 'preference'
        : /\b(can'?t|cannot|only|unavailable|busy)\b/i.test(what)
          ? 'constraint'
          : 'note';
      return h.viaTool('remember', { text: what.slice(0, 300), kind }, undefined, 'remember something');
    }
  }
  // plan 40: the student's own number, for a text when Orbit is ready ("text me at 415 555 0123", "my cell is ...")
  {
    const m = text.match(
      /^(?:(?:you can )?text me (?:at|on)|(?:here'?s |this is )?my (?:phone|cell|mobile|number|phone number|cell number)(?: number)?(?: is|:)?|(?:my )?(?:phone|cell|number):?)\s*(\+?[\d\s().-]{7,22}\d)\b(?:\s*(?:when|once|if)\b.*)?[.!]?$/i,
    );
    if (m) return h.viaTool('save_phone', { phone: m[1]!.trim() }, undefined, 'save your number');
  }
  // an earlier conversation with Orbit (plan 39): "what were we talking about", "pick up where we left off",
  // "find that list you gave me last week", "what did I ask you about Ramp before"
  {
    const earlier =
      /\b(last time|earlier chat|previous chat|last chat|other chat|past chats?|(?:the )?other day|before|last week|yesterday)\b/i;
    const general =
      /^(?:so )?(?:what (?:were|was) (?:we|i) (?:just )?(?:talking|chatting|working) (?:about|on)|where (?:did|were) we (?:leave|left) off|pick (?:(?:that|this|it|things) )?(?:back )?up(?: where we left off)?|(?:let'?s )?pick up where we left off|continue (?:from )?where we left off|what did (?:we|i) (?:cover|discuss|talk about|ask(?: you)?)(?: about)?)\b(.*)$/i;
    const g = text.match(general);
    const find = text.match(
      /^(?:find|show|get|pull up|bring back|what was|where is|where'?s) (?:me )?(?:that|the) (.+?) (?:you (?:gave|showed|sent|made|found)(?: (?:me|for me))?|we (?:talked about|looked at|discussed|made)|i asked (?:you )?(?:about|for))\b(.*)$/i,
    );
    if (g || (find && earlier.test(text))) {
      const topic = (g ? g[1]! : find![1]!)
        .replace(earlier, ' ')
        .replace(/\b(in|from|on|about|my|our|the|a|an|just|again|please|you|me|we|i|for|that|this)\b/gi, ' ')
        .replace(/[?.!,]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return h.viaTool(
        'search_chats',
        topic ? { query: topic.slice(0, 200) } : {},
        undefined,
        'earlier chats',
      );
    }
  }
  {
    const m = text.match(/^what do you remember(?: about (.+))?$/i);
    if (m) {
      const about = m[1]?.trim();
      const p = about ? h.person(about) : undefined;
      if (p?.person)
        return h.viaTool(
          'recall',
          { query: p.person.displayName, personId: p.person.id },
          undefined,
          'recall',
        );
      return h.viaTool('recall', { query: about ?? 'preferences and goals' }, undefined, 'recall');
    }
  }
  {
    // "delete what you remember about my schedule": a person is forgotten (with Approve); anything else shows what is
    // kept about it, each with its own delete
    const what = text.match(
      /^(?:delete|erase|clear|remove|forget|wipe) (?:what|everything|all) (?:you|orbit) (?:remember|know|kept|saved)s? about (.+?)[.?!]*$/i,
    );
    if (what) {
      const p = h.person(what[1]!);
      if (p.person) return h.viaTool('forget', { personId: p.person.id }, undefined, 'forget');
      return h.viaTool('recall', { query: what[1]!.replace(/^my\s+/i, '') }, undefined, 'recall');
    }
  }
  {
    const m = /\bstyle\b/i.test(text)
      ? null
      : text.match(/^forget (?:everything )?(?:about |you know about )?(.+)$/i);
    if (m && !/^(it|that|this|about it)$/i.test(m[1]!)) {
      const p = h.person(m[1]!);
      if (p.person) return h.viaTool('forget', { personId: p.person.id }, undefined, 'forget');
    }
    if (m)
      return {
        kind: 'text',
        text: 'Ask me what I remember, then say which one to forget.',
      };
  }
  return undefined;
}
