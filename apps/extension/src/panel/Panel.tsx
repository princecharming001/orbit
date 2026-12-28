/**
 * The sidebar beside a LinkedIn profile: who can introduce the student to the person on screen, and the ask. It draws
 * what the bridge gives it, with the app's own components.
 */
import type { ExtensionPerson, ExtensionProfile } from '@orbit/core/extension';
import { UserRound, Users } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Logo } from '../../../web/src/components/Logo';
import { Button, Face, Skeleton } from '../../../web/src/ui/basics';
import { RowMenu } from '../../../web/src/ui/RowMenu';
import { StateCardView, type StateTone } from '../../../web/src/ui/StateCardView';
import type { Failure, ImportState, OrbitBridge, PanelState } from '../shared/bridge';
import { ImportFull, ImportIntro, ImportLine } from './Import';
import { routeKey } from './merge';
import { PersonName, Routes, RoutesLoading } from './Routes';
import { profileKey, studentOf, useLook, usePads, usePanelState } from './state';
import { connections, firstName, roleOf } from './words';

/** How long the line stays once every connection is in. */
export const DONE_SHOWN_MS = 8000;

export function Panel({ bridge }: { bridge: OrbitBridge }) {
  const s = usePanelState(bridge);
  const { look, again, refresh } = useLook(bridge, s);
  const pads = usePads(studentOf(s));
  const [picked, setPicked] = useState<Record<string, string>>({});
  // the student asked for the import from the menu or an empty answer: what it does comes first
  const [adding, setAdding] = useState(false);
  const importing = s.import.phase === 'running' || s.import.phase === 'paused';
  const justDone = useJustDone(s.import);
  const network = s.account?.network;
  const none = !!network && !network.connections && !network.waiting && s.import.phase === 'idle';
  useEffect(() => {
    if (s.import.phase === 'running' || !s.signedIn) setAdding(false);
  }, [s.import.phase, s.signedIn]);

  if (!s.ready) return <Frame>{null}</Frame>;
  if (!s.signedIn) return <SignedOut bridge={bridge} />;

  const start = () => {
    setAdding(false);
    void bridge.startImport();
  };
  // said before the first run of this extension, whatever brought the connections Orbit already has
  const add = () => (network?.from === 'extension' || s.import.phase !== 'idle' ? start() : setAdding(true));

  const profile = s.ownProfile ? undefined : s.profile;
  const key = profile && profileKey(profile);
  // one address can stand for two people in turn: what is picked and written belongs to the person
  const person = `${key}|${look?.who?.key ?? ''}`;
  let main: ReactNode;
  let full = false;
  if (adding) main = <ImportIntro account={s.account} onStart={start} onLater={() => setAdding(false)} />;
  else if (profile && key) {
    const answer = look?.value;
    const target = answer?.target;
    // the best route opens, unless the student is writing on another
    const reorderRoutes = () => {
      const pad = (r: string) => pads.get(`${person}|${r}`);
      const shown = answer?.routes.map(routeKey) ?? [];
      const open = shown.find((r) => r === picked[person]) ?? shown[0];
      const best = look?.pending?.routes[0];
      const next = open && pad(open).open ? open : best && routeKey(best);
      if (next) setPicked((p) => ({ ...p, [person]: next }));
      refresh((r) => !!(pad(r).open || pad(r).text || pad(r).asked));
    };
    const name = target?.firstName || firstName(profile.name);
    main = (
      <div key={key} className="space-y-3" data-testid="on-profile" data-slug={key}>
        <Header bridge={bridge} profile={profile} target={target} />
        <p className="sr-only" role="status">
          {answer && !look?.deeper
            ? answer.routes.length
              ? `${answer.routes.length} ${answer.routes.length === 1 ? 'way' : 'ways'} to ${name}`
              : ''
            : ''}
        </p>
        {answer?.self ? (
          <You />
        ) : answer?.routes.length ? (
          <Routes
            bridge={bridge}
            profile={profile}
            answer={answer}
            key={person}
            person={person}
            pads={pads}
            again={again}
            picked={picked[person]}
            onPick={(r) => setPicked((p) => ({ ...p, [person]: r }))}
            looking={look?.deeper}
            onReorder={look?.pending && reorderRoutes}
          />
        ) : look?.error ? (
          <LookFailed error={look.error} again={again} signIn={() => void bridge.signIn()} />
        ) : answer && !look?.deeper ? (
          none ? (
            <ImportIntro account={s.account} onStart={start} />
          ) : (
            <NoRoutes bridge={bridge} name={name} state={s} />
          )
        ) : (
          <RoutesLoading name={name} />
        )}
      </div>
    );
  } else if (importing) {
    full = true;
    main = <ImportFull bridge={bridge} at={s.import} />;
  } else if (none) main = <ImportIntro account={s.account} onStart={start} />;
  else if (s.ownProfile) main = <You />;
  else main = <NoProfile onLinkedIn={s.onLinkedIn} />;

  return (
    <Frame
      footer={
        <>
          {!full && (importing || justDone) && <ImportLine bridge={bridge} at={s.import} />}
          <Account bridge={bridge} state={s} onAdd={add} />
        </>
      }
    >
      {main}
    </Frame>
  );
}

/** True for a moment after an import this sidebar watched has finished. */
function useJustDone(at: ImportState): boolean {
  const [done, setDone] = useState(false);
  const was = useRef(at.phase);
  useEffect(() => {
    const finished = was.current === 'running' && at.phase === 'done';
    was.current = at.phase;
    setDone(finished);
    if (!finished) return;
    const t = setTimeout(() => setDone(false), DONE_SHOWN_MS);
    return () => clearTimeout(t);
  }, [at.phase]);
  return done;
}

function Frame({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex h-dvh flex-col bg-canvas">
      <main className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">{children}</main>
      {footer && <footer className="shrink-0 border-t border-line px-4 py-2">{footer}</footer>}
    </div>
  );
}

/** Who is on screen, laid out as the Map's panel has them over their routes. */
function Header({
  bridge,
  profile,
  target,
}: {
  bridge: OrbitBridge;
  profile: ExtensionProfile;
  target?: ExtensionPerson;
}) {
  const name = target?.displayName || profile.name;
  const role = roleOf(profile, target);
  return (
    <div className="flex items-center gap-3" data-testid="who">
      <Face
        name={name}
        src={target?.photoUrl}
        fresh={profile.photoUrl}
        id={target?.id ?? profile.slug}
        size={40}
      />
      <div className="min-w-0">
        <h1 className="truncate font-medium">
          {target ? (
            <PersonName person={target} here bridge={bridge}>
              {name}
            </PersonName>
          ) : (
            name
          )}
        </h1>
        {role && (
          <p className="truncate text-[12px] text-ink-3" title={role}>
            {role}
          </p>
        )}
      </div>
    </div>
  );
}

function SignedOut({ bridge }: { bridge: OrbitBridge }) {
  return (
    <Frame>
      <div className="fade-up flex flex-col items-center px-4 py-12 text-center" data-testid="signed-out">
        <Logo size={40} />
        <p className="mt-4 text-balance text-[16px] font-medium leading-snug tracking-[-0.01em]">
          See who can introduce you
        </p>
        <Button variant="primary" className="mt-5" onClick={() => void bridge.signIn()} data-testid="sign-in">
          Sign in
        </Button>
      </div>
    </Frame>
  );
}

const You = () => <StateCardView icon={UserRound} title="This is you" testId="own-profile" />;

const NoProfile = ({ onLinkedIn }: { onLinkedIn: boolean }) => (
  <StateCardView
    icon={UserRound}
    title={onLinkedIn ? "Open someone's profile" : 'Open a profile on LinkedIn'}
    body="Your ways to them show here."
    testId={onLinkedIn ? 'no-profile' : 'not-linkedin'}
  />
);

function NoRoutes({ bridge, name, state }: { bridge: OrbitBridge; name: string; state: PanelState }) {
  if (state.import.phase === 'running' || state.account?.network.waiting)
    return (
      <StateCardView
        icon={Users}
        title={`No way to ${name} yet`}
        body="Orbit is still adding your connections."
        testId="no-routes"
      />
    );
  if (state.import.phase === 'paused')
    return (
      <StateCardView
        icon={Users}
        title={`No way to ${name} yet`}
        body="Orbit has only some of your connections."
        testId="no-routes"
      />
    );
  const alone = state.account?.friends === 0;
  return (
    <StateCardView
      icon={Users}
      title={`Nobody you know is connected to ${name} yet`}
      body={
        alone
          ? 'Friends on Orbit bring the people they know. Invite one.'
          : 'More friends on Orbit means more ways in.'
      }
      action={{
        label: 'Invite a friend',
        onClick: () => void bridge.openOrbit('/friends'),
        look: alone ? 'primary' : 'secondary',
        testId: 'invite',
      }}
      testId="no-routes"
    />
  );
}

const FAILED: Record<Failure, { tone: StateTone; title: string }> = {
  offline: { tone: 'offline', title: 'You are offline' },
  no_answer: { tone: 'problem', title: 'Orbit did not answer' },
  day_limit: { tone: 'limit', title: 'That is all the profiles for today. Come back tomorrow.' },
  rate_limited: { tone: 'limit', title: 'Too many profiles at once. Wait a few minutes.' },
  signed_out: { tone: 'locked', title: 'You are signed out of Orbit' },
  already_asked: { tone: 'problem', title: 'Orbit could not look them up' },
  failed: { tone: 'problem', title: 'Orbit could not look them up' },
};
function LookFailed({ error, again, signIn }: { error: Failure; again: () => void; signIn: () => void }) {
  const { tone, title } = FAILED[error];
  return (
    <StateCardView
      tone={tone}
      title={title}
      action={
        error === 'signed_out'
          ? { label: 'Sign in', onClick: signIn }
          : // nothing to try before tomorrow
            error === 'day_limit'
            ? undefined
            : { label: 'Try again', onClick: again, look: 'secondary', testId: 'look-again' }
      }
      testId="look-failed"
    />
  );
}

function Account({ bridge, state, onAdd }: { bridge: OrbitBridge; state: PanelState; onAdd: () => void }) {
  const a = state.account;
  const running = state.import.phase === 'running';
  return (
    <div className="flex h-9 items-center gap-2.5 text-[13px]" data-testid="account">
      {a ? (
        <>
          <Face name={a.user.name} src={a.user.photoUrl} id={a.user.id} size={24} />
          <span className="truncate font-medium">{a.user.name}</span>
          {a.network.connections > 0 && (
            <span className="tabular shrink-0 text-ink-3">{connections(a.network.connections)}</span>
          )}
        </>
      ) : (
        <>
          <Skeleton className="h-6 w-6 rounded-full" />
          <Skeleton className="h-2.5 w-24" />
        </>
      )}
      <RowMenu
        className="-mr-2 ml-auto"
        label="Account"
        testId="account-menu"
        items={[
          {
            label: a && !a.network.connections ? 'Add my connections' : 'Update connections',
            onSelect: onAdd,
            disabled: running,
            testId: 'menu-update',
          },
          { label: 'Open Orbit', onSelect: () => void bridge.openOrbit('/'), testId: 'menu-open' },
          { label: 'Sign out', onSelect: () => void bridge.signOut(), testId: 'menu-sign-out' },
        ]}
      />
    </div>
  );
}
