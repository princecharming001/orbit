/** One line of a person's History: the day on the left, what happened beside it. The exact time is on hover. */
import { dateText } from '@orbit/core';
import type { ReactNode } from 'react';

export const historyWhen = (at: string) =>
  dateText(new Date(at), 'en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

/** "Dec 18", with the year when it is not this one. */
export const historyDay = (at: string, now = new Date()) => {
  const d = new Date(at);
  return dateText(d, 'en-US', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
};

export function HistoryLine({
  at,
  testId,
  noteId,
  children,
}: {
  at: string;
  testId: string;
  noteId?: string;
  children: ReactNode;
}) {
  return (
    <li
      className="grid grid-cols-1 gap-x-4 gap-y-0.5 @xl:grid-cols-[100px_minmax(0,1fr)]"
      data-testid={testId}
      data-note-id={noteId}
    >
      <time className="text-[13.5px] leading-[21px] text-ink-3 tabular" dateTime={at} title={historyWhen(at)}>
        {historyDay(at)}
      </time>
      <div className="min-w-0">{children}</div>
    </li>
  );
}
