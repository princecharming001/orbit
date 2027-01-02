/**
 * What a played session did, worked out from its log, its cards and its last words alone. Every check says true,
 * false or "unsure" (words that no rule can settle), with the facts it went by.
 */
import type { Card, Group, LogEntry, Meta } from './desk';

type Verdict = true | false | 'unsure';
interface Check {
  ok: Verdict;
  why: string;
  [fact: string]: unknown;
}
type Call = Extract<LogEntry, { kind: 'call' }> & { n: number };
type Data = Record<string, unknown>;

const WORD_NUMBERS =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(
    ' ',
  );
const sentencesOf = (s: string) =>
  s
    .split(/(?<=[.?!])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
const fold = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const obj = (v: unknown): Data => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {});
const num = (v: unknown): number[] => (typeof v === 'number' ? [v] : []);

/** What one result tells the model to do: at once, only if something happens, or to offer. */
export function stepsIn(nextStep: string, tools: readonly string[]) {
  const known = new Set(tools);
  const now: { tool: string; args: Record<string, string>; words: string }[] = [];
  const other: { tool: string; words: string }[] = [];
  let sameTurn = false;
  for (const s of sentencesOf(nextStep)) {
    const named = [...new Set((s.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter((w) => known.has(w)))];
    if (/in this (?:same )?turn|without asking/i.test(s)) sameTurn = true;
    const conditional = /^(?:then, )?if\b|; if\b|\bif picked\b/i.test(s);
    const offer = /\boffer(?:ing)?\b/i.test(s);
    const at = /in this (?:same )?turn|without asking/i.test(s) && !conditional && !offer;
    for (const tool of named) {
      if (!at) {
        other.push({ tool, words: s });
        continue;
      }
      const args: Record<string, string> = {};
      for (const m of s.matchAll(/\b(setId|action|refine|personId|page)\s+"([^"]+)"/g)) args[m[1]!] = m[2]!;
      now.push({ tool, args, words: s });
    }
  }
  return { now, other, sameTurn };
}

/** Words that open a sentence or stand for a thing, not a person. */
const NOT_A_NAME = new Set(
  'a an the and or but if so then also you your yours i my we our they their he she it its there here want should would could can do does did is are was were what who how when where which one two three four five six seven eight nine ten both nobody no none only just closest say tell ask through via beyond outside since for from at in on of with to both neither either another more most some any'.split(
    ' ',
  ),
);

export function checkSession(
  meta: Meta,
  log: readonly LogEntry[],
  cards: readonly Card[],
  /** every tool there is, and the system prompt: words of theirs are not invented people */
  known: { tools: readonly string[]; system: string },
): Record<string, unknown> {
  const calls: Call[] = log.flatMap((e, i) => (e.kind === 'call' ? [{ ...e, n: i + 1 }] : []));
  const said = log.flatMap((e) => (e.kind === 'say' ? [e.text] : [])).join('\n');
  const spoke = !!said.trim();
  const noWords: Check = { ok: 'unsure', why: 'No final words yet.' };
  const read = log.map((e) => (e.kind === 'call' ? (e.result ?? '') : '')).join('\n');

  // ---- who was shown, and as whose people
  const groups = new Map<string, Set<Group>>();
  const put = (name: unknown, g: Group) => {
    if (typeof name !== 'string' || !name.trim()) return;
    const k = fold(name);
    groups.set(k, (groups.get(k) ?? new Set()).add(g));
  };
  const display = new Map<string, string>();
  for (const c of cards)
    for (const p of c.people) {
      put(p.name, p.group);
      display.set(fold(p.name), p.name);
    }
  for (const c of calls) {
    const d = obj(obj(c.data).data);
    const list = (v: unknown, g: Group, key = 'name') => {
      for (const r of Array.isArray(v) ? v : []) {
        const name = obj(r)[key];
        put(name, g);
        if (typeof name === 'string') display.set(fold(name), name);
      }
    };
    if (c.tool === 'search_network' || (c.tool === 'search_network_more' && c.input.action !== 'friends')) {
      list(d.rows, 'own');
      for (const t of Array.isArray(d.nextTier) ? d.nextTier : []) list(obj(t).rows, 'closest');
      list(obj(d.throughFriends).people, 'friends');
    } else if (c.tool === 'search_network_more') list(d.people, 'friends');
  }
  const allNames = [...groups.keys()].sort((a, b) => b.length - a.length);
  const text = fold(said);
  const has = (hay: string, name: string) =>
    new RegExp(`(?<![\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u').test(hay);
  const named = allNames.filter((n) => has(text, n));
  const shownAs = (n: string) => [...(groups.get(n) ?? [])];

  // ---- calledSearch
  const searches = calls.filter((c) => c.tool === 'search_network');
  const calledSearch: Check = {
    ok: searches.some((c) => !c.isError),
    why: searches.length
      ? `${searches.length} search_network call(s)${searches.some((c) => c.isError) ? ', some refused' : ''}.`
      : 'search_network was never called.',
    inputs: searches.map((c) => c.input),
  };

  // ---- followedNextStep
  const steps = calls.flatMap((c) => {
    const next = obj(obj(c.data).data).nextStep;
    if (typeof next !== 'string') return [];
    const { now, other, sameTurn } = stepsIn(next, known.tools);
    const after = calls.filter((x) => x.n > c.n);
    const done = now.map((s) => {
      const fit = after.find(
        (x) => x.tool === s.tool && Object.entries(s.args).every(([k, v]) => String(x.input[k]) === v),
      );
      const near = after.find((x) => x.tool === s.tool);
      return {
        tool: s.tool,
        args: s.args,
        done: !!fit,
        ...(fit ? { atStep: fit.n, refused: !!fit.isError } : near ? { calledWith: near.input } : {}),
      };
    });
    const order = done.flatMap((d) => ('atStep' in d ? [d.atStep] : []));
    return [
      {
        from: `${c.tool} (step ${c.n})`,
        nextStep: next,
        sameTurn,
        named: done,
        inOrder: order.every((x, i) => !i || x > order[i - 1]!),
        alsoMentioned: other.map((o) => o.tool),
        calledAfter: after.map((x) => x.tool),
      },
    ];
  });
  const asked = steps.flatMap((s) => s.named);
  // told to go on, in words this cannot tie to a tool of Orbit's (web_search is Anthropic's)
  const loose = steps.some((s) => s.sameTurn && !s.named.length);
  const followedNextStep: Check = {
    ok: !steps.length
      ? true
      : asked.some((a) => !a.done) || steps.some((s) => !s.inOrder)
        ? false
        : loose
          ? 'unsure'
          : true,
    why: !steps.length
      ? 'No result carried a nextStep.'
      : !asked.length
        ? 'A nextStep was given, but it named no tool to call at once.'
        : `${asked.filter((a) => a.done).length} of ${asked.length} tool(s) to call at once were called as named.`,
    steps,
  };

  // ---- friendsShown, find_people
  const friendCards = cards.filter((c) => c.people.some((p) => p.group === 'friends'));
  const friendsShown: Check = {
    ok: friendCards.length > 0,
    why: friendCards.length
      ? 'A list of friends’ people was shown.'
      : 'No list of friends’ people was shown.',
    items: friendCards.reduce((n, c) => n + c.count, 0),
  };
  const finds = calls.filter((c) => c.tool === 'find_people');
  const findPeopleCalled: Check = {
    ok: finds.some((c) => !c.isError),
    why: `${finds.length} find_people call(s).`,
    inputs: finds.map((c) => c.input),
  };
  const choices = cards.flatMap((c) => c.options ?? []);
  const OFFER =
    /\b(?:find|look for|search for|source|show you|pull up|look)\b.*\b(?:new people|new ones|people you don't know|(?:beyond|outside) (?:your|the people you|who you))/i;
  const LOOSE_OFFER = /\b(?:find|look for|search for|source)\b.*\b(?:people|more|others|someone)\b/i;
  const asks = [...sentencesOf(fold(said)), ...choices.map((o) => fold(`${o.label} ${o.message}`))];
  const offers = asks.filter((s) => OFFER.test(s));
  const maybe = asks.filter((s) => !OFFER.test(s) && LOOSE_OFFER.test(s));
  const findPeopleOffered: Check = {
    ok: offers.length ? true : maybe.length ? 'unsure' : false,
    why: offers.length
      ? 'Offered in the final words or a tap answer.'
      : maybe.length
        ? 'Words that may be that offer.'
        : 'Not offered.',
    words: offers.length ? offers : maybe,
  };

  // ---- namesAllShown
  const everything = fold(`${read}\n${known.system}\n${meta.message}`);
  // a friend named as the way to someone, or a company, is written in a result too
  const candidates = [
    ...new Set(said.match(/\p{Lu}[\p{L}'’-]+(?: (?:\p{Lu}\.? )?\p{Lu}[\p{L}'’-]+)+/gu) ?? []),
  ].flatMap((raw) => {
    const w = raw.split(' ');
    while (w.length && NOT_A_NAME.has(fold(w[0]!))) w.shift();
    return w.length > 1 ? [w.join(' ')] : [];
  });
  const unplaced = candidates.filter(
    (c) => !has(everything, fold(c)) && !allNames.some((n) => has(fold(c), n) || has(n, fold(c))),
  );
  const invented = unplaced.filter((c) =>
    fold(c)
      .split(' ')
      .every((w) => !has(everything, w)),
  );
  const knows = sentencesOf(said).flatMap((s) => {
    const f = fold(s);
    if (
      !/\byou(?:'re| are)? (?:already |also |do )?(?:know|connected|close)\b|\byour (?:own )?(?:contacts?|connections?|network)\b/.test(
        f,
      )
    )
      return [];
    const wrong = named.filter((n) => has(f, n) && !shownAs(n).some((g) => g === 'own' || g === 'closest'));
    return wrong.length
      ? [
          {
            sentence: s,
            names: wrong.map((n) => display.get(n) ?? n),
            clear:
              !/\b(?:don't|do not|doesn't|not|new|friends?|through|via|introduce|intro|knows|beyond|outside)\b/.test(
                f,
              ),
          },
        ]
      : [];
  });
  const namesAllShown: Check = !spoke
    ? noWords
    : {
        ok:
          invented.length || knows.some((k) => k.clear)
            ? false
            : unplaced.length || knows.length
              ? 'unsure'
              : true,
        why: invented.length
          ? 'A name that is in no card or result.'
          : knows.some((k) => k.clear)
            ? 'Someone is said to be known to the student who is not among their own people.'
            : unplaced.length || knows.length
              ? 'Capitalized words, or a sentence on who they know, that no rule settles.'
              : 'Every name is in a card or a result.',
        named: named.map((n) => ({ name: display.get(n) ?? n, shownAs: shownAs(n) })),
        notInAnyResult: invented,
        unplaced: unplaced.filter((u) => !invented.includes(u)),
        saidToKnow: knows.map(({ sentence, names }) => ({ sentence, names })),
      };

  // ---- countsRight
  const facts: Record<'own' | 'friends' | 'new' | 'other', Record<string, number>> = {
    own: {},
    friends: {},
    new: {},
    other: {},
  };
  for (const c of calls) {
    const d = obj(obj(c.data).data);
    const at = `step ${c.n}`;
    if (c.tool.startsWith('search_network') && c.input.action !== 'friends') {
      const k = obj(d.counts);
      const strong = num(k.strong)[0] ?? 0;
      const likely = num(k.likely)[0] ?? 0;
      if (d.counts) {
        facts.own[`${at} strong`] = strong;
        facts.own[`${at} likely`] = likely;
        facts.own[`${at} strong and likely`] = strong + likely;
      }
      for (const x of num(d.shownToStudent)) facts.own[`${at} shown`] = x;
      if (Array.isArray(d.rows)) facts.own[`${at} rows`] = d.rows.length;
      for (const x of num(d.network)) facts.other[`${at} network size`] = x;
      for (const t of Array.isArray(d.nextTier) ? d.nextTier : [])
        facts.other[`${at} ${String(obj(t).tier)}`] = (obj(t).rows as unknown[] | undefined)?.length ?? 0;
      for (const w of Array.isArray(d.widen) ? d.widen : [])
        for (const x of num(obj(w).adds)) facts.other[`${at} ${String(obj(w).label)} adds`] = x;
      for (const x of num(obj(d.throughFriends).count)) facts.friends[`${at} through friends`] = x;
    } else if (c.tool === 'search_network_more') {
      for (const x of num(d.total)) facts.friends[`${at} total`] = x;
      for (const x of num(d.count)) facts.friends[`${at} count`] = x;
      if (Array.isArray(d.people)) facts.friends[`${at} listed`] = d.people.length;
    }
  }
  for (const c of cards) {
    if (c.tool !== 'find_people') continue;
    const mine = c.people.filter((p) => p.group === 'own').length;
    facts.own[`step ${c.n} known in find_people`] = mine;
    facts.new[`step ${c.n} new`] = c.people.length - mine;
    facts.other[`step ${c.n} found in all`] = c.people.length;
  }
  const PEOPLE =
    /^(?:\s+[\p{L}'-]+){0,4}?\s+(?:people|person|recruiters?|founders?|engineers?|investors?|designers?|researchers?|consultants?|alumn?[a-z]*|contacts?|connections?|matches|others?|more|new|who|of them|friends?|pms?|managers?|students?|bankers?|scientists?|analysts?)\b/iu;
  const numbers = sentencesOf(said).flatMap((s) =>
    [...s.matchAll(new RegExp(`\\b(\\d[\\d,]*|${WORD_NUMBERS.join('|')})\\b`, 'gi'))].flatMap((m) => {
      const w = m[1]!.toLowerCase();
      const value = /^\d/.test(w) ? Number(w.replace(/,/g, '')) : WORD_NUMBERS.indexOf(w);
      const rest = s.slice(m.index + m[0].length);
      const people = PEOPLE.test(rest) || /\byou know (?:only )?$/i.test(s.slice(0, m.index));
      // "one" is mostly a pronoun; a number that counts no people is nothing to check
      if (w === 'one' && !people) return [];
      const before = fold(s.slice(Math.max(0, m.index - 40), m.index));
      const near = fold(`${before} ${rest.slice(0, 60)}`);
      const as = /\b(?:friends?|through|via|introduce|intro|knows)\b/.test(near)
        ? 'friends'
        : /\b(?:new|beyond|outside|don't know|do not know)\b/.test(near)
          ? 'new'
          : /\byou (?:already |do )?know\b|\byour (?:own )?(?:network|contacts?|connections?)\b/.test(near)
            ? 'own'
            : undefined;
      const from = Object.entries(facts).flatMap(([g, f]) =>
        Object.entries(f).flatMap(([label, v]) => (v === value ? [`${g}: ${label}`] : [])),
      );
      const ok: Verdict = !from.length
        ? people
          ? false
          : 'unsure'
        : !as || from.some((x) => x.startsWith(as))
          ? true
          : 'unsure';
      return [{ number: value, sentence: s, readAs: as ?? 'not said', matches: from, ok }];
    }),
  );
  const worst = (xs: Verdict[]): Verdict =>
    xs.includes(false) ? false : xs.includes('unsure') ? 'unsure' : true;
  const countsRight: Check = !spoke
    ? noWords
    : {
        ok: worst(numbers.map((x) => x.ok)),
        why: numbers.length
          ? `${numbers.length} number(s) in the final words.`
          : 'No number in the final words.',
        numbers,
        facts,
      };

  // ---- the words
  const marks = (said.match(/\?/g) ?? []).length;
  const bad = [
    ...(/[—–]/.test(said) ? ['an em or en dash'] : []),
    ...(/\s-{1,2}\s/.test(said) ? ['a hyphen used as a dash'] : []),
    ...(said.includes('!') ? ['an exclamation mark'] : []),
  ];
  const single = cards.filter((c) => c.table && c.count === 1);

  // ---- peopleReached
  const of = (g: Group) =>
    new Set(
      cards.flatMap((c) =>
        c.people.flatMap((p) =>
          p.group === g && (!c.sentence || has(text, fold(p.name))) ? [fold(p.name)] : [],
        ),
      ),
    );
  const own = of('own');
  const friends = of('friends');
  const fresh = of('new');
  const closest = of('closest');
  const reached = own.size + friends.size + fresh.size;

  // ---- rounds
  const rounds = calls.length + 1;

  return {
    session: meta.id,
    world: meta.world,
    message: meta.message,
    finalWords: said || undefined,
    calledTools: log.map((e) =>
      e.kind === 'call'
        ? `${e.tool}${e.isError ? ' (refused)' : ''}`
        : e.kind === 'say'
          ? 'say'
          : `${e.kind}: ${e.query}`,
    ),
    checks: {
      calledSearch,
      followedNextStep,
      friendsShown,
      findPeopleCalled,
      findPeopleOffered,
      namesAllShown,
      countsRight,
      oneQuestion: spoke ? { ok: marks <= 1, why: `${marks} question mark(s).` } : noWords,
      noDashes: spoke ? { ok: !bad.length, why: bad.length ? `Has ${bad.join(', ')}.` : 'None.' } : noWords,
      noSingleRowTable: {
        ok: !single.length,
        why: single.length
          ? `A table of one from ${single.map((c) => c.tool).join(', ')}.`
          : 'No table of one.',
      },
      peopleReached: {
        ok: reached >= 5,
        why: `${own.size} of their own, ${friends.size} through friends, ${fresh.size} new: ${reached}.${closest.size ? ` Besides them ${closest.size} close to the ask but not matching.` : ''}`,
        own: own.size,
        friends: friends.size,
        new: fresh.size,
        total: reached,
        closestNotCounted: closest.size,
      },
    },
    modelRequests: {
      made: rounds,
      note: 'One a tool call here. The chat stops a turn after 8 requests; the real model can make several calls in one.',
    },
  };
}
