/**
 * What is said to Orbi about Orbi: a kind word, a mean one, how it should behave, and what it is keeping count of.
 * Only when that is all that was said; anything longer is a request and goes to the assistant.
 */
import type { Manner } from '../../engine/orbiFeelings';

export type ToOrbi =
  | { kind: 'thanks' | 'sorry' | 'rude' | 'down' }
  | { kind: 'goal' | 'today' | 'left' | 'whyFailed' }
  | { kind: 'week' | 'stop' | 'start' }
  | { kind: 'manner'; manner?: Manner };

const TO = '(?:,? (?:orbi|orbit|dude|bro|man))?';
const whole = (s: string) => new RegExp(`^(?:${s})${TO}$`, 'i');
const RUDE = whole(
  "(?:you(?:'re| are)?|ur|u|orbi(?:'s| is)?) (?:so |really |such |kinda |just |fucking |a |an )*(?:suck|dumb|stupid|useless|annoying|trash|garbage|worthless|terrible|the worst|idiot|moron|bad at this)|shut (?:up|the fuck up)|stfu|fuck (?:you|off)|i hate you|go away,? (?:idiot|stupid)|nobody (?:likes|asked) you",
);
const SORRY = whole(
  "(?:i(?:'m| am) |im |my )?(?:so |really )?(?:sorry|apologies|bad)(?: (?:about|for) (?:that|earlier|before|being (?:rude|mean)))?|my bad|i (?:apologi[sz]e|didn'?t mean (?:that|it))",
);
const KIND = whole(
  "(?:i )?(?:love|like) (?:you|u|this)|(?:you(?:'re| are)|ur) (?:so |really |the |pretty |such a |a )*(?:best|great|awesome|amazing|cute|helpful|good|sweet|cool|legend|goat|funny)|good (?:job|bot|boy|work)|nice (?:job|work|one)|well done",
);
const DOWN = whole(
  "(?:ugh,? )?(?:i(?:'m| am)?|im) (?:just |so |really |such |a |an |too )*(?:suck(?: at (?:this|networking))?|dumb|stupid|awkward|failure|idiot|bad at (?:this|networking)|terrible at (?:this|networking)|not good enough|loser)|nobody (?:wants to talk to me|will (?:ever )?(?:reply|answer|write back)(?: to me)?)",
);

export function toOrbi(text: string): ToOrbi | undefined {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[?.!, ]+$/, '');
  if (DOWN.test(t)) return { kind: 'down' };
  if (RUDE.test(t)) return { kind: 'rude' };
  if (SORRY.test(t)) return { kind: 'sorry' };
  if (KIND.test(t)) return { kind: 'thanks' };
  if (
    /^(?:can (?:i|we) |i (?:want to|wanna) |let'?s |let me )?(?:change|edit|update|redo|reset|set|pick) (?:my |a |the |our )?(?:daily |new )?goals?$/.test(
      t,
    )
  )
    return { kind: 'goal' };
  if (
    /^(?:what(?:'s| is) my (?:daily )?goal|how am i doing(?: today)?|how(?:'s| is) (?:my|today'?s) goal(?: going)?|am i done(?: (?:for )?today)?|what(?:'s| is) left(?: (?:for )?today)?)$/.test(
      t,
    )
  )
    return { kind: 'today' };
  if (
    /^(?:yo |hey )?how many (?:linkedin )?(?:messages |linkedins? |invites )?(?:do i (?:have|got)|have i got|can i (?:still )?send|are|i got) ?(?:left|today|left today)?$/.test(
      t,
    )
  )
    return { kind: 'left' };
  if (
    /^(?:yo |hey |wait )?why (?:didn'?t|did ?n'?t|hasn'?t) (?:that|it|my message|the message|that one)(?: (?:send|sent|go (?:out|through)))?$/.test(
      t,
    )
  )
    return { kind: 'whyFailed' };
  if (
    /^(?:pause|snooze|leave me alone|stop|quiet|skip)(?: (?:the )?(?:nudges?|nudging(?: me)?|reminders?))? (?:for )?(?:a|this|the) week$/.test(
      t,
    )
  )
    return { kind: 'week' };
  if (
    /^(?:stop|no more|turn off|quit)(?: the| your)? (?:nudg(?:es?|ing)(?: me)?|reminders?|reminding me|peeking)$/.test(
      t,
    )
  )
    return { kind: 'stop' };
  if (
    /^(?:start|turn on|resume)(?: the| your)? (?:nudg(?:es?|ing)(?: me)?|reminders?|reminding me)(?: again)?$|^(?:you can )?nudge me(?: again)?$/.test(
      t,
    )
  )
    return { kind: 'start' };
  if (
    /^(?:(?:be|act) (?:more )?(?:calm|calmer|chill|quieter)|calm down|chill(?: out)?|tone it down)$/.test(t)
  )
    return { kind: 'manner', manner: 'calm' };
  if (
    /^(?:just (?:be (?:a |the )?helper|help)|no personality|(?:stop|drop) the (?:personality|act|slang)|be (?:serious|normal|professional))$/.test(
      t,
    )
  )
    return { kind: 'manner', manner: 'plain' };
  if (
    /^(?:be yourself(?: again)?|(?:full|normal) personality|bring back (?:the|your) personality|be fun(?: again)?)$/.test(
      t,
    )
  )
    return { kind: 'manner', manner: 'full' };
  if (/^(?:change (?:your|orbi'?s) personality|how should you act|personality)$/.test(t))
    return { kind: 'manner' };
  return undefined;
}
