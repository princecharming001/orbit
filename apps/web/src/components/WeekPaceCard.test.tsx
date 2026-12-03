import { weekPace } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { WeekPaceCard } from './WeekPaceCard';

/**
 * PL-6: the weekly goal is one number. The pace is cut to the working days left in the first week (a student who set
 * up on Wednesday has "2" to reach by Sunday), but the card shows the goal the student saved, the one Settings and
 * the Home line show.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

function show(el: React.ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(el));
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  return host;
}

// Wednesday 2026-12-02, the student set up on Wednesday: the plan counts Thursday and Friday only
const NOW = new Date('2026-12-02T15:00:00.000Z');
const pace = weekPace({
  target: 4,
  sentThisWeek: 0,
  sentToday: 0,
  now: NOW,
  tz: 'UTC',
  dailyCap: 25,
  startedAt: '2026-12-02T12:00:00.000Z',
});

describe('the morning brief shows the weekly goal that was saved (PL-6)', () => {
  it('the plan alone would say 2, the saved goal is 4', () => {
    expect(pace.target).toBe(2);
  });

  it('shows 0 of 4, not 0 of 2', () => {
    const host = show(<WeekPaceCard pace={pace} line="Your pace starts tomorrow." target={4} />);
    const text = host.querySelector('[data-testid="morning-pace"]')!.textContent!;
    expect(text).toContain('0 of 4');
    expect(text).not.toContain('of 2');
  });

  it('without a saved goal it still falls back to the plan', () => {
    const host = show(<WeekPaceCard pace={pace} line="x" />);
    expect(host.textContent).toContain('0 of 2');
  });
});
