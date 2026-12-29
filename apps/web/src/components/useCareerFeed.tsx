/**
 * The people that lead the Next steps strip: worth meeting for the student's goals and knowing many of the same people,
 * from what Discover reads, six at a time as the end of the strip comes into view (engine/careerFeed.ts). Pressing one
 * writes the message to them (or the ask to a friend who can introduce them) and opens it to read first (`go`): nothing
 * is sent from here.
 * When the people in hand are all shown, more are looked for (within Discover's daily search budget), and when there
 * are none the strip says so plainly.
 */
import type { User } from '@orbit/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endNote, FEED_STEP, feedPool } from '../engine/careerFeed';
import {
  actOnFound,
  type DiscoverCard,
  type DiscoverView,
  discoverView,
  dismissFound,
  type FoundCard,
  loadMoreDiscover,
  type NetworkCard,
  restoreFound,
} from '../engine/discoverFeed';
import { requestIntro } from '../engine/drafts';
import { type StepTarget, writeTarget } from '../engine/nextActions';
import {
  dismissRecommendation,
  outreachChannelFor,
  type RecommendationDismissReason,
  restoreRecommendation,
} from '../engine/recommend';
import { useViewState } from '../state/viewState';
import { useToast, useWorking } from '../ui';
import type { StripItem, StripMore } from './SuggestionStrip';

const NOT_NOW: RecommendationDismissReason = 'not_now';

/** "Product Manager at Figma", or as much of it as is known. */
export const tagline = (title?: string | null, company?: string | null): string | undefined =>
  title && company ? `${title} at ${company}` : title || company || undefined;

function lineOf(c: DiscoverCard): string | undefined {
  if (c.kind === 'found') return tagline(c.role ?? c.entry.title, c.entry.company) ?? c.entry.headline;
  return tagline(c.person.currentTitle, c.person.currentOrganizationRaw);
}

export function useCareerFeed(
  user: User | undefined,
  /** open what a press made */
  go: (t: StepTarget) => void,
): { items: StripItem[]; more?: StripMore } {
  const toast = useToast();
  // kept while the page is away: coming back shows the same people at once, so the strip is as tall as it was and the
  // page opens where it was left
  const kept = `next-steps:people:${user?.id ?? ''}`;
  const [view, setView] = useViewState<DiscoverView | undefined>(`${kept}:view`, undefined);
  const [shown, setShown] = useViewState(`${kept}:shown`, 0);
  const [gone, setGone] = useViewState<ReadonlySet<string>>(`${kept}:gone`, () => new Set());
  const [note, setNote] = useViewState<string | undefined>(`${kept}:note`, undefined);
  const [loading, setLoading] = useState(false);
  const { isBusy, run } = useWorking();
  // what the async steps read after an await: the latest of each, never the render they began in
  const now = useRef({ view, shown, gone, loading, note });
  now.current = { view, shown, gone, loading, note };

  // what was kept is read again once, in the background: someone written to meanwhile leaves the strip
  useEffect(() => {
    if (!user || !now.current.view) return;
    let live = true;
    void discoverView(user, new Date())
      .then((v) => live && setView(v))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [user, setView]);

  const working = useRef(false);
  const onMore = useCallback(async () => {
    if (!user || working.current || now.current.note) return;
    working.current = true;
    setLoading(true);
    try {
      let v = now.current.view;
      if (!v) {
        v = await discoverView(user, new Date());
        setView(v);
      }
      if (feedPool(v, now.current.gone).length > now.current.shown) {
        setShown(now.current.shown + FEED_STEP);
        return;
      }
      // everyone in hand is on the strip: ask for more people, once
      const out = await loadMoreDiscover(user);
      if (out.status === 'ok' && out.added > 0) {
        v = await discoverView(user, new Date());
        setView(v);
        if (feedPool(v, now.current.gone).length > now.current.shown) {
          setShown(now.current.shown + FEED_STEP);
          return;
        }
      }
      setNote(endNote(out.status === 'ok' ? { status: 'none' } : out));
    } catch {
      setNote(endNote({ status: 'error', message: '' }));
    } finally {
      working.current = false;
      setLoading(false);
    }
  }, [user, setView, setShown, setNote]);
  // the first of them are looked for as the page opens: they lead the strip
  useEffect(() => {
    if (!now.current.view) void onMore();
  }, [onMore]);

  const items = useMemo<StripItem[]>(() => {
    if (!user || !view) return [];
    const leave = (id: string) => setGone((cur) => new Set(cur).add(id));
    const back = (id: string) =>
      setGone((cur) => {
        const next = new Set(cur);
        next.delete(id);
        return next;
      });
    // an intro is drafted here, like an intro on the exact actions: the ask to the friend opens on its card in
    // Drafts. The map is only the way when Orbit cannot draft it (one of them is gone from People).
    const askFor = async (viaId: string | undefined, targetId: string, score?: number) => {
      const r = viaId
        ? await requestIntro(user, viaId, targetId, score !== undefined ? { path: { score } } : {})
        : undefined;
      go(r ? { row: r.suggestion.id } : { page: `/map?reach=${targetId}` });
    };
    const doNetwork = async (c: NetworkCard) => {
      const p = c.person;
      if (c.action === 'intro') {
        leave(c.id);
        return askFor(c.introducer?.id, p.id, c.metrics.reach);
      }
      go(await writeTarget(user, p.id, 'outreach', outreachChannelFor(p)));
      leave(c.id);
    };
    const doFound = async (c: FoundCard) => {
      const r = await actOnFound(user, c.entry.memberId, c.action === 'intro' ? 'intro' : 'write');
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad', ttl: 6000 });
        return;
      }
      if (c.action === 'intro') {
        leave(c.id);
        return askFor(c.colleague?.personId, r.personId);
      }
      // a first message is written at once, as for someone already in People
      go(await writeTarget(user, r.personId));
      leave(c.id);
    };
    return feedPool(view, gone)
      .slice(0, shown)
      .map((c): StripItem => {
        const via = c.kind === 'found' ? c.colleague?.firstName : c.introducer?.firstName;
        const full =
          c.action === 'intro' && via ? `Ask ${via} to introduce you to ${c.name}` : `Write to ${c.name}`;
        const key = `disc:${c.id}`;
        return {
          key,
          person:
            c.kind === 'found'
              ? {
                  id: c.id,
                  displayName: c.name,
                  firstName: c.name.split(/\s+/)[0] ?? c.name,
                  photoUrl: c.photoUrl ?? c.entry.pictureUrl,
                }
              : c.person,
          line: lineOf(c),
          action: full,
          busy: isBusy(key),
          onDo: () =>
            void run(
              key,
              `${c.action === 'intro' && via ? `Asking ${via}` : `Writing to ${c.name.split(/\s+/)[0]}`}…`,
              () => (c.kind === 'found' ? doFound(c) : doNetwork(c)),
            ),
          dismissLabel: `Not now: ${c.name}`,
          onDismiss: async () => {
            leave(c.id);
            if (c.kind === 'found') await dismissFound(user.id, c.entry.memberId, NOT_NOW);
            else await dismissRecommendation(user.id, c.rec.id, NOT_NOW);
            toast.push({
              text: `Put away for now. Orbit learns from this for the next people it finds.`,
              ttl: 6000,
              action: {
                label: 'Undo',
                onClick: () => {
                  back(c.id);
                  if (c.kind === 'found') void restoreFound(user.id, c.entry.memberId);
                  else void restoreRecommendation(c.rec.id);
                },
              },
            });
          },
        };
      });
  }, [user, view, gone, shown, isBusy, run, go, toast, setGone]);

  // one function for as long as the user is the same: the strip asks again only when something it shows changes
  const more = useCallback(() => {
    void onMore();
  }, [onMore]);
  return { items, more: user ? { onMore: more, busy: loading, note } : undefined };
}
