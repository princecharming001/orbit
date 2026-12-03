/**
 * V-6: the card for someone just added by hand asks "Where did you meet Jordan?" once, with Career fair, Class, Club
 * and Online. A tap sends the pill's words as the student's next message; once anything is sent after it the question
 * is gone and only the tapped pill is left as a quiet line.
 */
import type { User } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import { wipeDatabase } from '../../db/schema';
import { createLocalUser } from '../../engine/account';
import { addPersonByHand } from '../../engine/people';
import { SessionProvider } from '../../state/session';
import { ToastProvider } from '../../ui';
import { execute } from '../registry';
import { ChoicesContext } from '../ui/cards/Choices';
import { type CardActions, ResultCard } from '../ui/cards/ResultCard';
import type { ToolBlock } from '../ui/threadStore';
import { makeCtx } from './helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let user: User;
beforeAll(async () => {
  await wipeDatabase();
  user = await createLocalUser({ fullName: 'Sam Okafor', firstName: 'Sam', school: 'Cornell University' });
}, 60_000);

async function mount(block: ToolBlock, laterUserText?: string) {
  const sends: string[] = [];
  const actions = {
    send: (t: string) => {
      sends.push(t);
    },
  } as unknown as CardActions;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ChoicesContext.Provider value={{ running: false, laterUserText }}>
              <ResultCard block={block} actions={actions} />
            </ChoicesContext.Provider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    ),
  );
  await act(() => new Promise((r) => setTimeout(r, 30)));
  return { host, sends, unmount: () => act(() => root.unmount()) };
}

describe('the add card asks where they met', () => {
  it('shows the question and four pills; a tap sends the pill words', async () => {
    const env = await execute(
      'add_person',
      { name: 'Jordan Lee', company: 'Figma' },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind, env.summary).toBe('person');
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 't1',
      toolName: 'add_person',
      envelope: env,
      status: 'done',
    };
    const m = await mount(block);
    expect(m.host.querySelector('[data-testid="person-ask"]')?.textContent).toContain(
      'Where did you meet Jordan?',
    );
    const pills = [...m.host.querySelectorAll<HTMLButtonElement>('[data-testid="choice-pill"]')];
    expect(pills.map((p) => p.textContent)).toEqual(['Career fair', 'Class', 'Club', 'Online']);
    await act(async () => pills[1]!.click());
    expect(m.sends).toEqual(['In class']);
    m.unmount();
  });

  it('after the student has answered the question is gone, and the tapped pill is kept as one line', async () => {
    const env = await execute(
      'add_person',
      { name: 'Maya Ortiz', company: 'Ramp' },
      makeCtx(user, { caller: 'router' }),
    );
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 't2',
      toolName: 'add_person',
      envelope: env,
      status: 'done',
    };
    const m = await mount(block, 'At a club');
    expect(m.host.textContent).not.toContain('Where did you meet');
    expect(m.host.querySelectorAll('[data-testid="choice-pill"]')).toHaveLength(0);
    expect(m.host.textContent).toContain('You chose: Club');
    m.unmount();
  });

  it('someone who was already in People gets no question', async () => {
    const input = { name: 'Priya Shah', email: 'priya@figma.com' };
    await execute('add_person', input, makeCtx(user, { caller: 'router' }));
    const again = await execute('add_person', input, makeCtx(user, { caller: 'router' }));
    expect(again.summary).toMatch(/already in your People/);
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 't3',
      toolName: 'add_person',
      envelope: again,
      status: 'done',
    };
    const m = await mount(block);
    expect(m.host.querySelector('[data-testid="person-ask"]')).toBeNull();
    m.unmount();
  });
});

describe('a note card never says it is on a person when it is only a guess (V-16c)', () => {
  it('"Ethan likes rock climbing" with no name given is titled Note saved, and the sentence asks who it is about', async () => {
    const ethan = (await addPersonByHand(user.id, { name: 'Ethan Park', company: 'Datadog' }, user.school))!
      .person;
    const env = await execute(
      'add_note',
      { text: 'Ethan likes rock climbing' },
      makeCtx(user, { caller: 'router' }),
    );
    expect(env.kind).toBe('note');
    expect(env.summary).not.toMatch(/not on a person yet/);
    const unmatched =
      (env.data as { ui?: { matchStatus?: string } } | undefined)?.ui?.matchStatus === 'unmatched';
    const block: ToolBlock = {
      type: 'tool',
      toolUseId: 'tn',
      toolName: 'add_note',
      envelope: env,
      status: 'done',
    };
    const m = await mount(block);
    const title = m.host.textContent ?? '';
    expect(unmatched).toBe(true);
    expect(env.summary).toBe(
      "Saved in your notes. Is it about Ethan Park? Say yes and I will put it on Ethan's page.",
    );
    expect(title).toContain('Note saved');
    expect(title).not.toContain('Note on Ethan Park');
    m.unmount();
  });
});
