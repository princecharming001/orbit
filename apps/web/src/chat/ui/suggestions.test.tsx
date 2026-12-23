/**
 * A card's next steps are not part of the card: they are suggestion pills under the assistant's turn, in one row
 * with the model's own suggestions, just above the copy and retry row. Only the newest answer keeps live pills.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db/schema';
import { ToastProvider } from '../../ui';
import { type PanelApi, PanelProvider, usePanel } from '../panel/PanelProvider';
import { resetPanelResultsForTests, resultHref } from '../panel/results';
import { fixturePerson } from '../testing/fixtures';
import { type ResultEnvelope, type StepRun, tapActionId } from '../types';
import { addTarget, writeTo } from './cards/next';
import { ResultCard } from './cards/ResultCard';
import {
  mergeSuggestions,
  planSuggestions,
  SUGGESTIONS_MAX,
  TurnSuggestionsContext,
} from './cards/Suggestions';
import { passedOver, turnFacts } from './suggestFacts';
import { showcaseCards, Thread } from './Thread';
import type { AssistantTurn, Block, ToolBlock, Turn } from './threadStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;
const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const settle = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
};
async function unmount() {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(async () => {
  await unmount();
  resetPanelResultsForTests();
});

const AT = '2026-10-27T12:00:00Z';
const priya = fixturePerson(0);
const omar = fixturePerson(1, { strength: 0.2 });

const tool = (id: string, toolName: string, envelope: ResultEnvelope): ToolBlock => ({
  type: 'tool',
  toolUseId: id,
  toolName,
  envelope,
  status: 'done',
});
/** who the student knows at Ramp: "Write to Priya", "Add Ramp to targets" */
const company = tool('toolu_company', 'find_routes', {
  kind: 'company',
  data: { company: 'Ramp', people: [priya], target: false },
  summary: 'You know 1 person at Ramp.',
});
/** a person the student barely knows: "Write to Omar", "Find a warm intro" */
const person = tool('toolu_person', 'get_person', {
  kind: 'person',
  data: { person: omar },
  summary: 'Omar Hassan, Engineer at Stripe.',
});
const choices = (options: { label: string; message: string }[]) =>
  tool('toolu_choices', 'offer_choices', { kind: 'choices', data: { options }, summary: '' });
const user = (id: string, text: string): Turn => ({ id, role: 'user', text, at: AT });
const answer = (id: string, blocks: Block[]): AssistantTurn => ({
  id,
  role: 'assistant',
  blocks,
  status: 'done',
  at: AT,
});
const words: Block = { type: 'text', text: 'Priya is the closest person you know at Ramp.' };

interface Calls {
  sent: string[];
  runs: { origin: string; label: string }[];
}
async function thread(
  turns: Turn[],
  opts: { run?: (step: { label: string; run: StepRun }) => Promise<ResultEnvelope>; running?: boolean } = {},
): Promise<Calls & { panel: () => PanelApi }> {
  const calls: Calls = { sent: [], runs: [] };
  let api!: PanelApi;
  const Probe = () => {
    api = usePanel()!;
    return null;
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <ToastProvider>
          <PanelProvider>
            <Probe />
            <Thread
              turns={turns}
              running={!!opts.running}
              actions={{
                approve: async () => undefined,
                cancel: async () => {},
                retry: () => {},
                send: (t) => {
                  calls.sent.push(t);
                },
                runStep: async (origin, step) => {
                  calls.runs.push({ origin, label: step.label });
                  return opts.run
                    ? opts.run(step)
                    : { kind: 'settings', data: { added: ['Ramp'] }, summary: 'Added Ramp.' };
                },
              }}
            />
          </PanelProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  return { ...calls, panel: () => api };
}
const pills = (within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>('[data-suggestion]')].map((p) => p.textContent?.trim());

describe('one row of suggestions for a turn', () => {
  const step = (label: string, message = label) => ({ label, message });
  const labels = (row: { label: string }[]) => row.map((s) => s.label);

  it('puts the model first, then the last card, then the cards before it, three at most', () => {
    const row = mergeSuggestions(
      [step('Show my drafts')],
      [
        { steps: [step('Write to Omar'), step('Find a warm intro', 'Who can introduce me to Omar Hassan')] },
        { steps: [step('Write to Priya'), step('Add Ramp to targets'), step('Who went quiet')] },
      ],
    );
    expect(labels(row)).toEqual(['Show my drafts', 'Write to Omar', 'Find a warm intro']);
    expect(row).toHaveLength(SUGGESTIONS_MAX);
    // a card never adds more than the three it always showed
    expect(
      mergeSuggestions([], [{ steps: [step('One'), step('Two'), step('Three'), step('Four')] }]),
    ).toHaveLength(3);
  });

  it('leaves out a pill that says the same thing, keeping the model wording', () => {
    const card = { steps: [writeTo('Robert Bly', undefined, 'p1'), writeTo('Sam Alba', undefined, 'p2')] };
    // the same words, case and punctuation aside
    expect(labels(mergeSuggestions([step('write to robert.')], [card]))).toEqual([
      'write to robert.',
      'Write to Sam',
    ]);
    // the same message
    expect(labels(mergeSuggestions([step('Robert first', 'Write to Robert Bly!')], [card]))).toEqual([
      'Robert first',
      'Write to Sam',
    ]);
    // the same action for the same person, in other words
    const row = mergeSuggestions(
      [step("Send Robert's note", 'Send the note to Robert'), step('Draft to Sam Alba')],
      [card, { steps: [addTarget('Anthropic')] }],
    );
    expect(labels(row)).toEqual(["Send Robert's note", 'Draft to Sam Alba', 'Add Anthropic to targets']);
    // the model's pill is the one kept: it sends its own message, and is not the card's step
    expect(row[0]!.step).toBeUndefined();
    expect(row[2]!.step?.run?.done).toBe('Added to targets');
    // "Draft to Robert B" is Robert Bly; "Draft to Robert Kay" is someone else
    expect(labels(mergeSuggestions([step('Draft to Robert B')], [card]))).toEqual([
      'Draft to Robert B',
      'Write to Sam',
    ]);
    expect(labels(mergeSuggestions([step('Draft to Robert Kay')], [card]))).toEqual([
      'Draft to Robert Kay',
      'Write to Robert',
      'Write to Sam',
    ]);
    // another action for the same person is not the same thing
    expect(labels(mergeSuggestions([step('Prep for Robert')], [{ steps: [writeTo('Robert Bly')] }]))).toEqual(
      ['Prep for Robert', 'Write to Robert'],
    );
  });

  it('two cards that offer the same step show it once; one card keeps both of its own', () => {
    expect(
      labels(
        mergeSuggestions([], [{ steps: [writeTo('Robert Bly')] }, { steps: [step('Draft to Robert Bly')] }]),
      ),
    ).toEqual(['Write to Robert']);
    expect(
      labels(mergeSuggestions([], [{ steps: [writeTo('Sam Alba'), writeTo('Sam Alba', 'bump')] }])),
    ).toEqual(['Write to Sam', 'Follow up with Sam']);
  });
});

describe('when and which suggestions a turn shows (docs/SUGGESTIONS.md)', () => {
  const step = (label: string, message = label) => ({ label, message });
  const labels = (row: { label: string }[]) => row.map((s) => s.label);
  const card = { steps: [writeTo('Priya Patel', undefined, 'p1'), addTarget('Ramp')] };

  it('shows none when the answer failed, an approval is waiting, or a card asks which one', () => {
    for (const facts of [{ failed: true }, { awaiting: true }, { clarifying: true }])
      expect(planSuggestions([step('Show my drafts')], [card], facts)).toEqual([]);
  });

  it('a reply that ends in a question shows its answers and nothing else', () => {
    const answers = [step('Yes, track it', 'Track it'), step('Not now', 'Not now, thanks.')];
    expect(labels(planSuggestions(answers, [card], { asked: true }))).toEqual(['Yes, track it', 'Not now']);
    // a question with no answers to tap leaves the cards' steps as they are
    expect(labels(planSuggestions([], [card], { asked: true }))).toEqual([
      'Write to Priya',
      'Add Ramp to targets',
    ]);
  });

  it("a card's step keeps a place beside the model's three", () => {
    const three = [step('Show my drafts'), step('Who went quiet'), step('What is on today')];
    expect(labels(planSuggestions(three, [card]))).toEqual([
      'Show my drafts',
      'Who went quiet',
      'Write to Priya',
    ]);
    expect(labels(planSuggestions(three, []))).toEqual([
      'Show my drafts',
      'Who went quiet',
      'What is on today',
    ]);
  });

  it('never offers to write to someone whose draft is open in the turn', () => {
    const drafting = [{ id: 'p1', name: 'Priya Patel' }];
    expect(labels(planSuggestions([], [card], { drafting }))).toEqual(['Add Ramp to targets']);
    // the model's own wording for the same thing goes too; another person, or another thing to do, stays
    expect(
      labels(
        planSuggestions([step('Draft a note to Priya'), step('Write to Omar'), step('Prep for Priya')], [], {
          drafting: [{ name: 'Priya Patel' }],
        }),
      ),
    ).toEqual(['Write to Omar', 'Prep for Priya']);
  });

  it('a pill passed over once goes last; passed over twice it is not offered again, except a way back', () => {
    const steps = { steps: [step('Undo'), step('Write to Priya'), step('Add Ramp to targets')] };
    const once = new Map([['write to priya', 1]]);
    expect(labels(planSuggestions([], [steps], { passed: once }))).toEqual([
      'Undo',
      'Add Ramp to targets',
      'Write to Priya',
    ]);
    const twice = new Map([
      ['write to priya', 2],
      ['undo', 2],
    ]);
    expect(labels(planSuggestions([], [steps], { passed: twice }))).toEqual(['Undo', 'Add Ramp to targets']);
    // a turn that is only options (Orbit did not follow, and says "tap one") keeps them
    const options = [step('Show my pipeline'), step('Who went quiet')];
    const ignored = new Map([
      ['show my pipeline', 2],
      ['who went quiet', 2],
    ]);
    expect(labels(planSuggestions(options, [], { passed: ignored }))).toEqual([
      'Show my pipeline',
      'Who went quiet',
    ]);
  });

  it('reads the facts from the thread', () => {
    const turns: Turn[] = [
      user('u1', 'who do I know at Ramp'),
      answer('a1', [company, words]),
      user('u2', 'and again'),
      answer('a2', [company, words]),
      user('u3', 'track that as a goal'),
      answer('a3', [
        company,
        { type: 'text', text: 'Want me to track this as a goal? **Recruiting: Ramp.**' },
        choices([{ label: 'Yes, track it', message: 'Track it' }]),
      ]),
    ];
    expect([...passedOver(turns, 3)]).toEqual([
      ['write to priya', 1],
      ['add ramp to targets', 1],
    ]);
    expect(passedOver(turns, 5).get('write to priya')).toBe(2);
    expect(turnFacts(turns, 3).asked).toBe(false);
    // a question in the last paragraph, with what it is about after it
    expect(turnFacts(turns, 5).asked).toBe(true);
    expect(
      turnFacts([user('u', 'x'), answer('a', [{ type: 'text', text: 'Which one do you mean?' }])], 1).asked,
    ).toBe(true);
    expect(turnFacts([user('u', 'x'), { ...answer('a', [company]), status: 'error' }], 1).failed).toBe(true);
    const pending: Block = {
      ...tool('toolu_confirm', 'send_draft', { kind: 'needs_confirmation', data: {}, summary: '' }),
      status: 'pending',
    };
    expect(turnFacts([user('u', 'x'), answer('a', [pending])], 1).awaiting).toBe(true);
  });

  it('in the thread: the third time in a row a card comes up, its passed-over pills are gone', async () => {
    const ask = (n: number): Turn[] => [
      user(`u${n}`, 'who do I know at Ramp'),
      answer(`a${n}`, [company, words]),
    ];
    await thread([...ask(1), ...ask(2)]);
    expect(pills($$('[data-testid="turn-assistant"]').at(-1)!)).toEqual([
      'Write to Priya',
      'Add Ramp to targets',
    ]);
    await unmount();
    await thread([...ask(1), ...ask(2), ...ask(3)]);
    expect(pills($$('[data-testid="turn-assistant"]').at(-1)!)).toEqual([]);
  });

  it('in the thread: an answer that failed shows no pills', async () => {
    await thread([
      user('u1', 'who do I know at Ramp'),
      { ...answer('a1', [company, words]), status: 'error' },
    ]);
    expect($$('button[data-suggestion]')).toHaveLength(0);
  });
});

describe('a card hands its steps to the turn', () => {
  it('shows them as pills under the answer, above the copy row, and not inside the card', async () => {
    await thread([user('u1', 'who do I know at Ramp'), answer('a1', [company, person, words])]);
    const turn = $('[data-testid="turn-assistant"]')!;
    const row = turn.querySelector<HTMLElement>('[data-testid="result-choices"]')!;
    expect(row.getAttribute('role')).toBe('group');
    expect(row.getAttribute('aria-label')).toBe('Suggestions');
    // the last card's steps first, then the card before it, three in all
    expect(pills(row)).toEqual(['Write to Omar', 'Find a warm intro', 'Write to Priya']);
    // real buttons, the same look as the model's own pills
    for (const p of row.querySelectorAll<HTMLElement>('[data-suggestion]')) {
      expect(p.tagName).toBe('BUTTON');
      expect(p.className).toMatch(/glass glass-hover type-chip rounded-\[6px\]/);
    }
    // nothing of them is left in the cards: no heading, no step, no group
    for (const kind of ['company', 'person']) {
      const card = $(`[data-testid="result-${kind}"]`)!;
      expect(card.querySelector('[data-testid="next-step"]')).toBeNull();
      expect(card.querySelector('[data-testid="next-steps"]')).toBeNull();
    }
    expect(host.textContent).not.toMatch(/next steps/i);
    // after the cards and the words, before the copy and retry row
    const follows = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows($('[data-testid="result-person"]')!, row)).toBe(true);
    expect(follows(row, turn.querySelector('[data-testid="turn-actions"]')!)).toBe(true);
  });

  it('one row with the model suggestions: its wording wins a duplicate, and three is the most', async () => {
    await thread([
      user('u1', 'who do I know at Ramp'),
      answer('a1', [
        company,
        person,
        words,
        choices([
          { label: 'Draft to Priya P', message: 'Draft a note to Priya Patel' },
          { label: 'Show my drafts', message: 'Show my drafts' },
        ]),
      ]),
    ]);
    expect($$('[data-testid="result-choices"]')).toHaveLength(1);
    expect(pills()).toEqual(['Draft to Priya P', 'Show my drafts', 'Write to Omar']);
    expect(pills()).not.toContain('Write to Priya');
    await unmount();
    // the model's pill sends its own message
    const calls = await thread([
      user('u1', 'who do I know at Ramp'),
      answer('a1', [
        company,
        choices([{ label: 'Draft to Priya P', message: 'Draft a note to Priya Patel' }]),
      ]),
    ]);
    await act(async () => $('[data-testid="choice-pill"]')!.click());
    expect(calls.sent).toEqual(['Draft a note to Priya Patel']);
  });

  it('a step that opens beside the chat does so from its pill, then reads as done and opens it again', async () => {
    const draft: ResultEnvelope = { kind: 'text', data: { text: 'Hi Priya' }, summary: 'Draft to Priya.' };
    const calls = await thread([user('u1', 'who do I know at Ramp'), answer('a1', [company, words])], {
      run: async () => draft,
    });
    const pill = () => $$('[data-testid="next-step"]').find((p) => p.dataset.mode === 'panel')!;
    expect(pill().textContent).toBe('Write to Priya');
    expect(pill().title).toBe('Opens beside the chat');
    await act(async () => pill().click());
    await settle();
    const step = writeTo(priya.displayName, undefined, priya.id);
    const id = tapActionId('toolu_company', { label: step.label, run: step.run! });
    // the card's own run, recorded against the card, shown in the panel; nothing said in the thread
    expect(calls.runs).toEqual([{ origin: 'toolu_company', label: 'Write to Priya' }]);
    expect(calls.panel().href).toBe(resultHref(id));
    expect(calls.sent).toEqual([]);
    expect(pill().dataset.state).toBe('done');
    expect(pill().textContent).toBe('Draft to PriyaOpen');
    // closed, then tapped again: the same result opens, and nothing runs twice
    await act(async () => calls.panel().close());
    expect(calls.panel().href).toBeUndefined();
    await act(async () => pill().click());
    expect(calls.panel().href).toBe(resultHref(id));
    expect(calls.runs).toHaveLength(1);
  });

  it('a step that runs in place reads as done in words and is no longer a button', async () => {
    const calls = await thread([user('u1', 'who do I know at Ramp'), answer('a1', [company, words])]);
    const add = $$('[data-testid="next-step"]').find((p) => p.textContent === 'Add Ramp to targets')!;
    expect(add.dataset.mode).toBe('place');
    await act(async () => add.click());
    await settle();
    expect(calls.runs).toEqual([{ origin: 'toolu_company', label: 'Add Ramp to targets' }]);
    const done = $('[data-testid="next-step"][data-state="done"]')!;
    expect(done.textContent).toBe('Added to targets');
    expect(done.tagName).toBe('SPAN');
  });

  it('a pill that sends a message waits while a turn runs', async () => {
    // a target just added offers "Undo", which is a message
    const added = tool('toolu_added', 'manage_target_company', {
      kind: 'settings',
      data: { added: ['Ramp'] },
      summary: 'Added Ramp to your targets.',
    });
    const calls = await thread([user('u1', 'add Ramp'), answer('a1', [added, words])], { running: true });
    const undo = $$('[data-testid="next-step"]').find((p) => p.textContent === 'Undo') as HTMLButtonElement;
    expect(undo.dataset.mode).toBe('send');
    expect(undo.disabled).toBe(true);
    await act(async () => undo.click());
    expect(calls.sent).toEqual([]);
  });
});

describe('only the newest answer keeps live pills', () => {
  it('an older turn shows none, and the one that was tapped stays as a quiet line', async () => {
    await thread([
      user('u1', 'who do I know at Ramp'),
      answer('a1', [company, words, choices([{ label: 'Show my drafts', message: 'Show my drafts' }])]),
      user('u2', 'Show my drafts'),
      answer('a2', [person, words]),
    ]);
    const [older, newest] = $$('[data-testid="turn-assistant"]');
    expect(older!.querySelectorAll('button[data-suggestion]')).toHaveLength(0);
    expect(older!.querySelector('[data-testid="result-choices"]')?.textContent?.trim()).toBe(
      'You chose: Show my drafts',
    );
    expect(pills(newest!)).toEqual(['Write to Omar', 'Find a warm intro']);
  });

  it('nothing is left when the student typed their own words, and a newer answer alone also ends them', async () => {
    await thread([
      user('u1', 'who do I know at Ramp'),
      answer('a1', [company, words]),
      user('u2', 'thanks'),
      answer('a2', [{ type: 'text', text: 'Any time.' }]),
    ]);
    expect($$('[data-suggestion]')).toHaveLength(0);
    expect($('[data-testid="result-choices"]')).toBeNull();
    await unmount();
    await thread([
      user('u1', 'who do I know at Ramp'),
      answer('a1', [company, words]),
      answer('a2', [person]),
    ]);
    const [older, newest] = $$('[data-testid="turn-assistant"]');
    expect(older!.querySelectorAll('[data-suggestion]')).toHaveLength(0);
    expect(pills(newest!)).toEqual(['Write to Omar', 'Find a warm intro']);
  });

  it('a step done on an older turn stays as a quiet word, not a pill', async () => {
    const turns = [user('u1', 'who do I know at Ramp'), answer('a1', [company, words])];
    // the tap is kept with the conversation, as the engine does
    const step = addTarget('Ramp');
    await db.chatActions.put({
      id: tapActionId('toolu_company', { label: step.label, run: step.run! }),
      status: 'done',
    } as never);
    await thread([...turns, user('u2', 'thanks'), answer('a2', [{ type: 'text', text: 'Any time.' }])]);
    const older = $$('[data-testid="turn-assistant"]')[0]!;
    expect(older.querySelectorAll('button[data-suggestion]')).toHaveLength(0);
    expect(older.querySelector('[data-testid="turn-steps-done"]')?.textContent).toBe('Added to targets');
  });
});

describe('a card drawn inside another card', () => {
  it("keeps its steps with it: only the turn's own cards hand theirs over", async () => {
    const offered: string[] = [];
    const inner: ToolBlock = { ...person, toolUseId: 'tap_inner' };
    const actions = {
      approve: async () => undefined,
      cancel: async () => {},
      send: () => {},
      runStep: async (): Promise<ResultEnvelope> => ({ kind: 'text', data: {}, summary: '' }),
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <TurnSuggestionsContext.Provider
            value={{
              offer: (o) => {
                offered.push(...o.steps.map((s) => s.label));
              },
              withdraw: () => {},
              owns: (origin) => origin === company.toolUseId,
            }}
          >
            <ResultCard block={company} actions={actions} />
            <ResultCard block={inner} actions={actions} />
          </TurnSuggestionsContext.Provider>
        </MemoryRouter>,
      );
    });
    await settle();
    expect(offered).toEqual(['Write to Priya', 'Add Ramp to targets']);
    expect($('[data-testid="result-company"] [data-testid="next-step"]')).toBeNull();
    expect(pills($('[data-testid="result-person"]')!)).toEqual(['Write to Omar', 'Find a warm intro']);
  });
});

describe('a card outside a chat turn', () => {
  it('keeps its steps at its own foot, as the same pills, with no heading', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MemoryRouter>
          <ResultCard
            block={company}
            actions={{ approve: async () => undefined, cancel: async () => {}, send: () => {} }}
          />
        </MemoryRouter>,
      );
    });
    await settle();
    const group = $('[data-testid="result-company"] [data-testid="next-steps"]')!;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Suggestions');
    expect(pills(group)).toEqual(['Write to Priya', 'Add Ramp to targets']);
    expect(group.querySelector('button')!.className).toMatch(/glass glass-hover type-chip/);
    expect(host.textContent).not.toMatch(/next steps/i);
  });
});

describe('asked about several companies', () => {
  const at = (id: string, name: string) =>
    tool(id, 'find_routes', {
      kind: 'company',
      data: { company: name, people: [priya], target: false },
      summary: `You know 1 person at ${name}.`,
    });

  it('keeps every company card out of the fold, one for each company', () => {
    const blocks = [at('t1', 'Stripe'), at('t2', 'Datadog'), at('t3', 'Ramp'), at('t4', 'Ramp')];
    const shown = showcaseCards(blocks.map((b, i) => ({ b, i })));
    expect([...shown].sort()).toEqual([0, 1, 3]);
  });
});
