/**
 * The tiles that follow the exact next actions in the Next steps strip: people worth meeting for the student's career,
 * from what Discover reads, a few at a time as the end of the strip comes into view (engine/careerFeed.ts). Each tile
 * does what Discover's card does for that person, from the tile: write, warm up, ask for an intro. Nothing is sent
 * from here. When the people in hand are all shown, more are looked for (within Discover's daily search budget), and
 * when there are none the strip says so plainly.
 */
import type { User } from '@orbit/core';
import { Bookmark, MessageSquare, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { startWarmUpOrOutreach } from '../engine/brief';
import { endNote, FEED_STEP, feedPool, reasonBullets } from '../engine/careerFeed';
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
  undoFoundSave,
} from '../engine/discoverFeed';
import { requestIntro } from '../engine/drafts';
import {
  dismissRecommendation,
  outreachChannelFor,
  type RecommendationDismissReason,
  restoreRecommendation,
} from '../engine/recommend';
import { useViewState } from '../state/viewState';
import { useToast } from '../ui';
import type { StripItem, StripMore } from './SuggestionStrip';

const NOT_NOW: RecommendationDismissReason = 'not_now';

/**
 * The words on a tile: one of three kinds of next step, never more. A warm-up ends in a connection request; an intro
 * ask is a kind of first message (the friend it goes through is in the bullets).
 */
export function careerAction(c: DiscoverCard): string {
  return c.action === 'warm_up' ? 'Connection request' : 'First message';
}

const ICON = { intro: MessageSquare, warm_up: UserPlus, write: MessageSquare, save: Bookmark } as const;

function lineOf(c: DiscoverCard): string | undefined {
  if (c.kind === 'found')
    return [c.role ?? c.entry.title, c.entry.company].filter(Boolean).join(' · ') || undefined;
  return [c.person.currentTitle, c.person.currentOrganizationRaw].filter(Boolean).join(' · ') || undefined;
}

export function useCareerFeed(user: User | undefined): { items: StripItem[]; more?: StripMore } {
  const nav = useNavigate();
  const toast = useToast();
  // kept while the page is away: coming back shows the same people at once, so the strip is as tall as it was and the
  // page opens where it was left
  const kept = `next-steps:people:${user?.id ?? ''}`;
  const [view, setView] = useViewState<DiscoverView | undefined>(`${kept}:view`, undefined);
  const [shown, setShown] = useViewState(`${kept}:shown`, 0);
  const [gone, setGone] = useViewState<ReadonlySet<string>>(`${kept}:gone`, () => new Set());
  const [note, setNote] = useViewState<string | undefined>(`${kept}:note`, undefined);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string>();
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

  const onMore = useCallback(async () => {
    if (!user || now.current.loading || now.current.note) return;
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
      setLoading(false);
    }
  }, [user, setView, setShown, setNote]);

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
      return nav(r ? `/inbox?card=${r.suggestion.id}` : `/map?reach=${targetId}`);
    };
    const doNetwork = async (c: NetworkCard) => {
      const p = c.person;
      if (c.action === 'intro') {
        leave(c.id);
        return askFor(c.introducer?.id, p.id, c.metrics.reach);
      }
      if (c.action === 'write') return nav(`/people/${p.id}?draft=outreach&channel=${outreachChannelFor(p)}`);
      const r = await startWarmUpOrOutreach(user, p.id, outreachChannelFor(p), 'recommendation', {});
      leave(c.id);
      if (r.draft) return nav(`/people/${p.id}`);
      toast.push({
        text: `Warm-up started for ${p.firstName}. The first step is in Drafts.`,
        tone: 'good',
        ttl: 8000,
        action: { label: 'Open in Drafts', onClick: () => nav(`/inbox?person=${p.id}`) },
      });
    };
    const doFound = async (c: FoundCard) => {
      const first = c.entry.name.split(/\s+/)[0];
      const r = await actOnFound(user, c.entry.memberId, c.action);
      if (!r.ok) {
        toast.push({ text: r.message, tone: 'bad', ttl: 6000 });
        return;
      }
      leave(c.id);
      if (c.action === 'intro') return askFor(c.colleague?.personId, r.personId);
      // a first message is written at once, as for someone already in People
      if (c.action === 'write') return nav(`/people/${r.personId}?draft=outreach`);
      if (c.action === 'warm_up')
        toast.push({
          text: `Warm-up started for ${first}. The first step is in Drafts.`,
          tone: 'good',
          ttl: 8000,
          action: { label: 'Open in Drafts', onClick: () => nav(`/inbox?person=${r.personId}`) },
        });
      else
        toast.push({
          text: `Added ${first} to To contact.`,
          tone: 'good',
          ttl: 8000,
          action: {
            label: 'Undo',
            onClick: () => {
              back(c.id);
              void undoFoundSave(user, c.entry.memberId, {
                personId: r.personId,
                created: r.created,
                marked: r.marked,
                chatId: r.chatId,
                chatAdded: r.chatAdded,
              });
            },
          },
        });
    };
    return feedPool(view, gone)
      .slice(0, shown)
      .map((c): StripItem => {
        const Icon = ICON[c.action];
        const key = `disc:${c.id}`;
        return {
          key,
          person:
            c.kind === 'found'
              ? {
                  id: c.id,
                  displayName: c.name,
                  firstName: c.name.split(/\s+/)[0] ?? c.name,
                  photoUrl: c.entry.pictureUrl,
                }
              : c.person,
          href: c.kind === 'found' ? c.entry.profileUrl : undefined,
          line: lineOf(c),
          action: careerAction(c),
          actionFull: `${careerAction(c)}: ${c.name}`,
          icon: <Icon size={13} aria-hidden />,
          bullets: [
            ...(c.action === 'intro'
              ? [
                  {
                    text: `Via ${(c.kind === 'found' ? c.colleague?.firstName : c.introducer?.firstName) ?? 'a friend'}`,
                    full: c.why.find((w) => w.kind === 'warm_path' || w.kind === 'colleague')?.text,
                  },
                ]
              : []),
            ...reasonBullets(c),
          ].slice(0, 3),
          busy: busy === key,
          onDo: async () => {
            setBusy(key);
            try {
              await (c.kind === 'found' ? doFound(c) : doNetwork(c));
            } finally {
              setBusy(undefined);
            }
          },
          dismissLabel: `Not now: ${careerAction(c)}, ${c.name}`,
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
  }, [user, view, gone, shown, busy, nav, toast, setGone]);

  // one function for as long as the user is the same: the strip asks again only when something it shows changes
  const more = useCallback(() => {
    void onMore();
  }, [onMore]);
  return { items, more: user ? { onMore: more, busy: loading, note } : undefined };
}
