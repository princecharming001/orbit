/**
 * Prep, opened where the student is. The deck used to belong to the person's page, so "Prep" on Chats, on a card in
 * Drafts or in the chat moved the student to that page first, and closing the deck left them there. One host in the
 * shell now draws the deck over whatever page is on screen: closing it (or Back, once) returns to exactly that page.
 *
 * Which deck is open rides on the history entry (`state.prepFor`), not on the address: the page underneath keeps its
 * own address, a reload keeps the deck, and Back closes it. A link to `/people/:id?prep=1` still opens the deck on
 * the person's page, which is what the chat's side panel and old links use.
 */
import { keepTouch, MESSAGE_KIND_LABELS, TOUCHPOINT_LABELS } from '@orbit/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { useContext, useMemo } from 'react';
import { Link, type LinkProps, useLocation, useNavigate } from 'react-router-dom';
import { db } from '../../db/schema';
import { useSources } from '../../engine/sources';
import { useSession } from '../../state/session';
import { InPanel } from '../BackLink';
import { PrepDeck } from './PrepDeck';

interface PrepState {
  prepFor?: string;
}

/** Open the Prep deck for a person over the page the student is on. */
export function useOpenPrep(): (personId: string) => void {
  const nav = useNavigate();
  const loc = useLocation();
  const inPanel = useContext(InPanel);
  return (personId) => {
    // inside the chat's side panel the person's page carries the deck, as it always has
    if (inPanel) {
      nav(`/people/${personId}?tab=facts&prep=1`);
      return;
    }
    nav(
      { pathname: loc.pathname, search: loc.search, hash: loc.hash },
      { state: { ...((loc.state as object | null) ?? {}), prepFor: personId } },
    );
  };
}

/** The deck for the entry on screen, when it has one. Mounted once, in the shell. */
export function PrepHost() {
  const loc = useLocation();
  const nav = useNavigate();
  const personId = (loc.state as PrepState | null)?.prepFor;
  if (!personId) return null;
  // the entry was added to open the deck: closing it is going back to the page as it was
  return <PrepFor key={personId} personId={personId} onClose={() => nav(-1)} />;
}

/** One person's deck, with what it reads about them (the same reads their page makes). */
function PrepFor({ personId, onClose }: { personId: string; onClose: () => void }) {
  const { user } = useSession();
  const userId = user?.id ?? '';
  const person = useLiveQuery(() => db.people.get(personId), [personId]);
  const chats = useLiveQuery(() => db.chats.where('personId').equals(personId).toArray(), [personId]) ?? [];
  const tpsQ = useLiveQuery(() => db.touchpoints.where('personId').equals(personId).toArray(), [personId]);
  const inUse = useSources(user?.id)?.inUse;
  const tps = useMemo(() => (tpsQ ?? []).filter((t) => keepTouch(t.kind, inUse ?? new Set())), [tpsQ, inUse]);
  const facts =
    useLiveQuery(
      () =>
        db.facts
          .where('personId')
          .equals(personId)
          .filter((f) => !f.deletedAt)
          .toArray(),
      [personId],
    ) ?? [];
  const items =
    useLiveQuery(() => db.actionItems.where('personId').equals(personId).toArray(), [personId]) ?? [];
  const drafts =
    useLiveQuery(() => db.outbound.where('personId').equals(personId).toArray(), [personId]) ?? [];
  const eventsQ = useLiveQuery(
    () =>
      db.events
        .where('userId')
        .equals(userId)
        .filter((e) => e.attendeePersonIds.includes(personId) && e.status !== 'cancelled')
        .toArray(),
    [personId, userId],
  );
  const events = eventsQ ?? [];
  const resumeFacets =
    useLiveQuery(async () => {
      if (!userId) return [];
      const current = (await db.resumes.where('userId').equals(userId).toArray()).filter((r) => r.isCurrent);
      if (!current.length) return [];
      return db.resumeFacets
        .where('resumeId')
        .anyOf(current.map((r) => r.id))
        .toArray();
    }, [userId]) ?? [];
  // wait for the calendar too: without it the first card says "No time set yet." for a moment before the time arrives
  if (!person || eventsQ === undefined) return null;
  const chat = chats.find((c) => c.stage !== 'archived') ?? chats[0];
  const timeline = [
    ...tps.map((t) => ({ at: t.occurredAt, text: t.summary ?? TOUCHPOINT_LABELS[t.kind] ?? 'Interaction' })),
    // a sent message already logged as a touchpoint is one entry, not two
    ...drafts
      .filter((d) => d.status === 'sent' && !tps.some((t) => t.refTable === 'outbound' && t.refId === d.id))
      .map((d) => ({
        at: d.sentAt!,
        text: `${MESSAGE_KIND_LABELS[d.kind]} sent ${d.channel === 'linkedin' ? 'on LinkedIn' : d.channel === 'gmail' ? 'by email' : 'as copied text'}`,
      })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const nextEvent = events
    .filter((e) => new Date(e.endAt).getTime() > Date.now())
    .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  // the booked chat's time has passed and the chat has not moved on yet: prep is for that one
  const pastEvent =
    chat?.stage === 'scheduled' && !nextEvent && chat.scheduledEventId
      ? events.find((e) => e.id === chat.scheduledEventId)
      : undefined;
  return (
    <PrepDeck
      person={person}
      chat={chat}
      chats={chats}
      event={nextEvent ?? pastEvent}
      facts={facts}
      timeline={timeline}
      items={items}
      resumeFacets={resumeFacets}
      onClose={onClose}
    />
  );
}

/**
 * A link that opens someone's Prep over this page. Its address is their page with the deck, so a new tab or a
 * copied link still works; with nobody to prep for it is a plain link to `fallback`.
 */
export function PrepLink({
  personId,
  fallback = '/chats',
  onClick,
  ...rest
}: { personId?: string; fallback?: string } & Omit<LinkProps, 'to'>) {
  const open = useOpenPrep();
  if (!personId) return <Link {...rest} to={fallback} onClick={onClick} />;
  return (
    <Link
      {...rest}
      to={`/people/${personId}?tab=facts&prep=1`}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open(personId);
      }}
    />
  );
}
