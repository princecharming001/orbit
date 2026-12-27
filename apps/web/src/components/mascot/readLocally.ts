/**
 * What the mascot can do without asking the assistant: go to a page, a person or a setting, and find something on the
 * screen. Anything else is a request for the assistant, which has every tool the chat has.
 */
import type { Person } from '@orbit/core';
import { SETTINGS, type SettingSpot, settingHref } from '../../chat/settingsMap';
import { matchRank, rankPeople, searchTerms } from '../../engine/search';
import { taglineOf } from '../../engine/tagline';
import { matchActions, type PaletteAction } from '../commandActions';
import { type Look, matchName, telling } from './find';
import { readSearch } from './readSearch';

/** Hello, thanks, or what it is for: answered on the spot. */
export function smallTalk(text: string): 'hello' | 'thanks' | 'help' | undefined {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[?.!, ]+$/, '');
  if (/^(?:hi|hey|hello|yo|sup|good (?:morning|afternoon|evening))(?:,? (?:there|orbi|orbit))?$/.test(t))
    return 'hello';
  if (/^(?:thanks|thank you|thx|ty|great|perfect|nice|cool)(?:,? (?:so much|a lot|orbi|orbit))?$/.test(t))
    return 'thanks';
  if (/^(?:help|what (?:can|do) you do|what are you|who are you|how do you work)$/.test(t)) return 'help';
  return undefined;
}

export type Local =
  | { kind: 'action'; action: PaletteAction }
  | { kind: 'setting'; spot: SettingSpot }
  | { kind: 'person'; person: Person }
  /** something on the page that is up, by its words; `press`: the student asked to open it, not to be shown it */
  | { kind: 'here'; words: string; press: boolean }
  /** typed into the search of a page, in front of the student */
  | { kind: 'search'; words: string; page?: PaletteAction }
  /** a page, then something to do once it is up */
  | { kind: 'then'; page: PaletteAction; rest: string };

const POLITE =
  /^(?:(?:hey|hi|ok|okay|orbit|please|can you|could you|would you|will you|i (?:want|need|would like) (?:you )?to|help me)[,\s]+)+/i;
const GO =
  /^(?:take me|bring me|get me|go|jump|fly|switch|navigate|open(?: up)?|pull up|search for|show(?: me)?)(?:\s+(?:back\s+)?to)?\s+(.+)$/i;
const WHERE =
  /^(?:where(?:'s| is| are| do i (?:find|see|go for)| can i (?:find|see))|show me where|point (?:to|at|me to|out)|circle|highlight|find the|which (?:button|tab) (?:is|do i))\s+(.+)$/i;

const trim = (s: string) =>
  s
    .replace(/[?.!\s]+$/, '')
    .replace(/^(?:my|the|our)\s+/i, '')
    .trim();

const settingFor = (words: string): SettingSpot | undefined => {
  const wanted = telling(words).filter((w) => w !== 'setting');
  let best: SettingSpot | undefined;
  let top = 60;
  for (const s of SETTINGS) {
    const score = matchName(wanted, s.label) || (s.words.test(words) ? 70 : 0);
    if (score > top) {
      top = score;
      best = s;
    }
  }
  return best;
};

const actionFor = (actions: PaletteAction[], words: string): PaletteAction | undefined => {
  const wanted = telling(words);
  let best: PaletteAction | undefined;
  let top = 0;
  for (const a of actions) {
    const score = matchName(wanted, a.label);
    if (score > top) {
      top = score;
      best = a;
    }
  }
  return best;
};

export function readLocally(
  text: string,
  { actions, people }: { actions: PaletteAction[]; people: Person[] },
): Local | undefined {
  const asked = text.trim().replace(POLITE, '');
  const both = readSearch(asked, { actions, people });
  if (both?.after) return { kind: 'then', ...both.after };
  if (both?.search) return { kind: 'search', words: both.search.words, page: both.search.page };
  const where = WHERE.exec(asked);
  // where something is: it may be right here, so the page is asked first
  if (where) return { kind: 'here', words: trim(where[1]!), press: false };
  const go = GO.exec(asked);
  if (!go) return undefined;
  const to = trim(go[1]!);
  // "show me who went quiet" is a question, not a place
  if (/^(?:who|what|how|when|why|which|if|people (?:who|at|in|from|that)|everyone|anyone)\b/i.test(to))
    return undefined;
  const page = actionFor(actions, to);
  if (page) return { kind: 'action', action: page };
  const terms = searchTerms(to);
  const who = rankPeople(people, to, 1)[0];
  if (who && (matchRank(who, terms) ?? 9) <= 2) return { kind: 'person', person: who };
  const spot = settingFor(to);
  if (spot) return { kind: 'setting', spot };
  // words that only sit under a page ("calls", "jobs"), one or two of them: more is a sentence
  const loose = terms.length <= 2 ? matchActions(actions, to) : [];
  if (loose.length) return { kind: 'action', action: loose[0]! };
  // "open the filters": something on this page by that name
  if (telling(to).length && telling(to).length <= 4)
    return { kind: 'here', words: to, press: /^open|^switch/i.test(asked) };
  return undefined;
}

/** Where to look next when what was asked for is not on this page. */
export function elsewhere(words: string, actions: PaletteAction[]): Local | undefined {
  const spot = settingFor(words);
  if (spot) return { kind: 'setting', spot };
  const page =
    actionFor(actions, words) ?? (telling(words).length <= 2 ? matchActions(actions, words)[0] : undefined);
  return page ? { kind: 'action', action: page } : undefined;
}

export const settingLooks = (s: SettingSpot): Look[] => [
  ...(s.target ? [{ selector: s.target }] : []),
  { words: s.label },
  { title: true },
];

/** "Go to Drafts" is the button; "Drafts" is the place. */
export const placeName = (label: string) =>
  label.replace(/^(?:Go to|Open the|Open|Settings:)\s+/i, '').replace(/^./, (c) => c.toUpperCase());

export interface Match {
  id: string;
  label: string;
  sub?: string;
  person?: Person;
  go: Local;
}

/** What to offer while the student types: people, pages and settings; `sure` when the first is plainly what they mean. */
export function matchesFor(
  q: string,
  { actions, people }: { actions: PaletteAction[]; people: Person[] },
): { rows: Match[]; sure: boolean } {
  const terms = searchTerms(q);
  if (!terms.length) return { rows: [], sure: false };
  const said = terms.join(' ');
  const pages: Match[] = matchActions(actions, q)
    .slice(0, 3)
    .map((a) => ({ id: a.id, label: a.label, go: { kind: 'action', action: a } }));
  const who: Match[] = rankPeople(people, q, 4).map((p) => ({
    id: p.id,
    label: p.displayName,
    sub:
      taglineOf({ headline: p.headline }) ??
      [p.currentTitle, p.currentOrganizationRaw].filter(Boolean).join(' · '),
    person: p,
    go: { kind: 'person', person: p },
  }));
  const spots: Match[] = SETTINGS.filter((s) => {
    const hay = `${s.label} ${s.what}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  })
    .slice(0, 2)
    .map((s) => ({ id: `set-${s.id}`, label: s.label, sub: 'Settings', go: { kind: 'setting', spot: s } }));
  // a page by its own name, else someone by theirs, else a page the word is somewhere in
  const named = (p: Person | undefined) => !!p && (matchRank(p, terms) ?? 9) <= 2;
  const pageFirst =
    pages.some((p) => placeName(p.label).toLowerCase().startsWith(said)) ||
    (!named(who[0]?.person) && pages.some((p) => p.label.toLowerCase().includes(said)));
  const rows = (pageFirst ? [...pages, ...who, ...spots] : [...who, ...pages, ...spots]).slice(0, 6);
  const first = rows[0];
  const near = first?.person ? (matchRank(first.person, terms) ?? 9) <= 4 : pageFirst;
  return { rows, sure: !!first && near && said.length > 2 && terms.length <= 4 };
}

export const hrefOf = (l: Local): string | undefined =>
  l.kind === 'action'
    ? l.action.to
    : l.kind === 'setting'
      ? settingHref(l.spot)
      : l.kind === 'person'
        ? `/people/${l.person.id}`
        : undefined;
