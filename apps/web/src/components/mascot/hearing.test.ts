import { afterEach, describe, expect, it } from 'vitest';
import { toOrbi } from './hearing';
import { says, speak } from './voice';

describe('what is said to Orbi about Orbi', () => {
  const kind = (t: string) => toOrbi(t)?.kind;
  it.each([
    ['you suck', 'rude'],
    ["you're so useless", 'rude'],
    ['shut up orbi', 'rude'],
    ['sorry', 'sorry'],
    ['my bad dude', 'sorry'],
    ["I'm sorry about that", 'sorry'],
    ['love you', 'thanks'],
    ["you're the best!", 'thanks'],
    ["I'm so bad at this", 'down'],
    ['nobody will reply', 'down'],
    ['change my goal', 'goal'],
    ['how am i doing today?', 'today'],
    ['how many do I got left', 'left'],
    ["yo why didn't that send", 'whyFailed'],
    ['pause for a week', 'week'],
    ['stop nudging me', 'stop'],
    ['nudge me again', 'start'],
    ['be calmer', 'manner'],
    ['drop the slang', 'manner'],
  ])('hears "%s"', (t, k) => expect(kind(t)).toBe(k));

  it.each([
    'write to maya and say sorry',
    'why did maya say you suck',
    'who is good at product',
    'find someone great',
    'stop the follow up to Jonah',
    'tell priya good job',
    'how many people do I know at Stripe',
    'my goal is to work in design',
  ])('leaves "%s" to the assistant', (t) => expect(toOrbi(t)).toBeUndefined());
});

describe('how it says it', () => {
  afterEach(() => speak('usual'));
  it('is short and plain after someone was rude', () => {
    speak('stiff');
    expect(says('hello', { name: 'Sam' })).toBe('Hello, Sam. What do you need?');
    expect(says('done')).toBe('Done.');
  });
  it('teases only someone it knows', () => {
    const lines = () => new Set(Array.from({ length: 30 }, () => says('thanks')));
    expect(lines()).not.toContain('Put it in writing.');
    speak('close');
    expect(lines()).toContain('Put it in writing.');
  });
});
