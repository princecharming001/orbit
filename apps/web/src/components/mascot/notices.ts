/**
 * What is waiting on the student, as the mascot's list, and the few things worth waking up for. It keeps no list of
 * its own: every row is read live from the same places the pages read (replies, calls, the queue, the morning brief).
 */
import type { OutboundMessage, Person } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { outboundIn } from '../../db/reads';
import { db } from '../../db/schema';
import { unansweredReplies } from '../../engine/morningExtras';
import { realCalls } from '../../engine/realCalls';
import { readWaiting } from '../../engine/waiting';
import { onBecameReady } from '../../state/readiness';
import { conversationHref } from '../ConversationPeek';
import { type MorningLine, stepsWords, useMorningLine } from '../MorningDock';
import { says } from './voice';

export interface Notice {
  id: string;
  kind: 'morning' | 'call' | 'failed' | 'reply' | 'question' | 'drafts' | 'ready';
  title: string;
  sub: string;
  act: string;
  person?: Person;
  href?: string;
  prep?: string;
  run?: () => void;
  dismiss?: () => void;
  /** worth waking up for (a call about to start, a message that did not go): when it happened */
  news?: string;
}

const MIN = 60_000;
const CALL_LIST_MS = 3 * 60 * MIN;
export const CALL_SOON_MS = 15 * MIN;
const FAILED_DAYS = 3;
const ROWS = 7;

const clip = (s: string, n = 70) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}…` : t;
};

/** when a failed message was meant to go */
const triedAt = (o: OutboundMessage) => o.sendAt ?? o.createdAt;

export const inWords = (ms: number) => {
  const m = Math.round(ms / MIN);
  if (m < 1) return 'starting now';
  if (m < 60) return `in ${m} ${m === 1 ? 'minute' : 'minutes'}`;
  const h = Math.round(m / 60);
  return `in ${h} ${h === 1 ? 'hour' : 'hours'}`;
};

export async function readNotices(userId: string, now = new Date()): Promise<Notice[]> {
  const t = now.getTime();
  const [events, failed, replies, waiting, asks] = await Promise.all([
    db.events
      .where('startAt')
      .between(new Date(t - 5 * MIN).toISOString(), new Date(t + CALL_LIST_MS).toISOString())
      .filter((e) => e.userId === userId && e.status !== 'cancelled' && e.attendeePersonIds.length > 0)
      .sortBy('startAt')
      .then((all) => realCalls(userId, all)),
    outboundIn(userId, 'failed'),
    unansweredReplies(userId, now),
    readWaiting(userId),
    db.suggestions
      .where('[userId+status]')
      .equals([userId, 'pending'])
      .filter((s) => s.kind === 'needs_you' && !s.payload.closed && !!s.personId)
      .toArray(),
  ]);
  const recent = failed.filter((o) => t - Date.parse(triedAt(o)) < FAILED_DAYS * 86_400_000);
  const ids = [
    ...events.map((e) => e.attendeePersonIds[0]!),
    ...recent.map((o) => o.personId),
    ...replies.map((r) => r.personId),
    ...asks.map((s) => s.personId!),
  ];
  const people = new Map(
    (await db.people.bulkGet([...new Set(ids)])).filter((p): p is Person => !!p).map((p) => [p.id, p]),
  );
  const out: Notice[] = [];
  for (const e of events) {
    const p = people.get(e.attendeePersonIds[0]!);
    if (!p) continue;
    const left = Date.parse(e.startAt) - t;
    out.push({
      id: `call-${e.id}`,
      kind: 'call',
      title: p.displayName,
      sub: `Your call is ${inWords(left)}`,
      act: 'Prep',
      person: p,
      prep: p.id,
      ...(left <= CALL_SOON_MS ? { news: now.toISOString() } : {}),
    });
  }
  for (const o of recent) {
    const p = people.get(o.personId);
    out.push({
      id: `failed-${o.id}`,
      kind: 'failed',
      title: p ? `Not sent to ${p.firstName || p.displayName}` : 'A message was not sent',
      sub: clip(o.error ?? 'It is still in Drafts'),
      act: 'Fix',
      ...(p ? { person: p } : {}),
      href: `/inbox?draft=${o.id}`,
      news: triedAt(o),
    });
  }
  const answered = new Set<string>();
  for (const r of replies) {
    const p = people.get(r.personId);
    if (!p) continue;
    answered.add(p.id);
    out.push({
      id: `reply-${r.messageId}`,
      kind: 'reply',
      title: p.displayName,
      sub: clip(r.snippet) || 'Wrote back',
      act: 'Reply',
      person: p,
      href: conversationHref(p.id),
    });
  }
  for (const s of asks) {
    const p = people.get(s.personId!);
    if (!p || answered.has(p.id)) continue;
    answered.add(p.id);
    out.push({
      id: `ask-${s.id}`,
      kind: 'question',
      title: p.displayName,
      sub: clip(s.reasonText),
      act: 'Answer',
      person: p,
      href: conversationHref(p.id),
    });
  }
  if (waiting.count)
    out.push({
      id: 'drafts',
      kind: 'drafts',
      title: waiting.count === 1 ? '1 message to send' : `${waiting.count} messages to send`,
      sub: 'Written and waiting in Drafts',
      act: 'Look',
      href: '/inbox',
    });
  return out;
}

const morningRow = (line: MorningLine): Notice => ({
  id: 'morning',
  kind: 'morning',
  title: line.kind === 'back' ? 'Back to your morning brief' : 'Morning brief',
  sub: line.started ? `${line.steps ?? 0} left` : stepsWords(line.steps ?? 0),
  act: line.started || line.kind === 'back' ? 'Resume' : 'Open',
  run: line.onClick,
  ...(line.onClose ? { dismiss: line.onClose } : {}),
});

/** The list, live: it follows the data, and a clock for calls coming up. */
export function useNotices(userId: string | undefined): Notice[] {
  const [minute, setMinute] = useState(0);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && setMinute((n) => n + 1), MIN);
    return () => clearInterval(t);
  }, []);
  useEffect(() => onBecameReady(() => setReady(true)), []);
  const read = useLiveQuery(
    () => (userId ? readNotices(userId).catch(() => [] as Notice[]) : []),
    [userId, minute],
  );
  const line = useMorningLine();
  return useMemo(() => {
    const rows = [...(read ?? [])];
    if (line) rows.unshift(morningRow(line));
    if (ready)
      rows.unshift({
        id: 'ready',
        kind: 'ready',
        title: 'Your people are in',
        sub: 'Everyone from your import is ready',
        act: 'See them',
        href: '/people',
        dismiss: () => setReady(false),
      });
    return rows.slice(0, ROWS);
  }, [read, line, ready]);
}

// ---- when it may speak up ---------------------------------------------------------------------------------

interface Told {
  /** the student has been here up to this moment: anything older is not news */
  seen: string;
  told: string[];
}
const keyOf = (userId: string) => `orbit:mascot:${userId}`;
function readTold(userId: string): Told {
  try {
    const t = JSON.parse(localStorage.getItem(keyOf(userId)) ?? 'null') as Told | null;
    if (t?.seen && Array.isArray(t.told)) return t;
  } catch {
    // a full or blocked store: it only means a line could be said twice
  }
  return { seen: new Date().toISOString(), told: [] };
}
function writeTold(userId: string, t: Told) {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify({ ...t, told: t.told.slice(-200) }));
  } catch {
    // as above
  }
}

export const quietHours = (d: Date) => d.getHours() >= 22 || d.getHours() < 8;

/** The line for what is new: one thing by name, several as a number. */
export function newsLine(
  news: Notice[],
): { text: string; quote?: string; act: string; one?: Notice } | undefined {
  const [first] = news;
  if (!first) return undefined;
  const replies = news.filter((n) => n.kind === 'reply');
  if (news.length > 1)
    return replies.length === news.length
      ? { text: says('manyWroteBack', { n: news.length }), act: 'See them' }
      : { text: says('thingsNeedYou', { n: news.length }), act: 'See them' };
  const name = first.person?.firstName || first.person?.displayName || first.title;
  const one = first;
  switch (first.kind) {
    case 'reply':
      return { text: says('wroteBack', { who: name }), quote: first.sub, act: 'Reply', one };
    case 'call':
      return {
        text: says('call', { who: name, when: first.sub.replace('Your call is ', '') }),
        act: 'Prep',
        one,
      };
    case 'failed':
      return {
        text: first.person ? says('notSentTo', { who: name }) : says('notSentToSomeone'),
        quote: first.sub,
        act: 'Fix',
        one,
      };
    default:
      return { text: `${first.title}.`, act: first.act, one };
  }
}

/**
 * Hands over what is new, once, at a moment that interrupts nothing: `busy` is asked again until it is not. Calls are
 * said at any hour; the rest waits out the night in the list.
 */
export function useNews(
  userId: string | undefined,
  notices: Notice[],
  busy: () => boolean,
  say: (news: Notice[]) => void,
) {
  const now = useRef({ notices, busy, say });
  now.current = { notices, busy, say };
  useEffect(() => {
    if (!userId) return;
    const told = readTold(userId);
    writeTold(userId, told);
    const look = () => {
      const { notices, busy, say } = now.current;
      const at = new Date();
      const news = notices.filter(
        (n) => n.news && !told.told.includes(n.id) && (n.kind === 'call' || n.news > told.seen),
      );
      const may = quietHours(at) ? news.filter((n) => n.kind === 'call') : news;
      if (!may.length || document.hidden || busy()) return;
      told.told.push(...may.map((n) => n.id));
      told.seen = at.toISOString();
      writeTold(userId, told);
      say(may);
    };
    const t = setInterval(look, 2000);
    return () => clearInterval(t);
  }, [userId]);
}

/** Someone is typing, or something is open over the page. */
export function studentBusy(lastKey: number): boolean {
  const el = document.activeElement;
  const field =
    el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  if (field && Date.now() - lastKey < 8000) return true;
  if (/[?&]prep=/.test(window.location.search)) return true;
  return [...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')].some(
    (d) => !d.closest('[data-mascot]'),
  );
}
