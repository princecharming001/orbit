import 'fake-indexeddb/auto';
import type { CalendarEvent, OutboundMessage, Person } from '@orbit/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { ComingUp, callTime } from './ComingUp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const now = new Date(2026, 11, 28, 22, 30);
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).toISOString();

describe('a call under Coming up', () => {
  it('says today, tomorrow, then the weekday', () => {
    expect(callTime(at(28, 23), now)).toBe('Today, 11:00 PM');
    expect(callTime(at(29, 17), now)).toBe('Tomorrow, 5:00 PM');
    expect(callTime(at(31, 11, 30), now)).toBe('Thursday, 11:30 AM');
  });
});

describe('the tabs of Coming up', () => {
  const ethan = { id: 'p1', displayName: 'Ethan Park', firstName: 'Ethan' } as Person;
  const event = (id: string, personId: string, title: string) =>
    ({ id, title, attendeePersonIds: [personId], startAt: at(29, 14) }) as CalendarEvent;
  let close = () => {};
  afterEach(() => close());
  /** each tab as what a press opens and what it says */
  const tabs = async (events: CalendarEvent[], requests: OutboundMessage[] = []) => {
    const el = document.body.appendChild(document.createElement('div'));
    const root = createRoot(el);
    close = () => {
      act(() => root.unmount());
      el.remove();
    };
    await act(async () =>
      root.render(
        <MemoryRouter>
          <ComingUp
            user={undefined}
            events={events}
            warming={[]}
            requests={requests}
            byId={new Map([['p1', ethan]])}
            now={now}
          />
        </MemoryRouter>,
      ),
    );
    return [...el.querySelectorAll('li > a')].map((a) => ({
      to: a.getAttribute('href'),
      says: [...a.querySelectorAll('.truncate')].map((t) => t.textContent),
    }));
  };
  it('a call opens Prep from the whole tab', async () => {
    expect(await tabs([event('e1', 'p1', 'Chat')])).toEqual([
      { to: '/people/p1?tab=facts&prep=1', says: ['Ethan Park', 'Tomorrow, 2:00 PM'] },
    ]);
  });
  it('a call with someone Orbit does not know keeps its calendar title and opens Conversations', async () => {
    expect(await tabs([event('e2', 'gone', 'Office hours')])).toEqual([
      { to: '/chats', says: ['Office hours', 'Tomorrow, 2:00 PM'] },
    ]);
  });
  it('a request opens the person', async () => {
    expect(await tabs([], [{ id: 'o1', personId: 'p1' } as OutboundMessage])).toEqual([
      { to: '/people/p1', says: ['Ethan Park', 'Request sent'] },
    ]);
  });
});
