/** What a message asks for, by kind and field, and how the system prompt words it. */
import { describe, expect, it } from 'vitest';
import { askKindFor, composeSystem, kindShape } from '../../functions/_shared/compose/prompts.ts';

const base = { userFirstName: 'Sam', wordRange: '50–110', kind: 'first_touch', channel: 'gmail' } as const;

describe('the ask a message carries', () => {
  it('a referral is asked in a line, never as a call to set up', () => {
    expect(askKindFor('referral_ask', 'recruiting')).toBe('question');
    expect(askKindFor('referral_ask', 'recruiting', false, 'call')).toBe('question');
    expect(askKindFor('first_touch', 'recruiting', false, 'question')).toBe('question');
    expect(askKindFor('first_touch', 'recruiting')).toBe('call');
  });

  it('a first message asks what its field asks: a call in one sentence, one question, or interest', () => {
    const call = composeSystem({ ...base, askKind: 'call' });
    expect(call).toContain('one sentence with one question mark');
    expect(kindShape('first_touch', 'gmail', false, false, 'call')).toContain('in one sentence');
    const question = composeSystem({ ...base, askKind: 'question' });
    expect(question).toContain('No call is asked for unless a numbered rule says so');
    expect(question).not.toContain('bounded time ask');
    expect(kindShape('first_touch', 'gmail', false, false, 'question')).not.toContain('15 minutes');
    expect(composeSystem({ ...base, askKind: 'interest' })).toContain('No time is asked for');
  });

  it('a field with a formal greeting is not told to write casually', () => {
    const formal = composeSystem({ ...base, askKind: 'call', formal: true, subject: [8, 60] });
    expect(formal).toContain('with the greeting the numbered rules give');
    expect(formal).not.toContain('"Hey" or "Hi"');
    expect(formal).toContain('subject 2–8 words, at most 60 characters');
    const casual = composeSystem({ ...base, askKind: 'call' });
    expect(casual).toContain('"Hey" or "Hi"');
    expect(casual).toContain('subject 2–6 words, at most 45 characters');
  });
});
