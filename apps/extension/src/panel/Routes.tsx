/**
 * The ways to the person on screen, drawn with the Map's own route cards: the best one open, the others a line each.
 * The card's action opens the message right there, in the app's own ask box.
 */
import type { Person } from '@orbit/core';
import type {
  ExtensionLookupResponse,
  ExtensionPerson,
  ExtensionProfile,
  ExtensionRoute,
} from '@orbit/core/extension';
import { useEffect, useMemo, useRef } from 'react';
import { AskNoteView, askedAgo } from '../../../web/src/components/friends/AskNoteView';
import { RouteCardView } from '../../../web/src/components/map/RouteCardView';
import {
  type RouteHost,
  RouteHostContext,
  type RouteNameProps,
} from '../../../web/src/components/map/routeHost';
import { Button, cx, Face, Skeleton, Working } from '../../../web/src/ui/basics';
import type { OrbitBridge } from '../shared/bridge';
import { routeKey } from './merge';
import type { Pads } from './state';
import { askProblem, firstWords, whyNotSent } from './words';

/** Someone on a route in the shape the app's cards read. */
const asPerson = (p: ExtensionPerson): Person =>
  ({
    id: p.id,
    displayName: p.displayName,
    firstName: p.firstName,
    photoUrl: p.photoUrl,
    linkedinUrl: p.linkedinUrl,
    currentTitle: p.title,
    currentOrganizationRaw: p.company,
    strength: p.strength,
    linkedinConnectedOn: p.linkedinConnectedOn,
  }) as Person;

/** A name that opens their page in Orbit, or their LinkedIn when Orbit has no page for them. */
export function PersonName({
  person,
  here,
  bridge,
  className,
  title,
  testId,
  children,
}: {
  person: Pick<ExtensionPerson, 'id' | 'displayName' | 'linkedinUrl' | 'inOrbit'>;
  /** they are the one on screen: their LinkedIn is already open */
  here?: boolean;
  bridge: OrbitBridge;
  className?: string;
  title?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  const shared = { title, 'data-name': person.displayName, 'data-testid': testId };
  if (person.inOrbit)
    return (
      <button
        type="button"
        onClick={() => void bridge.openOrbit(`/people/${encodeURIComponent(person.id)}`)}
        className={cx(className, 'max-w-full rounded-[4px] text-left hover:underline')}
        {...shared}
      >
        {children}
      </button>
    );
  if (person.linkedinUrl && !here)
    return (
      <a
        href={person.linkedinUrl}
        target="_blank"
        rel="noreferrer"
        className={cx(className, 'hover:underline')}
        {...shared}
      >
        {children}
      </a>
    );
  return (
    <span className={className} {...shared}>
      {children}
    </span>
  );
}

export function Routes({
  bridge,
  profile,
  person: who,
  answer,
  pads,
  again,
  picked,
  onPick,
  looking,
  onReorder,
}: {
  bridge: OrbitBridge;
  profile: ExtensionProfile;
  /** whose routes these are, for what is written on them */
  person: string;
  answer: ExtensionLookupResponse;
  pads: Pads;
  /** asks for the routes once more */
  again: () => void;
  picked?: string;
  onPick: (key: string) => void;
  /** LinkedIn is still being asked */
  looking?: boolean;
  /** there is a better order, shown when the student asks for it */
  onReorder?: () => void;
}) {
  const { target, people } = answer;
  const person = (id: string) => people[id] ?? (id === target.id ? target : undefined);
  const drawn = useMemo(
    () => new Map([...Object.values(people), target].map((p) => [p.id, asPerson(p)])),
    [people, target],
  );
  const host = useMemo<RouteHost>(() => {
    const friend = (id: string | undefined) => !!id && !!people[id]?.friend;
    return {
      useIsFriend: () => friend,
      opensWithFriend: (path) => path.hops.length > 1 && friend(path.hops[0]!.toId),
      Avatar: Face,
      Name: ({ person: p, className, title, children }: RouteNameProps) => (
        <PersonName
          person={people[p.id] ?? target}
          here={p.id === target.id}
          bridge={bridge}
          className={className}
          title={title}
          testId="reach-hop-name"
        >
          {children}
        </PersonName>
      ),
    };
  }, [people, target, bridge]);
  const list = useRef<HTMLDivElement>(null);
  const at = Math.max(
    0,
    answer.routes.findIndex((r) => routeKey(r) === picked),
  );
  return (
    <RouteHostContext value={host}>
      <div ref={list} tabIndex={-1} className="stagger space-y-3 outline-none" data-testid="routes">
        {answer.routes.map((r, i) => (
          <RouteCardView
            key={routeKey(r)}
            path={r}
            index={i}
            selected={i === at}
            onSelect={() => onPick(routeKey(r))}
            target={drawn.get(target.id)!}
            named={(id) => drawn.get(id)}
            reasons
            reading={() => false}
            pickHint="Open it"
            action={
              i === at && (
                <Act
                  bridge={bridge}
                  profile={profile}
                  route={r}
                  target={target}
                  person={person}
                  padKey={`${who}|${routeKey(r)}`}
                  pads={pads}
                  again={again}
                />
              )
            }
          />
        ))}
      </div>
      {/* under the cards, where coming and going moves none of them */}
      {looking ? (
        <p
          className="loading-in flex items-center gap-2 text-[13px] text-ink-2"
          aria-busy="true"
          data-testid="routes-looking"
        >
          <Working className="text-ink-3" />
          Looking for more ways in
        </p>
      ) : (
        onReorder && (
          <div>
            <button
              type="button"
              className="inline-flex rounded-[4px]"
              onClick={() => {
                onReorder();
                list.current?.focus();
              }}
              data-testid="reach-order-changed"
            >
              {/* the app's Chip, as the Map has it here (ui/index.tsx brings the router and the database with it) */}
              <span className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] border border-[#f3dfb8] bg-warn-soft px-1.5 text-[12px] font-medium leading-none text-warn">
                Order changed · refresh
              </span>
            </button>
          </div>
        )
      )}
    </RouteHostContext>
  );
}

/** What the open card does: ask for the intro, or write to someone the student knows. */
function Act({
  bridge,
  profile,
  route,
  target,
  person,
  padKey: key,
  pads,
  again,
}: {
  bridge: OrbitBridge;
  profile: ExtensionProfile;
  route: ExtensionRoute;
  target: ExtensionPerson;
  person: (id: string) => ExtensionPerson | undefined;
  padKey: string;
  pads: Pads;
  again: () => void;
}) {
  const pad = pads.get(key);
  const set = (change: Parameters<Pads['set']>[1]) => pads.set(key, change);
  const button = useRef<HTMLButtonElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  // the caret and the focus follow what the student just did, never a message that is only shown again
  const pressed = useRef(false);
  const { ask } = route;
  const first = person(route.hops[0]!.toId);
  const name = first?.firstName || 'them';
  const known = ask.kind === 'write' ? undefined : ask.asked;
  const asked = pad.asked?.at ? pad.asked : (known ?? pad.asked);
  const state = asked ? 'asked' : pad.open ? 'note' : 'button';
  useEffect(() => {
    if (!pressed.current) return;
    if (state === 'button') button.current?.focus();
    if (state === 'asked') said.current?.focus();
  }, [state]);

  const linkedinUrl = (ask.kind === 'person' && ask.linkedinUrl) || first?.linkedinUrl;
  const openChat = async (text?: string) => {
    try {
      await bridge.openMessage({ linkedinUrl }, text);
      set({ problem: undefined });
    } catch {
      set({
        problem: `LinkedIn did not open. Your message is copied: paste it into your chat with ${name}.`,
      });
    }
  };

  if (ask.kind === 'write')
    return (
      <div className="space-y-2">
        <Button
          size="sm"
          variant="primary"
          loading={pad.busy}
          onClick={async () => {
            set({ busy: true, problem: undefined });
            await bridge
              .openMessage({
                linkedinUrl: target.linkedinUrl ?? `https://www.linkedin.com/in/${profile.slug}/`,
                memberId: profile.memberId,
              })
              .then(
                () => set({ busy: false }),
                () => set({ busy: false, problem: 'LinkedIn did not open the chat. Try again.' }),
              );
          }}
          data-testid="route-action"
        >
          Message {target.firstName || target.displayName}
        </Button>
        {pad.problem && <Problem>{pad.problem}</Problem>}
      </div>
    );

  if (asked) {
    const when = asked.at && askedAgo(asked.at);
    const sent = 'sent' in asked ? asked.sent : undefined;
    const why = ask.kind === 'friend' ? whyNotSent(pad.asked?.why ?? ask.why, name) : undefined;
    return (
      <div className="space-y-2">
        <p
          ref={said}
          tabIndex={-1}
          role="status"
          className="text-[13px] leading-[18px] text-ink-2 outline-none"
          data-testid="route-asked"
        >
          {!when
            ? askProblem('already_asked', name)
            : ask.kind === 'person'
              ? linkedinUrl
                ? `Opened in LinkedIn ${when}.`
                : `Copied ${when}.`
              : sent
                ? `Sent on LinkedIn ${when}. Waiting on ${name}.`
                : `In Orbit only${why ? `: ${why}` : ''}. Asked ${when}, waiting on ${name}.`}
        </p>
        {ask.kind === 'person' && linkedinUrl && (
          <Button size="sm" onClick={() => void openChat(pad.text)} data-testid="route-open-chat">
            Open chat with {name}
          </Button>
        )}
        {pad.problem && <Problem>{pad.problem}</Problem>}
      </div>
    );
  }

  if (!pad.open)
    return (
      <Button
        ref={button}
        size="sm"
        variant="primary"
        onClick={() => {
          pressed.current = true;
          // the words the student starts from stay, whatever a later answer says about the route
          set({ open: true, text: pad.text ?? firstWords(route, target, person) });
        }}
        data-testid="route-action"
      >
        Ask {name} for an intro
      </Button>
    );

  const send = async (note: string) => {
    if (pad.busy) return;
    pressed.current = true;
    // what is on screen goes into the pad, so the words are there whatever becomes of the ask
    set({ busy: true, problem: undefined, text: note });
    if (ask.kind === 'person') await navigator.clipboard?.writeText(note).catch(() => undefined);
    const r = await bridge
      .ask(
        ask.kind === 'friend'
          ? {
              kind: 'friend',
              friendUserId: ask.friendUserId,
              targetPersonId: ask.targetPersonId,
              note,
              linkedin: ask.linkedin,
            }
          : {
              kind: 'person',
              introducerPersonId: ask.personId,
              profile,
              note,
              route: { hops: route.hops, score: route.score, band: route.band },
            },
      )
      .catch(() => ({ ok: false, error: 'no_answer' }) as const);
    if (!r.ok && r.error === 'already_asked') {
      // it got there: from another window, or on a first try whose answer never came
      set({
        busy: false,
        open: false,
        asked: ask.kind === 'person' ? { at: new Date().toISOString() } : {},
      });
      // the routes, read again, say when
      if (ask.kind === 'friend') again();
      else if (linkedinUrl) await openChat(note);
      return;
    }
    if (!r.ok) {
      set({ busy: false, problem: askProblem(r.error, name, 'message' in r ? r.message : undefined) });
      return;
    }
    set({
      busy: false,
      open: false,
      asked: {
        at: r.value.at,
        sent: r.value.sent,
        why: r.value.why ?? (ask.kind === 'friend' ? ask.why : undefined),
      },
    });
    if (ask.kind === 'person' && linkedinUrl) await openChat(note);
  };
  const why = ask.kind === 'friend' ? whyNotSent(ask.why, name) : undefined;
  return (
    // the message takes the card's whole width, past the column the photos stand in
    <div
      className="-ml-[38px]"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || pad.busy) return;
        e.stopPropagation();
        pressed.current = true;
        set({ open: false, problem: undefined });
      }}
    >
      <AskNoteView
        stacked
        autoFocus={pressed.current}
        to={name}
        note={pad.text ?? firstWords(route, target, person)}
        onNote={(text) => set({ text })}
        busy={pad.busy}
        problem={pad.problem}
        goes={
          ask.kind === 'friend'
            ? ask.linkedin
              ? `Goes to ${name} on LinkedIn and in Orbit.`
              : `Goes to ${name} in Orbit only${why ? `: ${why}` : ''}.`
            : linkedinUrl
              ? `Opens your LinkedIn chat with ${name}. You press Send there.`
              : `${name} is not on Orbit. Copy this and send it to them yourself.`
        }
        send={
          ask.kind === 'friend'
            ? `Ask ${name}${ask.linkedin ? ' on LinkedIn' : ''}`
            : linkedinUrl
              ? 'Open in LinkedIn'
              : 'Copy message'
        }
        onSend={(text) => void send(text)}
        onClose={() => {
          pressed.current = true;
          set({ open: false, problem: undefined });
        }}
      />
    </div>
  );
}

function Problem({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[13px] leading-[18px] text-bad" role="alert" data-testid="route-problem">
      {children}
    </p>
  );
}

/** The cards while the routes are found: the same boxes at the same heights, so nothing moves when they land. */
export function RoutesLoading({ name }: { name: string }) {
  return (
    <div
      className="loading-in space-y-3"
      role="status"
      aria-busy="true"
      aria-label={`Finding ways to ${name}`}
      data-testid="routes-loading"
    >
      <div className="relative rounded-[12px] border border-line p-3">
        <Skeleton className="absolute top-3 right-3 h-9 w-9 rounded-full" />
        <div className="-mt-1.5 pr-12">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex h-12 items-center gap-2.5">
              <Skeleton className="h-7 w-7 shrink-0 rounded-full" />
              {i > 0 && (
                <span className="flex-1 space-y-2">
                  <Skeleton className="h-2.5 w-28" />
                  <Skeleton className="h-2 w-40 max-w-full" />
                </span>
              )}
            </div>
          ))}
        </div>
        <div className="mt-2 pl-[38px]">
          <Skeleton className="h-8 w-40" />
        </div>
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="flex h-[62px] items-center gap-3 rounded-[12px] border border-line px-3">
          <Skeleton className="h-[22px] w-10 rounded-full" />
          <Skeleton className="h-[22px] w-[22px] rounded-full" />
          <Skeleton className="h-2.5 w-20" />
          <Skeleton className="ml-auto h-9 w-9 rounded-full" />
        </div>
      ))}
    </div>
  );
}
