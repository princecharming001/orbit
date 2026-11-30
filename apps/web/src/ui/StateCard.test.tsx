import { Users } from 'lucide-react';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrashScreen, errorText } from '../components/ErrorBoundary';
import { EmptyState, NotFound, StateCard, type StateTone } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (node: ReactNode) => act(() => root.render(<MemoryRouter>{node}</MemoryRouter>));
const card = () => host.querySelector<HTMLElement>('[data-state-tone]')!;
const click = (el: Element | null) =>
  act(() => el!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

/** The one shape every "nothing to show" and "something went wrong" in the app is drawn with. */
describe('StateCard', () => {
  it('says one title and one line, with a drawing that is hidden from a screen reader', () => {
    show(<StateCard title="No chats booked yet" body="A chat shows here once it has a time." testId="s" />);
    const el = host.querySelector('[data-testid="s"]')!;
    expect(el).toBe(card());
    expect([...el.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'No chats booked yet',
      'A chat shows here once it has a time.',
    ]);
    expect(el.querySelector('svg')!.closest('[aria-hidden]')).not.toBeNull();
    // nothing to press when no action was given
    expect(el.querySelectorAll('button, a')).toHaveLength(0);
  });

  it('each tone has its own drawing and colours; only a problem is announced as an alert', () => {
    const seen = new Set<string>();
    for (const tone of ['empty', 'problem', 'offline', 'limit', 'locked'] as StateTone[]) {
      show(<StateCard tone={tone} title="t" />);
      expect(card().dataset.stateTone).toBe(tone);
      expect(card().getAttribute('role')).toBe(tone === 'problem' ? 'alert' : 'status');
      const ring = card().querySelector('[aria-hidden]')!;
      seen.add(`${ring.className}|${ring.querySelector('svg')!.getAttribute('class')}`);
      // amber for a problem, never the alarm red
      expect(ring.className).not.toMatch(/\bbad\b|text-bad|bg-bad/);
    }
    expect(seen.size).toBe(5);
    show(<StateCard tone="empty" icon={Users} title="t" />);
    expect(card().querySelector('svg')!.getAttribute('class')).toContain('lucide-users');
  });

  it('inline is left aligned and compact; page is centered', () => {
    show(<StateCard size="inline" title="t" />);
    expect(card().dataset.stateSize).toBe('inline');
    expect(card().className).toContain('text-left');
    expect(card().className).not.toContain('text-center');
    show(<StateCard size="page" title="t" />);
    expect(card().dataset.stateSize).toBe('page');
    expect(card().className).toContain('text-center');
  });

  it('the main action is a real button that fires, and the second one is a quiet real button', () => {
    const retry = vi.fn();
    const other = vi.fn();
    show(
      <StateCard
        tone="problem"
        size="inline"
        title="Could not check"
        action={{ label: 'Try again', onClick: retry, testId: 'go' }}
        secondary={{ label: 'Write to Peter directly', onClick: other, testId: 'second' }}
      />,
    );
    const go = host.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    const second = host.querySelector<HTMLButtonElement>('[data-testid="second"]')!;
    expect(go.tagName).toBe('BUTTON');
    expect(second.tagName).toBe('BUTTON');
    expect(second.getAttribute('type')).toBe('button');
    expect([...card().querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Try again',
      'Write to Peter directly',
    ]);
    click(go);
    click(second);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('a retry in flight spins in the button and takes no second press', () => {
    const retry = vi.fn();
    show(
      <StateCard
        tone="problem"
        title="t"
        busy
        action={{ label: 'Try again', onClick: retry, loading: true, testId: 'go' }}
      />,
    );
    const go = host.querySelector<HTMLButtonElement>('[data-testid="go"]')!;
    expect(go.disabled).toBe(true);
    expect(go.getAttribute('aria-busy')).toBe('true');
    expect(go.querySelector('.animate-spin')).not.toBeNull();
    expect(card().getAttribute('aria-busy')).toBe('true');
    click(go);
    expect(retry).not.toHaveBeenCalled();
  });

  it('an action that goes to another page is a link there', () => {
    show(
      <StateCard
        tone="locked"
        title="LinkedIn is not connected"
        action={{ label: 'Connect LinkedIn', to: '/settings/integrations' }}
        secondary={{ label: 'Go home', to: '/' }}
      />,
    );
    const links = [...card().querySelectorAll('a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Connect LinkedIn', '/settings/integrations'],
      ['Go home', '/'],
    ]);
  });

  it('fades in on mount with the class the reduced-motion rule switches off', () => {
    show(<StateCard title="t" />);
    expect(card().className).toContain('fade-up');
  });

  it('EmptyState and NotFound are the same card', () => {
    show(<EmptyState title="Nothing snoozed" action={<button type="button">Add</button>} />);
    expect(card().dataset.stateTone).toBe('empty');
    expect(card().dataset.stateSize).toBe('page');
    expect(card().querySelector('button')!.textContent).toBe('Add');
    show(<NotFound title="We can't find that person" body="b" to="/people" linkLabel="Back to People" />);
    expect(host.querySelector('[data-testid="not-found"]')!.contains(card())).toBe(true);
    expect([...card().querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/people', '/']);
  });
});

describe('the crash screen', () => {
  it('is calm: what happened, Reload and Go home, and the error message behind a disclosure with no stack', () => {
    const boom = new TypeError('Cannot read properties of undefined');
    boom.stack = 'TypeError: Cannot read properties of undefined\n    at Person (Person.tsx:1:1)';
    act(() => root.render(<CrashScreen error={boom} home="/orbit/" />));
    const el = host.querySelector('[data-testid="error-boundary"]')!;
    expect(card().getAttribute('role')).toBe('alert');
    expect(el.textContent).toContain('Something broke on this screen');
    expect([...el.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Reload', 'Go home']);
    const details = el.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')!.textContent).toBe('Details');
    expect(details.querySelector('p')!.textContent).toBe('TypeError: Cannot read properties of undefined');
    expect(el.textContent).not.toContain('Person.tsx');
  });

  it('puts any thrown value in one plain line', () => {
    expect(errorText(new Error('first line\nsecond line'))).toBe('first line');
    expect(errorText('a string')).toBe('a string');
    expect(errorText(undefined)).toBe('No message came with the error.');
    expect(errorText({ name: 'DexieError', message: 'DexieError: closed' })).toBe('DexieError: closed');
  });
});
