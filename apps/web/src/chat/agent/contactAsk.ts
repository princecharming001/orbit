/**
 * Reads "I haven't talked to", "I've reached out to", "who never replied to me" in a search sentence (plan 48 §3), by
 * rules: the phrase becomes a filter and is cut out of the sentence, so nothing after it (the model that reads the
 * rest, the outside providers, a profile criterion) ever sees it. Only the student can be the one talking: "founders
 * who haven't talked to investors" and "investors Sam has talked to" set nothing.
 */
import type { ContactFilter } from '@orbit/core';
import type { RelationshipSpec } from '@orbit/core/search';

export interface ContactAsk {
  /** the filter, as the search engine takes it */
  rel: Pick<RelationshipSpec, 'contact' | 'quietForDays' | 'talkedWithinDays'>;
  /** the sentence without the phrase */
  rest: string;
}

const HAVENT = String.raw`(?:have\s?n[o']?t|haven[';’]?t|have['’]?nt|havnt|hvnt|haven\s?t|have\s+not|has\s?n['’]?t)`;
const DIDNT = String.raw`(?:did\s?n['’]?t|did\s+not|didnt)`;
const ADV = String.raw`(?:\s+(?:really|actually|ever|yet|even|still|already|previously|personally|properly|once|also|just))*`;
const TALK = String.raw`(?:(?:talk(?:ed)?|spoke(?:n)?|speak|chat(?:ted)?|convers(?:ed)?|connected)\s+(?:to|with|2)|(?:had|have|done|gotten?|hopped on)\s+(?:a|an|any)\s+(?:\w+\s+)?(?:call|chat|conversation|coffee|meeting)s?\s+with|(?:met|meet|sat down)(?:\s+(?:up\s+)?with)?)`;
const WRITE = String.raw`(?:(?:reach(?:ed)?\s+out|wrote|written|write|gotten in touch|got in touch|get in touch)(?:\s+(?:to|with))?|(?:cold[- ]?)?(?:contact|messag|email|e-mail|text|ping|approach|dm|dm'|pitch)(?:e?d|e)?|hit\s+up)(?:\s+to)?`;
const UNIT = '(?:day|week|month|year)s?';
const COUNT = String.raw`(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|a\s+few|few|a\s+couple(?:\s+of)?|couple(?:\s+of)?|several|\d{1,3})`;
/** how long ago or since when, after the verb */
const SPAN = String.raw`(?:(?:in|for|over|within|during)\s+(?:(?:over|more\s+than|at\s+least|about|the\s+(?:last|past)|like)\s+)*(?:${COUNT}\s+)?${UNIT}|(?:in|for)\s+(?:a|quite\s+a)\s+(?:long\s+)?(?:while|time)|in\s+(?:ages|forever)|recently|lately|(?:this|last|past)\s+(?:week|month|year)|today|yesterday|since\s+(?:\d{4}|jan\w*|feb\w*|mar\w*|apr\w*|may|june?|july?|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*))(?!\w)`;
/** words that only stress the phrase, cut out with it */
const TAIL = String.raw`(?:\s+(?:yet|before|ever|already|at\s+all|in\s+person|personally|directly|on\s+linkedin|by\s+email|over\s+email|myself))*`;
/** what may follow: the end, a comma, or the rest of the description, never someone the student talks about */
const END = String.raw`(?=\s*(?:$|[,.;:?!)]|(?:at|in|from|who|that|whose|and|but|or|on|for|about|near|around|based|working|with|so|because|out|of|through|via|if|when|before|after|by)\b))`;
/** "that I", "who I", "but I", ", and I" before the phrase goes with it */
const LEAD = String.raw`(?:(?:,\s*|\s+|^)(?:but|and|that|who|whom|which|yet)\b)*`;
const ME = String.raw`(?:\bi|\bwe)`;
const HAVE = String.raw`(?:\s+have|\s*['’]?ve|\s+had|\s*['’]d)`;

const re = (s: string) => new RegExp(s, 'i');
/** "I haven't", "I've never", "I never", "I didn't", "I have yet to", "haven't I" */
const NOT_ME = String.raw`(?:${ME}${ADV}\s+(?:${HAVENT}|${DIDNT}|never)|${ME}${HAVE}${ADV}\s+(?:never|not|yet\s+to)|(?:${HAVENT}|${DIDNT})\s+(?:i|we)|\bhave\s+(?:i|we)\s+(?:not|never)|\bdid\s+(?:i|we)\s+(?:not|never))${ADV}\s+`;
/** the same with the "I" left out: only when nobody else is the subject and nothing follows */
const NOT_BARE = String.raw`(?:${HAVENT}|never|not(?:\s+yet)?)${ADV}\s+`;
const DID_ME = String.raw`(?:${ME}(?:${HAVE})?${ADV}|\b(?:have|did)\s+(?:i|we)${ADV})\s+`;
const NO_REPLY = [
  String.raw`(?:never|${HAVENT}|${DIDNT}|not)${ADV}\s+(?:repl(?:y|ied)|respond(?:ed)?|answer(?:ed)?|(?:get|got|gotten|hear|wrote|write|written)\s+back)(?:\s+to)?\s+(?:me|my\s+(?:\w+\s+)?(?:e-?mail|message|note|dm|request|text)s?)\b`,
  String.raw`(?:ghosted|ignored|(?:left|leave)\s+me\s+on\s+read|ghosting|ignoring)(?:\s+(?:me|my\s+(?:e-?mail|message|note|dm)s?))?\b`,
  String.raw`${NOT_ME}heard\s+back\s+from`,
  String.raw`${NOT_BARE}heard\s+back\s+from${END}`,
  String.raw`${ME}(?:\s+am|\s*['’]?m)\s+(?:still\s+)?waiting\s+(?:on|for|to\s+hear\s+back\s+from)(?:\s+a\s+(?:reply|response|answer)\s+from)?${END}`,
];

interface Shape {
  re: RegExp;
  kind: ContactFilter;
}
const SHAPES: Shape[] = [
  ...NO_REPLY.map((s) => ({
    re: re(`${LEAD}\\s*(?:\\bhave\\s+)?\\b${s.replace(/^\\b/, '')}${TAIL}`),
    kind: 'no_reply' as const,
  })),
  { re: re(`${LEAD}\\s*${NOT_ME}${TALK}`), kind: 'not_talked' },
  { re: re(`${LEAD}\\s*${NOT_ME}${WRITE}`), kind: 'not_contacted' },
  { re: re(`${LEAD}\\s*${DID_ME}${TALK}`), kind: 'talked' },
  { re: re(`${LEAD}\\s*${DID_ME}${WRITE}`), kind: 'contacted' },
  { re: re(`${LEAD}\\s*\\b${NOT_BARE}${TALK}`), kind: 'not_talked' },
  { re: re(`${LEAD}\\s*\\b(?:${NOT_BARE}${WRITE}|uncontacted)`), kind: 'not_contacted' },
];
const AFTER = re(`^${TAIL}(?:(?:\\s+(but\\s+not))?\\s+(${SPAN}))?${TAIL}${END}`);
/** a base verb after "I" is a habit or a plan ("people I meet", "I write to"), not something that happened */
const BASE_AFTER_I =
  /\b(?:i|we)\s+(?:\w+\s+)?(?:talk|speak|chat|meet|write|reach|contact|message|email|text|ping|approach|dm|pitch|have)\b(?!ed)/i;

const N: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  couple: 2,
  few: 3,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  several: 4,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};
Object.setPrototypeOf(N, null);
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY = 86_400_000;

/** Days in a time span: for "haven't" how long it has been quiet, for "have" how far back it reaches. */
function daysOf(span: string, now: Date, quiet: boolean): number {
  const s = span.toLowerCase();
  if (/^since\b/.test(s)) {
    const y = /\d{4}/.exec(s)?.[0];
    // "haven't talked to since 2024": the last time was in 2024, so nothing after it
    if (y)
      return Math.max(1, Math.floor((now.getTime() - Date.UTC(Number(y) + (quiet ? 1 : 0), 0, 1)) / DAY));
    const m = MONTHS.findIndex((x) => s.slice(6).trim().startsWith(x));
    const year = m > now.getUTCMonth() ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
    return Math.max(1, Math.floor((now.getTime() - Date.UTC(year, m, 1)) / DAY));
  }
  if (/^today/.test(s)) return 1;
  if (/^yesterday/.test(s)) return 2;
  const unit = /(day|week|month|year)s?$/.exec(s)?.[1];
  // recently, lately, in a while, in ages
  if (!unit) return 90;
  if (/^(?:this|past)\b/.test(s)) return UNIT_DAYS[unit]!;
  if (/^last\b/.test(s)) return UNIT_DAYS[unit]! * (quiet ? 1 : 2);
  const n = /\d+/.exec(s)?.[0];
  if (n) return Number(n) * UNIT_DAYS[unit]!;
  const word = s
    .split(/\s+/)
    .reverse()
    .find((w) => N[w] !== undefined);
  return (word ? N[word]! : 1) * UNIT_DAYS[unit]!;
}

/** "remove the ones", "except people", "but not anyone" before "I've talked to": the ones to leave out. */
const LEAVE_OUT =
  /(?:^|,|\s)\s*(?:(?:please\s+)?(?:remove|exclude|excluding|leave\s+out|leaving\s+out|filter\s+out|take\s+out|get\s+rid\s+of|hide|drop|skip|ignore)|without|except(?:\s+for)?|minus|besides|other\s+than|but\s+not|and\s+not|not)\s+(?:(?:all|any)\s+)?(?:(?:the|of\s+the|those)\s+)?(?:ones?|people|persons?|anyone|anybody|everyone|everybody|those|folks|who)?\s*$/i;

/** Whoever does the talking in a bare "haven't talked to": the student, unless the sentence gives it to them. */
const OTHERS = /\b(?:who|that|they|he|she|people|which)\s*(?:have|has|had|'ve)?\s*$/i;

function readOne(text: string, now: Date): ContactAsk | undefined {
  let best: { at: number; end: number; ask: ContactAsk['rel'] } | undefined;
  for (const { re: shape, kind } of SHAPES) {
    const m = shape.exec(text);
    if (!m) continue;
    const said = m[0];
    const bare = !/\b(?:i|we|me|my)\b|\b(?:i|we)['’]?(?:ve|m)\b|uncontacted|ghost|ignor/i.test(said);
    // "founders who haven't talked to investors": they are the ones who have not
    if (bare && (/^\s*,?\s*(?:who|that|which|whom)\b/i.test(said) || OTHERS.test(text.slice(0, m.index))))
      continue;
    if (kind === 'talked' || kind === 'contacted') {
      if (
        BASE_AFTER_I.test(said) &&
        !/\b(?:have|ve|did)\b/i.test(said.replace(/\bhave\s+(?:a|an|any)\b/i, ''))
      )
        continue;
      // "have I talked to Priya" is about one person: only a list is a search
      if (
        /\b(?:have|did)\s+(?:i|we)\b/i.test(said) &&
        !/\b(?:who|whom|which|people|anyone|everyone)\b/i.test(text)
      ) {
        if (!/^\s+(?:any|anyone|anybody)\b/i.test(text.slice(m.index + said.length))) continue;
      }
    }
    // "We met at the Hartwell club fair" tells Orbit something; it asks for nobody
    if (
      (kind === 'talked' || kind === 'contacted') &&
      !text.slice(0, m.index).trim() &&
      /^\s*(?:i|we)\b/i.test(said)
    )
      continue;
    let after = AFTER.exec(text.slice(m.index + said.length));
    // "have I talked to any investors": the people come after it
    if (
      !after &&
      /\b(?:have|did|haven\S*)\s+(?:i|we)\b/i.test(said) &&
      /^\s+(?:any|anyone|anybody)\b/i.test(text.slice(m.index + said.length))
    )
      after = [''] as unknown as RegExpExecArray;
    if (!after && kind !== 'no_reply') continue;
    if (best && best.at <= m.index) continue;
    const span = after?.[2];
    const not = kind === 'not_talked' || kind === 'not_contacted';
    const ask: ContactAsk['rel'] = !span
      ? { contact: kind }
      : not
        ? { quietForDays: daysOf(span, now, true) }
        : after?.[1]
          ? { contact: kind, quietForDays: daysOf(span, now, true) }
          : kind === 'talked'
            ? { talkedWithinDays: daysOf(span, now, false) }
            : { contact: kind, talkedWithinDays: daysOf(span, now, false) };
    best = { at: m.index, end: m.index + said.length + (after?.[0].length ?? 0), ask };
  }
  if (!best) return undefined;
  const had =
    best.ask.contact === 'talked' || best.ask.contact === 'contacted' || !!best.ask.talkedWithinDays;
  const out = had ? LEAVE_OUT.exec(text.slice(0, best.at)) : undefined;
  if (out)
    best = {
      at: out.index,
      end: best.end,
      ask: best.ask.talkedWithinDays
        ? { quietForDays: best.ask.talkedWithinDays }
        : { contact: best.ask.contact === 'talked' ? 'not_talked' : 'not_contacted' },
    };
  // "who haven't I talked to at Stripe" still asks who
  const who = /^\s*(who|which|whom)\b/i.exec(text.slice(best.at, best.end));
  const kept = who && !text.slice(0, best.at).trim() ? who[1]! : text.slice(0, best.at);
  const rest = `${kept} ${text.slice(best.end)}`
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.?!])/g, '$1')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .replace(/(?:,|\s)+(?:but|and|that|who|whom|which)$/i, '')
    .trim();
  return { rel: best.ask, rest };
}

/** The contact words of a sentence and the sentence without them; undefined when it has none. */
export function contactIn(text: string, now: Date = new Date()): ContactAsk | undefined {
  const plain = text
    .replace(/[‘’`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  const first = readOne(plain, now);
  if (!first) return undefined;
  const second = readOne(first.rest, now);
  if (!second) return first;
  // "investors I've emailed but haven't talked to", "I messaged and never heard back from": no reply yet
  const pair = [first.rel.contact, second.rel.contact];
  if (pair.includes('contacted') && (pair.includes('not_talked') || pair.includes('no_reply')))
    return { rel: { ...first.rel, contact: 'no_reply' }, rest: second.rest };
  // "people I've talked to but haven't talked to in a year"
  if (first.rel.contact === 'talked' && second.rel.quietForDays)
    return { rel: { ...first.rel, ...second.rel }, rest: second.rest };
  // two that do not add up: the first is used, and neither is left in the sentence
  return { rel: first.rel, rest: second.rest };
}

/** The sentence speaks of the student's own contact with people: what a model's reading of it is held to. */
export const CONTACT_SAID =
  /\b(?:i|we|me|my)\b[^.?!]*\b(?:talk|spoke|speak|chat|met|meet|reach|contact|messag|e-?mail|wrote|written|repl|respond|answer|heard|touch|know yet|new to me)/i;
