/**
 * Requests that name a place and something to do there: "go to the map and search for her", "find Maya in people",
 * "look up Stripe". Read here, without the assistant, so it happens on the page in front of the student and at once.
 * Anything this is not sure of is left alone, for the assistant.
 */
import type { Person } from '@orbit/core';
import { editDistance, parseMapQuery } from '../../engine/mapSearch';
import { matchRank, searchTerms } from '../../engine/search';
import type { PaletteAction } from '../commandActions';

// ---- who "her" is ---------------------------------------------------------------------------------------

/** What follows "her" when it is the person and not something of hers ("search for her and", never "her email"). */
const AFTER_WHOM =
  /^(?:[^a-z0-9]|$|(?:and|or|on|in|at|to|a|an|the|about|for|from|now|please|again|up|with|by|via|that|this|there|here|if|when|asking|saying|then|too|as|through|who|what|where|why|how|today|tomorrow|tonight|next|back|over|off|first|later|soon|before|after|some|something|because|so|but|is|was)\b)/i;

/** Names that are words too: "Will she reply", "Mark her as replied". Only with a last name, or not first, is it someone. */
const ALSO_WORDS = new Set(
  'will mark may grant chase hunter grace rose art bill drew pat sue rob frank faith hope joy dawn summer sky case page dean chance max miles price penny rich ray june april august guy an so'.split(
    ' ',
  ),
);
/** Someone named here who may not be in Orbit at all: "a note to sarah and ask her", "tell sam to call him". */
const TO_SOMEONE =
  /\b(?:(?:write|message|note|email|text|dm|draft|talk|speak|introduce|introduction|intro|reach out|follow up|reply|thank you)\s+(?:(?:to|with)\s+)|(?:^|\b(?:to|and|then|please|you|just|lets|let's)\s+|[,;.]\s*)(?:message|email|text|dm|call|ask|tell|thank|ping|meet|remind)\s+)(?!(?:her|him|them|me|us|you|it|to|the|a|an|my|our|this|that|these|those|for|about|and|or|if|when|what|who|how|why|everyone|someone|anyone|people|again|now|back|today|tomorrow|later|first|soon|next|with|on|in|at|up|as)\b)(\p{L}[\p{L}'-]+)/iu;
const PRONOUN = /\b(?:she|he|her|hers|him|his|them)\b/i;

/**
 * The words with "her", "him", "she's" and the like said as the person's name. As they were whenever someone else is
 * named or may be: a message to the wrong person is far worse than being asked who.
 */
export function named(text: string, who: Person | undefined, people: readonly Person[]): string {
  if (!who) return text;
  const name = who.displayName;
  // "write to Maya about her": two people, and which one is meant takes the whole talk to know
  if (firstsIn(text, people).some((p) => p.id !== who.id)) return text;
  const to = TO_SOMEONE.exec(text)?.[1]?.toLowerCase();
  if (to && !name.toLowerCase().split(/\s+/).includes(to) && PRONOUN.test(text)) return text;
  // someone Orbit does not know, by a whole name: "Sarah Kim said she can talk"
  const whole = /(?<!\p{L})\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+/u.exec(text)?.[0].toLowerCase();
  if (whole && whole !== name.toLowerCase()) return text;
  let done = false;
  const one = (word: string) => {
    done = true;
    return word;
  };
  const out = text
    .replace(/\b(?:this|that|the same) (?:person|guy|girl|woman|man)(['’]s)?/gi, (_, s) =>
      one(name + (s ?? '')),
    )
    .replace(/\b(she|he)(['’]s)?\b/gi, (_, _p, s) => one(name + (s ? ' is' : '')))
    .replace(/\b(his|hers)\b/gi, () => one(`${name}'s`))
    .replace(/\b(her|him)\b(?=\s*(.*))/gi, (m, p: string, rest: string) =>
      one(p.toLowerCase() === 'him' || AFTER_WHOM.test(rest) ? name : `${name}'s`),
    );
  if (done) return out;
  // "they" and "them" are as often several people: only after a word that can only mean one
  return out.replace(
    /\b(search(?: for)?|look(?: up| for)?|find|open|show(?: me)?|write(?: to)?|message|email|text|call|move|about|to|with|for) them\b/i,
    (_, v: string) => `${v} ${name}`,
  );
}

/** Everyone a request could be naming: whole names first; a first name counts for each person who has it. */
function firstsIn(text: string, people: readonly Person[]): Person[] {
  const words = text
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^\p{L}\p{N}' -]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const low = ` ${words.join(' ')} `;
  // a capital inside the sentence says a name; the first word has one anyway
  const caps = new Set((text.match(/(?<=\S\s+)\p{Lu}\p{Ll}+/gu) ?? []).map((w) => w.toLowerCase()));
  const had = new Set(words);
  const whole: Person[] = [];
  const first: Person[] = [];
  for (const p of people) {
    const n = p.displayName.toLowerCase().trim();
    if (!n) continue;
    if (n.includes(' ') && low.includes(` ${n} `)) whole.push(p);
    const f = n.split(/\s+/)[0]!;
    if (f.length > 1 && had.has(f) && (!ALSO_WORDS.has(f) || caps.has(f))) first.push(p);
  }
  // "Maya Chen" is not also the other Maya
  const said = new Set(whole.map((p) => p.displayName.toLowerCase().split(/\s+/)[0]));
  return [...whole, ...first.filter((p) => !said.has(p.displayName.toLowerCase().split(/\s+/)[0]))];
}

/** The one person a request names: by their whole name, or by a first name only one person has. */
export function mentioned(text: string, people: readonly Person[]): Person | undefined {
  const all = firstsIn(text, people);
  return all.length === 1 ? all[0] : undefined;
}

// ---- where ----------------------------------------------------------------------------------------------

/** What else a page is called. */
const ALSO: Record<string, string[]> = { '/people': ['pipeline', 'contacts'], '/map': ['network map'] };
const PAGE = /^\/[a-z]+$/;

/** The app's own pages by the names a student uses: what is on their address, in the side bar, and beside it. */
function pagesByName(actions: readonly PaletteAction[]): Map<string, PaletteAction> {
  const out = new Map<string, PaletteAction>();
  for (const a of actions) {
    if (!a.to || !PAGE.test(a.to)) continue;
    const label = a.label
      .replace(/^(?:go to|open the|open)\s+/i, '')
      .toLowerCase()
      .split(/\s+/)[0]!;
    for (const n of [a.to.slice(1), label, ...(ALSO[a.to] ?? [])]) if (!out.has(n)) out.set(n, a);
  }
  return out;
}

const SEARCH = String.raw`search(?: up)?(?: for)?|look(?: up| for)|find(?: me)?|locate|type(?: in)?|enter`;
const SHOW = String.raw`pull up|bring up|show(?: me)?|see|where(?:'s| is)|open(?: up)?`;
/** Words at the front of a second thing to do ("go to the map and ..."). */
const DOES =
  /^(?:search|find|look|locate|show|open|go|take|tell|write|draft|email|message|text|send|move|filter|turn|press|click|pick|add|set|mark|remind|schedule|type|enter|circle|point|give|make|change|switch|check|see|read|summari[sz]e|explain|pull|bring|zoom|what|who|how|when|where|is|are|does|do|can|just|only)\b/i;
/** "... and show me the search": what a search does anyway. */
const TAIL =
  /[,\s]+(?:(?:and|then|to|so)\s+)*(?:show|let me see|see|display|bring up|pull up|open)(?:\s+(?:me|it|her|him|them|that|this|the|its|in|on|there|search|results?|person|one|up|screen))*$/i;

/** "searh", "serach", "seach": the word a request starts with, as it was meant. */
function meantVerb(text: string): string {
  return text.replace(/^[a-z]{5,7}\b/i, (w) => {
    const l = w.toLowerCase();
    if (l === 'search') return w;
    const swapped = [...l].sort().join('') === 'acehrs';
    return swapped || (editDistance(l, 'search', 1) <= 1 && l[0] === 's') ? 'search' : w;
  });
}
const tidy = (s: string) =>
  s
    .replace(/^["'“”‘’\s]+|["'“”‘’?.!,\s]+$/g, '')
    .replace(/^(?:for|up|me)\s+/i, '')
    .replace(
      /^(?:the )?(?:(?:best|warmest|quickest|shortest) )?(?:route|path|way|ways in|way in|intro|introduction)s? (?:in)?to\s+/i,
      '',
    )
    .replace(
      /^(?:some ?one|any ?one|people|every ?one|every ?body)(?: (?:who|that) (?:is|are|works?))? (?:at|in)\s+/i,
      '',
    )
    .trim();
/** Not someone or something to look for: a question, or a word that stands for something. */
const NOT_WORDS =
  /^(?:for|up|who|what|how|when|why|which|if|whether|where|it|that|this|them|they|her|him|she|he|something|someone|anyone|people|everyone|stuff|things?|search|results?)$|^(?:who|what|how|when|why|which|if|whether)\b/i;
/** Something on a page, not someone in it. */
const A_CONTROL =
  /\b(?:button|filters?|tab|toggle|switch|settings?|menu|link|icon|box|field|bar|section|page|options?)$/i;

export interface SearchAsk {
  words: string;
  /** where to look; none for the page that is up */
  page?: PaletteAction;
  /** the words were asked for with "show" or "open", which could mean something else than a search */
  loose?: boolean;
}
export interface Asked {
  search?: SearchAsk;
  /** first this page, then the rest */
  after?: { page: PaletteAction; rest: string };
}

const GO =
  /^(?:take me|bring me|get me|go|jump|fly|switch|navigate|open(?: up)?|pull up|show(?: me)?|head|hop)?(?:\s+(?:back\s+|over\s+)?to)?\s*(.+)$/i;

export function readSearch(
  text: string,
  { actions, people = [] }: { actions: readonly PaletteAction[]; people?: readonly Person[] },
): Asked | undefined {
  let t = meantVerb(text.trim().replace(/\s+/g, ' ')).replace(
    /\blook (?!up\b|for\b|at\b)(.+?) up\b/i,
    'look up $1',
  );
  if (t.length > 160) return undefined;
  const pages = pagesByName(actions);
  const names = [...pages.keys()].sort((a, b) => b.length - a.length).join('|');
  const PLACE = String.raw`(?:my |the |our )?(?:orbit )?(${names})(?:'s)?(?: (?:page|screen|tab|view|section))?(?: search(?: (?:bar|box))?)?`;
  const re = (s: string) => new RegExp(`^${s}$`, 'i');
  const at = (name: string | undefined) => (name ? pages.get(name.toLowerCase()) : undefined);
  const look = (raw: string, page?: PaletteAction, loose?: boolean): Asked | undefined => {
    const words = tidy(raw);
    if (!words || NOT_WORDS.test(words) || words.length > 80) return undefined;
    if (page?.to === '/') return undefined;
    // "show me the filters on the map", "open Priya on the map": a thing on the page, or someone in it
    if (
      page &&
      (A_CONTROL.test(words) ||
        (loose && !known(words, people) && !(page.to === '/map' && parseMapQuery(words))))
    )
      return { after: { page, rest: `show me ${words}` } };
    return { search: { words, ...(page ? { page } : {}), ...(loose ? { loose } : {}) } };
  };

  // "go to the map and search for her", "map, then look up Stripe", "on the map, find Maya"
  const two =
    /^(.+?)(?:\s*[,;.]\s*(?:and\s+)?(?:then\s+)?|\s+and\s+(?:then\s+)?|\s+then\s+|\s+to\s+(?=(?:search|find|look)\b))(.+)$/i.exec(
      t,
    );
  if (two) {
    const first = GO.exec(two[1]!.replace(/^(?:on|in)\s+/i, ''))?.[1];
    const page = at(first && re(PLACE).exec(first)?.[1]);
    const rest = meantVerb(two[2]!.replace(/^(?:(?:please|just|only|also)\s+)+/i, ''));
    if (page && DOES.test(rest)) {
      const inner = rest.replace(TAIL, '');
      const s = new RegExp(`^(?:${SEARCH})\\s+(.+)$`, 'i').exec(inner);
      const v = !s && new RegExp(`^(?:${SHOW})\\s+(.+)$`, 'i').exec(inner);
      // more to do after the search: page first, then all of it
      const more = s && split(s[1]!);
      const named2 = readSearch(rest, { actions, people });
      if (named2?.search?.page) return named2;
      if (!more) {
        const got = s
          ? look(s[1]!, page)
          : v && !/^open/i.test(inner) && look(v[1]!, page, true)?.search
            ? look(v[1]!, page)
            : undefined;
        if (got) return got;
      }
      return { after: { page, rest } };
    }
  }

  t = t.replace(TAIL, '');
  // more than one thing to do and the first is no page: the assistant's
  if (split(t)) return undefined;
  const inPlace = re(`(?:search|look|check)(?: in| on| through| across)? ${PLACE}(?: for|:) (.+)`).exec(t);
  if (inPlace) return look(inPlace[2]!, at(inPlace[1]));
  const strict = re(`(?:${SEARCH})\\s+(.+?),? (?:on|in|using|from|with|through) ${PLACE}`).exec(t);
  if (strict) return look(strict[1]!, at(strict[2]));
  const lead = re(`(?:on|in) ${PLACE},? (?:${SEARCH})\\s+(.+)`).exec(t);
  if (lead) return look(lead[2]!, at(lead[1]));
  const loose = re(`(?:${SHOW})\\s+(.+?),? (?:on|in) ${PLACE}`).exec(t);
  if (loose) return look(loose[1]!, at(loose[2]), true);
  // "elena cohen on the map": no verb, so only for someone they have
  const just = re(`(.+?),? (?:on|in) ${PLACE}`).exec(t);
  if (just && at(just[2])?.to !== '/' && someone(tidy(just[1]!), people)) return look(just[1]!, at(just[2]));
  const bare = re('(?:search(?: up)?(?: for)?|look up)\\s+(.+)').exec(t);
  // "search for my drafts" is the page itself
  if (bare && !re(PLACE).test(bare[1]!)) return look(bare[1]!);
  return undefined;
}

/** Whether there is a second thing to do in it ("Maya and write to her"), and not just an "and" ("Ernst and Young"). */
function split(t: string): boolean {
  const m = /(?:\s*[,;]\s*(?:and\s+)?(?:then\s+)?|\s+and\s+(?:then\s+)?|\s+then\s+)(.+)$/i.exec(t);
  return !!m && DOES.test(m[1]!);
}

/** Someone, or a company, the student has by these words. */
export function known(words: string, people: readonly Person[]): boolean {
  const terms = searchTerms(words);
  if (!terms.length) return false;
  const said = terms.join(' ');
  return people.some(
    (p) => (matchRank(p, terms) ?? 9) <= 2 || (p.currentOrganizationRaw ?? '').toLowerCase().trim() === said,
  );
}

/**
 * Who a search is for: the one person it can only mean, or how many it could. `near` is a guess, for a name nobody has
 * that is a letter or two off one somebody does: said back as a question, never taken as the answer.
 */
export function whoFor(
  words: string,
  people: readonly Person[],
): { one?: Person; many: number; near?: Person } {
  const terms = searchTerms(words);
  if (!terms.length) return { many: 0 };
  const said = terms.join(' ');
  const hits = people.filter((p) => p.isHuman && !p.hiddenAt && (matchRank(p, terms) ?? 9) <= 2);
  const same = hits.filter((p) => p.displayName.toLowerCase() === said);
  if (same.length === 1) return { one: same[0], many: 1 };
  if (hits.length) return { ...(hits.length === 1 ? { one: hits[0] } : {}), many: hits.length };
  // "elna cohen": one letter out, and only one person it could be. Whole names only: a first name is too short to guess
  if (terms.length < 2 || said.length < 7) return { many: 0 };
  let least = 2;
  let close: Person[] = [];
  for (const p of people) {
    if (!p.isHuman || p.hiddenAt) continue;
    const off = editDistance(said, p.displayName.toLowerCase(), least);
    if (off > least) continue;
    close = off < least ? [p] : [...close, p];
    least = off;
  }
  return close.length === 1 ? { near: close[0], many: 0 } : { many: 0 };
}
const someone = (words: string, people: readonly Person[]) => {
  const { one, near } = whoFor(words, people);
  return !!one || !!near;
};
