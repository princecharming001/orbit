import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatMode, chatModeNote } from '../../chat/agent/mode';
import { clearPrefs, keyFingerprint, writePrefs } from '../../integrations/prefs';
import { pauseSharedClaude, setSharedClaudeUrlForTests } from '../../integrations/shared-claude';
import {
  type ClaudeState,
  claudeFaqAnswer,
  claudeRowState,
  claudeSentence,
  claudeState,
} from './claudeAvailability';

beforeEach(() => {
  clearPrefs();
  setSharedClaudeUrlForTests(null);
});
afterEach(() => {
  clearPrefs();
  setSharedClaudeUrlForTests(undefined);
});

const STATES: ClaudeState[] = ['key', 'rejected', 'included', 'paused', 'off', 'none'];

describe('whether Claude works here: one statement', () => {
  it('reads the same facts the chat does, in the same order', () => {
    // nothing saved and nothing included
    expect(claudeState()).toBe('none');
    // the build includes Claude
    setSharedClaudeUrlForTests('https://claude.example.test');
    expect(claudeState()).toBe('included');
    // a saved key wins over the included access
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
    expect(claudeState()).toBe('key');
    writePrefs({ anthropicApiKey: undefined });
    // the chat switch
    writePrefs({ llmFeatures: { chat: false } });
    expect(claudeState()).toBe('off');
    writePrefs({ llmFeatures: { chat: true } });
    // the included amount used up
    pauseSharedClaude('day');
    expect(claudeState()).toBe('paused');
  });

  it('the chat home, Integrations and the landing page never disagree', () => {
    // no key, nothing included: Integrations and the landing page say it is not set up; the chat says what to type, and
    // sends nobody to Settings (there is nothing to turn on there)
    expect(chatMode()).toBe('router');
    expect(chatModeNote()).toEqual({ text: 'Type a company or a name, or tap a button.' });
    expect(claudeSentence('none').startsWith('Orbit is not using AI in this copy')).toBe(true);
    expect(claudeRowState('none').label).toBe('Not set up');
    expect(claudeFaqAnswer()).toContain('Orbit is not using AI in this copy');
    expect(claudeFaqAnswer()).not.toMatch(/comes with AI drafting/);
    // the build includes Claude: the chat is on, Integrations says built in, the landing page says included
    setSharedClaudeUrlForTests('https://claude.example.test');
    expect(chatMode()).toBe('llm');
    expect(chatModeNote()).toBeUndefined();
    expect(claudeState()).toBe('included');
    expect(claudeRowState('included').label).toBe('Built in');
    expect(claudeFaqAnswer()).toMatch(/^No\. Orbit includes Claude/);
  });

  it('says what still works when Claude does not, and has no dash, exclamation mark or "Claude key"', () => {
    for (const s of STATES) {
      expect(claudeSentence(s), s).not.toMatch(/[—–!]|Claude key|API key/);
      if (s === 'rejected') continue;
      if (s === 'paused' || s === 'off' || s === 'none')
        expect(claudeSentence(s), s).toContain('Drafts come from templates');
    }
    expect(chatModeNote()!.text).not.toMatch(/[—–!]|Claude key/);
    expect(claudeFaqAnswer()).not.toMatch(/[—–!]/);
  });

  it('gives each state its own word and tone in Integrations', () => {
    const rows = STATES.map((s) => claudeRowState(s));
    expect(new Set(rows.map((r) => r.label)).size).toBe(STATES.length);
    expect(claudeRowState('key').tone).toBe('good');
    expect(claudeRowState('included').tone).toBe('good');
    expect(claudeRowState('paused').tone).toBe('warn');
    expect(claudeRowState('none').tone).toBe('off');
  });

  it('a key Anthropic turned down is not shown as "Your key" in green', () => {
    writePrefs({ anthropicApiKey: 'sk-ant-test' });
    expect(claudeState()).toBe('key');
    writePrefs({ rejectedKey: keyFingerprint('sk-ant-test') });
    expect(claudeState()).toBe('rejected');
    expect(claudeRowState('rejected')).toEqual({ tone: 'warn', label: 'Key not accepted. Replace it.' });
    // a different key saved afterwards is a fresh start
    writePrefs({ anthropicApiKey: 'sk-ant-other' });
    expect(claudeState()).toBe('key');
    // the sentence says what happens next, in plain words, with or without included access
    expect(claudeSentence('rejected')).toContain('Your key was not accepted');
    expect(claudeSentence('rejected')).toContain('Drafts come from templates');
    setSharedClaudeUrlForTests('https://claude.example.test');
    expect(claudeSentence('rejected')).toContain('Orbit is using its own Claude');
    expect(claudeSentence('rejected')).not.toMatch(/[—–!]|Claude key|API key/);
  });
});
