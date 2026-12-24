/**
 * The words after /email or /linkedin when they name groups ("20 seed investors in fintech, ask partners for a call
 * and everyone else for advice"): whether they do, who to look for, and who is asked what. Pure and cheap: it decides
 * whether the student's words are worth sending to be read at all (engine/outreachSplit.ts), and stands in for that
 * where there is no server.
 */

const VERB = '(?:ask|tell|invite|thank|pitch|offer|remind|show|give|send)';
/** "the rest", "everyone else": whoever no other group took. */
export const REST =
  /^(?:the\s+)?(?:rest|others?|remaining|everyone\s+else|everybody\s+else|anyone\s+else)(?:\s+of\s+them)?$/i;
const REST_IN = /\b(?:the\s+rest|the\s+others|everyone\s+else|everybody\s+else)\b/i;
const SPLIT = /\b(?:split|sort|divide)\s+(?:them|it|by|into|up|everyone|everybody|people|the\b)|\bgrouped\b/i;
/** Lower case only: "Goldman Sachs Group" is a firm. */
const GROUP = /\bgroups?\b/;
/** Where what the student wants from someone starts. */
const WANT = /\s+(?:for|to|about|if|whether|what|how|why|that|when|with)\s+/i;
/** Not people: "ask them about", "tell me". */
const NOBODY =
  /^(?:them|me|us|it|him|her|you|for|to|about|if|whether|what|how|why|that|all|everyone|everybody)$/i;

/** Someone and what they are asked. `verb` is what the student wrote before them, or the one before that. */
export interface GroupAsk {
  who: string;
  say: string;
}

/** Each "ask X for Y" in the words, with "and Z for W" after it read the same way. */
export function readAsks(text: string): GroupAsk[] {
  const out: GroupAsk[] = [];
  const first = new RegExp(`\\b${VERB}\\s+(?!them\\b)`, 'i').exec(text);
  if (!first) return out;
  let verb = '';
  const parts = text
    .slice(first.index)
    .split(/[,;\n]+\s*(?:and\s+|then\s+|but\s+)?|\.\s+|\s+(?:and|but|then)\s+/i);
  for (const part of parts) {
    const m = new RegExp(`^(?:please\\s+)?(${VERB})\\s+(.+)$`, 'i').exec(part.trim());
    if (m) verb = m[1]!.toLowerCase();
    const rest = (m ? m[2]! : part.trim()).replace(/[.!]+$/, '');
    const at = WANT.exec(rest);
    const who = (at ? rest.slice(0, at.index) : rest).replace(/^(?:the|any|all)\s+(?=\S)/i, '').trim();
    const last = out.at(-1);
    // "for a call and a referral": still what the person before is asked, not someone new
    if (!at || !who || NOBODY.test(who) || (!m && /^(?:an?|my|your|their|some)\s/i.test(who))) {
      if (last && part.trim()) last.say += ` and ${part.trim().replace(/[.!]+$/, '')}`;
      continue;
    }
    out.push({
      who: /^rest$|^others$/i.test(who) ? `the ${who}` : who,
      say: `${verb} them${rest.slice(at.index)}`,
    });
  }
  return out;
}

/** Whether the words may name groups. A plain search never does, so it costs nothing; a wrong yes costs one call. */
export function namesGroups(text: string): boolean {
  return SPLIT.test(text) || GROUP.test(text) || REST_IN.test(text) || readAsks(text).length > 1;
}

const START = new RegExp(
  `(?:^|[\\s,;:.\\u2013\\u2014-]+)(?:(?:and|then|but)\\s+)?(?:please\\s+)?(?:(?:i\\s+want\\s+to|i'd\\s+like\\s+to)\\s+)?(?:${VERB}\\s|(?:split|sort|divide|group)\\s+(?:them|it|by|into|up|everyone|everybody|people|the)\\b|grouped\\b|(?:in|into|as|with)\\s+(?:\\w+\\s+){0,2}groups?\\b|(?:the\\s+rest|the\\s+others|everyone\\s+else|everybody\\s+else)\\b)|[;:\\n]|[a-z]{4}\\.\\s`,
  'i',
);

/** Only who to look for: what the groups get is for writing, and would mislead the search. */
export function whoPart(text: string): string {
  const m = START.exec(text);
  if (!m) return text;
  const at = m.index + (/^[a-z]{4}\./i.test(m[0]) ? 4 : 0);
  const before = text.slice(0, at).trim();
  if (before) return before;
  // it starts with what they get: whoever is named is who to look for
  const named = readAsks(text)
    .map((a) => a.who)
    .filter((w) => !REST.test(w));
  return named.length ? named.join(', ') : text;
}
