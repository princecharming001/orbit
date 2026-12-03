/**
 * The last few messages with one person, as they wrote them (show_conversation): their face and name, linked to
 * their page, then the messages in order, both directions, each with who wrote it, the channel and when. A long
 * message is clamped with "Show more". The main button drafts a reply right here in the chat; "Full conversation"
 * opens every message on their page. Flat and quiet, the same look as the people cards.
 */
import { ArrowRight, Linkedin, Mail } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, cx, LinkedInMark, relDate } from '../../../ui';
import type { ResultEnvelope } from '../../types';
import { StepPill } from './parts';

export interface ThreadMessage {
  id: string;
  /** the student wrote it */
  out: boolean;
  channel: 'email' | 'linkedin';
  /** ISO time */
  at: string;
  /** the words, as written (an email without the quoted thread under it) */
  text: string;
  subject?: string;
  /** sent from Orbit, still going out */
  pending?: boolean;
}

export interface ThreadData {
  personId: string;
  name: string;
  firstName: string;
  photoUrl?: string;
  linkedinUrl?: string;
  /** "COO at WellSprings" */
  role?: string;
  /** the latest messages, oldest first */
  messages: ThreadMessage[];
  /** every message with them Orbit has, of which `messages` are the last */
  total: number;
  /** they wrote last */
  waiting: boolean;
  /** their page */
  href: string;
  /** the whole conversation on their page */
  fullHref: string;
}

export function readThread(d: unknown): ThreadData | undefined {
  const ui = (d as { ui?: unknown } | undefined)?.ui as Partial<ThreadData> | undefined;
  if (!ui || typeof ui.name !== 'string' || typeof ui.personId !== 'string' || !Array.isArray(ui.messages))
    return undefined;
  return ui as ThreadData;
}

/** A message longer than this (or with more lines) starts clamped; the newest one gets twice the room. */
const LONG_CHARS = 280;
const LONG_LINES = 5;

/** "Re: Coffee" and "Coffee" are one subject. */
const bareSubject = (s: string | undefined) =>
  (s ?? '')
    .replace(/^(?:\s*(?:re|fwd?|aw)\s*:\s*)+/i, '')
    .trim()
    .toLowerCase();

function MessageItem({
  m,
  them,
  newest,
  subject,
}: {
  m: ThreadMessage;
  them: string;
  newest: boolean;
  /** the subject, only when it is new here (one thread's "Re:" is not said on every row) */
  subject?: string;
}) {
  const text = m.text.replace(/\n{3,}/g, '\n\n');
  const room = newest ? 2 : 1;
  const long = text.length > LONG_CHARS * room || text.split('\n').length > LONG_LINES * room;
  const [open, setOpen] = useState(false);
  const Icon = m.channel === 'email' ? Mail : Linkedin;
  return (
    <li
      className={cx('px-4 py-2.5', m.out && 'bg-canvas-2/60')}
      data-testid="thread-message"
      data-direction={m.out ? 'out' : 'in'}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-[12px] leading-5 text-ink-3">
        <span className={cx('font-medium', m.out ? 'text-ink-2' : 'text-ink')}>{m.out ? 'You' : them}</span>
        <Icon size={12} className="shrink-0" aria-label={m.channel === 'email' ? 'Email' : 'LinkedIn'} />
        <span className="shrink-0">{m.pending ? 'sending' : relDate(m.at)}</span>
        {subject && <span className="min-w-0 truncate">· {subject}</span>}
      </div>
      <p
        className={cx(
          'mt-0.5 whitespace-pre-line break-words text-[13.5px] leading-[1.5] text-ink',
          long && !open && (newest ? 'line-clamp-8' : 'line-clamp-4'),
        )}
        data-testid="thread-text"
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          className="mt-0.5 text-[12.5px] font-medium text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-[4px]"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          data-testid="thread-more"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </li>
  );
}

export function ThreadCard({
  env,
  send,
}: {
  env: ResultEnvelope;
  send: (text: string) => Promise<void> | void;
}) {
  const t = readThread(env.data);
  if (!t) return null;
  const earlier = t.total - t.messages.length;
  const reply = t.messages.length
    ? { label: 'Reply', message: `Draft a reply to ${t.name}` }
    : { label: `Write to ${t.firstName}`, message: `Write to ${t.name}` };
  return (
    <div
      className="@container isolate my-2 min-w-0 max-w-full overflow-hidden rounded-[6px] border border-line bg-canvas text-[13.5px] leading-[1.45] shadow-[0_1px_2px_rgba(10,10,10,0.04)]"
      data-testid="thread-card"
    >
      <div className="flex items-center gap-3 px-4 pt-3.5 pb-2.5">
        <Avatar name={t.name} src={t.photoUrl} id={t.personId} size={32} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <Link
              to={t.href}
              className="truncate text-[14.5px] font-semibold leading-tight text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-[4px]"
              data-testid="thread-name"
            >
              {t.name}
            </Link>
            {t.linkedinUrl && <LinkedInMark url={t.linkedinUrl} name={t.name} />}
          </div>
          {t.role && <div className="mt-0.5 truncate text-[12px] text-ink-3">{t.role}</div>}
        </div>
      </div>
      {t.messages.length ? (
        <ul className="divide-y divide-line-2 border-t border-line-2">
          {earlier > 0 && (
            <li className="px-4 py-1.5 text-[12px] text-ink-3">
              <Link to={t.fullHref} className="hover:text-ink hover:underline" data-testid="thread-earlier">
                {earlier === 1 ? '1 earlier message' : `${earlier} earlier messages`}
              </Link>
            </li>
          )}
          {t.messages.map((m, i) => {
            const before = t.messages
              .slice(0, i)
              .reverse()
              .find((x) => x.channel === 'email');
            const fresh =
              m.channel === 'email' && m.subject && bareSubject(m.subject) !== bareSubject(before?.subject);
            return (
              <MessageItem
                key={m.id}
                m={m}
                them={t.firstName}
                newest={i === t.messages.length - 1}
                subject={fresh ? m.subject : undefined}
              />
            );
          })}
        </ul>
      ) : (
        <p className="border-t border-line-2 px-4 py-3 text-[13px] text-ink-3">No messages with them yet.</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-2 px-4 py-2.5">
        <StepPill step={reply} send={send} />
        {t.total > 0 && (
          <Link
            to={t.fullHref}
            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-[4px]"
            data-testid="thread-full"
          >
            Full conversation
            <ArrowRight size={13} aria-hidden />
          </Link>
        )}
      </div>
    </div>
  );
}
